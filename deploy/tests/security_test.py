#!/usr/bin/env python3
"""安全回归测试（TASK-04B）

对指定的控制台地址验证安全修复是否生效、正常功能是否受影响。

两种运行方式：
  1. 隔离实例（覆盖全部用例）：先 `bash deploy/tests/security-lab.sh start <镜像>`，
     再带 --lab-container self-system-security-lab 运行。
     涉及创建、覆盖、删除文件的用例只允许在隔离实例上执行 —— 脚本会核对容器标签，
     并确认它没有挂载 docker.sock。
  2. 正式实例（只跑不改动的用例）：登录、读取、被拒绝的非法请求、聊天附件的收发
     （用一个临时对话，结束后删除）。加 --app-files 会验证文件管理接口：在应用根目录下
     建一个随机名的测试目录并清理；再加 --control-container <控制容器名> 可以核对
     "命令注入的探针文件不存在"（会在控制容器的 /tmp 下建几个随机名的空目录或文件，结束后删除）。

  经 Nginx 运行时加 --via-proxy：URL 路径段里的 ../ 编码会被 Nginx 规范化，到不了后端，
  这些用例只在直连时有意义；调试接口在 Nginx 层被拦截，期望状态为 403。

输出每项的 PASS / FAIL / SKIP 与证据，--json 指定的文件保存同样内容。退出码 = 失败数。
脚本不会输出任何密钥或会话令牌。
"""
import argparse
import hashlib
import importlib.util
import json
import os
import random
import re
import sys
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))

PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154'
    '789c6360000000020001e221bc330000000049454e44ae426082')

# 从"目录下一层"退到根目录的各种写法（Express 解码后等价于 "../../../"）；多余的 ../ 仍停在根目录。
# 每种写法在解码前只是 URL 里的一个路径段，所以带单个参数和带多个参数的路由都能命中。
TO_ROOT3 = ['..%2f' * 3, '%2e%2e%2f' * 3, '..%2F..%2F..%2F', '..%2f' * 5, '..%5c..%5c..%5c', '%252e%252e%252f' * 3]
# 查询参数里的越界写法（Nginx 不会规范化查询串）
TRAV_NAME = ['..%2f..%2f', '%2e%2e%2f%2e%2e%2f', '..%2F..%2F..%2F', '%252e%252e%252f', '..%5c']
SECRET_NAME = re.compile(r'(key|token|secret|password|passwd|credential)s?$', re.I)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, WSClosed, Docker, load_env = st.Client, st.WebSocket, st.WSClosed, st.Docker, st.load_env


def rand(n=10):
    return ''.join(random.choice('0123456789abcdef') for _ in range(n))


def multipart(files, fields=()):
    """构造 multipart 请求体。files: [(字段名, 文件名, 字节, 类型)]；fields: [(字段名, 值)]。
    返回 (请求体, 请求头)，两者必须成对使用（boundary 是随机生成的）。"""
    b = '----sssec' + rand(12)
    body = b''
    for name, value in fields:
        body += ('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (b, name, value)).encode()
    for field, fname, data, ctype in files:
        head = ('--%s\r\nContent-Disposition: form-data; name="%s"; filename="%s"\r\nContent-Type: %s\r\n\r\n'
                % (b, field, fname, ctype))
        body += head.encode('utf-8') + data + b'\r\n'
    body += ('--%s--\r\n' % b).encode()
    return body, {'Content-Type': 'multipart/form-data; boundary=%s' % b}


def short(body, n=100):
    text = body.decode('utf-8', 'replace').replace('\n', ' ')
    return text if len(text) <= n else text[:n] + '…'


def is_masked(value):
    return value == '' or (value.startswith('****') and len(value) <= 8)


def find_unmasked(obj, path=''):
    """返回所有"名字像密钥、却是未脱敏字符串"的字段路径（规则与服务端 redact.js 一致）。"""
    bad = []
    if isinstance(obj, dict):
        for key, item in obj.items():
            p = '%s.%s' % (path, key) if path else key
            if SECRET_NAME.search(key):
                if isinstance(item, str) and not is_masked(item):
                    bad.append(p)
            else:
                bad += find_unmasked(item, p)
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            bad += find_unmasked(item, '%s[%d]' % (path, i))
    return bad


def statuses(pairs):
    """[(标签, 状态码)] -> (是否全为 4xx 明确拒绝, 可读证据)。500 不算：被拒绝应当返回明确的 4xx。"""
    return all(s in (400, 403, 404) for _, s in pairs), '；'.join('%s -> %s' % x for x in pairs)


class Suite:
    def __init__(self, a):
        self.a = a
        self.env = load_env(a.env_file)
        self.rows = []
        self.dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
        self.anon = Client(a.control, timeout=a.timeout)
        self.user = Client(a.control, timeout=a.timeout)
        self.cookie, self.token = '', ''
        self.lab = a.lab_container
        self.ctrl = self.lab or a.control_container      # 可供 docker exec 核对的容器
        self.lab_ok, self.lab_why = False, '未指定 --lab-container，只跑不改动数据的用例'
        # 用例过程中创建、结束时需要清理的状态
        self.conv_id = None
        self.conv_created_here = False
        self.test_dir = None
        self.tmp_in_container = []                        # 在容器 /tmp 下建过的测试文件或目录
        self.app_ctr = ''                                  # 文件管理用例使用的应用(开发)容器
        self.app_tmp = []                                  # 探针若生效会在应用容器 /tmp 下留下的文件

    # ------------------------------------------------------------------ 输出
    def add(self, name, ok, detail):
        tag = {True: 'PASS', False: 'FAIL', None: 'SKIP'}[ok]
        self.rows.append({'name': name, 'result': tag, 'detail': detail})
        print('%-5s %-34s %s' % (tag, name, detail), flush=True)

    def check(self, name, fn, skip=None):
        if skip:
            self.add(name, None, 'SKIP：' + skip)
            return False
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:200])
        self.add(name, bool(ok), detail)
        return bool(ok)

    # ------------------------------------------------------------------ 工具
    def in_container(self, *args, input_bytes=None):
        return self.dk.run('exec', '-i', self.ctrl, *args, input_bytes=input_bytes, timeout=90)

    def csh(self, cmd, input_bytes=None):
        r = self.in_container('sh', '-c', cmd, input_bytes=input_bytes)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip(), r.stderr.decode('utf-8', 'replace').strip()

    def exists_in(self, path):
        rc, out, _ = self.csh('[ -e %s ] && echo yes || echo no' % st.sh_quote(path))
        return rc == 0 and out.endswith('yes')

    def app_reachable(self):
        """能否从宿主机进入应用(开发)容器核对（docker 不可用或没有这个容器时为 False）。"""
        try:
            return self.dk.run('exec', self.a.app_container, 'true', timeout=60).returncode == 0
        except Exception:  # noqa: BLE001
            return False

    def exists_in_app(self, path):
        """应用(开发)容器里是否存在这个路径。"""
        try:
            return self.dk.run('exec', self.a.app_container, 'test', '-e', path, timeout=60).returncode == 0
        except Exception:  # noqa: BLE001
            return False

    def make_victim(self, path, filename='keep.txt', text='keep'):
        """在容器的 /tmp 下建一个带测试文件的目录，作为越界操作的目标；结束时清理。"""
        self.tmp_in_container.append(path)
        self.csh('mkdir -p %s && cat > %s' % (st.sh_quote(path), st.sh_quote(path + '/' + filename)),
                 input_bytes=text.encode())

    def login(self):
        r = self.user.post('/api/auth/login', json_body={
            'username': self.env['AUTH_USERNAME'], 'password': self.env['AUTH_PASSWORD']})
        if r.status != 200:
            raise RuntimeError('登录失败 status=%s body=%s' % (r.status, short(r.body)))
        self.token = r.json().get('token', '')
        self.cookie = 'self_session=' + self.user.cookies.get('self_session', '')
        return r

    def ok200(self, resp, what):
        return resp.status == 200, '%s -> %s' % (what, resp.status)

    def verify_lab(self):
        if not self.lab:
            return
        r = self.dk.run('inspect', '--format', '{{index .Config.Labels "self-system.security-lab"}}|{{json .HostConfig.Binds}}', self.lab)
        if r.returncode != 0:
            self.lab_why = '找不到容器 %s' % self.lab
            return
        label, _, binds = r.stdout.decode().strip().partition('|')
        if label != '1':
            self.lab_why = '容器 %s 没有 security-lab 标签，拒绝执行会改动文件的用例' % self.lab
        elif 'docker.sock' in binds:
            self.lab_why = '容器 %s 挂载了 docker.sock，不是隔离实例' % self.lab
        else:
            self.lab_ok, self.lab_why = True, '已确认 %s 是隔离实例，执行全部用例' % self.lab

    # ================================================================== 登录
    def run_auth(self):
        a, anon, user = self.a, self.anon, self.user

        def anon_blocked():
            r = anon.get('/api/pages')
            return r.status == 401, '未登录 GET /api/pages -> %s（应为 401）' % r.status

        def wrong_password():
            r = Client(a.control).post('/api/auth/login', json_body={
                'username': self.env['AUTH_USERNAME'], 'password': 'wrong-' + rand(6)})
            return r.status == 401 and 'self_session' not in r.headers.get('set-cookie', ''), '错误密码登录 -> %s，没有下发 Cookie' % r.status

        def login_ok():
            setc = self.login().headers.get('set-cookie', '')
            return 'self_session=' in setc and 'httponly' in setc.lower(), 'status=200，Cookie 含 HttpOnly=%s' % ('httponly' in setc.lower())

        self.check('auth/anon-blocked', anon_blocked)
        self.check('auth/wrong-password', wrong_password)
        self.check('auth/login', login_ok)

        def session_works():
            return self.ok200(user.get('/api/conversations'), '带 Cookie GET /api/conversations')

        def bearer_works():
            r = user.get('/api/conversations', use_cookies=False, extra_headers={'Authorization': 'Bearer ' + self.token})
            return r.status == 200, 'Bearer 令牌访问 -> %s' % r.status

        self.check('auth/session-works', session_works)
        self.check('auth/bearer-works', bearer_works)

        def public_endpoints():
            h, c, s = anon.get('/api/health'), anon.get('/api/auth/check'), anon.get('/api/shell/config')
            keys = sorted((s.json().get('config') or {}).keys()) if s.status == 200 else []
            ok = h.status == 200 and c.status == 200 and s.status == 200 and keys == ['appUrl', 'controlUrl', 'debugHost']
            return ok, 'health=%s auth/check=%s shell/config=%s（只含字段：%s）' % (h.status, c.status, s.status, keys)

        self.check('auth/public-endpoints', public_endpoints)

        ws_url = a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/'

        def root_ws():
            ws = WebSocket(ws_url, cookie=self.cookie, origin=a.control)
            try:
                status = ws.connect()
                ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
                return status == 101, '已登录的根路径 WebSocket -> %s，收到 connected' % status
            finally:
                ws.close()

        def root_ws_needs_login():
            ws = WebSocket(ws_url, origin=a.control)
            try:
                ws.connect()
                try:
                    ws.recv_message(timeout=8)
                    return False, '未登录的根路径 WebSocket 没有被关闭'
                except WSClosed as e:
                    return e.code == 4001, '未登录的根路径 WebSocket 被关闭 code=%s（应为 4001）' % e.code
            finally:
                ws.close()

        self.check('auth/root-ws-open', root_ws)
        self.check('auth/root-ws-needs-login', root_ws_needs_login)

        # ---- S9 收尾（TASK-06）：同一个站点下的其他来源（例如应用页面的端口）带着登录 Cookie 发来的写请求和 WebSocket 握手 ----
        cu = urllib.parse.urlsplit(a.control)
        # 同一个主机、相邻的端口：与控制台同站点但不同来源
        foreign = '%s://%s:%d' % (cu.scheme, cu.hostname, (cu.port or (443 if cu.scheme == 'https' else 80)) + 1)

        def conv_total():
            r = user.get('/api/conversations/list?limit=1')
            return r.json().get('total') if r.status == 200 else None

        def csrf_post_blocked(site_header):
            total = conv_total()
            headers = {'Origin': foreign}
            if site_header:
                headers['Sec-Fetch-Site'] = site_header
            r = user.post('/api/conversations', json_body={'title': 'csrf-' + rand(6)}, extra_headers=headers)
            return r.status == 403 and conv_total() == total, \
                'POST /api/conversations（Origin=%s%s）-> %s，会话总数 %s -> %s（应为 403 且不变）' % (
                    foreign, '，Sec-Fetch-Site=%s' % site_header if site_header else '', r.status, total, conv_total())

        self.check('auth/csrf-post-samesite', lambda: csrf_post_blocked('same-site'))
        self.check('auth/csrf-post-origin-only', lambda: csrf_post_blocked(''))

        def csrf_post_same_origin():
            r = user.post('/api/conversations', json_body={'title': 'csrf-ok-' + rand(6)},
                          extra_headers={'Origin': a.control, 'Sec-Fetch-Site': 'same-origin'})
            created = (r.json().get('data') or {}).get('id') if r.status == 200 else None
            if created:
                user.request('DELETE', '/api/conversations/' + created)
            return r.status == 200 and bool(created), '控制台页面自己发的 POST（same-origin）-> %s%s' % (
                r.status, '，测试会话已删除' if created else '')

        self.check('auth/csrf-post-same-origin', csrf_post_same_origin)

        def csrf_post_bearer():
            # 只靠 Bearer 令牌的接口调用没有 Cookie 可被页面冒用：带别的来源也照常处理
            r = user.post('/api/conversations', json_body={'title': 'csrf-bearer-' + rand(6)}, use_cookies=False,
                          extra_headers={'Authorization': 'Bearer ' + self.token, 'Origin': foreign, 'Sec-Fetch-Site': 'cross-site'})
            created = (r.json().get('data') or {}).get('id') if r.status == 200 else None
            if created:
                user.request('DELETE', '/api/conversations/' + created, use_cookies=False,
                             extra_headers={'Authorization': 'Bearer ' + self.token})
            return r.status == 200 and bool(created), 'Bearer 令牌的 POST 带别的来源 -> %s%s' % (
                r.status, '，测试会话已删除' if created else '')

        self.check('auth/csrf-post-bearer-unaffected', csrf_post_bearer)

        def handshake_rejected(path):
            # 来源不对的连接在握手阶段就被拒绝（不会升级成 WebSocket）；"握手成功后再被关闭"不算
            ws = WebSocket(ws_url + path.lstrip('/'), cookie=self.cookie, origin=foreign, timeout=6)
            try:
                try:
                    status = ws.connect()
                except ConnectionError:
                    return True, '握手阶段连接被关闭'
                return status != 101, '握手 -> %s（应为拒绝，不是 101）' % status
            finally:
                ws.close()

        self.check('auth/csrf-ws-origin', lambda: handshake_rejected('/'))
        self.check('auth/csrf-relay-ws-origin', lambda: handshake_rejected('/shell-debug-ws'))

        def logout():
            r = user.post('/api/auth/logout')
            r2 = user.get('/api/pages')
            return r.status == 200 and r2.status == 401, '登出后 GET /api/pages -> %s（应为 401）' % r2.status

        self.check('auth/logout', logout)
        self.login()

    # ================================================================== S6 密钥脱敏
    def run_s6(self):
        user = self.user
        env_file = '/home/claude/.claude/settings.json'
        key_a, key_b = 'sk-lab-' + rand(10) + 'AAAA', 'sk-lab-' + rand(10) + 'BBBB'
        other_keys = {ep: 'sk-lab-' + ep[:3] + '-' + rand(10) for ep in ('llm-config', 'stylegen-config', 'cocreate-config')}
        js_key_matches = ('let k="";process.stdin.on("data",d=>k+=d).on("end",()=>{'
                          'const s=JSON.parse(require("fs").readFileSync("%s","utf8"));'
                          'console.log(s.env&&s.env.ANTHROPIC_API_KEY===k.trim()?"same":"diff")})' % env_file)

        def cli_file_key_is(key):
            """CLI 实际使用的配置文件里是不是这把密钥（密钥经标准输入传入，不出现在命令行和输出里）。"""
            _, out, err = self.csh('node -e %s' % st.sh_quote(js_key_matches), input_bytes=key.encode())
            return out if out in ('same', 'diff') else 'error:' + err[:80]

        def save_dummy_keys():
            r = user.post('/api/settings/claude-config', json_body={
                'provider': 'anthropic', 'apiKey': key_a, 'model': 'lab-model', 'baseUrl': 'https://lab.invalid'})
            rs = [user.post('/api/settings/' + ep, json_body={'apiKey': k, 'model': 'm-' + ep, 'baseUrl': 'https://lab.invalid/v1'}).status
                  for ep, k in other_keys.items()]
            return r.status == 200 and rs == [200] * 3, '经专用接口保存 4 把假密钥 -> %s' % ([r.status] + rs)

        if self.lab_ok:
            self.check('s6/lab-save-dummy-keys', save_dummy_keys)

        def settings_no_secrets():
            r = user.get('/api/settings')
            if r.status != 200:
                return False, 'GET /api/settings -> %s' % r.status
            bad = find_unmasked(r.json().get('data'))
            if self.lab_ok:   # 隔离实例上：响应全文里也不能出现刚才保存的任何一把假密钥
                bad += [k for k in [key_a] + list(other_keys.values()) if k.encode() in r.body]
            return not bad, 'status=%s；未脱敏的密钥：%s' % (r.status, bad or '无')

        def claude_config():
            r = user.get('/api/settings/claude-config')
            data = (r.json().get('data') if r.status == 200 else None) or {}
            key = str(data.get('apiKey', ''))
            return r.status == 200 and not find_unmasked(data), 'status=%s；provider=%s hasApiKey=%s；apiKey 是否已脱敏=%s' % (
                r.status, data.get('provider'), data.get('hasApiKey'), is_masked(key))

        def other_configs():
            out, bad_all = [], []
            for ep in ('llm-config', 'stylegen-config', 'cocreate-config', 'flow-config'):
                r = user.get('/api/settings/' + ep)
                data = (r.json().get('data') if r.status == 200 else None) or {}
                bad_all += ['%s:%s' % (ep, b) for b in find_unmasked(data)]
                out.append('%s=%s' % (ep.split('-')[0], r.status))
            return all(x.endswith('=200') for x in out) and not bad_all, '；'.join(out) + '；未脱敏字段：' + (','.join(bad_all) or '无')

        def exports_no_db_key():
            r = user.get('/api/exports')
            rows = (r.json().get('data') if r.status == 200 else None) or []
            leaked = [x.get('id') for x in rows if 'supabase_key' in x]
            return r.status == 200 and not leaked, 'status=%s，记录数=%d，返回明文数据库密钥的记录：%s' % (r.status, len(rows), leaked or '无')

        self.check('s6/settings-no-secrets', settings_no_secrets)
        self.check('s6/claude-config-masked', claude_config)
        self.check('s6/other-configs-masked', other_configs)
        self.check('s6/exports-no-db-key', exports_no_db_key)
        if not self.lab_ok:
            return

        # ---- 以下只在没有真实数据的隔离实例上执行：密钥的保存、保持、替换、删除
        def key_still_used_by_cli():
            same = cli_file_key_is(key_a)
            cc = user.get('/api/settings/claude-config').json().get('data') or {}
            return same == 'same' and cc.get('apiKey') == '****' + key_a[-4:] and cc.get('hasApiKey') is True, (
                '脱敏不影响使用：专用接口显示 apiKey=%s；CLI 配置文件里是真实密钥=%s' % (cc.get('apiKey'), same == 'same'))

        self.check('s6/lab-key-still-used-by-cli', key_still_used_by_cli)

        def key_kept_on_masked_submit():
            r = user.post('/api/settings/claude-config', json_body={
                'provider': 'anthropic', 'apiKey': '****' + key_a[-4:], 'model': 'lab-model-2', 'baseUrl': 'https://lab.invalid'})
            cc = user.get('/api/settings/claude-config').json().get('data') or {}
            return r.status == 200 and cc.get('model') == 'lab-model-2' and cli_file_key_is(key_a) == 'same', (
                '提交掩码值：status=%s，密钥保持不变=%s，model=%s' % (r.status, cli_file_key_is(key_a), cc.get('model')))

        self.check('s6/lab-key-kept-on-masked-submit', key_kept_on_masked_submit)

        def key_replaced():
            r = user.post('/api/settings/claude-config', json_body={
                'provider': 'anthropic', 'apiKey': key_b, 'model': 'lab-model-3', 'baseUrl': 'https://lab.invalid'})
            cc = user.get('/api/settings/claude-config').json().get('data') or {}
            text = user.get('/api/settings').body
            return (r.status == 200 and cc.get('apiKey') == '****' + key_b[-4:] and cli_file_key_is(key_b) == 'same'
                    and key_b.encode() not in text), (
                '换成新密钥：status=%s，专用接口 apiKey=%s，CLI 配置文件里是新密钥=%s，通用接口全文含明文=%s' % (
                    r.status, cc.get('apiKey'), cli_file_key_is(key_b) == 'same', key_b.encode() in text))

        self.check('s6/lab-key-replaced', key_replaced)

        def key_cleared():
            r = user.request('DELETE', '/api/settings/claude-config')
            for ep in other_keys:
                user.request('DELETE', '/api/settings/' + ep)
            # 注意：删除接口只清数据库里的记录，CLI 的配置文件是上游既有行为，这里只记录、不作为判定条件
            return (r.status == 200 and user.get('/api/settings/claude-config').json().get('data') is None), (
                '删除配置 -> %s，再读取=%s；（既有行为）CLI 配置文件里的密钥是否同步清除=%s' % (
                    r.status, user.get('/api/settings/claude-config').json().get('data'), cli_file_key_is(key_b) == 'diff'))

        self.check('s6/lab-key-cleared', key_cleared)

        def exports_list_strips_db_key():
            cid, db_key, cname = '%s-%s-%s-%s-%s' % (rand(8), rand(4), rand(4), rand(4), rand(12)), 'lab-db-key-' + rand(10), 'sslab-' + rand(6)
            js = ("const D=require('better-sqlite3');const db=new D('/app/data/local.db');"
                  "db.prepare('INSERT OR REPLACE INTO exported_containers (id,page_title,route_path,container_name,image_name,port,"
                  "subdomain,status,auth_username,auth_password,db_type,supabase_url,supabase_key,multi_user_auth) "
                  "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(process.argv[1],'lab page','/lab',process.argv[3],"
                  "process.argv[3]+':latest',4321,process.argv[3].slice(-6),'running','u','p','supabase',"
                  "'https://db.invalid',process.argv[2],0);console.log('ok')")
            rc, out, err = self.csh('cd /app/control/server && node -e %s -- %s %s %s' % (
                st.sh_quote(js), st.sh_quote(cid), st.sh_quote(db_key), st.sh_quote(cname)))
            if rc != 0:
                return False, '写入测试记录失败：%s' % (err or out)[:140]
            r = user.get('/api/exports')
            row = next((x for x in (r.json().get('data') or []) if x.get('id') == cid), None) if r.status == 200 else None
            return (row is not None and 'supabase_key' not in row and row.get('hasSupabaseKey') is True
                    and db_key.encode() not in r.body), (
                'status=%s；记录里含 supabase_key 字段=%s；hasSupabaseKey=%s；响应全文含明文=%s' % (
                    r.status, 'supabase_key' in (row or {}), (row or {}).get('hasSupabaseKey'), db_key.encode() in r.body))

        self.check('s6/lab-exports-list-no-db-key', exports_list_strips_db_key)

    # ================================================================== S2 画布文件
    def run_s2(self):
        a, user = self.a, self.user
        self.check('s2/list-projects', lambda: self.ok200(user.get('/api/projects'), 'GET /api/projects'))

        def read_traversal_project():
            hostname = self.csh('hostname')[1] if self.ctrl else ''
            pairs, leaked = [], []
            for p in TO_ROOT3:
                r = user.get('/api/canvas/files/' + p + 'etc/hostname')
                pairs.append((p[:14], r.status))
                if hostname and hostname.encode() in r.body:
                    leaked.append('读到了容器主机名')
            ok, detail = statuses(pairs)
            return ok and not leaked, detail + '；' + ('；'.join(leaked) or '没有读到系统文件')

        self.check('s2/read-traversal-project-id', read_traversal_project, a.skip_proxy)
        pid = rand(8) + '-0000-4000-8000-' + rand(12)

        def read_traversal_filename():
            pairs = []
            for label, tail in [('文件名含 ../', '/..%2f..%2f..%2fetc%2fhostname'), ('文件名是 ..', '/..'), ('文件名是 .', '/.'),
                                ('文件名含编码的 ../', '/%2e%2e%2f%2e%2e%2fetc%2fhostname')]:
                pairs.append((label, user.get('/api/canvas/files/' + pid + tail).status))
            return statuses(pairs)

        self.check('s2/read-traversal-filename', read_traversal_filename, a.skip_proxy)

        def read_unknown():
            r = user.get('/api/canvas/files/' + pid + '/x.txt')
            return r.status == 404, '不存在的项目 -> %s（应为 404）' % r.status

        self.check('s2/read-unknown-project', read_unknown)
        if not self.lab_ok:
            return

        def setup():
            r = user.post('/api/projects', json_body={'name': 'security-lab-s2'})
            project_id = r.json()['data']['id']
            content = ('canvas-probe-中文-' + rand(6)).encode()
            body, hdr = multipart([('files', 'probe.txt', content, 'text/plain')])
            r = user.request('POST', '/api/projects/' + project_id + '/upload', body=body, extra_headers=hdr)
            data = (r.json().get('data') or [{}])[0]
            self.canvas_url, self.canvas_content = data.get('url', ''), content
            return (r.status == 200 and data.get('url', '').startswith('/api/canvas/files/' + project_id + '/')
                    and data.get('path', '').startswith('data/canvas/' + project_id + '/')), \
                '创建项目并上传 -> %s；保存路径在该项目目录下=%s' % (r.status, data.get('path', '').startswith('data/canvas/' + project_id + '/'))

        if self.check('s2/lab-create-and-upload', setup):
            def read_own():
                r = user.get(self.canvas_url)
                return r.status == 200 and r.body == self.canvas_content, 'GET 自有文件 -> %s，内容一致=%s' % (r.status, r.body == self.canvas_content)

            self.check('s2/read-own-file', read_own)

        def upload_traversal():
            name, pairs = 'sslab-s2-' + rand(6), []
            body, hdr = multipart([('files', 'w.txt', b'written-by-traversal', 'text/plain')])
            for p in TO_ROOT3[:3]:
                r = user.request('POST', '/api/projects/' + p + 'tmp%2f' + name + '/upload', body=body, extra_headers=hdr)
                pairs.append((p[:11], r.status))
            ok, detail = statuses(pairs)
            return ok and not self.exists_in('/tmp/' + name), detail + '；越界目录不存在=%s' % (not self.exists_in('/tmp/' + name))

        self.check('s2/lab-upload-traversal', upload_traversal)

    # ================================================================== S3 聊天文件
    def run_s3(self):
        a, user = self.a, self.user
        marker = 'sslab-dummy-package-' + rand(6)
        if self.lab_ok:   # 放一个只存在于越界可达位置的测试文件，用来判断内容有没有被读出来
            self.csh('mkdir -p /app/app/frontend && echo ' + st.sh_quote('{"name":"%s"}' % marker) + ' > /app/app/frontend/package.json')

        def download_traversal():
            hostname = self.csh('hostname')[1] if self.ctrl else ''
            pairs, leaked = [], []
            for label, p in [('id=..', '%2E%2E'), ('id=../.', '..%2f.'), ('id=./..', '.%2f..'), ('id=..（大写编码）', '..%2F'),
                             ('id=../../../etc', TO_ROOT3[0] + 'etc')]:
                name = 'hostname' if p.endswith('etc') else 'frontend/package.json'
                r = user.get('/api/conversations/' + p + '/files/download?name=' + name)
                pairs.append((label, r.status))
                if (hostname and r.body.strip() == hostname.encode()) or marker.encode() in r.body or b'"name"' in r.body and name.startswith('frontend'):
                    leaked.append(label)
            ok, detail = statuses(pairs)
            return ok and not leaked, detail + '；读到越界内容的请求：' + ('、'.join(leaked) or '无')

        self.check('s3/download-traversal-conversation', download_traversal, a.skip_proxy)

        def preview_traversal():
            r = user.get('/api/conversations/%2E%2E/files/preview?name=frontend/package.json')
            return r.status in (400, 404) and marker.encode() not in r.body, 'id=.. 的预览 -> %s' % r.status

        self.check('s3/preview-traversal-conversation', preview_traversal, a.skip_proxy)

        def create_conversation():
            r = user.post('/api/conversations', json_body={'title': '安全回归测试-' + rand(6)})
            self.conv_id, self.conv_created_here = r.json()['data']['id'], True
            return r.status == 200, '创建临时对话 -> %s' % r.status

        if not self.check('s3/create-conversation', create_conversation):
            return

        def todo_own():
            r = user.get('/api/conversations/' + self.conv_id + '/todo')
            return r.status == 200 and 'content' in r.json(), 'GET 自有 TODO -> %s' % r.status

        self.check('s3/todo-own', todo_own)

        def upload_traversal():
            name, pairs = 'sslab-s3-' + rand(6), []
            body, hdr = multipart([('files', 'w.txt', b'written-by-traversal', 'text/plain')])
            for p in TO_ROOT3[:3]:
                r = user.request('POST', '/api/conversations/' + p + 'tmp%2f' + name + '/upload', body=body, extra_headers=hdr)
                pairs.append((p[:11], r.status))
            ok, detail = statuses(pairs)
            gone = (not self.ctrl) or not self.exists_in('/tmp/' + name)
            return ok and gone, detail + '；越界目录不存在=%s' % gone

        self.check('s3/upload-traversal-conversation', upload_traversal, a.skip_proxy)

        content = b'chat-probe-' + rand(8).encode() + b'-' + bytes(range(256))

        def upload_own():
            body, hdr = multipart([('files', 'probe.bin', content, 'application/octet-stream'),
                                   ('files', '说明 文件.txt', '中文内容'.encode(), 'text/plain')])
            r = user.request('POST', '/api/conversations/' + self.conv_id + '/upload', body=body, extra_headers=hdr)
            data = r.json().get('data') or []
            self.att_name = urllib.parse.quote(data[0].get('path', '').split('/', 3)[-1]) if data else ''
            inside = all(x.get('path', '').startswith('app/temp/' + self.conv_id + '/') for x in data)
            return (r.status == 200 and len(data) == 2 and [x.get('name') for x in data] == ['probe.bin', '说明 文件.txt'] and inside), (
                '上传 2 个附件 -> %s；原始文件名=%s；都保存在该对话目录下=%s' % (r.status, [x.get('name') for x in data], inside))

        if self.check('s3/upload-own', upload_own):
            def download_own():
                r = user.get('/api/conversations/' + self.conv_id + '/files/download?name=' + self.att_name)
                same = r.status == 200 and r.body == content
                return same and 'attachment' in r.headers.get('content-disposition', ''), '下载 -> %s，内容一致=%s，作为附件下发=%s' % (
                    r.status, same, 'attachment' in r.headers.get('content-disposition', ''))

            def preview_own():
                r = user.get('/api/conversations/' + self.conv_id + '/files/preview?name=' + self.att_name)
                return r.status == 200 and r.body == content, '预览 -> %s，内容一致=%s' % (r.status, r.body == content)

            self.check('s3/download-own', download_own)
            self.check('s3/preview-own', preview_own)

            def download_traversal_name():
                pairs, leaked = [], False
                for p in TRAV_NAME:
                    r = user.get('/api/conversations/' + self.conv_id + '/files/download?name=' + p + 'frontend%2fpackage.json')
                    pairs.append((p[:12], r.status))
                    leaked = leaked or marker.encode() in r.body
                ok, detail = statuses(pairs)
                return ok and not leaked, detail

            self.check('s3/download-traversal-filename', download_traversal_name)

        def todo_traversal():
            name = 'sslab-todo-' + rand(6)
            if self.ctrl:
                self.make_victim('/tmp/' + name, '.TODO.md', 'TODO-LEAK')
            r = user.get('/api/conversations/' + '..%2f..%2f..%2f' + 'tmp%2f' + name + '/todo')
            return r.status == 400 and b'TODO-LEAK' not in r.body, 'id=../../../tmp/<随机> 的 TODO -> %s' % r.status

        self.check('s3/todo-traversal', todo_traversal, a.skip_proxy)

        def delete_traversal():
            name = 'sslab-s3d-' + rand(6)
            if self.ctrl:
                self.make_victim('/tmp/' + name)
            r = user.request('DELETE', '/api/conversations/' + '..%2f..%2f..%2f' + 'tmp%2f' + name)
            intact = (not self.ctrl) or self.exists_in('/tmp/' + name + '/keep.txt')
            return r.status == 400 and intact, 'DELETE id=../../../tmp/<随机> -> %s；目标目录完好=%s' % (r.status, intact)

        self.check('s3/delete-conversation-traversal', delete_traversal, a.skip_proxy)

    # ================================================================== S4 Skills 与 UI 风格
    def _run_named_dir(self, tag, api, label, files):
        """skills 与 ui-styles 是同一种存储（一个名称对应一个目录），用同一组用例分别验证。
        files: 目录里应有的测试文件 [(文件名, 初始内容)]"""
        a, user, q = self.a, self.user, st.sh_quote

        self.check(tag + '/list', lambda: self.ok200(user.get('/api/' + api), 'GET /api/' + api))

        def put_delete_traversal():
            pairs = []
            for p in TO_ROOT3[:3]:
                target = '/api/%s/%s' % (api, p + 'tmp%2fsslab-none-' + rand(6))
                pairs.append(('PUT', user.request('PUT', target, json_body={'description': 'x'}).status))
                pairs.append(('DELETE', user.request('DELETE', target).status))
            return statuses(pairs)

        self.check(tag + '/put-delete-traversal', put_delete_traversal, a.skip_proxy)
        if not self.lab_ok:
            return

        read_v, write_v, del_v = 'sslab-%s-r-' % tag + rand(4), 'sslab-%s-w-' % tag + rand(4), 'sslab-%s-d-' % tag + rand(4)
        for v in (read_v, write_v):
            for fname, text in files:
                self.csh('mkdir -p /tmp/%s && cat > /tmp/%s/%s' % (v, v, fname), input_bytes=text.encode())
                self.tmp_in_container.append('/tmp/' + v)
        self.make_victim('/tmp/' + del_v)
        leak_probe = files[0][1].encode()

        def read_traversal():
            pairs, leaked = [], False
            for p in TO_ROOT3[:3]:
                r = user.get('/api/%s/%stmp%%2f%s' % (api, p, read_v))
                pairs.append((p[:11], r.status))
                leaked = leaked or leak_probe in r.body
            ok, detail = statuses(pairs)
            return ok and not leaked, detail + '；测试文件内容被返回=%s' % leaked

        self.check(tag + '/read-traversal', read_traversal, a.skip_proxy)

        def write_traversal():
            pairs, changed = [], False
            for p in TO_ROOT3[:3]:
                r = user.request('PUT', '/api/%s/%stmp%%2f%s' % (api, p, write_v), json_body={'description': 'x', 'html': 'OVERWRITTEN', 'content': 'OVERWRITTEN'})
                pairs.append((p[:11], r.status))
                rc, out, _ = self.csh('cat /tmp/%s/%s' % (write_v, files[0][0]))
                changed = changed or out != files[0][1]
            ok, detail = statuses(pairs)
            return ok and not changed, detail + '；测试文件内容未变=%s' % (not changed)

        self.check(tag + '/write-traversal', write_traversal, a.skip_proxy)

        def delete_traversal():
            pairs = []
            for p in TO_ROOT3[:3]:
                pairs.append((p[:11], user.request('DELETE', '/api/%s/%stmp%%2f%s' % (api, p, del_v)).status))
            ok, detail = statuses(pairs)
            return ok and self.exists_in('/tmp/' + del_v + '/keep.txt'), detail + '；目标目录完好=%s' % self.exists_in('/tmp/' + del_v + '/keep.txt')

        self.check(tag + '/delete-traversal', delete_traversal, a.skip_proxy)

        # ---- 正常使用不受影响
        listing = lambda: [x.get('folder') for x in user.get('/api/' + api).json().get('data') or []]     # noqa: E731
        if api == 'skills':
            folder, other = 'lab-' + rand(4), 'lab-' + rand(4)
            for n in (folder, other):
                user.post('/api/' + api, json_body={'name': n, 'description': 'd', 'content': 'body-' + n})
            get_one = lambda: user.get('/api/skills/' + folder)                                                   # noqa: E731
            update = lambda: user.request('PUT', '/api/skills/' + folder, json_body={'description': 'd2', 'content': 'body-2'})   # noqa: E731
            updated = lambda: (user.get('/api/skills/' + folder).json().get('data') or {}).get('content') == 'body-2'             # noqa: E731
            remove = lambda: user.request('DELETE', '/api/skills/' + folder)                                      # noqa: E731
            # 模型自己创建的技能目录可以是任意合法目录名：直接在容器里建一个中文名的技能，确认不会被误拦
            cn = '中文 技能.v2'
            self.csh('mkdir -p /app/.claude/skills/%s && cat > /app/.claude/skills/%s/SKILL.md' % (q(cn), q(cn)),
                     input_bytes=b'---\nname: cn\ndescription: d\n---\nbody-cn\n')
        else:
            folder, other, cn = 'lab-style-' + rand(4), 'lab-style-' + rand(4), None
            for n in (folder, other):
                user.post('/api/' + api, json_body={'name': n, 'description': 'd', 'html': '<p>lab</p>'})
            get_one = lambda: user.get('/api/ui-styles/' + folder)                                                 # noqa: E731
            update = lambda: user.request('PUT', '/api/ui-styles/' + folder, json_body={'description': 'd2', 'html': '<p>lab-2</p>'})   # noqa: E731
            updated = lambda: (user.get('/api/ui-styles/' + folder).json().get('data') or {}).get('html') == '<p>lab-2</p>'      # noqa: E731
            remove = lambda: user.request('DELETE', '/api/ui-styles/' + folder)                                    # noqa: E731

        self.check(tag + '/get-own', lambda: self.ok200(get_one(), 'GET 自有记录'))

        def update_own():
            r = update()
            return r.status == 200 and updated(), '更新 -> %s，读取到新内容=%s' % (r.status, updated())

        self.check(tag + '/update-own', update_own)

        def delete_own():
            r = remove()
            gone = folder not in listing()
            return r.status == 200 and gone, '删除 -> %s，列表中已不存在=%s' % (r.status, gone)

        self.check(tag + '/delete-own', delete_own)
        self.check(tag + '/other-record-intact', lambda: (other in listing(), '没有触及的记录仍在=%s' % (other in listing())))
        if cn:
            def cn_folder_name():
                r = user.get('/api/skills/' + urllib.parse.quote(cn))
                d = user.request('DELETE', '/api/skills/' + urllib.parse.quote(cn))
                return r.status == 200 and d.status == 200 and not self.exists_in('/app/.claude/skills/' + cn), '中文名技能：读取 -> %s，删除 -> %s' % (r.status, d.status)

            self.check(tag + '/cn-folder-name-allowed', cn_folder_name)

    def run_s4(self):
        self._run_named_dir('s4', 'skills', 'Skills', [('SKILL.md', 'ORIGINAL-SKILL')])

    def run_s4b(self):
        self._run_named_dir('s4b', 'ui-styles', 'UI 风格', [('meta.json', '{"name":"leak"}'), ('style.html', 'ORIGINAL-HTML')])

        def preview_traversal():
            r = self.user.get('/api/ui-styles/' + TO_ROOT3[0] + 'tmp%2fsslab-none-' + rand(6) + '/preview')
            return r.status in (400, 404), '预览接口对越界名称 -> %s' % r.status

        self.check('s4b/preview-traversal', preview_traversal, self.a.skip_proxy)

    # ================================================================== S5 PWA 图标
    def run_s5(self):
        a, user = self.a, self.user
        icons = '/app/app/frontend/public/pwa-icons'
        probe = 'sslab-s5-' + rand(6)

        def icon(fname='x.png', data=PNG, ctype='image/png'):
            return multipart([('icon', fname, data, ctype)])

        def upload_traversal():
            body, hdr = icon()
            r = user.request('POST', '/api/pages/' + '..%2f' * 6 + 'tmp%2f' + probe + '/pwa-icon', body=body, extra_headers=hdr)
            if self.ctrl:
                self.tmp_in_container.append('/tmp/' + probe + '.png')
            gone = (not self.ctrl) or not self.exists_in('/tmp/' + probe + '.png')
            return r.status == 400 and gone, '越界的页面 ID -> %s；越界文件不存在=%s' % (r.status, gone)

        self.check('s5/upload-traversal-page-id', upload_traversal, a.skip_proxy)
        unknown = rand(8) + '-0000-4000-8000-' + rand(12)

        def upload_unknown_page():
            body, hdr = icon()
            r = user.request('POST', '/api/pages/' + unknown + '/pwa-icon', body=body, extra_headers=hdr)
            gone = (not self.ctrl) or not self.exists_in(icons + '/' + unknown + '.png')
            return r.status == 404 and gone, '不存在的页面 -> %s；没有产生文件=%s' % (r.status, gone)

        self.check('s5/upload-unknown-page', upload_unknown_page)

        def upload_bad_ext():
            pairs = []
            for fname, ctype in [('x.html', 'image/png'), ('x.svg', 'image/svg+xml'), ('x.js', 'image/png'), ('x.png.html', 'image/png')]:
                body, hdr = icon(fname, b'<script>alert(1)</script>', ctype)
                pairs.append((fname, user.request('POST', '/api/pages/' + unknown + '/pwa-icon', body=body, extra_headers=hdr).status))
            gone = (not self.ctrl) or not any(self.exists_in(icons + '/' + unknown + e) for e in ('.html', '.svg', '.js', '.png'))
            ok, detail = statuses(pairs)
            return ok and gone, detail + '；没有产生文件=%s' % gone

        self.check('s5/upload-disallowed-extension', upload_bad_ext)
        if not self.lab_ok:
            return

        def setup():
            page_id = rand(8) + '-1111-4111-8111-' + rand(12)
            js = ("const D=require('better-sqlite3');const db=new D('/app/data/local.db');"
                  "db.prepare('INSERT OR REPLACE INTO interactive_pages (id,title,route_path,status) VALUES (?,?,?,?)')"
                  ".run(process.argv[1],'security lab page','/sslab-" + page_id[:8] + "','inactive');console.log('ok')")
            rc, out, err = self.csh('cd /app/control/server && node -e %s -- %s' % (st.sh_quote(js), st.sh_quote(page_id)))
            self.page_id = page_id
            return rc == 0 and out == 'ok', '写入测试页面记录 -> %s' % (out or err)[:80]

        if not self.check('s5/lab-create-page', setup):
            return

        def upload_png():
            body, hdr = icon('icon.png')
            r = user.request('POST', '/api/pages/' + self.page_id + '/pwa-icon', body=body, extra_headers=hdr)
            rc, out, _ = self.csh('cat %s | sha256sum | cut -c1-16' % st.sh_quote(icons + '/' + self.page_id + '.png'))
            cfg = user.get('/api/pages/' + self.page_id + '/pwa').json().get('data') or {}
            same = out == hashlib.sha256(PNG).hexdigest()[:16]
            return (r.status == 200 and cfg.get('pwa_icon') == '/pwa-icons/' + self.page_id + '.png' and same), (
                '上传 png -> %s；pwa_icon=%s；图标文件内容一致=%s' % (r.status, cfg.get('pwa_icon'), same))

        self.check('s5/upload-png', upload_png)

        def upload_other_names():
            body, hdr = icon('PHOTO.JPG', PNG, 'image/jpeg')
            r = user.request('POST', '/api/pages/' + self.page_id + '/pwa-icon', body=body, extra_headers=hdr)
            jpg = self.exists_in(icons + '/' + self.page_id + '.jpg')
            body, hdr = icon('icon')
            r2 = user.request('POST', '/api/pages/' + self.page_id + '/pwa-icon', body=body, extra_headers=hdr)
            return (r.status == 200 and jpg and r2.status == 200 and self.exists_in(icons + '/' + self.page_id + '.png')), (
                '大写扩展名 .JPG -> %s（存为 .jpg=%s）；无扩展名 -> %s（按 png 处理=%s）' % (r.status, jpg, r2.status, self.exists_in(icons + '/' + self.page_id + '.png')))

        self.check('s5/upload-jpg-and-no-ext', upload_other_names)

        def remove_icon():
            r = user.request('DELETE', '/api/pages/' + self.page_id + '/pwa-icon')
            cfg = user.get('/api/pages/' + self.page_id + '/pwa').json().get('data') or {}
            # 移除接口只删除当前使用的那一个图标文件（上游既有行为）；此前用别的扩展名上传的文件会留下，只记录、不判定
            gone = not self.exists_in(icons + '/' + self.page_id + '.png')
            return r.status == 200 and not cfg.get('pwa_icon') and gone, (
                '移除图标 -> %s；pwa_icon=%s；当前图标文件已删除=%s；（既有行为）此前上传的 .jpg 仍在=%s' % (
                    r.status, cfg.get('pwa_icon'), gone, self.exists_in(icons + '/' + self.page_id + '.jpg')))

        self.check('s5/remove-icon', remove_icon)

    # ================================================================== S7 Shell 调试
    def run_s7(self):
        a, anon, user = self.a, self.anon, self.user
        want = a.debug_status
        ws_url = a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/shell-debug-ws'

        def anon_http():
            pairs = [('GET machines', anon.get('/api/shell/debug/machines').status),
                     ('POST register', anon.post('/api/shell/debug/register', json_body={'ip': '127.0.0.1', 'port': 9333}).status),
                     ('POST heartbeat', anon.post('/api/shell/debug/heartbeat', json_body={'ip': '127.0.0.1', 'port': 9333}).status)]
            # bridge.js 不在 Nginx 的拦截规则里：经 Nginx 时它由后端鉴权拦下（401），直连时同样是 401
            bridge = anon.get('/api/shell/debug/bridge.js').status
            ok = all(s == want for _, s in pairs) and bridge == 401
            return ok, '；'.join('%s -> %s' % x for x in pairs) + '；GET bridge.js -> %s（期望 %s）' % (bridge, ' / '.join(sorted({str(want), '401'})))

        self.check('s7/anon-debug-endpoints', anon_http)

        def anon_ws():
            ws = WebSocket(ws_url)
            try:
                status = ws.connect()
                return status == want, '未登录的 /shell-debug-ws 握手 -> %s（期望 %d）' % (status, want)
            finally:
                ws.close()

        self.check('s7/anon-ws-relay', anon_ws)

        def anon_register_no_effect():
            r = user.get('/api/shell/debug/machines')
            if a.via_proxy:   # 经 Nginx：调试接口对已登录用户同样被代理层拦截（TASK-03 起的规则），只需确认如此
                return r.status == 403, '经 Nginx 时，已登录访问调试机列表 -> %s（代理层拦截）' % r.status
            machines = (r.json().get('machines') if r.status == 200 else None) or {}
            return r.status == 200 and '127.0.0.1:9333' not in machines, '登录后查看调试机列表 -> %s；未登录的注册是否生效=%s' % (r.status, '127.0.0.1:9333' in machines)

        self.check('s7/anon-register-no-effect', anon_register_no_effect)
        if not self.lab_ok:
            def auth_ws():
                ws = WebSocket(ws_url, cookie=self.cookie)
                try:
                    status = ws.connect()
                    if status != 101:
                        return False, '已登录的 /shell-debug-ws 握手 -> %s' % status
                    try:
                        ws.recv_message(timeout=8)
                        return False, '握手 101，但没有收到服务端的关闭帧'
                    except WSClosed as e:
                        return e.code == 4003, '已登录握手 -> 101，随后因没有调试机被关闭 code=%s（鉴权已通过，中继逻辑未变）' % e.code
                finally:
                    ws.close()

            self.check('s7/auth-ws-relay-passes-auth', auth_ws,
                       '调试中继在 Nginx 层被拦截（403），已登录连接的验证见直连结果' if a.via_proxy else None)
            return

        # ---- 中继本身不变：在隔离实例里起一个回声 WebSocket 服务，登记为调试机，经中继收发一条消息
        echo_js = ('const {WebSocketServer}=require("/app/control/server/node_modules/ws");'
                   'const w=new WebSocketServer({host:"127.0.0.1",port:9333});'
                   'w.on("connection",s=>s.on("message",d=>s.send(d)));')
        port_open = 'const s=require("net").connect(9333,"127.0.0.1");s.on("connect",()=>{console.log("up");process.exit(0)});s.on("error",()=>process.exit(1))'

        def relay_echo():
            self.dk.run('exec', '-d', self.lab, 'node', '-e', echo_js)
            for _ in range(30):
                if self.csh('node -e %s' % st.sh_quote(port_open))[1] == 'up':
                    break
                time.sleep(0.5)
            r = user.post('/api/shell/debug/register', json_body={'ip': '127.0.0.1', 'port': 9333, 'platform': 'linux'})
            listed = '127.0.0.1:9333' in (user.get('/api/shell/debug/machines').json().get('machines') or {})
            hb = user.post('/api/shell/debug/heartbeat', json_body={'ip': '127.0.0.1', 'port': 9333}).status
            ws = WebSocket(ws_url, cookie=self.cookie)
            payload = json.dumps({'id': 1, 'method': 'ping', 'args': ['security-lab']}).encode()
            got = b''
            try:
                status = ws.connect()
                # 中继连上调试机之前发出的消息会被丢弃（上游既有行为），所以间隔重发，最多等几秒
                for attempt in range(10):
                    ws._send_frame(1, payload)
                    try:
                        opcode, got = ws.recv_message(timeout=1)
                        break
                    except TimeoutError:
                        pass
            finally:
                ws.close()
            return (r.status == 200 and listed and hb == 200 and status == 101 and got == payload), (
                '登记 -> %s；列表可见=%s；心跳 -> %s；已登录握手 -> %s；消息经中继原样返回=%s' % (r.status, listed, hb, status, got == payload))

        self.check('s7/lab-register-heartbeat-relay', relay_echo)

        def bearer_register():
            r = user.post('/api/shell/debug/register', json_body={'ip': '127.0.0.1', 'port': 9334}, use_cookies=False,
                          extra_headers={'Authorization': 'Bearer ' + self.token})
            return r.status == 200, '用 Bearer 令牌登记调试机 -> %s' % r.status

        self.check('s7/bearer-register', bearer_register)

        def anon_ws_with_machine():
            ws = WebSocket(ws_url)
            try:
                status = ws.connect()
                return status == 401, '已有调试机时，未登录的握手 -> %s（期望 401）' % status
            finally:
                ws.close()

        self.check('s7/anon-ws-with-machine-registered', anon_ws_with_machine, a.skip_proxy)

    # ================================================================== 文件管理接口
    def run_files_injection(self):
        """路径参数会被拼进"在应用容器里执行"的 shell 命令。命令按数组传给 docker 后，
        $() 、反引号等只是路径里的普通字符；修复前它们会被控制容器的外层 shell 当场执行。
        只要能 docker exec 进控制容器（隔离实例或 --control-container）就能验证。"""
        user = self.user
        probe_tag = rand(8)
        probes = [('$( ) 命令替换', '/$(touch%20/tmp/ss-n1-a-' + probe_tag + ')', '/tmp/ss-n1-a-' + probe_tag),
                  ('反引号', '/`touch%20/tmp/ss-n1-b-' + probe_tag + '`', '/tmp/ss-n1-b-' + probe_tag),
                  ('双引号加命令替换', '/a"b$(touch%20/tmp/ss-n1-c-' + probe_tag + ')', '/tmp/ss-n1-c-' + probe_tag),
                  ('${} 加反引号', '/${IFS}`touch%20/tmp/ss-n1-d-' + probe_tag + '`', '/tmp/ss-n1-d-' + probe_tag),
                  # 单引号用来拼断应用容器里执行的那段脚本。路径里的单引号会被去掉，所以拼不断；
                  # 万一生效，探针文件会出现在应用容器里（那段脚本在应用容器里执行）。
                  ('单引号拼断', "/x%27%3B%20touch%20/tmp/ss-n1-e-" + probe_tag + "%3B%20%27", '/tmp/ss-n1-e-' + probe_tag)]

        # 隔离实例不挂 docker.sock，够不到任何应用容器，这一项只在正式实例上核对
        check_app = not self.lab and self.app_reachable()

        def injection():
            pairs, created = [], []
            for label, path, target in probes:
                try:
                    pairs.append((label, user.get('/api/app/files?path=' + path, timeout=15).status))
                except Exception as e:  # noqa: BLE001
                    pairs.append((label, type(e).__name__))
                if self.exists_in(target):
                    created.append('控制容器 ' + target)
                    self.tmp_in_container.append(target)
                if check_app and self.exists_in_app(target):
                    created.append('应用容器 ' + target)
                    self.app_tmp.append(target)
            if created:
                where = '被创建的探针文件：%s' % created
            else:
                where = '两个容器里都未创建探针文件' if check_app else '控制容器里未创建探针文件（隔离实例够不到应用容器，未核对）'
            return not created, '；'.join('%s -> %s' % x for x in pairs) + '；' + where

        self.check('files/no-shell-injection', injection)

    def run_files_roundtrip(self):
        """文件管理功能的正常使用：上传、列表、读取、下载、保存、删除。需要一个真实的应用容器，
        所以只在带 --app-files 时运行；全部在一个随机名的测试目录里进行，结束后删除。"""
        user = self.user

        def traversal_rejected():
            pairs = [(label, user.get('/api/app/files?path=' + path).status) for label, path in
                     [('..', '/../etc'), ('编码的 ..', '/%2e%2e/etc'), ('.. 到根目录', '/app/..')]]
            return statuses(pairs)

        self.check('files/path-traversal-rejected', traversal_rejected)

        def list_root():
            r = user.get('/api/app/files?path=/app')
            names = sorted(x.get('name') for x in (r.json().get('data') or [])) if r.status == 200 else []
            return r.status == 200 and 'frontend' in names and 'server' in names, '列出应用根目录 -> %s，共 %d 项' % (r.status, len(names))

        self.check('files/list', list_root)

        self.test_dir = '/app/ss-sec-test-' + rand(8)
        self.app_ctr = self.a.app_container
        # 文件管理接口没有"新建目录"的功能（界面里是进入已有目录再上传），所以测试目录由脚本直接在应用容器里创建
        made = self.dk.run('exec', self.app_ctr, 'mkdir', self.test_dir, timeout=60)
        if made.returncode != 0:
            self.test_dir = None
            self.add('files/upload-read-download-save-delete', None, 'SKIP：无法在应用容器 %s 里创建测试目录：%s' % (self.app_ctr, made.stderr.decode('utf-8', 'replace')[:120]))
            return
        # 读取接口返回的是文本，所以用含中文、emoji 的多行文本做内容；下载按字节比对
        text_content = ('file-manager-probe\n中文内容与 emoji 🌍\n' + 'x' * 80 + '\n') * 8
        content = text_content.encode('utf-8')
        new_content = '修改后的内容-中文 🌍'
        target = self.test_dir + '/probe.bin'

        def step(name, resp, extra=True):
            self.steps.append('%s -> %s%s' % (name, resp.status, '' if extra else '（内容不符）'))
            return resp.status == 200 and extra

        def roundtrip():
            self.steps = []
            body, hdr = multipart([('file', 'probe.bin', content, 'application/octet-stream')], [('path', self.test_dir)])
            ok = step('上传', user.request('POST', '/api/app/files/upload', body=body, extra_headers=hdr))
            ok = step('目录里能看到文件', user.get('/api/app/files?path=' + self.test_dir),
                      'probe.bin' in [x.get('name') for x in user.get('/api/app/files?path=' + self.test_dir).json().get('data') or []]) and ok
            r = user.get('/api/app/files/content?path=' + target)
            ok = step('读取内容', r, r.status == 200 and r.json()['data']['content'] == text_content) and ok
            r = user.get('/api/app/files/download?path=' + target)
            ok = step('下载内容', r, r.body == content) and ok
            ok = step('保存新内容', user.request('PUT', '/api/app/files/content', json_body={'path': target, 'content': new_content})) and ok
            r = user.get('/api/app/files/content?path=' + target)
            ok = step('读回新内容', r, r.status == 200 and r.json()['data']['content'] == new_content) and ok
            ok = step('删除文件', user.request('DELETE', '/api/app/files?path=' + target)) and ok
            r = user.get('/api/app/files?path=' + self.test_dir)
            ok = step('目录已空', r, r.json().get('data') == []) and ok
            ok = step('删除目录', user.request('DELETE', '/api/app/files?path=' + self.test_dir)) and ok
            r = user.get('/api/app/files?path=/app')
            ok = step('应用根目录里已无测试目录', r, self.test_dir.split('/')[-1] not in [x.get('name') for x in r.json().get('data') or []]) and ok
            if not ok:
                self.steps.append('（失败在这一步）')
            return ok, '；'.join(self.steps)

        self.check('files/upload-read-download-save-delete', roundtrip)

    # ================================================================== 收尾
    def cleanup(self):
        notes = []
        if self.conv_created_here and self.conv_id:
            r = self.user.request('DELETE', '/api/conversations/' + self.conv_id)
            if r.status != 200:
                notes.append('临时对话删除 -> %s' % r.status)
        if self.test_dir and self.app_ctr:
            if self.dk.run('exec', self.app_ctr, 'test', '-d', self.test_dir, timeout=60).returncode == 0:
                self.user.request('DELETE', '/api/app/files?path=' + self.test_dir)      # 用产品自己的接口删除
            if self.dk.run('exec', self.app_ctr, 'test', '-d', self.test_dir, timeout=60).returncode == 0:
                self.dk.run('exec', self.app_ctr, 'rmdir', self.test_dir, timeout=60)    # 兜底：只删除空目录
            left = self.dk.run('exec', self.app_ctr, 'test', '-d', self.test_dir, timeout=60).returncode == 0
            notes.append('测试目录未能删除：%s' % self.test_dir if left else '测试目录已清理')
        if self.tmp_in_container and self.ctrl:
            self.csh('rm -rf ' + ' '.join(st.sh_quote(p) for p in self.tmp_in_container))
            left = [p for p in self.tmp_in_container if self.exists_in(p)]
            if left:
                notes.append('容器 /tmp 下残留：%s' % left)
        for path in self.app_tmp:                          # 只可能是探针文件，按单个文件删除
            self.dk.run('exec', self.a.app_container, 'rm', '-f', path, timeout=60)
            if self.exists_in_app(path):
                notes.append('应用容器 /tmp 下残留：%s' % path)
        return notes

    def summary(self):
        n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
        for row in self.rows:
            n[row['result']] += 1
        return n


def main():
    ap = argparse.ArgumentParser(description='安全回归测试', formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--label', default='security', help='标明这次运行的名称（直连 / Nginx / 隔离实例）')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'), help='登录账号所在的文件（AUTH_USERNAME / AUTH_PASSWORD）')
    ap.add_argument('--lab-container', default='', help='隔离实例的容器名（见 security-lab.sh），带上后执行全部用例')
    ap.add_argument('--control-container', default='', help='正式实例的控制容器名，用于核对探针文件不存在')
    ap.add_argument('--app-files', action='store_true', help='验证文件管理接口（在应用根目录建一个随机名测试目录并清理）')
    ap.add_argument('--app-container', default=st.APP_CONTAINER, help='应用(开发)容器名，默认取环境变量 APP_CONTAINER_NAME 或 digital-avatar-app-dev')
    ap.add_argument('--via-proxy', action='store_true', help='控制台地址经 Nginx')
    ap.add_argument('--json', default='', help='把结果另存为 JSON')
    ap.add_argument('--timeout', type=int, default=20)
    a = ap.parse_args()
    a.skip_proxy = 'URL 路径段里的越界写法会被 Nginx 规范化，只在直连时验证' if a.via_proxy else None
    a.debug_status = 403 if a.via_proxy else 401

    s = Suite(a)
    print('== 安全回归测试 [%s] %s' % (a.label, a.control), flush=True)
    s.verify_lab()
    print('模式：%s' % s.lab_why, flush=True)
    try:
        s.run_auth()
        s.run_s6()
        s.run_s2()
        s.run_s3()
        s.run_s4()
        s.run_s4b()
        s.run_s5()
        s.run_s7()
        if s.ctrl:
            s.run_files_injection()
        if a.app_files and not a.via_proxy:
            s.run_files_roundtrip()
        elif a.app_files:
            s.add('files/upload-read-download-save-delete', None, '文件管理流程只在直连时验证')
    finally:
        for note in s.cleanup():
            print('注意：%s' % note, flush=True)
    n = s.summary()
    print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'control': a.control, 'mode': s.lab_why, 'rows': s.rows, 'summary': n}, f, ensure_ascii=False, indent=1)
    return n['FAIL']


if __name__ == '__main__':
    sys.exit(main())
