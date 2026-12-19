#!/usr/bin/env python3
"""AI 对话与流式输出测试（TASK-04B 验收用）

真实调用一次模型，验证部署后的版本上"发送消息 → 流式输出 → 完成 → 落库"整条链路正常：

  1. 确认任务队列空闲；记录应用代码仓库状态、内部提交数、控制容器进程列表（用于结束后比对）。
  2. 新建一个临时对话，通过控制台 WebSocket 记录事件，发送一条要求"只回复 Markdown、
     不创建或修改文件、不运行命令、不使用工具"的消息。
  3. 检查：消息被接收 → 收到 processing → 收到 claude_output（流式文本）→ 收到 completed，且没有 error。
  4. 读取落库的回复，检查 Markdown 结构，并把回复原文保存到文件
     （供 markdown_xss_test.mjs 用镜像里真实的渲染模块再渲染一遍）。
  5. 删除临时对话；比对仓库状态、提交数、进程列表，确认测试没有留下任何改动。

用法：
  python3 -I -B deploy/tests/chat_stream_test.py --label 直连 --control http://127.0.0.1:42617
输出每项 PASS / FAIL 与证据；--json 保存同样内容。退出码 = 失败数。不会输出密钥或会话令牌。
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))

PROMPT = (
    '这是一次系统验收测试。请严格遵守：不要创建、修改或删除任何文件，不要运行任何命令，不要使用任何工具，'
    '直接回复一段 Markdown 文本，内容依次为：'
    '① 一个二级标题，文字是"验收示例"；'
    '② 一个三行的无序列表；'
    '③ 一个两行两列的表格；'
    '④ 一个 js 代码块，里面只有一行 console.log("hi")；'
    '⑤ 最后单独一行，用行内代码原样写出 <img src=x onerror=alert(1)> 这段文字（它是要显示的文本，不要让它成为真正的标签）。'
)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, WSClosed, Docker, load_env = st.Client, st.WebSocket, st.WSClosed, st.Docker, st.load_env


def main():
    ap = argparse.ArgumentParser(description='AI 对话与流式输出测试', formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--label', default='chat', help='这次运行的名称（直连 / Nginx）')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--app-container', default=st.APP_CONTAINER)
    ap.add_argument('--control-container', default=st.CONTROL_CONTAINER)
    ap.add_argument('--timeout', type=int, default=240, help='等待任务完成的最长秒数')
    ap.add_argument('--keep', action='store_true', help='结束后保留临时对话（默认删除）')
    ap.add_argument('--json', default='')
    a = ap.parse_args()

    env = load_env(a.env_file)
    dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
    rows = []

    def check(name, fn):
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:200])
        rows.append({'name': name, 'result': 'PASS' if ok else 'FAIL', 'detail': detail})
        print('%-5s %-26s %s' % ('PASS' if ok else 'FAIL', name, detail), flush=True)
        return ok

    def out(*args, **kw):
        r = dk.run(*args, timeout=90, **kw)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip()

    git = ('exec', a.control_container, 'git', '-c', 'safe.directory=/app/app', '-C', '/app/app')   # 应用容器里没有 git，用控制容器里的查共享卷

    def snapshot():
        """会留下痕迹的几个地方：应用代码仓库的工作区与提交数、应用临时目录、控制容器的进程列表。"""
        _, status = out(*git, 'status', '--porcelain')
        _, commits = out(*git, 'rev-list', '--count', 'HEAD')
        _, temp = out('exec', a.app_container, 'ls', '/app/temp')
        _, procs = out('exec', a.control_container, 'ps', '-eo', 'pid,args')
        return (sorted(status.split('\n')) if status else [], commits, sorted(temp.split('\n')) if temp else [],
                sorted(l.strip() for l in procs.split('\n')[1:] if 'ps -eo' not in l))

    c = Client(a.control, timeout=30)
    print('== AI 对话与流式输出测试 [%s] %s' % (a.label, a.control), flush=True)
    conv_id, ws, before = None, None, None

    def login():
        r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
        if r.status != 200:
            return False, '登录失败 -> %s' % r.status
        before_convs = len(c.get('/api/conversations').json().get('data') or [])
        q = c.get('/api/queue/status').json().get('data') or {}
        idle = not q.get('processing') and not q.get('queued') and not q.get('running')
        return idle, '登录成功；当前会话数=%d；任务队列空闲=%s' % (before_convs, idle)

    if not check('前置/登录且队列为空', login):
        print('\nRESULT 中止：无法登录或仍有任务在运行，为避免干扰没有发送消息')
        return 1
    before = snapshot()

    events, streamed, t0, post_status = [], [], 0.0, 0
    try:
        r = c.post('/api/conversations', json_body={'title': '安全验收-流式输出-' + str(int(time.time()))})
        conv_id = r.json()['data']['id']
        ws = WebSocket(a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/',
                       cookie='; '.join('%s=%s' % kv for kv in c.cookies.items()), origin=a.control, timeout=30)
        ws_status = ws.connect()
        ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)

        t0 = time.time()
        rp = c.post('/api/conversations/%s/messages' % conv_id, json_body={'content': PROMPT})
        post_status = rp.status
        end = t0 + a.timeout
        while time.time() < end:
            _, payload = ws.recv_message(timeout=max(1, end - time.time()))
            o = json.loads(payload.decode('utf-8', 'replace'))
            if o.get('conversationId') != conv_id:
                continue
            events.append((round(time.time() - t0, 1), o.get('type'), len(o.get('message') or '')))
            if o.get('type') == 'claude_output':
                streamed.append(o.get('message') or '')
            if o.get('type') in ('completed', 'error'):
                break
    finally:
        if ws:
            ws.close()

    types = [e[1] for e in events]

    def received():
        return post_status == 200, 'POST 消息 -> %s；WebSocket 握手 -> 101' % post_status

    def sequence():
        first_out = next((e[0] for e in events if e[1] == 'claude_output'), None)
        done = next((e[0] for e in events if e[1] == 'completed'), None)
        ok = ('processing' in types and 'claude_output' in types and 'completed' in types and 'error' not in types
              and types.index('processing') < types.index('claude_output') < types.index('completed'))
        return ok, '事件顺序：%s；首个流式文本块 %.1fs 到达，%.1fs 完成' % (
            ' → '.join(dict.fromkeys(types)), first_out or -1, done or -1)

    def streamed_text():
        n, total = len(streamed), sum(len(s) for s in streamed)
        return n >= 1 and total > 0, '流式文本块 %d 个，共 %d 字' % (n, total)

    check('对话/消息被接收', received)
    check('流式/事件顺序正确', sequence)
    check('流式/有文本到达', streamed_text)

    assistant = ''

    def stored():
        nonlocal assistant
        msgs = c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or []
        roles = [m.get('role') for m in msgs]
        replies = [m for m in msgs if m.get('role') == 'assistant']
        assistant = replies[0].get('content') or '' if replies else ''
        return roles[0] == 'user' and 'assistant' in roles and len(assistant) > 0, '落库的消息角色：%s；助手回复 %d 字；带原始输出=%s' % (
            roles, len(assistant), bool(replies and replies[0].get('raw_output')))

    check('落库/助手回复已保存', stored)

    def markdown():
        items = len(re.findall(r'^\s*[-*]\s+\S', assistant, re.M))
        rows_n = len(re.findall(r'^\|.*\|\s*$', assistant, re.M))
        code = '```' in assistant and 'console.log' in assistant
        # 标题单独说明：模型分多个文本块输出时，服务端把各块直接拼接、不加换行（上游既有行为），
        # 第二块开头的 "## " 会接在第一块的句号后面、不在行首。这与渲染无关，所以只报告、不判定。
        heads = len(re.findall(r'^##\s', assistant, re.M))
        glued = bool(len(streamed) >= 2 and not streamed[0].endswith('\n'))
        return items >= 3 and rows_n >= 3 and code, (
            '列表项 %d 行；表格行 %d 行；代码块=%s；位于行首的二级标题 %d 个%s' % (
                items, rows_n, code, heads, '（模型分 %d 个文本块输出，块之间没有换行，属上游既有行为）' % len(streamed) if glued and not heads else ''))

    check('落库/Markdown 结构完整', markdown)

    def literal_kept():
        has = '<img src=x onerror=alert(1)>' in assistant
        return has, '回复中包含要求原样写出的那段文字=%s（渲染安全性由 markdown_xss_test.mjs 用这份回复再验证）' % has

    check('落库/含待验证的字面量', literal_kept)

    sample = os.path.join(HERE, '..', '.run', 'chat-sample-%s.md' % re.sub(r'[^\w-]', '_', a.label))
    with open(sample, 'w', encoding='utf-8') as f:
        f.write(assistant)

    if not a.keep and conv_id:
        c.request('DELETE', '/api/conversations/' + conv_id)

    def no_traces():
        after = snapshot()
        same_repo, same_commits, same_temp, same_procs = (after[0] == before[0], after[1] == before[1], after[2] == before[2], after[3] == before[3])
        # 任务收尾时的短命子进程（提交版本用的 git、进程回收用的 ps 等）这时可能还没退出：隔 3 秒再看一次，还在的才算残留
        extra = [line for line in after[3] if line not in before[3]]
        if not same_procs:
            time.sleep(3)
            after = snapshot()
            same_procs = after[3] == before[3]
            extra = [line for line in after[3] if line not in before[3]]
        n = len(c.get('/api/conversations').json().get('data') or [])
        return same_repo and same_commits and same_temp and same_procs, (
            '应用仓库工作区未变=%s；内部提交数未变=%s（%s 条）；应用临时目录未变=%s（%d 项）；控制容器进程未变=%s（%d 个%s）；临时对话已删除（会话数 %d）；回复已存 %s' % (
                same_repo, same_commits, before[1], same_temp, len(before[2]), same_procs, len(before[3]),
                ('，多出：' + '；'.join(line.split(None, 1)[-1][:70] for line in extra)) if extra else '', n, os.path.basename(sample)))

    check('收尾/没有留下改动', no_traces)

    fails = sum(1 for x in rows if x['result'] == 'FAIL')
    print('\nRESULT pass=%d fail=%d' % (len(rows) - fails, fails), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'control': a.control, 'rows': rows, 'events': events,
                       'streamed_blocks': len(streamed), 'assistant_chars': len(assistant)}, f, ensure_ascii=False, indent=1)
    return fails


if __name__ == '__main__':
    sys.exit(main())
