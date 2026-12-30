#!/usr/bin/env python3
"""模型链路对照测试：同一组任务分别走 Docker 直连与 Nginx，逐项记录判定结果、计数与耗时。

!! 正式运行会真实调用模型、创建两个测试会话和一个测试应用（路由 /compare-counter-<标签>-<随机后缀>，每次都是新页面），
!! 并触发应用容器重启。请确认没有其他人正在使用系统时再运行。

用法:
  预检（只读，不调用模型、不创建会话、不改任何文件）:
    python3 -I -B deploy/tests/model_test.py --precheck --control http://127.0.0.1:42617 --app http://127.0.0.1:53781
  正式运行:
    python3 -I -B deploy/tests/model_test.py --label direct --control http://127.0.0.1:42617 --app http://127.0.0.1:53781
    python3 -I -B deploy/tests/model_test.py --label nginx  --control http://127.0.0.1:8080  --app http://127.0.0.1:8081

--cleanup  结束后清理本次测试产生的数据与代码（默认保留，便于在网页中查看）:
             1) 删除两个测试会话；2) 删除测试页面的记录；
             3) 删除测试新增的源码文件，并用产品自带的回滚接口把应用代码还原到测试前的提交。
           第 3 步只在「测试开始时工作区干净」且「测试期间的提交全部由本次测试产生」时执行，
           否则跳过并说明原因。两次运行都加 --cleanup，第二次就从与第一次相同的代码状态开始。

步骤（两种模式完全相同）:
  M1 模型调用与流式输出   新会话发送一条简单问题；验证回复正确，且输出在「完成」事件之前就经 WebSocket 到达
  M2 多轮会话恢复         同一会话第二条消息；验证记得上一条内容，并且以 --resume 方式恢复会话
  M3 工具调用             要求执行 pwd 并写入文件；验证文件存在、原始输出含 tool_use / tool_result
  M4 创建测试应用         新会话创建计数器页面；验证页面已登记、路由已注册、模块可编译、应用已重启
  M5 修改应用             同一会话第二条消息，给页面追加一行文字；验证再次完成、页面仍可用，并观察 Vite 热更新推送

输出不包含对话内容、密钥或令牌，只有判定结果、计数与耗时。最后一行 METRICS 是 JSON，便于两种模式对比。
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CONTROL_CONTAINER = os.environ.get('CONTROL_CONTAINER_NAME', 'digital-avatar-control')
APP_CONTAINER = os.environ.get('APP_CONTAINER_NAME', 'digital-avatar-app-dev')
APP_REPO = '/app/app'                 # 产品内部 Git 仓库（共享卷）在控制容器中的位置
SRC_DIR = '/app/frontend/src'         # 应用前端源码在应用容器中的位置

PROMPT_M1 = '请只回复这四个字：测试成功。不要调用任何工具，不要读取或修改任何文件。'
PROMPT_M2 = '不要调用任何工具。我上一条消息请你回复哪四个字？原样写出来。'
PROMPT_M4 = '创建一个最简单的计数器页面：路由 {route}，页面标题「对照计数器」，页面中央一个大按钮显示当前数字，点击后数字加一，旁边一个重置按钮。只做这一个页面，不加其他功能，不要改动已有的其他页面。'
PROMPT_M5 = '在路由 {route} 对应的页面最下方加一行小字：热更新验证。只改这一个页面的一处，不要动其他页面，不需要启动开发服务器或执行构建来验证。'
MINE = ('feat: 创建一个最简单的计数器页面', 'feat: 在路由')   # 产品自动提交时使用的消息前缀

PATS = {
    'new_session': r'\[Claude\] 工作目录: .*会话: 新会话',
    'resume_session': r'\[Claude\] 工作目录: .*会话: (?!新会话)\S',
    'resume_fallback': r'\[Session\] 会话 \S+ 恢复失败',
    'exit_ok': r'\[Claude\] 退出码: 0',
    'exit_err': r'\[Claude\] 退出码: [1-9]',
    'session_saved': r'\[Session\] 已保存 session_id',
    'app_restart': r'\[Process\] 重启应用容器',
    'git_commit': r'\[Git\] Committed:',
    'claude_fail': r'\[Server\] Claude Code 失败',
}


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))


class Rows:
    def __init__(self):
        self.rows, self.metrics = [], {}

    def add(self, name, ok, detail):
        self.rows.append((name, ok, detail))
        print('[%s] %s：%s' % ('PASS' if ok is True else 'FAIL' if ok is False else 'SKIP', name, detail), flush=True)


def git_out(dk, *args):
    """在产品内部 Git 仓库上执行只读 git 命令，返回输出；失败返回 None。"""
    r = dk.run('exec', CONTROL_CONTAINER, 'git', '-C', APP_REPO, *args)
    return r.stdout.decode('utf-8', 'replace').strip() if r.returncode == 0 else None


def list_src(dk):
    r = dk.run('exec', APP_CONTAINER, 'sh', '-c', 'cd %s 2>/dev/null && find . -type f | LC_ALL=C sort' % SRC_DIR)
    return set(r.stdout.decode('utf-8', 'replace').split('\n')) - {''} if r.returncode == 0 else set()


def log_counts(dk, since):
    """控制容器自 since（Unix 时间戳）以来的日志中各类标记出现的次数。"""
    r = dk.run('logs', '--since', str(since), CONTROL_CONTAINER)
    text = (r.stdout + r.stderr).decode('utf-8', 'replace')
    return {k: sum(1 for line in text.split('\n') if re.search(p, line)) for k, p in PATS.items()}


def wait_app_ready(app, limit=120):
    end = time.time() + limit
    while time.time() < end:
        try:
            if app.get('/api/app/health', use_cookies=False, timeout=3).status == 200:
                return True
        except Exception:
            pass
        time.sleep(2)
    return False


def serve_modules(app, paths):
    """像浏览器一样请求这些模块：能返回 200 说明可以编译，同时它们进入 Vite 的模块图（之后才会收到热更新）。"""
    return {p: app.get('/src/' + p, use_cookies=False).status for p in paths}


class Hub:
    """到控制台的一条 WebSocket 长连接，断开后在下一次使用时自动重连。"""

    def __init__(self, client):
        self.c, self.ws, self.open = client, None, False

    def connect(self):
        url = self.c.origin.replace('http://', 'ws://').replace('https://', 'wss://') + '/'
        for _ in range(3):
            try:
                self.ws = st.WebSocket(url, cookie='; '.join('%s=%s' % kv for kv in self.c.cookies.items()),
                                       origin=self.c.origin, timeout=30)
                self.ws.connect()
                self.ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
                self.open = True
                return True
            except Exception:
                self.open = False
                time.sleep(2)
        return False

    def recv(self, timeout):
        if not self.open and not self.connect():
            raise st.WSClosed(0, '无法连接控制台')
        try:
            return self.ws.recv_message(timeout=timeout)
        except (st.WSClosed, ConnectionError):
            self.open = False
            raise st.WSClosed(0, '控制台连接中断')

    def close(self):
        self.open = False
        if self.ws is not None:
            self.ws.close()


class Hmr:
    """Vite 热更新 WebSocket 监听：后台线程把收到的事件记到 events。"""

    def __init__(self, app):
        self.app, self.ws, self.events, self.stop = app, None, [], threading.Event()
        self.t0, self.closed = 0.0, False

    def start(self):
        src = self.app.get('/@vite/client', use_cookies=False).body.decode('utf-8', 'replace')
        m = re.search(r'wsToken\s*=\s*"([^"]+)"', src)
        url = self.app.origin.replace('http://', 'ws://').replace('https://', 'wss://') + '/' + ('?token=' + m.group(1) if m else '')
        self.ws = st.WebSocket(url, protocols=['vite-hmr'], origin=self.app.origin)
        self.ws.connect()
        self.ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        self.t0 = time.time()
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while not self.stop.is_set():
            try:
                _, payload = self.ws.recv_message(timeout=2)
            except TimeoutError:
                continue
            except Exception:
                self.closed = True
                break
            try:
                o = json.loads(payload.decode('utf-8', 'replace'))
            except ValueError:
                continue
            self.events.append((round(time.time() - self.t0, 1), o.get('type'),
                                [u.get('path', '') for u in (o.get('updates') or []) if isinstance(u, dict)]))

    def wait_update(self, hit, limit=20):
        end = time.time() + limit
        while time.time() < end:
            for ev in self.events:
                if ev[1] == 'update' and hit(ev[2]):
                    return ev
            time.sleep(1)
        return None

    def close(self):
        self.stop.set()
        if self.ws is not None:
            self.ws.close()


def cleanup(c, dk, pre, conv_ids, R):
    """清理本次测试产生的数据与代码。每一步的结果单独报告，不会因为一步失败而跳过其余步骤。"""
    def pages():
        return c.get('/api/pages').json().get('data') or []

    # 先删页面记录，再删会话。顺序不能反：会话删除后，页面记录上的会话 ID 会被清空，
    # 就认不出哪些页面是本次测试登记的了（TASK-04C 期间每次运行都会因此留下一条停用的页面记录）
    mine = [p for p in pages() if p.get('id') not in pre['page_ids'] and p.get('conversation_id') in conv_ids]
    for p in mine:
        r = c.request('DELETE', '/api/pages/%s' % p['id'])
        R.add('清理 · 测试页面 %s' % p.get('route_path'), r.status == 200, 'HTTP %s' % r.status)
    for cid in conv_ids:
        r = c.request('DELETE', '/api/conversations/%s' % cid)
        R.add('清理 · 测试会话 %s' % str(cid)[:8], r.status == 200, 'HTTP %s' % r.status)
    left = [p.get('route_path') for p in pages() if p.get('id') not in pre['page_ids'] and p.get('conversation_id') in conv_ids]
    R.add('清理 · 页面记录', bool(mine) and not left, '本次测试登记的页面记录 %d 条，清理后剩余 %d 条' % (len(mine), len(left)))

    why = None
    if not pre['head']:
        why = '测试开始时内部 Git 仓库还没有任何提交'
    elif pre['status'] != '':
        why = '测试开始时工作区有未提交的改动，回滚会连带还原它们'
    else:
        msgs = [m for m in (git_out(dk, 'log', '--format=%s', '%s..HEAD' % pre['head']) or '').split('\n') if m]
        if sum(1 for m in msgs if m.startswith(MINE)) != len(msgs):
            why = '测试期间出现了不是本次测试产生的提交'
    if why:
        R.add('清理 · 应用代码', None, '未还原：%s；测试页面文件保留在应用中' % why)
        return

    # 产品自带的回退接口，会重启应用。TASK-12 起：先读影响范围，带着其中的 token 确认；目标版本之后新增的文件由回退自己移除，
    # 不用在这里手动删（这里只核对：影响范围里要移除的就是本次测试新增的文件）
    plan = (c.get('/api/git/rollback-plan?hash=%s' % pre['head']).json() or {}).get('data') or {}
    added = [p for p in (git_out(dk, 'diff', '--name-only', '--diff-filter=A', pre['head'], 'HEAD') or '').split('\n')
             if p and not p.startswith(('temp/', '.claude/'))]
    will_remove = sorted((plan.get('will') or {}).get('remove') or [])
    planned = bool(plan.get('ok')) and will_remove == sorted(added)
    r_status = 0
    if planned:
        r_status = c.post('/api/git/checkout', {'hash': pre['head'], 'token': plan.get('token')}).status
    ready = wait_app_ready(CURRENT['app'], limit=120) if r_status == 200 else False
    left = [p for p in (git_out(dk, 'diff', '--name-status', pre['head'], 'HEAD') or '').split('\n')
            if p and not p.startswith(('temp/', '.claude/'))]
    clean = git_out(dk, 'status', '--porcelain') == ''
    same_src = list_src(dk) == pre['src']
    R.add('清理 · 应用代码', planned and r_status == 200 and ready and not left and clean and same_src,
          '影响范围里要移除的文件=%s（本次测试新增 %d 个）；回退接口 HTTP %s；应用已恢复=%s；与测试前仍有差异的文件 %d 个；工作区干净=%s；前端源码与测试前一致=%s%s' % (
              '一致' if planned else '不一致：%s' % str(will_remove)[:120], len(added), r_status, ready, len(left), clean, same_src,
              '' if plan.get('ok') else '；不能回退：%s' % str(plan.get('reasons'))[:160]))
CURRENT = {}   # main() 中填入 app，供 cleanup 使用


def main():
    ap = argparse.ArgumentParser(description='模型链路对照测试（--precheck 为只读预检）')
    ap.add_argument('--label', help='运行标签，如 direct / nginx')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--app', required=True, help='应用地址（开发模式）')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--docker-wrapper', default=os.path.join(HERE, '..', 'bin', 'dkr'))
    ap.add_argument('--precheck', action='store_true', help='只做预检，不调用模型、不创建会话、不改任何文件')
    ap.add_argument('--cleanup', action='store_true', help='结束后清理本次测试产生的数据与代码')
    a = ap.parse_args()
    if not a.precheck and not a.label:
        ap.error('正式运行需要 --label')
    R = Rows()
    env = st.load_env(a.env_file)
    c = st.Client(a.control, timeout=60)
    app = st.Client(a.app, timeout=60)
    CURRENT['app'] = app
    dk = st.Docker(a.docker_wrapper)
    since = int(time.time()) - 5
    route = None

    def pages():
        return c.get('/api/pages').json().get('data') or []

    def convs():
        return c.get('/api/conversations').json().get('data') or []

    def last_assistant(conv_id):
        msgs = c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or []
        return next((m for m in reversed(msgs) if m.get('role') == 'assistant'), {})

    def full_raw(msg):
        """消息的完整原始输出。消息列表只带来开头部分（raw_truncated）时，向按需获取的接口取完整内容"""
        if msg.get('raw_truncated'):
            r = c.get('/api/messages/%s/raw-output' % msg.get('id'))
            if r.status == 200:
                return (r.json().get('data') or {}).get('raw_output') or ''
        return msg.get('raw_output') or ''

    print('=== 模型链路对照测试 [%s]  %s ===' % (a.label or '预检', time.strftime('%F %T')))
    print('控制台 %s，应用 %s' % (a.control, a.app))
    r = c.post('/api/auth/login', {'username': env.get('AUTH_USERNAME', ''), 'password': env.get('AUTH_PASSWORD', '')}, use_cookies=False)
    R.add('登录', r.status == 200, 'HTTP %s' % r.status)
    if r.status != 200:
        return 1

    hub = Hub(c)
    hmr = None
    conv_ids, pre = [], {}
    try:
        cfg = (c.get('/api/settings/claude-config').json().get('data') or {})
        has_key = bool(cfg.get('hasApiKey')) or bool(env.get('ANTHROPIC_API_KEY'))
        R.add('模型已配置', has_key, 'provider=%s model=%s 网页已保存密钥=%s' % (cfg.get('provider'), cfg.get('model') or '(默认)', bool(cfg.get('hasApiKey'))))
        R.add('控制台 WebSocket', hub.connect(), '已连接并收到 connected' if hub.open else '三次尝试均未连上')

        remotes = git_out(dk, 'remote')
        pre = {
            'head': git_out(dk, 'rev-parse', 'HEAD') or '',
            'status': git_out(dk, 'status', '--porcelain'),
            'src': list_src(dk),
            'page_ids': {p.get('id') for p in pages()},
            'conv_ids': {x.get('id') for x in convs()},
        }
        R.add('内部 Git 可读', pre['status'] is not None,
              '已有提交=%s；工作区干净=%s；远程数量=%s' % (bool(pre['head']), pre['status'] == '', len(remotes.split()) if remotes is not None else '未知'))
        R.add('应用容器可读', bool(pre['src']), '前端源码文件 %d 个' % len(pre['src']))
        R.add('应用健康', wait_app_ready(app, 20), '/api/app/health')
        q = (c.get('/api/queue/status').json().get('data') or {})
        idle = not q.get('processing') and not q.get('queued') and not q.get('running')
        R.add('任务队列空闲', idle, '进行中 %d，排队 %d' % (len(q.get('processing') or []), len(q.get('queued') or [])))
        try:
            hmr = Hmr(app)
            hmr.start()
            R.add('Vite HMR 握手', True, '已连接并收到 connected')
        except Exception as e:
            R.add('Vite HMR 握手', False, '失败：%s' % type(e).__name__)
        hmr.close()
        hmr = None
        if a.precheck:
            return 0
        if not (has_key and hub.open and idle):
            print('预检项未通过（模型未配置、控制台连不上，或任务队列不为空——有人在用系统时不运行），不执行正式测试。')
            return 1

        # 路由名带随机后缀，每次运行都创建全新的页面。用固定名字的话，以前运行留下的同名页面会让模型直接复用，测不到"创建"
        route = '/compare-counter-%s-%s' % (re.sub(r'[^a-z0-9]', '-', a.label.lower()), os.urandom(2).hex())
        print('初始状态: 会话 %d 个，页面 %d 个；测试路由 %s' % (len(pre['conv_ids']), len(pre['page_ids']), route))

        def send(conv_id, text, limit):
            """发送一条消息并等待其结束；只返回判定相关的计数，不返回对话内容。"""
            before = len(c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or [])
            rr = c.post('/api/conversations/%s/messages' % conv_id, {'content': text})
            out = {'ev': 'http_%s' % rr.status, 'dur': 0.0, 'chunks': 0, 'first': None, 'first_event': None, 'proc': 0, 'types': {}}
            if rr.status != 200:
                return out
            rid = rr.json().get('requestId')
            t0 = time.time()
            out['ev'] = 'timeout'
            while time.time() - t0 < limit:
                try:
                    _, payload = hub.recv(timeout=max(5, limit - (time.time() - t0)))
                except st.WSClosed:
                    out['dropped'] = out.get('dropped', 0) + 1
                    continue
                except TimeoutError:
                    break
                try:
                    o = json.loads(payload.decode('utf-8', 'replace'))
                except ValueError:
                    continue
                if o.get('conversationId') != conv_id:
                    continue
                typ = o.get('type')
                if out['first_event'] is None:
                    out['first_event'] = round(time.time() - t0, 1)
                out['types'][typ] = out['types'].get(typ, 0) + 1
                if typ == 'claude_output':
                    out['chunks'] += 1
                    if out['first'] is None:
                        out['first'] = round(time.time() - t0, 1)
                elif typ == 'processing':
                    out['proc'] += 1
                elif typ in ('completed', 'error') and o.get('requestId') == rid:
                    out['ev'] = typ
                    break
            out['dur'] = round(time.time() - t0, 1)
            if out['ev'] == 'timeout':
                # 没等到结束事件：若助手回复已经入库，说明任务其实已完成，只是事件在连接中断期间丢失
                msgs = c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or []
                if any(m.get('role') == 'assistant' for m in msgs[before:]):
                    out['ev'] = 'completed(补查)'
            return out

        def seq(x):
            return '，'.join('%s×%d' % kv for kv in sorted(x['types'].items(), key=lambda kv: -kv[1])) or '无'

        def done(x):
            return x['ev'] in ('completed', 'completed(补查)')

        # ---------------- M1 / M2 / M3 ----------------
        conv = (c.post('/api/conversations', {'title': '对照测试-%s' % a.label}).json().get('data') or {}).get('id')
        conv_ids.append(conv)
        cnt = log_counts(dk, since)

        x = send(conv, PROMPT_M1, 240)
        reply_ok = '测试成功' in (last_assistant(conv).get('content') or '')
        R.add('M1 模型调用', done(x) and reply_ok, '结束事件=%s；回复正确=%s；首个事件 %.1fs；总耗时 %.1fs' % (x['ev'], reply_ok, x['first_event'] if x['first_event'] is not None else -1, x['dur']))
        R.add('M1 任务状态事件', 'queued' in x['types'] or 'processing' in x['types'] or x['ev'].startswith('completed'), '收到的事件: %s' % seq(x))
        R.add('M1 流式输出', done(x) and x['first'] is not None,
              '完成前经 WebSocket 收到输出分片 %d 个，首片 %.1fs' % (x['chunks'], x['first'] if x['first'] is not None else -1))
        R.metrics['M1'] = {'dur': x['dur'], 'chunks': x['chunks'], 'first': x['first'], 'first_event': x['first_event']}
        cnt = log_counts(dk, since)

        x = send(conv, PROMPT_M2, 240)
        reply_ok = '测试成功' in (last_assistant(conv).get('content') or '')
        now = log_counts(dk, since)
        resumed = now['resume_session'] - cnt['resume_session'] >= 1 and now['new_session'] == cnt['new_session'] and now['resume_fallback'] == cnt['resume_fallback']
        saved = any(v['id'] == conv and v.get('session_id') for v in convs())
        R.add('M2 多轮会话恢复', done(x) and reply_ok and resumed and saved,
              '结束事件=%s；记得上一条内容=%s；以 --resume 恢复=%s；会话 ID 已保存=%s；耗时 %.1fs' % (x['ev'], reply_ok, resumed, saved, x['dur']))
        R.metrics['M2'] = {'dur': x['dur'], 'chunks': x['chunks']}
        cnt = log_counts(dk, since)

        prompt3 = '请先用 Bash 工具执行命令 pwd，再用 Write 工具创建文件 app/temp/%s/tool-proof.txt，文件内容只有一行：OK。完成后只回复：工具测试完成。' % conv
        x = send(conv, prompt3, 360)
        raw = full_raw(last_assistant(conv))
        n_use = len(re.findall(r'"type":\s*"tool_use"', raw))
        n_res = len(re.findall(r'"type":\s*"tool_result"', raw))
        proof = dk.run('exec', CONTROL_CONTAINER, 'cat', '%s/temp/%s/tool-proof.txt' % (APP_REPO, conv))
        file_ok = proof.returncode == 0 and b'OK' in proof.stdout
        R.add('M3 工具调用', done(x) and file_ok and (not raw or (n_use >= 1 and n_res >= 1)),
              '事件=%s；文件已写入=%s；原始输出中 tool_use %d 次、tool_result %d 次；耗时 %.1fs' % (x['ev'], file_ok, n_use, n_res, x['dur']))
        R.metrics['M3'] = {'dur': x['dur'], 'tool_use': n_use, 'tool_result': n_res}
        cnt = log_counts(dk, since)

        # ---------------- M4 / M5 ----------------
        conv2 = (c.post('/api/conversations', {'title': '对照应用-%s' % a.label}).json().get('data') or {}).get('id')
        conv_ids.append(conv2)
        src_before = list_src(dk)
        x = send(conv2, PROMPT_M4.format(route=route), 900)
        ready = wait_app_ready(app, 120)
        new_pages = [p for p in pages() if p.get('id') not in pre['page_ids']]
        page = next((p for p in new_pages if p.get('route_path') == route), None)
        if page is None and len(new_pages) == 1 and new_pages[0].get('route_path'):
            route = new_pages[0]['route_path']          # 模型没有按指定路由创建时，以实际路由为准
        added = sorted(list_src(dk) - src_before)
        views = [p[2:] for p in added if p.endswith('.vue')]
        router_src = app.get('/src/router/index.js', use_cookies=False).body.decode('utf-8', 'replace')
        compiled = serve_modules(app, views)
        preview = app.get(route, use_cookies=False).status
        now = log_counts(dk, since)
        restarted = now['app_restart'] - cnt['app_restart'] >= 1
        comp_ok = bool(compiled) and all(s == 200 for s in compiled.values())
        R.add('M4 创建测试应用', done(x) and bool(page) and route in router_src and preview == 200 and restarted and comp_ok,
              '结束事件=%s；页面已登记=%s；路由已注册=%s；新增文件 %d 个（其中页面文件 %d 个，均可编译=%s）；预览 HTTP %s；应用已重启=%s；应用恢复=%s；耗时 %.1fs' % (
                  x['ev'], bool(page), route in router_src, len(added), len(views), comp_ok, preview, restarted, ready, x['dur']))
        if not page:
            # 页面没有登记时的诊断信息（不计入判定）：路由在文件里的实际写法、回复里有没有页面标记、模型改了哪些文件
            print('[INFO] M4 诊断：页面未登记。路由在文件中的写法：%s；助手回复含 [PAGE_INFO] 标记=%s；模型改动的文件：%s' % (
                ' | '.join(l.strip()[:110] for l in router_src.split('\n') if route in l)[:320] or '（没有找到）',
                '[PAGE_INFO]' in (last_assistant(conv2).get('content') or ''),
                ', '.join((git_out(dk, '-C', APP_REPO, '-c', 'safe.directory=' + APP_REPO, 'status', '--porcelain') or '').split('\n')[:8]) or '无'), flush=True)
        R.add('M4 流式输出', done(x) and x['first'] is not None,
              '输出分片 %d 个，首个有效输出 %.1fs（完成前到达），处理阶段提示 %d 条；事件: %s' % (x['chunks'], x['first'] if x['first'] is not None else -1, x['proc'], seq(x)))
        R.metrics['M4'] = {'dur': x['dur'], 'chunks': x['chunks'], 'first': x['first']}
        cnt = log_counts(dk, since)

        def src_hashes():
            return {v: hashlib.sha256(app.get('/src/' + v, use_cookies=False).body).hexdigest() for v in views}

        before5 = src_hashes()
        hmr = Hmr(app)
        hmr.start()
        x = send(conv2, PROMPT_M5.format(route=route), 600)
        upd = hmr.wait_update(lambda paths: any(u.endswith(v) for u in paths for v in views), 20) if views else None
        seen = sorted({(e[1], tuple(e[2])) for e in hmr.events if e[1] in ('update', 'full-reload')})
        hmr.close()
        hmr = None
        preview2 = app.get(route, use_cookies=False).status if wait_app_ready(app, 120) else None
        compiled2 = serve_modules(app, views)
        comp2_ok = all(s == 200 for s in compiled2.values())
        now = log_counts(dk, since)
        restarted2 = now['app_restart'] - cnt['app_restart'] >= 1
        R.add('M5 修改测试应用', done(x) and preview2 == 200 and comp2_ok,
              '结束事件=%s；修改后预览 HTTP %s、页面文件可编译=%s；应用再次重启=%s；耗时 %.1fs' % (x['ev'], preview2, comp2_ok, restarted2, x['dur']))
        changed5 = [v for v in views if src_hashes().get(v) != before5.get(v)]
        if upd:
            ok5, detail5 = True, '收到页面文件的 update（监听开始后 %.1fs）' % upd[0]
        elif not changed5 and not seen:
            # 模型认为无需改动时不会有热更新，这不是代理问题
            ok5, detail5 = None, '模型没有改动页面文件（内容与修改前一致），没有可观察的热更新'
        elif restarted2:
            ok5, detail5 = None, '应用被重启，热更新连接随之中断，无法观察推送'
        else:
            ok5, detail5 = False, '页面文件已变化但未收到热更新；观察到的事件: %s' % (seen or '无')
        R.add('M5 热更新推送', ok5, detail5)
        R.metrics['M5'] = {'dur': x['dur'], 'chunks': x['chunks'], 'hmr': bool(upd), 'restart': restarted2}

        remotes = (git_out(dk, 'remote') or '').strip()
        auto_push = (c.get('/api/git/remote-config').json().get('data') or {}).get('autoPush')
        R.add('内部 Git 未推送', now['git_commit'] >= 1 and not remotes,
              '本次测试自动提交 %d 次；远程数量=%d；自动推送开关=%s' % (now['git_commit'], len(remotes.split()), auto_push))
        R.add('全程无失败', now['claude_fail'] == 0 and now['exit_err'] == 0, 'Claude Code 失败 %d 次，非零退出 %d 次' % (now['claude_fail'], now['exit_err']))
    finally:
        hub.close()
        if hmr is not None:
            hmr.close()
        try:
            if a.cleanup and conv_ids:
                cleanup(c, dk, pre, conv_ids, R)
            elif conv_ids:
                print('测试数据保留（未清理）: 会话 %s；测试应用路由 %s；应用预览地址 %s%s' % (', '.join(str(i)[:8] for i in conv_ids), route, c.get('/api/config').json().get('appExternalUrl'), route or ''))
                print('内部 Git: 测试前 %s → 测试后 %s' % ((pre.get('head') or '?')[:8], (git_out(dk, 'rev-parse', 'HEAD') or '?')[:8]))
        except Exception as e:
            R.add('清理', False, '清理过程出错（%s），已做的删除不会撤销，请人工检查' % type(e).__name__)
        c.post('/api/auth/logout')

    failed = sum(1 for _, ok, _ in R.rows if ok is False)
    print('=== 汇总 [%s]: 通过 %d，失败 %d，跳过 %d ===' % (
        a.label, sum(1 for _, ok, _ in R.rows if ok is True), failed, sum(1 for _, ok, _ in R.rows if ok is None)))
    print('METRICS ' + json.dumps(R.metrics, ensure_ascii=False))
    return failed


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
