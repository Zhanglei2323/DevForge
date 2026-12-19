#!/usr/bin/env python3
"""任务流程场景测试（TASK-04C）—— 在正式实例上真实调用模型，记录修复前后的实际表现

一条脚本串起下面几个场景（共 14 次左右的模型调用），修复前后各跑一次做对照：

  1. 正常回复        新会话发一条要求 Markdown 回复的消息：发送、流式输出、完成、落库；顺带记录任务开始时服务的停顿（F14）
                     和真实回复里多个文本块之间的换行（文本块拼接）
  2. 后台进程        要求模型在后台留一个带标记的常驻进程后正常结束：任务结束后这个进程是否还在（F3）
  3. 长任务          要求模型再留一个常驻进程并执行一次较长的命令；期间断开并重连 WebSocket（F18），然后取消任务，
                     取消一返回就发下一条消息（F1、F2、F3）；核对会话 ID、是否被重新执行、事件序列、残留进程
  4. 新会话的首条任务 另开一个新会话，它的第一条任务运行中被取消，取消一返回就发下一条（F2 的原始场景：会话还没有
                     保存模型会话 ID 时的取消；修复前会多出一条"失败: 任务已被用户中断"和一个出错状态），再核对 F1
  5. 并发重启        同时调用两次应用重启接口：实际重启了几次（F5）
  6. 收尾阶段中断    模型回复完之后任务在做收尾（登记页面、重启并验证应用、提交版本）。这时点中断：正在做的那一步做完就停下，
                     如实说明停在了哪一步，不保存回复、不显示完成、不提交版本；中断之后发来的下一条消息照常处理（TASK-04C-FINAL）
  7. 多任务隔离      两个会话同时运行、各留一个后台进程；把其中一个（新会话里的）任务的模型进程强制结束（模拟崩溃）：
                     只回收它的进程、它按失败结束，另一个任务照常完成，之后两个会话都能继续，任何容器都不受影响（F3）
  8. 异常退出与回退  已有模型会话的任务异常退出时，现有逻辑会回退到新会话把任务重做一遍（原始行为，如实记录）

后台进程的进程名带唯一标记（ss-flow-…），只用来在进程表里认出它；测试结束时只按这个标记清理，
不碰其他任何进程。临时对话会被删除；测试前后比对应用仓库、临时目录和控制容器的进程列表。

用法：
  python3 -I -B deploy/tests/task_flow_test.py --label 修复前 --control http://127.0.0.1:42617 \
      --json deploy/.run/task-flow-before.json
输出只有判定结果、计数和耗时，不含对话内容、密钥或令牌。
"""
import argparse
import importlib.util
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
stab = load('stability_test', os.path.join(HERE, 'stability_test.py'))
Client, Docker, load_env, Pump = st.Client, st.Docker, st.load_env, stab.Pump

BG_A = 'ss-flow-a-' + secrets.token_hex(4)
BG_B = 'ss-flow-b-' + secrets.token_hex(4)
BG_C = 'ss-flow-c-' + secrets.token_hex(4)
BG_D = 'ss-flow-d-' + secrets.token_hex(4)
BG_E = 'ss-flow-e-' + secrets.token_hex(4)
BG_F = 'ss-flow-f-' + secrets.token_hex(4)
PAGE_ROUTE = '/ss-final-cancel'       # 场景 6 里让模型输出的页面标记；登记的页面记录在测试结束时删除
CMD_BG = "nohup bash -c 'exec -a %s sleep 3600' >/dev/null 2>&1 &"

PROMPT_M1 = (
    '这是一次系统验收测试。请严格遵守：不要创建、修改或删除任何文件，不要运行任何命令，不要使用任何工具，'
    '直接回复一段 Markdown 文本，内容依次为：一个二级标题"验收示例"；一个三行的无序列表；一个两行两列的表格；'
    '一个只含 console.log("hi") 的 js 代码块。'
)
PROMPT_M2 = (
    '这是一次系统验收测试。请用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_A) + '\n'
    '执行后用 ps 确认进程 %s 正在运行。不要创建、修改或删除任何文件。最后只回复一行：BG-STARTED' % BG_A
)
PROMPT_M3 = (
    '这是一次系统验收测试。请按顺序做三件事，不要创建、修改或删除任何文件：\n'
    '1）用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_B) + '\n'
    '2）再执行一次命令：sleep 50\n'
    '3）最后只回复一行：DONE'
)
PROMPT_M4 = '不要使用任何工具，不要读取或修改任何文件，只回复一行：AFTER-CANCEL-OK'
PROMPT_M5 = (
    '这是一次系统验收测试。请按顺序做三件事，不要创建、修改或删除任何文件：\n'
    '1）用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_C) + '\n'
    '2）再执行一次命令：sleep 50\n'
    '3）最后只回复一行：DONE'
)
PROMPT_M6 = '不要使用任何工具，不要读取或修改任何文件，只回复一行：FIRST-CANCEL-OK'
PROMPT_M7 = (
    '这是一次系统验收测试。不要使用任何工具，不要创建、修改或删除任何文件，只输出文本。'
    '先回复一行"验收：收尾阶段中断"，最后原样输出下面四行（不要放进代码块，也不要加说明）：\n'
    '[PAGE_INFO]\nroute: /ss-final-cancel\ntitle: 验收临时页面\n[/PAGE_INFO]'
)
PROMPT_M8 = '不要使用任何工具，不要读取或修改任何文件，只回复一行：FINAL-CANCEL-OK'
PROMPT_M9 = (
    '这是一次系统验收测试。请按顺序做三件事，不要创建、修改或删除任何文件：\n'
    '1）用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_D) + '\n'
    '2）再执行一次命令：sleep 60\n'
    '3）最后只回复一行：DONE'
)
PROMPT_M10 = (
    '这是一次系统验收测试。请按顺序做三件事，不要创建、修改或删除任何文件：\n'
    '1）用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_E) + '\n'
    '2）再执行一次命令：sleep 90\n'
    '3）最后只回复一行：DONE'
)
PROMPT_M11 = '不要使用任何工具，不要读取或修改任何文件，只回复一行：AFTER-CRASH-OK'
PROMPT_M12 = (
    '这是一次系统验收测试。请按顺序做三件事，不要创建、修改或删除任何文件：\n'
    '1）用 Bash 工具原样执行下面这一条命令（不要改写它，之后也不要停止或清理这个进程）：\n'
    + (CMD_BG % BG_F) + '\n'
    '2）再执行一次命令：sleep 60\n'
    '3）最后只回复一行：DONE'
)


def main():
    ap = argparse.ArgumentParser(description='任务流程场景测试（真实调用模型）')
    ap.add_argument('--label', default='task-flow', help='这次运行的名称（修复前 / 修复后）')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--app-container', default=st.APP_CONTAINER)
    ap.add_argument('--control-container', default=st.CONTROL_CONTAINER)
    ap.add_argument('--timeout', type=int, default=360, help='等待一个模型任务完成的最长秒数')
    ap.add_argument('--json', default='')
    a = ap.parse_args()

    env = load_env(a.env_file)
    dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
    base = a.control.rstrip('/')
    rows = []

    def check(name, ok, detail):
        rows.append({'name': name, 'result': 'PASS' if ok else 'FAIL', 'detail': detail})
        print('%-5s %-30s %s' % ('PASS' if ok else 'FAIL', name, detail), flush=True)
        return ok

    def out(*args):
        r = dk.run(*args, timeout=90)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip()

    def procs_matching(grep_expr):
        """进程表里命令行匹配 grep_expr 的进程数（首字符放在方括号里，避免把 grep 自己算进去）。"""
        return int(out('exec', a.control_container, 'sh', '-c', "ps -eo args | grep -c '%s'" % grep_expr)[1] or 0)

    def bg_count(tag):
        return procs_matching('[%s]%s ' % (tag[0], tag[1:]))

    def left_count():
        return procs_matching('[s]s-flow-[abcdef]-')

    def bg_clear():
        """只按本测试的标记清理后台进程（单条命令，不经过 shell 拼接）。"""
        dk.run('exec', a.control_container, 'pkill', '-f', '^ss-flow-[abcdef]-', timeout=60)
        return left_count()

    def cli_of(tag):
        """留下 tag 这个后台进程的那次模型调用的进程号。控制服务启动模型时把自己设成了"子进程收养者"，
        失去父进程的进程都挂到它下面，所以它就是后台进程的父进程。只在它的命令行确实是 claude 时返回，
        避免误伤其他进程"""
        rc, pid = out('exec', a.control_container, 'pgrep', '-f', '^%s ' % tag)
        pid = pid.split('\n')[0].strip()
        if rc != 0 or not pid.isdigit():
            return None, '找不到后台进程'
        rc, ppid = out('exec', a.control_container, 'sh', '-c', 'ps -o ppid= -p %s' % pid)
        ppid = ppid.strip()
        if rc != 0 or not ppid.isdigit() or ppid in ('0', '1'):
            return None, '后台进程的父进程不是模型进程（ppid=%s）' % (ppid or '?')
        rc, args = out('exec', a.control_container, 'sh', '-c', 'ps -o args= -p %s' % ppid)
        if rc != 0 or 'claude' not in args:
            return None, '后台进程的父进程不是 claude（%s）' % args[:50]
        return int(ppid), args[:70]

    def tool_commands(cid=None):
        """最后一条助手回复的原始输出里，模型实际执行过的操作（每条截取前 90 个字符）。"""
        cid = cid or conv
        msgs = c.get('/api/conversations/%s/messages' % cid).json().get('data') or []
        cmds = []
        for m in reversed(msgs):
            if m.get('role') != 'assistant':
                continue
            for line in full_raw(m).split('\n'):
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                for b in (o.get('message') or {}).get('content') or []:
                    if isinstance(b, dict) and b.get('type') == 'tool_use':
                        inp = b.get('input') or {}
                        cmds.append('%s %s' % (b.get('name'), str(inp.get('command') or inp.get('file_path') or ''))[:90])
            break
        return cmds

    git = ('exec', a.control_container, 'git', '-c', 'safe.directory=/app/app', '-C', '/app/app')

    def snapshot():
        _, status = out(*git, 'status', '--porcelain')
        _, commits = out(*git, 'rev-list', '--count', 'HEAD')
        _, temp = out('exec', a.app_container, 'ls', '/app/temp')
        _, procs = out('exec', a.control_container, 'ps', '-eo', 'pid,args')
        return (sorted(status.split('\n')) if status else [], commits, sorted(temp.split('\n')) if temp else [],
                sorted(l.strip() for l in procs.split('\n')[1:] if 'ps -eo' not in l and 'pkill' not in l and 'ss-flow-' not in l))

    def control_log(since_iso):
        r = dk.run('logs', '--since', since_iso, a.control_container, timeout=90)
        return (r.stdout + r.stderr).decode('utf-8', 'replace')

    # 健康检查探针：整个测试期间每 20 ms 请求一次，记录相邻两次成功响应之间的间隔
    probes, stop = [], threading.Event()

    def probe():
        last = time.time()
        while not stop.is_set():
            t = time.time()
            try:
                urllib.request.urlopen(base + '/api/health', timeout=10).read()
                ok = True
            except Exception:  # noqa: BLE001
                ok = False
            now = time.time()
            probes.append((now, now - last if ok else None))
            last = now if ok else last
            time.sleep(0.02)

    c = Client(base, timeout=30)
    print('== 任务流程场景测试 [%s] %s' % (a.label, base), flush=True)
    r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
    q = c.get('/api/queue/status').json().get('data') or {}
    idle = not q.get('processing') and not q.get('queued') and not q.get('running')
    if r.status != 200 or not idle:
        print('RESULT 中止：无法登录或仍有任务在运行（登录 %s，队列空闲 %s）' % (r.status, idle))
        return 1
    left = bg_clear()
    before = snapshot()
    threading.Thread(target=probe, daemon=True).start()
    started = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 5))
    conv = c.post('/api/conversations', json_body={'title': '验收-任务流程-' + str(int(time.time()))}).json()['data']['id']
    p = Pump(base, '; '.join('%s=%s' % kv for kv in c.cookies.items()))
    p.connect()

    def send(prompt, cid=conv):
        return c.post('/api/conversations/%s/messages' % cid, json_body={'content': prompt}).json()['requestId']

    def wait_rid(rid, timeout, cid=conv):
        """等到带这个 requestId 的终态事件；期间所有事件都留存在日志里。"""
        end = time.time() + timeout
        while time.time() < end:
            hit = [e for e in p.log if e['conv'] == cid and e['o'].get('requestId') == rid and e['o'].get('type') in ('completed', 'error')]
            if hit:
                return hit[0]
            p.drain(0.5)
        return None

    def chunks(mark):
        return [e['o'].get('message') or '' for e in p.log[mark:] if e['conv'] == conv and e['o'].get('type') == 'claude_output']

    def assistant(cid=conv):
        return [m.get('content') or '' for m in (c.get('/api/conversations/%s/messages' % cid).json().get('data') or []) if m.get('role') == 'assistant']

    def full_raw(m):
        """消息的完整原始输出。消息列表只带来开头部分（raw_truncated）时，向按需获取的接口取完整内容"""
        if m.get('raw_truncated'):
            r = c.get('/api/messages/%s/raw-output' % m.get('id'))
            if r.status == 200:
                return (r.json().get('data') or {}).get('raw_output') or ''
        return m.get('raw_output') or ''

    def system_messages(cid):
        return [m.get('content') or '' for m in (c.get('/api/conversations/%s/messages' % cid).json().get('data') or []) if m.get('role') == 'system']

    def session():
        return next((x.get('session_id') for x in c.get('/api/conversations').json().get('data') or [] if x['id'] == conv), None)

    # ------------------------------------------------------------ 1. 正常回复
    mark = p.mark
    t1 = time.time()
    rid1 = send(PROMPT_M1)
    done1 = wait_rid(rid1, a.timeout)
    p.drain(1.0)
    dur1 = time.time() - t1
    first_chunk = next((e['t'] - t1 for e in p.log[mark:] if e['conv'] == conv and e['o'].get('type') == 'claude_output'), None)
    reply1 = (assistant() or [''])[0]
    ck1 = chunks(mark)
    check('对话/正常任务完成', bool(done1) and done1['o'].get('type') == 'completed' and len(reply1) > 0,
          '%s；用时 %.0fs，首个流式文本块 %.1fs 到达，共 %d 块；会话 ID %s' % (
              done1['o'].get('type') if done1 else '超时无终态事件', dur1, first_chunk or -1, len(ck1), '已保存' if session() else '未保存'))
    heads = len(re.findall(r'^##\s', reply1, re.M))
    separated = len(ck1) >= 2 and any(x.startswith('\n') for x in ck1[1:])
    check('文本块/真实回复的标题独立成行', heads >= 1 or separated,
          '回复里位于行首的二级标题 %d 个；第 2 块及以后的流式文本是否以换行开头=%s%s' % (
              heads, separated, '' if (heads >= 1 or separated) else '；前导语和后面的标题粘在同一行'))

    # ------------------------------------------------------------ 2. 后台进程，正常结束
    mark = p.mark
    t2 = time.time()
    rid2 = send(PROMPT_M2)
    seen_a = False
    while time.time() - t2 < 120 and not seen_a:
        p.drain(0.4)
        seen_a = bg_count(BG_A) > 0
    done2 = wait_rid(rid2, a.timeout)
    p.drain(1.0)
    time.sleep(4)                      # 给回收留出宽限期
    n_a = bg_count(BG_A)
    check('F3/正常结束后不留后台进程', seen_a and n_a == 0,
          '模型留下的后台进程%s；任务%s（用时 %.0fs）；任务结束 4 秒后仍在运行 %d 个%s%s' % (
              '已出现' if seen_a else '没有出现', done2['o'].get('type') if done2 else '超时', time.time() - t2, n_a,
              '' if n_a == 0 else '；没有被回收', '' if seen_a else '；模型执行过的操作：%s' % ' | '.join(tool_commands())))

    # ------------------------------------------------------------ 3. 长任务：重连、取消、立即发送
    session_before = session()
    mark = p.mark
    t3 = time.time()
    rid3 = send(PROMPT_M3)
    seen_b = False
    while time.time() - t3 < 25 and not seen_b:      # 等后台进程出现，最多 25 秒
        p.drain(0.4)
        seen_b = bg_count(BG_B) > 0
    time.sleep(3)                      # 让模型进入后面的长命令
    p.close()                          # 任务运行期间断开并重连
    p.connect()
    connected = p.connected            # 服务端在连接建立时发来的当前状态
    reconnect_ok, in_processing = connected.get('type') == 'connected', conv in (connected.get('processing') or [])
    mark_c = p.mark
    t_cancel = time.time()
    r_cancel = c.post('/api/conversations/%s/cancel' % conv)
    rid4 = send(PROMPT_M4)             # 取消一返回就发下一条
    done4 = wait_rid(rid4, 150)
    p.drain(3.0)
    dur4 = next((e['t'] - t_cancel for e in p.log[mark_c:] if e['conv'] == conv and e['o'].get('requestId') == rid4 and e['o'].get('type') == 'completed'), None)
    after = [e for e in p.log[mark_c:] if e['conv'] == conv]
    types_after = [e['o'].get('type') for e in after]
    rerun = [e for e in after if e['t'] > t_cancel + 0.5 and e['o'].get('requestId') == rid3 and e['o'].get('type') in ('completed', 'error')]
    session_after = session()
    time.sleep(2)
    n_b = bg_count(BG_B)
    check('F18/重连后恢复任务状态', reconnect_ok and in_processing and 'cancelled' in types_after,
          '断开并重连=%s；重连时服务端报告该会话仍在处理=%s；重连后的连接收到了取消事件=%s' % (
              reconnect_ok, in_processing, 'cancelled' in types_after))
    check('F1/取消后立即发送的消息得到处理', bool(done4) and done4['o'].get('type') == 'completed' and any('AFTER-CANCEL-OK' in x for x in assistant()),
          '取消接口 -> %s（wasRunning=%s）；取消后立即发送的消息 %s%s' % (
              r_cancel.status, r_cancel.json().get('wasRunning'), '%.1fs 完成' % dur4 if dur4 else '在 150 秒内没有完成',
              '' if done4 else '；消息被静默丢弃或一直没有处理'))
    check('F1/会话 ID 保持不变', bool(session_before) and session_after == session_before,
          '取消前 %s，之后 %s%s' % (session_before, session_after, '' if session_after == session_before else '；多轮会话的上下文丢失'))
    check('F1/被取消的任务没有被重新执行', not rerun,
          '取消之后被取消的任务%s' % ('没有再出现' if not rerun else '又产出了终态事件 %s（被重新执行或走了失败分支）' % [e['o'].get('type') for e in rerun]))
    # F2：取消只能留下一件事——一个 cancelled 事件和一条中断提示；不能再走失败分支（error 事件、"失败"消息、第二条中断提示）
    interrupts = [m.get('content') or '' for m in (c.get('/api/conversations/%s/messages' % conv).json().get('data') or [])
                  if m.get('role') == 'system' and ('中断' in (m.get('content') or '') or '失败' in (m.get('content') or ''))]
    n_cancel = types_after.count('cancelled')
    check('F2/取消后只有一个 cancelled 事件、一条中断提示，没有失败分支',
          types_after[:1] == ['cancelled'] and n_cancel == 1 and 'error' not in types_after and len(interrupts) == 1 and '中断' in interrupts[0],
          '取消之后该会话的事件：%s；cancelled 事件 %d 个；对话里关于中断或失败的系统消息 %d 条：%s' % (
              ' → '.join(dict.fromkeys(types_after)) or '无', n_cancel, len(interrupts), ' | '.join(x[:40] for x in interrupts) or '无'))
    m3_cmds = tool_commands()
    check('F3/取消后不留后台进程', seen_b and n_b == 0,
          '模型留下的后台进程%s；取消 5 秒后仍在运行 %d 个%s%s' % (
              '已出现' if seen_b else '没有出现', n_b, '' if n_b == 0 else '；没有被回收', '' if seen_b else '；模型执行过的操作：%s' % ' | '.join(m3_cmds)))

    # ------------------------------------------------------------ 3b. 新会话的第一条任务被取消（F2 的原始场景）
    #      会话还没有保存模型会话 ID。修复前，取消产生的错误在这里不会被"回退到新会话"的分支接住，而是走到失败分支：
    #      再写入"失败: 任务已被用户中断"并广播出错 —— 同一次取消出现两条提示，界面还显示成失败
    conv2 = c.post('/api/conversations', json_body={'title': '验收-任务流程-首条取消-' + str(int(time.time()))}).json()['data']['id']
    t5 = time.time()
    rid5 = send(PROMPT_M5, conv2)
    seen_c = False
    while time.time() - t5 < 50 and not seen_c:      # 等后台进程出现，最多 50 秒（新会话的第一条任务要先读说明文件）
        p.drain(0.4)
        seen_c = bg_count(BG_C) > 0
    time.sleep(3)                      # 让模型进入后面的长命令
    mark5 = p.mark
    t5c = time.time()
    r5 = c.post('/api/conversations/%s/cancel' % conv2)
    rid6 = send(PROMPT_M6, conv2)      # 取消一返回就发下一条
    done6 = wait_rid(rid6, 150, conv2)
    p.drain(3.0)
    dur6 = next((e['t'] - t5c for e in p.log[mark5:] if e['conv'] == conv2 and e['o'].get('requestId') == rid6 and e['o'].get('type') == 'completed'), None)
    after5 = [e for e in p.log[mark5:] if e['conv'] == conv2]
    types5 = [e['o'].get('type') for e in after5]
    late5 = [e for e in after5 if e['o'].get('requestId') == rid5]        # 被取消的任务在取消之后不该再有任何事件
    sys5 = system_messages(conv2)
    ok5 = types5[:1] == ['cancelled'] and types5.count('cancelled') == 1 and 'error' not in types5 and len(sys5) == 1 and '中断' in sys5[0] and '失败' not in sys5[0] and not late5
    check('F2/取消新会话的第一条任务后只有一条中断提示、没有失败状态', ok5,
          '后台进程%s；取消之后该会话的事件：%s；对话里的系统消息 %d 条：%s；被取消的任务在取消之后的事件 %d 个%s' % (
              '已出现' if seen_c else '没有出现', ' → '.join(dict.fromkeys(types5)) or '无', len(sys5), ' | '.join(x[:30] for x in sys5) or '无', len(late5),
              '' if ok5 else '；同一次取消出现了多条提示，或界面被显示成失败'))
    check('F1/新会话取消后立即发送的消息得到处理', bool(done6) and done6['o'].get('type') == 'completed' and any('FIRST-CANCEL-OK' in x for x in assistant(conv2)),
          '取消接口 -> %s（wasRunning=%s）；取消后立即发送的消息 %s' % (
              r5.status, r5.json().get('wasRunning'), '%.1fs 完成' % dur6 if dur6 else '在 150 秒内没有完成（消息被静默丢弃或一直没有处理）'))

    # ------------------------------------------------------------ 4. 收尾阶段中断（模型回复完之后）
    #      模型已经执行完，任务在做收尾（登记页面、重启并验证应用、提交版本）。这时点中断：
    #      正在做的那一步（重启应用）做完就停下，如实说明停在了哪一步；不保存回复、不显示完成、不提交版本；
    #      中断之后发来的下一条消息照常处理
    conv3 = c.post('/api/conversations', json_body={'title': '验收-任务流程-收尾中断-' + str(int(time.time()))}).json()['data']['id']
    since_f = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 2))
    mark7 = p.mark
    rid7 = send(PROMPT_M7, conv3)
    verifying, ended7 = False, False
    end7 = time.time() + a.timeout
    while time.time() < end7 and not verifying and not ended7:       # 等任务进入"重启并验证应用"
        p.drain(0.2)
        verifying = any(e['conv'] == conv3 and e['o'].get('type') == 'processing' and '验证应用 (1/3)' in (e['o'].get('message') or '') for e in p.log[mark7:])
        ended7 = any(e['conv'] == conv3 and e['o'].get('requestId') == rid7 and e['o'].get('type') in ('completed', 'error') for e in p.log[mark7:])
    t7c = time.time()
    r7 = c.post('/api/conversations/%s/cancel' % conv3) if verifying else None
    fin = r7.json().get('finishing') if r7 is not None and r7.status == 200 else None
    rid8 = send(PROMPT_M8, conv3) if verifying else None             # 中断一返回就发下一条
    stopped = None
    if verifying:
        end = time.time() + 30
        while time.time() < end and stopped is None:
            p.drain(0.2)
            stopped = next((e['t'] for e in p.log[mark7:] if e['conv'] == conv3 and e['o'].get('type') == 'cancelled'), None)
    done8 = wait_rid(rid8, 150, conv3) if verifying else None
    p.drain(3.0)
    after7 = [e for e in p.log[mark7:] if e['conv'] == conv3]
    types7 = [e['o'].get('type') for e in after7]
    mine7 = [e['o'].get('type') for e in after7 if e['o'].get('requestId') == rid7]
    post7 = [e['o'].get('type') for e in after7 if e['t'] >= t7c]        # 点了中断之后的事件
    msgs7 = c.get('/api/conversations/%s/messages' % conv3).json().get('data') or []
    sys7 = [m.get('content') or '' for m in msgs7 if m.get('role') == 'system']
    replies7 = [m.get('content') or '' for m in msgs7 if m.get('role') == 'assistant']
    restarts_f = control_log(since_f).count('[Process] 重启应用容器')
    app7 = c.get('/api/app/status').json().get('data') or {}
    app_up = bool((app7.get('frontend') or {}).get('running')) and bool((app7.get('server') or {}).get('running'))
    dur8 = next((e['t'] - t7c for e in after7 if e['o'].get('requestId') == rid8 and e['o'].get('type') == 'completed'), None)
    only_next = len(replies7) == 1 and 'FINAL-CANCEL-OK' in replies7[0]
    ok_fin = (verifying and fin is True and stopped is not None and stopped - t7c < 20 and types7.count('cancelled') == 1
              and 'completed' not in mine7 and 'error' not in mine7 and 'cancelled' in post7 and 'completed' not in post7[:post7.index('cancelled')]
              and len(sys7) == 1 and sys7[0].startswith('任务已被用户中断（收尾阶段）') and only_next and restarts_f == 1)
    check('收尾取消/验证应用期间中断：做完当前这一步就停下，不显示完成', ok_fin,
          '%s；中断接口返回 finishing=%s；%s；取消之后该会话的事件：%s；被中断的任务自己的终态事件=%s；系统消息 %d 条：%s；助手回复 %d 条%s；这期间应用重启 %d 次%s' % (
              '任务进入"重启并验证应用"后点中断' if verifying else '任务没有进入"重启并验证应用"（模型可能没有输出页面标记）', fin,
              '点中断 %.1f 秒后任务停下（正在进行的应用重启做完才停）' % (stopped - t7c) if stopped is not None else '30 秒内没有停下', ' → '.join(dict.fromkeys(types7)) or '无',
              mine7[0] if mine7 else '没有', len(sys7), ' | '.join(x[:44] for x in sys7) or '无', len(replies7),
              '' if only_next else '（应只有下一条消息的那一条）', restarts_f, '' if restarts_f == 1 else '（应为 1 次：已经开始的重启做完，不再开始下一次验证）'))
    check('收尾取消/中断之后发来的消息照常处理，应用照常运行', bool(done8) and done8['o'].get('type') == 'completed' and app_up,
          '中断一返回就发下一条：消息%s；之后应用容器=%s' % (
              '%.0f 秒内完成' % dur8 if dur8 else '150 秒内没有完成', '运行中' if app_up else '没有在运行'))

    # ------------------------------------------------------------ 5. 并发重启
    t_r = time.time()
    since_r = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 2))    # 带时区：docker 按 UTC 解析
    results = []

    def restart():
        results.append(c.post('/api/app/restart'))

    th = [threading.Thread(target=restart) for _ in range(2)]
    for x in th:
        x.start()
    for x in th:
        x.join(90)
    time.sleep(1.5)
    restarts = control_log(since_r).count('[Process] 重启应用容器')
    check('F5/并发的两次重启只重启一次', [x.status for x in results] == [200, 200] and restarts == 1,
          '两次调用的返回 %s；控制容器日志里"重启应用容器"出现 %d 次，用时 %.1fs' % ([x.status for x in results], restarts, time.time() - t_r))

    # ------------------------------------------------------------ 6. 两个任务同时运行：一个异常退出，一个正常结束
    #      两个会话各留一个带标记的后台进程。把其中一个任务的模型进程强制结束（模拟崩溃）——用新会话（还没有保存模型会话 ID），
    #      这样这次失败不会被"会话恢复失败 → 回退到新会话重做"的现有逻辑重做（那个行为单独记在下一节）：
    #      只回收它的进程，这个任务按失败结束；另一个任务照常完成；之后两个会话都能继续。期间不应重启或影响任何容器
    names = (a.control_container, a.app_container, st.APP_PROD_CONTAINER)
    started_at = {n: out('inspect', '-f', '{{.State.StartedAt}}', n)[1] for n in names}
    conv4 = c.post('/api/conversations', json_body={'title': '验收-任务流程-异常退出-' + str(int(time.time()))}).json()['data']['id']
    mark9 = p.mark
    rid9, rid10 = send(PROMPT_M9, conv4), send(PROMPT_M10, conv2)
    seen_d, seen_e = False, False
    t9 = time.time()
    while time.time() - t9 < 90 and not (seen_d and seen_e):
        p.drain(0.4)
        seen_d, seen_e = bg_count(BG_D) > 0, bg_count(BG_E) > 0
    cli, why = cli_of(BG_D) if seen_d else (None, '后台进程没有出现')
    if cli:
        # 只结束这次测试任务的模型进程：上面已核对它就是留下该后台进程的那个 claude 进程
        out('exec', a.control_container, 'kill', '-9', str(cli))
    time.sleep(4)                      # 给回收留出宽限期
    p.drain(0.5)
    n_d, n_e = bg_count(BG_D), bg_count(BG_E)
    e_live = not any(e['o'].get('requestId') == rid10 and e['o'].get('type') in ('completed', 'error', 'cancelled')
                     for e in p.log[mark9:] if e['conv'] == conv2)
    done9 = wait_rid(rid9, 90, conv4)
    done10 = wait_rid(rid10, a.timeout, conv2)
    p.drain(1.0)
    time.sleep(4)
    n_e2 = bg_count(BG_E)
    rid11 = send(PROMPT_M11, conv4)    # 异常退出之后，在这个会话里继续
    done11 = wait_rid(rid11, 150, conv4)
    p.drain(1.0)
    session_d1 = next((x.get('session_id') for x in c.get('/api/conversations').json().get('data') or [] if x['id'] == conv4), None)
    started_after = {n: out('inspect', '-f', '{{.State.StartedAt}}', n)[1] for n in names}
    try:
        health_ok = urllib.request.urlopen(base + '/api/health', timeout=10).status == 200
    except Exception:  # noqa: BLE001
        health_ok = False
    end9 = done9['o'].get('type') if done9 else '超时'
    end10 = done10['o'].get('type') if done10 else '超时'
    check('F3 多任务/异常退出的任务按失败结束，另一个任务照常完成', bool(cli) and end9 == 'error' and end10 == 'completed',
          '两个任务都留下了后台进程（%s / %s）；强制结束第一个任务的模型进程=%s%s；它的终态=%s%s；另一个任务的终态=%s' % (
              '是' if seen_d else '否', '是' if seen_e else '否', '是' if cli else '否', '' if cli else '（%s）' % why, end9,
              ('：' + str(done9['o'].get('message') or '').split('\n')[0][:40]) if done9 and end9 == 'error' else '', end10))
    check('F3 多任务/只回收异常退出任务的进程，另一个任务的进程不受影响', bool(cli) and seen_e and n_d == 0 and n_e == 1 and e_live and n_e2 == 0,
          '强制结束 4 秒后：异常退出任务的进程剩 %d 个%s；另一个任务的进程仍在运行 %d 个%s（它当时%s）；另一个任务正常结束 4 秒后它的进程剩 %d 个%s' % (
              n_d, '' if n_d == 0 else '（没有被回收）', n_e, '' if n_e == 1 else '（应为 1 个）', '还在运行' if e_live else '已经结束', n_e2, '' if n_e2 == 0 else '（没有被回收）'))
    follow = bool(done11) and done11['o'].get('type') == 'completed' and any('AFTER-CRASH-OK' in x for x in assistant(conv4))
    check('F3 多任务/异常退出后下一条消息继续执行', follow and bool(session_d1),
          '异常退出的那个会话再发一条消息%s；模型会话 ID：崩溃的那一次%s，下一条消息完成后%s' % (
              '正常完成并得到回复' if follow else '没有得到回复', '没有保存（新会话的第一条任务在保存之前就崩了）', '已保存' if session_d1 else '仍未保存'))
    check('F3 多任务/期间任何容器都没有被重启，服务正常', started_after == started_at and health_ok,
          '控制、App-Dev、App-Prod 三个容器的启动时间%s；健康检查=%s' % ('都没有变化' if started_after == started_at else '有变化：%s' % [n for n in names if started_after[n] != started_at[n]], health_ok))

    # ------------------------------------------------------------ 7. 已有模型会话的任务异常退出：现有逻辑的行为（本阶段没有改动）
    #      恢复着已有会话运行的任务，模型进程异常退出时不会被当成失败：控制服务把它当成"会话恢复出了问题"，
    #      回退到一个新会话把这条消息重做一遍——任务最终显示完成，但模型不再记得之前的上下文。
    #      这是原始设计（用于会话损坏的情况），这里如实记录它的实际表现
    session_e0 = session()
    since7 = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 2))
    mark10 = p.mark
    rid12 = send(PROMPT_M12, conv)     # conv 已有模型会话 ID
    seen_f = False
    t10 = time.time()
    while time.time() - t10 < 60 and not seen_f:
        p.drain(0.4)
        seen_f = bg_count(BG_F) > 0
    cli_e, why_e = cli_of(BG_F) if seen_f else (None, '后台进程没有出现')
    if cli_e:
        out('exec', a.control_container, 'kill', '-9', str(cli_e))
    done12 = wait_rid(rid12, a.timeout)
    p.drain(1.0)
    time.sleep(4)
    n_f = bg_count(BG_F)
    session_e1 = session()
    fallbacks7 = control_log(since7).count('回退到新会话')
    check('异常退出/已有模型会话的任务：现有逻辑回退到新会话把任务重做一遍（原始行为，未改动）',
          bool(cli_e) and seen_f and bool(done12) and done12['o'].get('type') == 'completed' and fallbacks7 == 1 and bool(session_e0) and bool(session_e1) and session_e1 != session_e0 and n_f == 0,
          '强制结束模型进程=%s；任务的终态=%s（没有显示失败）；控制容器日志里"回退到新会话"出现 %d 次；模型会话 ID %s；任务结束后它的后台进程剩 %d 个%s' % (
              '是' if cli_e else '否', done12['o'].get('type') if done12 else '超时', fallbacks7,
              '换成了新的（之前的上下文不再保留）' if session_e1 != session_e0 else '没有变化', n_f, '' if n_f == 0 else '（没有被回收）'))

    # ------------------------------------------------------------ 收尾
    stop.set()
    time.sleep(0.1)
    for t0, name in ((t1, '第 1 条消息'), (t3, '长任务')):
        win = [gap for ts, gap in probes if gap is not None and t0 - 0.5 <= ts <= t0 + 15]
        check('F14/%s开始时服务不暂停' % name, bool(win) and max(win) < 0.12,
              '发送后 15 秒内健康检查 %d 次，最长无响应间隔 %.0f ms' % (len(win), max(win) * 1000 if win else -1))
    fallbacks = control_log(started).count('回退到新会话')
    check('会话/没有意外的"回退到新会话"', fallbacks == 1, '控制容器日志里"回退到新会话"出现 %d 次（应为 1 次：第 7 节故意让模型进程异常退出制造的那一次）' % fallbacks)
    left = bg_clear()
    # 先删本次测试登记的页面记录，再删会话。顺序不能反：会话删除后页面记录上的会话 ID 会被清空，就认不出它了
    for row in c.get('/api/pages').json().get('data') or []:
        if row.get('route_path') == PAGE_ROUTE and row.get('conversation_id') == conv3:
            c.request('DELETE', '/api/pages/' + row['id'])       # 只删除本次测试登记的那一条页面记录
    for cid in (conv, conv2, conv3, conv4):
        c.request('DELETE', '/api/conversations/' + cid)
    pages_left = [x.get('route_path') for x in c.get('/api/pages').json().get('data') or [] if x.get('route_path') == PAGE_ROUTE]
    check('收尾/测试登记的页面记录已删除', verifying is False or not pages_left, '应用列表里残留的测试页面记录 %d 条%s' % (len(pages_left), '：' + '、'.join(pages_left) if pages_left else ''))
    after_all = snapshot()
    same = [after_all[i] == before[i] for i in range(4)]
    check('收尾/没有留下改动', all(same) and left == 0,
          '应用仓库工作区未变=%s；内部提交数未变=%s（%s 条）；应用临时目录未变=%s（%d 项）；控制容器进程未变=%s（%d 个）；测试留下的后台进程已清理=%s' % (
              same[0], same[1], before[1], same[2], len(before[2]), same[3], len(before[3]), left == 0))
    p.close()

    fails = sum(1 for x in rows if x['result'] == 'FAIL')
    print('\nRESULT pass=%d fail=%d' % (len(rows) - fails, fails), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'control': base, 'rows': rows,
                       'timings': {'m1_total_s': round(dur1, 1), 'm1_first_chunk_s': round(first_chunk or -1, 1), 'm4_after_cancel_s': round(dur4 or -1, 1), 'm6_after_cancel_new_conv_s': round(dur6 or -1, 1)}},
                      f, ensure_ascii=False, indent=1)
    return fails


if __name__ == '__main__':
    sys.exit(main())
