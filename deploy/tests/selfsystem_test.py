#!/usr/bin/env python3
"""DevForge 部署冒烟测试（仅依赖 Python 3 标准库；不读取、不打印任何密钥明文）。

用法（在仓库任意位置执行均可）:
  python3 -I selfsystem_test.py --label 直连 \
      --control http://127.0.0.1:42617 --app http://127.0.0.1:53781 --app-prod http://127.0.0.1:53780

  --label        结果标题（例如 直连 / Nginx）
  --control      控制台地址（API + WebSocket + 前端）
  --app          应用（开发模式，Vite HMR）地址
  --app-prod     应用（生产模式）地址；传空字符串表示不测
  --env-file     读取 AUTH_USERNAME / AUTH_PASSWORD 的文件（默认 ../../.env，相对本脚本）
  --docker-wrapper  以 docker 组身份执行的包装脚本（默认 ../bin/dkr）
  --allow-restart 允许重启 control 容器以验证 SQLite 数据持久化

退出码 = 失败的测试数；被跳过的测试不计入失败，但会明确标注 SKIP。
"""
import argparse
import base64
import hashlib
import http.cookies
import http.client
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
CONTROL_CONTAINER = os.environ.get('CONTROL_CONTAINER_NAME', 'digital-avatar-control')
APP_CONTAINER = os.environ.get('APP_CONTAINER_NAME', 'digital-avatar-app-dev')
APP_PROD_CONTAINER = os.environ.get('APP_PROD_CONTAINER_NAME', 'digital-avatar-app-prod')


# ----------------------------------------------------------------------------- 凭据
def load_env(path):
    env = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            m = re.match(r'\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$', line.rstrip('\r\n'))
            if m:
                raw = m.group(2)
                v = raw.strip()
                if v and v[0] in '"\'':
                    # 引号里的 # 不是注释
                    q = v[0]
                    end = v.find(q, 1)
                    v = v[1:end] if end > 0 else v[1:]
                else:
                    # 未加引号：空白后面的 # 是行内注释（与 Docker Compose 的规则一致）；等号后只有注释 = 空值
                    v = '' if raw != raw.lstrip() and v.startswith('#') else re.split(r'\s#', v, maxsplit=1)[0].rstrip()
                env[m.group(1)] = v
    return env


# ----------------------------------------------------------------------------- HTTP
class Resp:
    def __init__(self, status, headers, body, set_cookies=()):
        self.status, self.headers, self.body = status, headers, body
        self.set_cookies = list(set_cookies)     # 全部 Set-Cookie 响应头，一条一个（headers 里同名的只留最后一个）

    def json(self):
        return json.loads(self.body.decode('utf-8'))

    def header(self, name, default=''):
        return self.headers.get(name.lower(), default)

    def cookie_header(self, name):
        """名字叫 name 的那一条 Set-Cookie（没有就返回空串）。一个响应里可以有多条 Set-Cookie，各有各的名字"""
        for v in self.set_cookies:
            if v.split('=', 1)[0].strip() == name:
                return v
        return ''


class Client:
    """带 Cookie 罐的极简 HTTP 客户端。"""

    def __init__(self, base_url, timeout=20):
        u = urllib.parse.urlsplit(base_url)
        self.secure = u.scheme == 'https'
        self.host = u.hostname
        self.port = u.port or (443 if self.secure else 80)
        self.origin = '%s://%s' % (u.scheme, u.netloc)
        self.timeout = timeout
        self.cookies = {}

    def request(self, method, path, body=None, json_body=None, use_cookies=True, extra_headers=None, timeout=None):
        conn_cls = http.client.HTTPSConnection if self.secure else http.client.HTTPConnection
        conn = conn_cls(self.host, self.port, timeout=timeout or self.timeout)
        headers = {'User-Agent': 'selfsystem-smoke-test', 'Accept': '*/*'}
        if json_body is not None:
            body = json.dumps(json_body).encode()
            headers['Content-Type'] = 'application/json'
        if use_cookies and self.cookies:
            headers['Cookie'] = '; '.join('%s=%s' % kv for kv in self.cookies.items())
        headers.update(extra_headers or {})
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        data = resp.read()
        set_cookies = resp.getheaders()
        status, hdrs = resp.status, {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        for k, v in set_cookies:
            if k.lower() != 'set-cookie':
                continue
            c = http.cookies.SimpleCookie()
            try:
                c.load(v)
            except Exception:
                continue
            for name, morsel in c.items():
                attrs = {a.lower() for a in morsel.keys()}
                if 'max-age' in morsel and morsel['max-age'] in ('', '0'):
                    self.cookies.pop(name, None)
                elif 'expires' in attrs and re.search(r'expires=\w{3},\s*01 jan 1970', v, re.I):
                    self.cookies.pop(name, None)
                else:
                    self.cookies[name] = morsel.value
        return Resp(status, hdrs, data, [v for k, v in set_cookies if k.lower() == 'set-cookie'])

    def get(self, path, **kw):
        return self.request('GET', path, **kw)

    def post(self, path, json_body=None, **kw):
        return self.request('POST', path, json_body=json_body if json_body is not None else {}, **kw)


# ----------------------------------------------------------------------------- WebSocket
class WSClosed(Exception):
    def __init__(self, code, reason):
        super().__init__('WebSocket 被对端关闭 code=%s reason=%r' % (code, reason))
        self.code, self.reason = code, reason


class WebSocket:
    def __init__(self, url, cookie='', protocols=(), origin='', timeout=10):
        u = urllib.parse.urlsplit(url)
        self.secure = u.scheme == 'wss'
        self.host, self.port = u.hostname, u.port or (443 if self.secure else 80)
        self.path = (u.path or '/') + (('?' + u.query) if u.query else '')
        self.cookie, self.protocols, self.timeout = cookie, list(protocols), timeout
        self.origin = origin
        self.sock, self.buf = None, b''
        self.status, self.headers = 0, {}

    def connect(self):
        sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        if self.secure:
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
        self.sock = sock
        key = base64.b64encode(os.urandom(16)).decode()
        lines = ['GET %s HTTP/1.1' % self.path, 'Host: %s:%d' % (self.host, self.port),
                 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: ' + key,
                 'Sec-WebSocket-Version: 13']
        if self.protocols:
            lines.append('Sec-WebSocket-Protocol: ' + ', '.join(self.protocols))
        if self.cookie:
            lines.append('Cookie: ' + self.cookie)
        if self.origin:
            lines.append('Origin: ' + self.origin)
        lines += ['User-Agent: selfsystem-smoke-test', '', '']
        self.sock.sendall('\r\n'.join(lines).encode())
        head = b''
        while b'\r\n\r\n' not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError('握手阶段连接被关闭')
            head += chunk
        head, _, rest = head.partition(b'\r\n\r\n')
        self.buf = rest
        parts = head.split(b'\r\n')[0].decode('latin-1').split()
        self.status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        for line in head.split(b'\r\n')[1:]:
            k, _, v = line.decode('latin-1').partition(':')
            self.headers[k.strip().lower()] = v.strip()
        return self.status

    def _read_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError('连接被对端关闭')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _recv_frame(self):
        b1, b2 = self._read_exact(2)
        fin, opcode = b1 & 0x80, b1 & 0x0F
        masked, length = b2 & 0x80, b2 & 0x7F
        if length == 126:
            length = struct.unpack('!H', self._read_exact(2))[0]
        elif length == 127:
            length = struct.unpack('!Q', self._read_exact(8))[0]
        mask = self._read_exact(4) if masked else None
        payload = self._read_exact(length)
        if mask:
            payload = bytes(c ^ mask[i % 4] for i, c in enumerate(payload))
        return fin, opcode, payload

    def _send_frame(self, opcode, payload):
        mask = os.urandom(4)
        n = len(payload)
        head = bytes([0x80 | opcode])
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack('!H', n)
        else:
            head += bytes([0x80 | 127]) + struct.pack('!Q', n)
        self.sock.sendall(head + mask + bytes(c ^ mask[i % 4] for i, c in enumerate(payload)))

    def recv_message(self, timeout=15):
        """返回 (opcode, payload)；自动回应 ping；收到 close 帧抛 WSClosed；超时抛 TimeoutError。"""
        end = time.time() + timeout
        parts = None
        msg_op = None
        while True:
            remaining = end - time.time()
            if remaining <= 0:
                raise TimeoutError('等待 WebSocket 消息超时')
            self.sock.settimeout(remaining)
            fin, opcode, payload = self._recv_frame()
            if opcode == 8:
                code = struct.unpack('!H', payload[:2])[0] if len(payload) >= 2 else None
                raise WSClosed(code, payload[2:].decode('utf-8', 'replace'))
            if opcode == 9:
                self._send_frame(10, payload)
                continue
            if opcode == 10:
                continue
            if opcode in (1, 2):
                parts, msg_op = [payload], opcode
            elif opcode == 0 and parts is not None:
                parts.append(payload)
            if fin and parts is not None:
                return msg_op, b''.join(parts)

    def wait_json(self, pred=None, timeout=15):
        """依次读取消息，返回第一个满足 pred 的 JSON 对象以及期间见到的全部 type 列表。"""
        seen = []
        end = time.time() + timeout
        while True:
            left = end - time.time()
            if left <= 0:
                raise TimeoutError('未在 %.0fs 内等到目标消息；已收到: %s' % (timeout, seen))
            _, payload = self.recv_message(timeout=left)
            try:
                obj = json.loads(payload.decode('utf-8', 'replace'))
            except ValueError:
                continue
            seen.append(obj.get('type') if isinstance(obj, dict) else '?')
            if pred is None or pred(obj):
                return obj, seen

    def close(self):
        try:
            self._send_frame(8, struct.pack('!H', 1000))
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


# ----------------------------------------------------------------------------- Docker
def sh_quote(s):
    return "'" + str(s).replace("'", "'\\''") + "'"


class Docker:
    def __init__(self, wrapper):
        self.wrapper = wrapper
        self.mode = None   # 'direct' | 'wrapper'

    def run(self, *args, input_bytes=None, timeout=120):
        if self.mode is None:
            probe = subprocess.run(['docker', 'ps', '-q'], capture_output=True, timeout=30)
            self.mode = 'direct' if probe.returncode == 0 else 'wrapper'
        cmd = ['docker', *args] if self.mode == 'direct' else [self.wrapper, *args]
        return subprocess.run(cmd, input=input_bytes, capture_output=True, timeout=timeout)

    def ok(self, *args, **kw):
        r = self.run(*args, **kw)
        if r.returncode != 0:
            raise RuntimeError('docker %s 失败: %s' % (args[0], r.stderr.decode('utf-8', 'replace')[:200]))
        return r.stdout

    def read_file(self, container, path):
        return self.ok('exec', container, 'cat', path)

    def write_file(self, container, path, data, append=False):
        op = 'cat >>' if append else 'cat >'
        self.ok('exec', '-i', container, 'sh', '-c', '%s %s' % (op, sh_quote(path)), input_bytes=data)

    def logs(self, container):
        return self.ok('logs', '--tail', '4000', container).decode('utf-8', 'replace')


# ----------------------------------------------------------------------------- 测试
class T:
    def __init__(self):
        self.rows = []

    def add(self, name, ok, detail):
        self.rows.append((name, ok, detail))
        print('%-5s %-28s %s' % ('PASS' if ok is True else 'FAIL' if ok is False else 'SKIP', name, detail), flush=True)

    def check(self, name, fn, skip=None):
        if skip:
            self.add(name, None, skip)
            return None
        try:
            ok, detail = fn()
            self.add(name, bool(ok), detail)
            return ok
        except Exception as e:  # noqa: BLE001
            self.add(name, False, '异常: %s: %s' % (type(e).__name__, str(e)[:200]))
            return False


def sha(b):
    return hashlib.sha256(b).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--label', default='未命名')
    ap.add_argument('--control', required=True)
    ap.add_argument('--app', default='')
    ap.add_argument('--app-prod', default='')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--docker-wrapper', default=os.path.join(HERE, '..', 'bin', 'dkr'))
    ap.add_argument('--allow-restart', action='store_true')
    ap.add_argument('--non-disruptive', action='store_true',
                    help='非侵入模式：不创建测试数据、不改动共享卷里的文件、不重启容器（适合有人在用系统时验证代理路径）')
    a = ap.parse_args()

    env = load_env(a.env_file)
    user, password = env.get('AUTH_USERNAME', ''), env.get('AUTH_PASSWORD', '')
    t = T()
    dk = Docker(a.docker_wrapper)
    print('=== 冒烟测试 [%s]  %s ===' % (a.label, time.strftime('%F %T')))
    print('control=%s  app=%s  app-prod=%s  docker=%s' % (a.control, a.app or '-', a.app_prod or '-', dk.mode or '(自动)'))

    c = Client(a.control)
    app = Client(a.app) if a.app else None
    prod = Client(a.app_prod) if a.app_prod else None

    # ---- 1. 健康检查与前端 ----
    def health():
        r = c.get('/api/health', use_cookies=False)
        return r.status == 200 and r.json().get('status') == 'ok', 'GET /api/health -> %s %s' % (r.status, r.body[:60].decode('utf-8', 'replace'))
    t.check('控制台健康检查', health)

    def frontend():
        r = c.get('/', use_cookies=False)
        html = r.body.decode('utf-8', 'replace')
        assets = re.findall(r'(?:src|href)="(/[^"#]+\.(?:js|css))"', html)[:12]
        bad = []
        for p in assets:
            rr = c.get(p, use_cookies=False)
            if rr.status != 200:
                bad.append('%s->%s' % (p, rr.status))
        spa = c.get('/__spa_route_check__', use_cookies=False)
        ok = r.status == 200 and 'text/html' in r.header('content-type') and '<div id="app"' in html and assets and not bad and spa.status == 200
        return ok, '首页 %s，资源 %d 个（失败 %d），SPA 回退 %s' % (r.status, len(assets), len(bad), spa.status)
    t.check('控制台前端与静态资源', frontend)

    # ---- 2. 鉴权 ----
    def auth_required():
        r = c.get('/api/conversations', use_cookies=False)
        chk = c.get('/api/auth/check', use_cookies=False).json()
        return r.status == 401 and chk.get('authEnabled') is True and chk.get('authenticated') is False, '未登录访问 API -> %s；auth/check=%s' % (r.status, json.dumps(chk, ensure_ascii=False))
    t.check('鉴权已开启（未登录被拒）', auth_required)

    def auth_wrong():
        r = c.post('/api/auth/login', {'username': user or 'x', 'password': 'definitely-wrong-' + '0'}, use_cookies=False)
        return r.status == 401 and not r.header('set-cookie'), '错误密码 -> %s' % r.status
    t.check('鉴权：错误密码被拒', auth_wrong)

    def auth_login():
        if not user or not password:
            return False, '.env 中 AUTH_USERNAME / AUTH_PASSWORD 为空'
        r = c.post('/api/auth/login', {'username': user, 'password': password}, use_cookies=False)
        sc = r.header('set-cookie')
        flags = [f for f in ('httponly', 'samesite=lax') if f in sc.lower()]
        after = c.get('/api/conversations')
        return r.status == 200 and 'self_session' in c.cookies and after.status == 200, '登录 %s，Cookie 属性 %s，带 Cookie 访问 API %s' % (r.status, flags or ['(无)'], after.status)
    t.check('鉴权：正确账号登录', auth_login)

    # ---- 3. WebSocket ----
    def ws_noauth():
        ws = WebSocket(a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/', origin=c.origin)
        try:
            st = ws.connect()
            if st != 101:
                return st in (401, 403), '未带 Cookie 握手 -> HTTP %s（被拒）' % st
            try:
                ws.recv_message(timeout=5)
                return False, '未带 Cookie 却保持连接'
            except WSClosed as e:
                return e.code == 4001, '未带 Cookie 握手后被关闭 code=%s reason=%s' % (e.code, e.reason)
        finally:
            ws.close()
    t.check('WebSocket：未登录被拒', ws_noauth)

    def ws_ok():
        cookie = '; '.join('%s=%s' % kv for kv in c.cookies.items())
        ws = WebSocket(a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/', cookie=cookie, origin=c.origin)
        try:
            st = ws.connect()
            obj, seen = ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
            keys = sorted(k for k in obj if k in ('processing', 'queued', 'conversationQueues'))
            return st == 101 and bool(keys), '握手 %s；收到 connected（含状态字段 %s）；期间消息类型 %s' % (st, keys, sorted(set(seen)))
        finally:
            ws.close()
    t.check('WebSocket：登录后连接', ws_ok)

    # ---- 4. SQLite 读写 ----
    state = {}

    def sqlite_rw():
        if a.non_disruptive:   # 只读：不创建测试数据
            js = ("const D=require('/app/control/server/node_modules/better-sqlite3');"
                  "const db=new D('/app/data/local.db',{readonly:true});"
                  "console.log(JSON.stringify(db.prepare(\"select name from sqlite_master where type='table' order by name\").all().map(r=>r.name)))")
            tables = json.loads(dk.ok('exec', CONTROL_CONTAINER, 'node', '-e', js).decode().strip().split('\n')[-1])
            lst = c.get('/api/conversations')
            return lst.status == 200 and len(tables) >= 10, '只读检查：会话列表 %s；SQLite 表 %d 张' % (lst.status, len(tables))
        r = c.post('/api/conversations', {'title': 'smoke-test ' + time.strftime('%H%M%S')})
        cid = (r.json().get('data') or {}).get('id')
        if r.status != 200 or not cid:
            return False, '创建对话失败 %s %s' % (r.status, r.body[:120].decode('utf-8', 'replace'))
        state['cid'] = cid
        lst = c.get('/api/conversations').json().get('data') or []
        msgs = c.get('/api/conversations/%s/messages' % cid)
        js = ("const D=require('/app/control/server/node_modules/better-sqlite3');"
              "const db=new D('/app/data/local.db',{readonly:true});"
              "const t=db.prepare(\"select name from sqlite_master where type='table' order by name\").all().map(r=>r.name);"
              "const n=db.prepare('select count(*) c from conversations where id=?').get(process.argv[1]).c;"
              "console.log(JSON.stringify({tables:t,n}))")
        out = dk.ok('exec', CONTROL_CONTAINER, 'node', '-e', js, cid).decode().strip().split('\n')[-1]
        db = json.loads(out)
        state['tables'] = db['tables']
        return cid in [x['id'] for x in lst] and msgs.status == 200 and db['n'] == 1, 'API 可见=%s；SQLite 文件内命中=%s；表: %s' % (cid in [x['id'] for x in lst], db['n'], ','.join(db['tables']))
    t.check('SQLite：只读检查' if a.non_disruptive else 'SQLite：写入并可读', sqlite_rw)

    def sqlite_restart():
        if not a.allow_restart:
            raise RuntimeError('需要 --allow-restart')
        cid = state.get('cid')
        if not cid:
            return False, '前置的对话不存在'
        dk.ok('restart', CONTROL_CONTAINER)
        ok = False
        for _ in range(40):
            try:
                if c.get('/api/health', use_cookies=False, timeout=3).status == 200:
                    ok = True
                    break
            except Exception:
                pass
            time.sleep(1)
        if not ok:
            return False, '重启后 40s 内健康检查未恢复'
        chk = c.get('/api/auth/check').json()
        need_login = not chk.get('authenticated')
        if need_login:
            c.post('/api/auth/login', {'username': user, 'password': password}, use_cookies=False)
        r = c.get('/api/conversations/%s/messages' % cid)
        lst = [x['id'] for x in (c.get('/api/conversations').json().get('data') or [])]
        return ok and cid in lst and r.status == 200, '容器重启后对话仍在=%s（登录态随重启失效属原设计：内存会话）' % (cid in lst)
    t.check('SQLite：容器重启后数据保留', sqlite_restart,
            skip=('非侵入模式：不重启容器' if a.non_disruptive else None) if a.allow_restart else '未加 --allow-restart，跳过')

    def cleanup():
        cid = state.get('cid')
        if not cid:
            return True, '无测试数据'
        r = c.request('DELETE', '/api/conversations/%s' % cid)
        return r.status == 200, '已删除测试对话 %s -> %s' % (cid, r.status)
    t.check('清理测试数据', cleanup)

    # ---- 5. 配置与模型入口 ----
    def config():
        r = c.get('/api/config')
        d = r.json()
        return r.status == 200 and bool(d.get('appExternalUrl')), 'appExternalUrl=%s  appProdExternalUrl=%s' % (d.get('appExternalUrl'), d.get('appProdExternalUrl') or '(空)')
    t.check('应用预览地址配置', config)

    def model_entry():
        r = c.get('/api/settings/claude-config')
        d = r.json().get('data')
        return r.status == 200 and r.json().get('success') is True, '模型配置接口可用，当前%s' % ('未配置模型（等你在网页中填写）' if d is None else '已配置 provider=%s model=%s' % (d.get('provider'), d.get('model') or '(默认)'))
    t.check('网页模型配置接口', model_entry)

    def queue():
        r = c.get('/api/queue/status')
        d = r.json().get('data') or {}
        return r.status == 200 and d.get('processing') == [] and d.get('queued') == [], json.dumps(d, ensure_ascii=False)
    t.check('任务队列状态', queue)

    # ---- 6. 刷新后的状态恢复（模拟浏览器重新加载） ----
    def reload_restore():
        cid_ok = True
        chk = c.get('/api/auth/check').json()
        lst = c.get('/api/conversations')
        cookie = '; '.join('%s=%s' % kv for kv in c.cookies.items())
        ws = WebSocket(a.control.replace('http://', 'ws://').replace('https://', 'wss://') + '/', cookie=cookie, origin=c.origin)
        try:
            ws.connect()
            obj, _ = ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        finally:
            ws.close()
        return chk.get('authenticated') is True and lst.status == 200 and 'conversationQueues' in obj, 'auth/check=%s；会话列表 %s；WS 重连后收到当前队列状态' % (chk.get('authenticated'), lst.status)
    t.check('刷新后状态恢复（接口级）', reload_restore)

    # ---- 7. 应用（开发模式） ----
    if app is None:
        for name in ('应用前端（Vite 开发服务）', '应用访问：不需要控制台密码，控制台账号也不能登录应用', '应用后端直连端口', 'Vite HMR 热更新', '后端 node --watch 重启'):
            t.add(name, None, '未提供 --app，跳过')
    else:
        def app_frontend():
            r = app.get('/', use_cookies=False)
            html = r.body.decode('utf-8', 'replace')
            client = app.get('/@vite/client', use_cookies=False)
            return r.status == 200 and '/@vite/client' in html and client.status == 200, '首页 %s（含 Vite 客户端=%s），/@vite/client %s' % (r.status, '/@vite/client' in html, client.status)
        t.check('应用前端（Vite 开发服务）', app_frontend)

        def app_auth():
            # TASK-05 起：打开应用页面不再需要控制台密码；控制台的账号密码在应用这边不是通行证。
            # 应用自己的登录（APP_AUTH_USERNAME / APP_AUTH_PASSWORD）默认不设置；按应用设置的"页面访问密码"由 /api/page-access/* 执行
            chk = app.get('/api/auth/check', use_cookies=False).json()
            page = app.get('/', use_cookies=False)
            login = app.post('/api/auth/login', {'username': user or 'x', 'password': password or 'x'}, use_cookies=False)
            api = app.get('/api/app/health', use_cookies=False)
            gate = app.get('/api/page-access/status?route=/', use_cookies=False)
            try:
                gate_json = gate.json()
            except ValueError:
                gate_json = {}
            app.cookies.clear()
            ok = chk.get('authEnabled') is False and page.status == 200 and login.status == 401 and 'self_app_session' not in app.cookies \
                and api.status == 200 and gate.status == 200 and gate_json.get('success') is True and gate_json.get('connected') is True and gate_json.get('available') is True
            return ok, '不登录直接打开首页 %s；auth/check=%s；用控制台账号登录应用 %s（没有签发会话=%s）；应用接口 %s；页面访问密码状态接口 %s %s' % (
                page.status, json.dumps(chk), login.status, 'self_app_session' not in app.cookies, api.status, gate.status, json.dumps(gate_json, ensure_ascii=False)[:120])
        t.check('应用访问：不需要控制台密码，控制台账号也不能登录应用', app_auth)

        def app_backend():
            h = app.get('/api/app/health', use_cookies=False)
            return h.status == 200 and h.json().get('status') == 'ok', '经应用前端代理访问 /api/app/health -> %s' % h.status
        t.check('应用 API 链路', app_backend)

        def hmr():
            if dk.mode is None:
                dk.run('ps', '-q')
            if a.non_disruptive:   # 只验证 HMR WebSocket 能经代理握手，不改动共享卷里的文件
                client = app.get('/@vite/client', use_cookies=False).body.decode('utf-8', 'replace')
                m = re.search(r'wsToken\s*=\s*"([^"]+)"', client)
                ws = WebSocket(a.app.replace('http://', 'ws://').replace('https://', 'wss://') + '/' + ('?token=' + m.group(1) if m else ''), protocols=['vite-hmr'], origin=app.origin)
                try:
                    st = ws.connect()
                    ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
                finally:
                    ws.close()
                return st == 101, 'HMR WebSocket 握手 %s 并收到 connected（非侵入模式，未改动文件）' % st
            path = '/app/frontend/src/views/HomePage.vue'
            orig = dk.read_file(APP_CONTAINER, path)
            repo = os.path.join(HERE, '..', '..', 'app', 'frontend', 'src', 'views', 'HomePage.vue')
            same = os.path.isfile(repo) and sha(open(repo, 'rb').read()) == sha(orig)
            # 像浏览器一样先把页面模块加载进来：Vite 只对已进入模块图的文件推送热更新。
            # 改动必须有语义（往模板里加一个元素）：只追加注释对组件无影响，Vue 插件不会推送更新。
            if b'</template>' not in orig:
                return False, 'HomePage.vue 中没有找到 </template>，无法构造有语义的改动'
            changed = orig.replace(b'</template>', b'<i data-smoke-hmr></i></template>', 1)
            loaded = app.get('/src/views/HomePage.vue', use_cookies=False)
            client = app.get('/@vite/client', use_cookies=False).body.decode('utf-8', 'replace')
            m = re.search(r'wsToken\s*=\s*"([^"]+)"', client)
            ws_url = a.app.replace('http://', 'ws://').replace('https://', 'wss://') + '/' + ('?token=' + m.group(1) if m else '')
            ws = WebSocket(ws_url, protocols=['vite-hmr'], origin=app.origin)
            t0 = time.time()
            try:
                st = ws.connect()
                ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
                dk.write_file(APP_CONTAINER, path, changed)
                upd, _ = ws.wait_json(lambda o: o.get('type') in ('update', 'full-reload'), timeout=25)
                dt = time.time() - t0
                paths = [u.get('path', '') for u in upd.get('updates', [])]
                time.sleep(0.5)
                served_new = b'data-smoke-hmr' in app.get('/src/views/HomePage.vue', use_cookies=False).body
                dk.write_file(APP_CONTAINER, path, orig)
                upd2, _ = ws.wait_json(lambda o: o.get('type') in ('update', 'full-reload'), timeout=25)
                time.sleep(0.5)
                served_old = b'data-smoke-hmr' not in app.get('/src/views/HomePage.vue', use_cookies=False).body
            finally:
                ws.close()
                dk.write_file(APP_CONTAINER, path, orig)
            restored = sha(dk.read_file(APP_CONTAINER, path)) == sha(orig)
            ok = loaded.status == 200 and st == 101 and upd.get('type') == 'update' and any('HomePage.vue' in p for p in paths) and served_new and served_old and restored
            return ok, '页面模块预加载 %s；HMR 握手 %s；模板改动后 %.1fs 收到 %s %s；Vite 已返回新内容=%s；还原后再次推送=%s、内容复原=%s；文件已还原=%s（与仓库原件一致=%s）' % (loaded.status, st, dt, upd.get('type'), paths, served_new, upd2.get('type'), served_old, restored, same)
        t.check('Vite HMR 握手（不改动文件）' if a.non_disruptive else 'Vite HMR 热更新', hmr)

        def watch_restart():
            path = '/app/server/index.js'
            marker = '[App Server] http://localhost:3001'
            orig = dk.read_file(APP_CONTAINER, path)
            before = dk.logs(APP_CONTAINER).count(marker)
            try:
                dk.write_file(APP_CONTAINER, path, b'\n// smoke-test watch\n', append=True)
                target = before + 1
                for _ in range(30):
                    if dk.logs(APP_CONTAINER).count(marker) >= target:
                        break
                    time.sleep(1)
                after = dk.logs(APP_CONTAINER).count(marker)
            finally:
                dk.write_file(APP_CONTAINER, path, orig)
            restored = sha(dk.read_file(APP_CONTAINER, path)) == sha(orig)
            healthy = False
            for _ in range(30):   # 还原文件会再触发一次重启，轮询等待恢复
                try:
                    if app.get('/api/app/health', use_cookies=False, timeout=3).status == 200:
                        healthy = True
                        break
                except Exception:
                    pass
                time.sleep(1)
            return after > before and restored and healthy, '后端启动日志 %d -> %d 次（已重启）；文件已还原=%s；还原后再次重启，健康检查恢复=%s' % (before, after, restored, healthy)
        t.check('后端 node --watch 重启', watch_restart,
                skip='非侵入模式：不改动文件、不触发重启' if a.non_disruptive else None)

    # ---- 8. 应用（生产模式） ----
    if prod is None:
        t.add('应用生产模式', None, '未提供 --app-prod，跳过')
    else:
        def app_prod():
            r = prod.get('/', use_cookies=False)
            html = r.body.decode('utf-8', 'replace')
            h = prod.get('/api/app/health', use_cookies=False)
            # TASK-05 起：打开应用页面不再需要控制台密码（原来的判定是"未登录访问接口 401"）。需要挡住访客时按应用设置访问密码，
            # 这里确认页面访问密码的闸门已接入控制台（/api/page-access/status），以及页面确实是构建后的版本、标题是 DevForge
            gate = prod.get('/api/page-access/status?route=/', use_cookies=False)
            try:
                gate_json = gate.json()
            except ValueError:
                gate_json = {}
            assets = re.findall(r'(?:src|href)="(/[^"#]+\.(?:js|css))"', html)[:8]
            bad = [p for p in assets if prod.get(p, use_cookies=False).status != 200]
            built = bool(assets) and '/@vite/client' not in html
            ok = r.status == 200 and built and not bad and h.status == 200 and '<title>DevForge' in html \
                and gate.status == 200 and gate_json.get('success') is True and gate_json.get('connected') is True and gate_json.get('available') is True
            return ok, '首页 %s（已构建资源 %d 个，失败 %d，标题 DevForge=%s）；健康检查 %s；页面访问密码状态接口 %s（connected=%s，available=%s）' % (
                r.status, len(assets), len(bad), '<title>DevForge' in html, h.status, gate.status, gate_json.get('connected'), gate_json.get('available'))
        t.check('应用生产模式', app_prod)

    failed = sum(1 for _, ok, _ in t.rows if ok is False)
    skipped = sum(1 for _, ok, _ in t.rows if ok is None)
    passed = sum(1 for _, ok, _ in t.rows if ok is True)
    print('=== 汇总 [%s]: 通过 %d，失败 %d，跳过 %d ===' % (a.label, passed, failed, skipped))
    return failed


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
