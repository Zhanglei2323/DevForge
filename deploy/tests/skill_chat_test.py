#!/usr/bin/env python3
"""Skills 端到端测试（TASK-04B 验收用）

真实调用一次模型，验证"在对话里指定一个 Skill"这条链路正常。链路里读取 Skill 内容的 getSkill()
正是 TASK-04B 加了目录边界校验的函数，所以这条链路需要在部署后的版本上实际跑一遍：

  1. 登录并确认任务队列空闲；记录应用代码仓库状态、内部提交数、应用临时目录、控制容器进程列表。
  2. 经产品自己的接口创建一个临时 Skill。Skill 的内容里有一串**只出现在 Skill 里**的随机标记，并要求：
     不读写文件、不运行命令、不使用工具，只回复这一行标记。
  3. 新建临时对话，发送一条不含标记的消息，并像控制台界面一样带上 targetSkills；通过 WebSocket 记录事件。
  4. 检查：事件顺序正确；产品写给模型的提示词文件（控制容器里 /app/app/temp/<对话 ID>/.prompt.md）里有 Skill 的段落和标记；
     回复里出现了标记；没有任何一次工具调用指向 Skill 文件（排除模型自己用工具读到它的可能；
     模型按项目说明先读一次提示词文件属于正常情况，会如实列出）；回复已落库。
  5. 删除临时对话和临时 Skill；比对前后的仓库、提交数、临时目录、进程列表，确认没有留下任何改动。

用法：
  python3 -I -B deploy/tests/skill_chat_test.py --label 直连 --control http://127.0.0.1:42617
输出每项 PASS / FAIL 与证据；--json 保存同样内容。退出码 = 失败数。不会输出密钥或会话令牌。
"""
import argparse
import importlib.util
import json
import os
import secrets
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))

MARKER = 'SKILL-PROBE-OK-' + secrets.token_hex(4).upper()      # 每次运行都不一样，模型无法猜到
SKILL_NAME = 'ss-acceptance-probe-' + secrets.token_hex(3)
SKILL_DESC = '系统验收用的临时 Skill（测试结束后自动删除）'
SKILL_CONTENT = (
    '这是一次系统验收用的临时 Skill。请严格遵守：\n'
    '不要创建、修改或删除任何文件，不要运行任何命令，不要使用任何工具（也不要用 Skill 工具重新加载本 Skill）。\n'
    '只回复一行文字，原样写出下面这串字符，不要添加任何其他内容：\n'
    + MARKER
)
USER_MSG = '请使用我指定的 Skill 回答。（这是一次系统验收测试，请按该 Skill 的要求回复。）'


def tool_calls(raw):
    """从 stream-json 格式的原始输出里列出工具调用：[(工具名, 目标)]。
    目标取 input 里能说明操作对象的部分（文件路径、命令、搜索词等），用于判断有没有碰过 Skill 文件。"""
    calls = []
    for line in (raw or '').split('\n'):
        line = line.strip()
        if not line.startswith('{'):
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        blocks = obj.get('message', {}).get('content') if isinstance(obj, dict) and obj.get('type') == 'assistant' else None
        if not isinstance(blocks, list):
            continue
        for b in blocks:
            if isinstance(b, dict) and b.get('type') == 'tool_use':
                inp = b.get('input') if isinstance(b.get('input'), dict) else {}
                target = inp.get('file_path') or inp.get('path') or inp.get('command') or inp.get('pattern') or inp.get('skill') or inp.get('url') or ''
                calls.append((b.get('name') or '?', str(target)))
    return calls


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, Docker, load_env = st.Client, st.WebSocket, st.Docker, st.load_env


def main():
    ap = argparse.ArgumentParser(description='Skills 端到端测试', formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--label', default='skill', help='这次运行的名称（直连 / Nginx）')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--app-container', default=st.APP_CONTAINER)
    ap.add_argument('--control-container', default=st.CONTROL_CONTAINER)
    ap.add_argument('--timeout', type=int, default=240, help='等待任务完成的最长秒数')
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

    def out(*args):
        r = dk.run(*args, timeout=90)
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
    print('== Skills 端到端测试 [%s] %s' % (a.label, a.control), flush=True)
    conv_id, ws, before = None, None, None
    skill_dir = '/app/.claude/skills/' + SKILL_NAME

    def skill_names():
        return [x.get('folder') or x.get('name') for x in (c.get('/api/skills').json().get('data') or [])]

    def login():
        r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
        if r.status != 200:
            return False, '登录失败 -> %s' % r.status
        names = skill_names()
        q = c.get('/api/queue/status').json().get('data') or {}
        idle = not q.get('processing') and not q.get('queued') and not q.get('running')
        return idle and SKILL_NAME not in names, '登录成功；现有 Skill %d 个；任务队列空闲=%s' % (len(names), idle)

    if not check('前置/登录且队列为空', login):
        print('\nRESULT 中止：无法登录或仍有任务在运行，为避免干扰没有发送消息')
        return 1
    before = snapshot()

    def create_skill():
        r = c.post('/api/skills', json_body={'name': SKILL_NAME, 'description': SKILL_DESC, 'content': SKILL_CONTENT})
        names = skill_names()
        return r.status == 200 and SKILL_NAME in names, 'POST /api/skills -> %s；列表里已有 %s（现有 Skill %d 个）' % (r.status, SKILL_NAME in names, len(names))

    created = check('Skill/经接口创建临时 Skill', create_skill)

    events, streamed, t0, post_status = [], [], 0.0, 0
    assistant_raw, failure, prompt_file = '', '', (1, '', '')
    if created:
        try:
            r = c.post('/api/conversations', json_body={'title': '安全验收-Skills-' + str(int(time.time()))})
            conv_id = r.json()['data']['id']
            ws = WebSocket(a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/',
                           cookie='; '.join('%s=%s' % kv for kv in c.cookies.items()), origin=a.control, timeout=30)
            ws.connect()
            ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)

            t0 = time.time()
            # 与控制台界面一致：targetSkills 里是列表接口返回的 name 与 description
            rp = c.post('/api/conversations/%s/messages' % conv_id,
                        json_body={'content': USER_MSG, 'targetSkills': [{'name': SKILL_NAME, 'description': SKILL_DESC}]})
            post_status = rp.status

            # 产品会把发给模型的提示词写进文件（CLI 运行在控制容器里，应用根目录在那里是 /app/app），
            # 且只在任务进行期间保留（任务结束时删除）。所以一发送就开始读，尽早取出原文，
            # 用来直接核对 Skill 的内容确实在提示词里（而不是靠回复反推）。事件会缓存在连接里，稍后照常读取。
            deadline = time.time() + 30
            while time.time() < deadline:
                r = dk.run('exec', a.control_container, 'cat', '/app/app/temp/%s/.prompt.md' % conv_id, timeout=90)
                prompt_file = (r.returncode, r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace').strip()[:120])
                if prompt_file[0] == 0:
                    break
                time.sleep(0.3)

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
        except Exception as e:  # noqa: BLE001
            failure = '异常 %s: %s' % (type(e).__name__, str(e)[:200])      # 记下异常，照常进入收尾清理
        finally:
            if ws:
                ws.close()

    types = [e[1] for e in events]

    def received():
        return not failure and post_status == 200, failure or 'POST 消息（带 targetSkills）-> %s；WebSocket 握手 -> 101' % post_status

    def sequence():
        first_out = next((e[0] for e in events if e[1] == 'claude_output'), None)
        done = next((e[0] for e in events if e[1] == 'completed'), None)
        ok = ('processing' in types and 'claude_output' in types and 'completed' in types and 'error' not in types
              and types.index('processing') < types.index('claude_output') < types.index('completed'))
        return ok, '事件顺序：%s；首个流式文本块 %.1fs 到达，%.1fs 完成' % (
            ' → '.join(dict.fromkeys(types)), first_out or -1, done or -1)

    if created:
        check('对话/消息被接收', received)
        check('流式/事件顺序正确', sequence)

    def stored():
        nonlocal assistant_raw
        if not conv_id:
            return False, failure or '没有创建临时对话'
        msgs = c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or []
        roles = [m.get('role') for m in msgs]
        replies = [m for m in msgs if m.get('role') == 'assistant']
        assistant_raw = replies[0].get('raw_output') or '' if replies else ''
        return roles[:2] == ['user', 'assistant'], '落库的消息角色：%s' % roles

    if created:
        check('落库/助手回复已保存', stored)

    def followed_skill():
        text = ''.join(streamed)
        has = MARKER in text
        calls = tool_calls(assistant_raw)
        # 标记只写在临时 Skill 的内容里，用户消息里没有：回复里出现它，说明模型拿到了 Skill 的内容。
        # 再排除另一种可能——模型自己用工具读了 Skill 文件：要求没有任何一次工具调用指向 Skill。
        on_skill = [c for c in calls if c[0] == 'Skill' or any(k in c[1] for k in ('SKILL.md', SKILL_NAME, '.claude/skills'))]
        return has and not on_skill, (
            '回复全文=%s；含标记 %s=%s；用户消息里含标记=%s；工具调用 %d 次：%s；其中指向 Skill 的 %d 次；流式文本块 %d 个' % (
                json.dumps(text.strip()[:80], ensure_ascii=False), MARKER, has, MARKER in USER_MSG, len(calls),
                '、'.join('%s %s' % c for c in calls) or '无', len(on_skill), len(streamed)))

    if created:
        check('Skill/回复体现了 Skill 的内容', followed_skill)

    def prompt_has_skill():
        rc, text, err = prompt_file
        section, marker = '用户指定使用以下 Skills' in text, MARKER in text
        return rc == 0 and section and marker, (
            '控制容器里的 /app/app/temp/<对话 ID>/.prompt.md 读取 -> %s%s，共 %d 字；含“用户指定使用以下 Skills”段落=%s；段落里有标记=%s' % (
                rc, ('（' + err + '）') if err else '', len(text), section, marker))

    if created:
        check('Skill/提示词里有 Skill 的内容', prompt_has_skill)

    def removed():
        left, rc = SKILL_NAME in skill_names(), out('exec', a.control_container, 'test', '-e', skill_dir)[0]
        if not created:
            return not left and rc != 0, '没有创建临时 Skill，无需清理（列表里没有=%s，目录不存在=%s）' % (not left, rc != 0)
        if conv_id:
            c.request('DELETE', '/api/conversations/' + conv_id)
        rd = c.request('DELETE', '/api/skills/' + SKILL_NAME)      # 用产品自己的接口删除，只删这一个 Skill 目录
        left, rc = SKILL_NAME in skill_names(), out('exec', a.control_container, 'test', '-e', skill_dir)[0]
        return rd.status == 200 and not left and rc != 0, (
            '删除临时对话 -> 完成；DELETE /api/skills/%s -> %s；列表里仍在=%s；Skill 目录仍存在=%s' % (
                SKILL_NAME, rd.status, left, rc == 0))

    check('收尾/临时对话与临时 Skill 已删除', removed)

    def no_traces():
        after = snapshot()
        same_repo, same_commits, same_temp, same_procs = (after[0] == before[0], after[1] == before[1], after[2] == before[2], after[3] == before[3])
        n = len(c.get('/api/conversations').json().get('data') or [])
        return same_repo and same_commits and same_temp and same_procs, (
            '应用仓库工作区未变=%s；内部提交数未变=%s（%s 条）；应用临时目录未变=%s（%d 项）；控制容器进程未变=%s（%d 个）；当前会话数 %d' % (
                same_repo, same_commits, before[1], same_temp, len(before[2]), same_procs, len(before[3]), n))

    check('收尾/没有留下改动', no_traces)

    fails = sum(1 for x in rows if x['result'] == 'FAIL')
    print('\nRESULT pass=%d fail=%d' % (len(rows) - fails, fails), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'control': a.control, 'rows': rows, 'events': events}, f, ensure_ascii=False, indent=1)
    return fails


if __name__ == '__main__':
    sys.exit(main())
