#!/usr/bin/env python3
"""公网模式（域名 + HTTPS）专项检查。非侵入：不创建业务数据、不改文件、不重启容器、不打印密钥。

用法:
  正式上线后（在服务器本机执行时把域名解析到本机，见 --resolve-to）:
    python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1
  私有实例试跑（deploy/tests/nginx-public-dryrun.sh start 之后；自签证书、高位端口）:
    python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1 --insecure \
        --https-port 18443 --http-port 18080

可选:
  --https-port / --http-port   三个域名使用的 HTTPS / HTTP 端口（默认 443 / 80）
  --insecure                   不校验证书链（私有实例的自签证书）
  --resolve-to IP              把三个域名解析到这个地址（相当于 curl 的 --resolve；SNI 和 Host 仍是正式域名）
  --skip-slow                  跳过“实时连接空闲保持”（默认 75 秒）
  --skip-login-limit           跳过登录限速（这一项会让本机地址在一分钟内登录变慢，所以放在最后执行）
  --json 文件                  结果另存为 JSON

需要控制台登录的范围（开发环境整站；生产环境里 /todo-list 及其接口）按完整的授权流程验证：
未授权 → 控制台入口签发一次性令牌 → 应用主机名换发自己的 Cookie → 回到原路径；以及授权前后的访问结果。
写入类请求只发往登录、退出登录和一个不存在的待办 ID，不创建、不修改任何业务数据。
退出码 = 失败数；被跳过的检查不计入失败，但会明确标注 SKIP。
"""
import argparse
import base64
import importlib.util
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, WSClosed = st.Client, st.WebSocket, st.WSClosed


# ----------------------------------------------------------------------------- 工具
def install_routing(domains, ip, insecure):
    """三个域名一律连到 ip（SNI 和 Host 不变）；insecure 时关闭证书校验。"""
    real_connect = socket.create_connection
    real_context = ssl.create_default_context

    def create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, *args, **kw):
        if ip and address[0] in domains:
            address = (ip, address[1])
        return real_connect(address, timeout, *args, **kw)

    def create_context(*args, **kw):
        ctx = real_context(*args, **kw)
        if insecure:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        return ctx

    socket.create_connection = create_connection
    ssl.create_default_context = create_context
    ssl._create_default_https_context = create_context


def oof(base):
    """不带端口的 origin：Nginx 生成的跳转地址按正式域名书写（标准端口，不带端口）。"""
    return 'https://' + host_of(base)


def host_of(base):
    return urllib.parse.urlsplit(base).hostname


def with_port(base, scheme, port):
    return '%s://%s:%d' % (scheme, host_of(base), port)


def raw_http(host, ip, port, host_header, tls=False):
    """发一个不带正文的 GET，自定 Host 头（握手用的是 host）。返回状态码；连接被断开、没有应答时返回 0。"""
    try:
        sock = socket.create_connection((ip or host, port), timeout=8)
        if tls:
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
        sock.sendall(('GET / HTTP/1.1\r\nHost: %s\r\nUser-Agent: selfsystem-public-check\r\nConnection: close\r\n\r\n'
                      % host_header).encode())
        head = b''
        while b'\r\n\r\n' not in head:
            chunk = sock.recv(4096)
            if not chunk:
                break
            head += chunk
        sock.close()
        parts = head.split(b'\r\n')[0].decode('latin-1').split()
        return int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    except (OSError, ssl.SSLError, IndexError, ValueError):
        return 0


def ws_connect(url, cookie='', origin='', protocols=(), headers=None, timeout=8):
    """握手。返回 (状态码, ws)：101 时 ws 是接到这条连接上的消息读写对象，调用方负责 close()。"""
    u = urllib.parse.urlsplit(url)
    secure = u.scheme == 'wss'
    sock = socket.create_connection((u.hostname, u.port or (443 if secure else 80)), timeout=timeout)
    if secure:
        sock = ssl.create_default_context().wrap_socket(sock, server_hostname=u.hostname)
    key = base64.b64encode(os.urandom(16)).decode()
    target = (u.path or '/') + (('?' + u.query) if u.query else '')
    lines = ['GET %s HTTP/1.1' % target, 'Host: %s' % u.hostname, 'Upgrade: websocket', 'Connection: Upgrade',
             'Sec-WebSocket-Key: ' + key, 'Sec-WebSocket-Version: 13']
    if protocols:
        lines.append('Sec-WebSocket-Protocol: ' + ', '.join(protocols))
    if cookie:
        lines.append('Cookie: ' + cookie)
    if origin:
        lines.append('Origin: ' + origin)
    for k, v in (headers or {}).items():
        lines.append('%s: %s' % (k, v))
    sock.sendall(('\r\n'.join(lines) + '\r\n\r\n').encode())
    head = b''
    while b'\r\n\r\n' not in head:
        chunk = sock.recv(4096)
        if not chunk:
            raise ConnectionError('握手阶段连接被关闭')
        head += chunk
    head, _, rest = head.partition(b'\r\n\r\n')
    parts = head.split(b'\r\n')[0].decode('latin-1').split()
    status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    if status != 101:
        sock.close()
        return status, None
    ws = WebSocket('ws://placeholder/')   # 只借用它的分帧读写，套在刚建立的这条连接上
    ws.sock, ws.buf = sock, rest
    return status, ws


def ws_talk(ws, timeout=8, stop_at='connected'):
    """读消息直到见到 stop_at 或超时。返回 (见过的 type 列表, 关闭码)。"""
    seen, closed = [], None
    end = time.time() + timeout
    try:
        while time.time() < end:
            _, payload = ws.recv_message(timeout=max(0.5, end - time.time()))
            try:
                obj = json.loads(payload.decode('utf-8', 'replace'))
            except ValueError:
                continue
            t = obj.get('type') if isinstance(obj, dict) else None
            if t:
                seen.append(t)
            if t == stop_at:
                break
    except WSClosed as e:
        closed = e.code
    except (TimeoutError, ConnectionError, OSError):
        pass
    return seen, closed


def handshake(url, **kw):
    """握手并读一小段。返回 (状态码, 见过的 type, 关闭码)。"""
    try:
        status, ws = ws_connect(url, **kw)
    except (ConnectionError, OSError, ssl.SSLError):
        return 0, [], None
    if ws is None:
        return status, [], None
    try:
        seen, closed = ws_talk(ws)
    finally:
        ws.close()
    return status, seen, closed


def ws_url(base):
    return base.replace('https://', 'wss://').replace('http://', 'ws://')


def x509_text(der):
    fd, path = tempfile.mkstemp(suffix='.der')
    try:
        os.write(fd, der)
        os.close(fd)
        r = subprocess.run(['openssl', 'x509', '-inform', 'DER', '-in', path, '-noout', '-issuer', '-enddate', '-ext', 'subjectAltName'],
                           capture_output=True, timeout=20)
        return r.stdout.decode('utf-8', 'replace')
    finally:
        os.unlink(path)


def tls_probe(host, port, sni=None, max_version=None, timeout=10):
    """返回 (是否成功, 协商到的协议或失败原因, 证书文本)。sni=False 表示握手时不带 SNI。"""
    ctx = ssl.create_default_context()
    if max_version is not None:
        ctx.maximum_version = max_version
    try:
        sock = socket.create_connection((host, port), timeout=timeout)
        if sni is False:            # 不带 SNI：不能同时要求校验主机名，但仍然校验证书链
            ctx.check_hostname = False
            ss = ctx.wrap_socket(sock)
        else:
            ss = ctx.wrap_socket(sock, server_hostname=host if sni is None else sni)
        der = ss.getpeercert(binary_form=True)
        text = x509_text(der) if der else ''
        version = ss.version()
        ss.close()
        return True, version, text
    except ssl.SSLError as e:
        return False, '握手被拒绝（%s）' % (e.reason or 'SSL 错误'), ''
    except OSError as e:
        return False, '连接错误 %s' % e, ''


class T:
    def __init__(self):
        self.rows = []

    def add(self, name, ok, detail):
        self.rows.append({'name': name, 'ok': ok, 'detail': detail})
        print('%-4s %s\n      %s' % ('PASS' if ok is True else 'FAIL' if ok is False else 'SKIP', name, detail), flush=True)


def main():
    ap = argparse.ArgumentParser(description='公网模式（域名 + HTTPS）专项检查')
    ap.add_argument('--control', default='', help='控制台地址，默认取 .env 的 PUBLIC_DOMAIN_CONTROL')
    ap.add_argument('--dev', default='', help='开发环境地址，默认取 .env 的 PUBLIC_DOMAIN_APP_DEV')
    ap.add_argument('--prod', default='', help='生产环境地址，默认取 .env 的 PUBLIC_DOMAIN_APP_PROD')
    ap.add_argument('--https-port', type=int, default=443)
    ap.add_argument('--http-port', type=int, default=80)
    ap.add_argument('--resolve-to', default='', help='把三个域名解析到这个地址')
    ap.add_argument('--insecure', action='store_true', help='不校验证书链')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--direct', default='http://127.0.0.1:42617', help='控制台直连地址（延迟对比用）')
    ap.add_argument('--idle-seconds', type=int, default=75)
    ap.add_argument('--skip-slow', action='store_true')
    ap.add_argument('--skip-login-limit', action='store_true')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    env = st.load_env(a.env_file)
    bases = [a.control or 'https://' + env.get('PUBLIC_DOMAIN_CONTROL', ''),
             a.dev or 'https://' + env.get('PUBLIC_DOMAIN_APP_DEV', ''),
             a.prod or 'https://' + env.get('PUBLIC_DOMAIN_APP_PROD', '')]
    names = [host_of(x) for x in bases]
    if not all(names):
        sys.exit('没有取到三个域名：请设置 .env 的 PUBLIC_DOMAIN_*，或用 --control / --dev / --prod 指定')
    dc, dd, dp = [with_port(x, 'https', a.https_port) for x in bases]
    # 浏览器经标准端口访问时，Origin 里不带端口；私有实例虽然监听高位端口，这里同样按不带端口来发
    oc, od, op = ['https://' + n for n in names]
    install_routing(names, a.resolve_to, a.insecure)
    t = T()
    print('=== 公网模式专项检查  %s ===' % time.strftime('%F %T'))
    print('控制台 %s\n开发环境 %s\n生产环境 %s\n解析到 %s%s' % (dc, dd, dp, a.resolve_to or '（系统解析）',
                                                   '；不校验证书链（私有实例）' if a.insecure else ''))

    def login(client):
        return client.post('/api/auth/login', {'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})

    # ---------------------------------------------------------------- A. HTTP
    print('\n--- A. HTTP：跳转、ACME 路径、默认站点 ---')
    out, ok = [], True
    for base in (dc, dd, dp):
        rr = Client(with_port(base, 'http', a.http_port)).get('/some/path?x=1', use_cookies=False)
        want = 'https://%s/some/path?x=1' % host_of(base)
        ok &= rr.status == 301 and rr.header('location') == want
        out.append('%s -> %s %s' % (host_of(base), rr.status, rr.header('location')))
    t.add('A1 HTTP 一律 301 跳转到 HTTPS（固定域名，不被 Host 头带偏）', ok, '；'.join(out))

    out, ok = [], True
    for base in (dc, dd, dp):
        rr = Client(with_port(base, 'http', a.http_port)).get('/.well-known/acme-challenge/t08-' + os.urandom(4).hex(), use_cookies=False)
        ok &= rr.status == 404
        out.append('%s -> %s' % (host_of(base), rr.status))
    t.add('A2 ACME 验证路径留在 HTTP 上（由验证目录应答 404，不跳转）', ok, '；'.join(out))

    hc = names[0]
    s1 = raw_http(hc, a.resolve_to, a.https_port, 'other.example', tls=True)
    s2 = raw_http(hc, a.resolve_to, a.https_port, '127.0.0.1:8080', tls=True)
    t.add('A3 握手带正式域名、但请求的 Host 不是正式域名时被断开', s1 == 0 and s2 == 0,
          'Host=other.example -> %s；Host=127.0.0.1:8080 -> %s' % (s1 or '连接被断开', s2 or '连接被断开'))
    s3 = raw_http(hc, a.resolve_to, a.http_port, 'other.example')
    # “直接用 IP 访问”：用 --resolve-to 指定的地址；没指定时取本机第一个非回环的 IPv4 地址，取不到就不测这一半
    my_ip = a.resolve_to or ''
    if not my_ip:
        for ip in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            if not ip[4][0].startswith('127.'):
                my_ip = ip[4][0]
                break
    if my_ip:
        s4 = raw_http(hc, a.resolve_to, a.http_port, my_ip)
    t.add('A4 HTTP 上未知域名、直接用 IP 访问时被断开', s3 == 0 and (bool(my_ip) and s4 == 0),
          'Host=other.example -> %s；Host=IP%s -> %s' % (s3 or '连接被断开', '（%s）' % my_ip if my_ip else '', (s4 or '连接被断开') if my_ip else '未测（取不到本机的 IP 地址，可用 --resolve-to 指定）'))

    # ---------------------------------------------------------------- B. TLS
    print('\n--- B. TLS：证书、协议版本、握手 ---')
    out, ok, texts = [], True, {}
    for base in (dc, dd, dp):
        good, info, text = tls_probe(host_of(base), a.https_port, sni=host_of(base))
        ok &= good
        texts[host_of(base)] = text
        out.append('%s：%s' % (host_of(base), info))
    t.add('B1 三个域名的 TLS 握手成功（按系统信任的证书链校验）', None if a.insecure else ok, '；'.join(out)
          + ('；私有实例是自签证书，这一项未校验' if a.insecure else ''))

    text = texts.get(hc, '')
    sans = re.findall(r'DNS:([^,\s]+)', text)
    t.add('B2 一张证书覆盖三个正式域名', all(n in sans for n in names), 'SAN: %s' % (', '.join(sans) or '未解析到'))
    m = re.search(r'notAfter\s*=\s*(.+)', text)
    end_dt = None
    if m:
        try:
            end_dt = time.strptime(m.group(1).strip(), '%b %d %H:%M:%S %Y GMT')
        except ValueError:
            pass
    left = (time.mktime(end_dt) - time.time()) / 86400 if end_dt else -1
    t.add('B3 证书在有效期内（自动续期前应保持 30 天以上）', None if a.insecure else left > 20,
          '到期 %s（约剩 %.0f 天）%s' % (m.group(1).strip() if m else '未解析到', left, '；私有实例的自签证书，这一项未判断' if a.insecure else ''))

    out, ok = [], True
    for label, ver, want in (('TLS 1.2', ssl.TLSVersion.TLSv1_2, True), ('TLS 1.3', ssl.TLSVersion.TLSv1_3, True),
                             ('TLS 1.1', ssl.TLSVersion.TLSv1_1, False), ('TLS 1.0', ssl.TLSVersion.TLSv1, False)):
        good, info, _ = tls_probe(hc, a.https_port, sni=hc, max_version=ver)
        out.append('%s -> %s' % (label, info if good else '被拒绝'))
        ok &= good == want
    t.add('B4 只允许 TLS 1.2 与 1.3', ok, '；'.join(out))

    good, info, _ = tls_probe(hc, a.https_port, sni='other.example')
    t.add('B5 握手不带正式域名（未知域名）时被拒绝', not good, 'SNI=other.example -> %s' % info[:100])
    good, info, _ = tls_probe(hc, a.https_port, sni=False)
    t.add('B6 直接用 IP 访问 443 时握手被拒绝', not good, '不带 SNI -> %s' % info[:100])

    # ---------------------------------------------------------------- C. 控制台
    print('\n--- C. 控制台：鉴权、实时连接、来源校验、地址改写 ---')
    protected = ['/api/conversations', '/api/pages', '/api/settings', '/api/model-profiles', '/api/tasks',
                 '/api/app/status', '/api/app/logs', '/api/control/logs', '/api/app-prod/status', '/api/app-prod/logs',
                 '/api/git/status', '/api/skills', '/api/page-access/config', '/api/projects', '/api/does-not-exist']
    bad = [p for p in protected if Client(dc).get(p, use_cookies=False).status != 401]
    t.add('C1 未登录访问受保护接口一律 401', not bad, '共 %d 个接口%s' % (len(protected), '，全部 401' if not bad else '；不是 401 的：' + '，'.join(bad)))

    stt, seen, closed = handshake(ws_url(dc) + '/', origin=oc)
    t.add('C2 未登录的实时连接拿不到数据', stt != 101 or 'connected' not in seen,
          '握手 %s；收到 %s；关闭码 %s' % (stt, seen or '无', closed))

    out, ok = [], True
    for method, path, body in (('POST', '/api/shell/debug/register', {'ip': '203.0.113.9', 'port': 9333, 'platform': 't08'}),
                               ('POST', '/api/shell/debug/heartbeat', {'ip': '203.0.113.9', 'port': 9333}),
                               ('GET', '/api/shell/debug/machines', None),
                               ('GET', '/api/app-access/policy', None),
                               ('POST', '/api/app-access/verify', {'route': '/x', 'password': 'x'})):
        rr = Client(dc).request(method, path, json_body=body, use_cookies=False)
        ok &= rr.status == 403
        out.append('%s -> %s' % (path, rr.status))
    stt, _, _ = handshake(ws_url(dc) + '/shell-debug-ws', origin=oc)
    ok &= stt == 403
    out.append('/shell-debug-ws -> %s' % stt)
    t.add('C3 调试接口与内部接口在代理层被拒绝', ok, '；'.join(out))

    out, ok = [], True
    for path in ('/api/health', '/api/auth/check', '/api/shell/config'):
        rr = Client(dc).get(path, use_cookies=False)
        ok &= rr.status == 200
        out.append('%s -> %s' % (path, rr.status))
    check = Client(dc).get('/api/auth/check', use_cookies=False).json()
    ok &= bool(check.get('authEnabled'))
    t.add('C4 免登录接口可用；控制台登录鉴权已启用', ok, '；'.join(out) + '；authEnabled=%s' % check.get('authEnabled'))

    c = Client(dc)
    r = login(c)
    setc = (r.header('set-cookie') or '').lower()
    attrs = [('Secure', 'secure' in setc), ('HttpOnly', 'httponly' in setc), ('SameSite=Lax', 'samesite=lax' in setc),
             ('不带 Domain（只属于控制台主机名）', 'domain=' not in setc)]
    t.add('C5 登录成功，Cookie 属性正确', r.status == 200 and 'self_session=' in setc and all(v for _, v in attrs),
          'HTTP %s；' % r.status + '，'.join('%s=%s' % kv for kv in attrs))
    logged_in = r.status == 200
    cookie = '; '.join('%s=%s' % kv for kv in c.cookies.items())

    rr = c.get('/api/conversations')
    t.add('C6 登录后接口正常', rr.status == 200, '/api/conversations -> HTTP %s' % rr.status)

    stt, seen, closed = handshake(ws_url(dc) + '/', cookie=cookie, origin=oc)
    t.add('C7 实时连接（WSS，根路径）：握手 101 并收到 connected', stt == 101 and 'connected' in seen,
          '握手 %s；收到 %s' % (stt, seen or '无'))

    out, ok = [], True
    for label, origin in (('开发环境域名', od), ('生产环境域名', op), ('无关站点', 'https://other.example')):
        stt, seen, _ = handshake(ws_url(dc) + '/', cookie=cookie, origin=origin)
        ok &= stt == 403 and 'connected' not in seen
        out.append('%s -> %s' % (label, stt))
    t.add('C8 实时连接的来源校验：带登录 Cookie、别的来源一律 403', ok, '；'.join(out))

    spoof = {'X-Forwarded-Host': 'other.example', 'X-Forwarded-Proto': 'http', 'X-Forwarded-For': '203.0.113.9',
             'X-Real-IP': '203.0.113.9'}
    stt, seen, _ = handshake(ws_url(dc) + '/', cookie=cookie, origin='https://other.example', headers=spoof)
    t.add('C9 客户端伪造转发头绕不过来源校验', stt == 403 and 'connected' not in seen,
          'Origin 与 X-Forwarded-Host 同为 other.example -> %s（转发头已被公网入口覆盖）' % stt)

    if logged_in:
        # 探针用“给不存在的页面设置访问密码”：来源校验放行时，接口也会因为密码不合规返回 400，不会改动任何数据
        probe = ('PUT', '/api/pages/t08-does-not-exist/access-password', {'password': 'x'})
        c2 = Client(dc)
        login(c2)
        cookie2 = '; '.join('%s=%s' % kv for kv in c2.cookies.items())
        own = {'Cookie': cookie2}
        rr = c2.request(*probe[:2], json_body=probe[2], use_cookies=False,
                        extra_headers=dict(own, Origin=od, **{'Sec-Fetch-Site': 'same-site'}))
        cross_status = rr.status
        cross = cross_status == 403
        still = c2.get('/api/conversations', use_cookies=False, extra_headers=own).status == 200
        rr = c2.request(*probe[:2], json_body=probe[2], use_cookies=False,
                        extra_headers=dict(own, Origin=oc, **{'Sec-Fetch-Site': 'same-origin'}))
        same_status = rr.status
        same = same_status == 400
        rr = c2.post('/api/auth/logout', use_cookies=False, extra_headers=dict(own, Origin=oc, **{'Sec-Fetch-Site': 'same-origin'}))
        gone = c2.get('/api/conversations', use_cookies=False, extra_headers=own).status == 401
        t.add('C10 写请求的来源校验；退出登录后会话失效', cross and still and same and gone,
              '同站点其他来源的写请求 -> %s（应为 403）；之后会话仍有效=%s；控制台自己的写请求到达接口 -> %s（400 = 已到达接口，因密码不合规被拒）；退出后旧 Cookie -> 401=%s'
              % (cross_status, still, same_status, gone))

        # 浏览器会带“接受压缩”的请求头；上游一旦压缩，代理层的地址改写就匹配不到明文，所以两种请求头都验证
        cfg = c.get('/api/config', extra_headers={'Accept-Encoding': 'gzip, deflate, br, zstd'})
        data = cfg.json()
        body = cfg.body.decode('utf-8', 'replace')
        data2 = c.get('/api/config').json()      # 不带压缩请求头的同一次请求，作为对照
        leaks = [w for w in ('127.0.0.1', 'localhost', '5378', '8081', '8082', 'http://') if w in body]
        t.add('C11 /api/config 返回正式域名，不含内部地址',
              data.get('appExternalUrl') == od and data.get('appProdExternalUrl') == op and data2 == data and not leaks,
              'appExternalUrl=%s；appProdExternalUrl=%s；响应里的内部地址：%s；带压缩请求头时结果相同=%s'
              % (data.get('appExternalUrl'), data.get('appProdExternalUrl'), leaks or '无', data2 == data))
    else:
        for n in ('C10 写请求的来源校验；退出登录后会话失效', 'C11 /api/config 返回正式域名，不含内部地址'):
            t.add(n, False, '登录失败，未能检查')

    payload = json.dumps({'pad': 'x' * (1500 * 1024)}).encode()
    rr = Client(dc).post('/api/auth/logout', json_body=None, body=payload, use_cookies=False,
                         extra_headers={'Content-Type': 'application/json'})
    t.add('C12 大请求体可到达上游', rr.status == 200, '1.5 MB 请求体 -> HTTP %s（413 表示被体积上限拦下）' % rr.status)

    home = Client(dc).get('/', use_cookies=False)
    html = home.body.decode('utf-8', 'replace')
    asset = re.search(r'(?:src|href)="(/assets/[^"]+)"', html)
    cc_asset = Client(dc).get(asset.group(1), use_cookies=False).header('cache-control') if asset else ''
    t.add('C13 静态资源缓存头', bool(asset) and 'immutable' not in (home.header('cache-control') or '') and 'immutable' in cc_asset,
          '入口 HTML: %s；%s: %s' % (home.header('cache-control') or '无 Cache-Control', asset.group(1) if asset else '未找到构建产物',
                                   cc_asset or '无'))

    out, ok = [], True
    for path in ('/projects/abc', '/chat/t08', '/visual-edit/t08'):
        rr = Client(dc).get(path, use_cookies=False)
        ok &= rr.status == 200 and 'text/html' in rr.header('content-type')
        out.append('%s -> %s' % (path, rr.status))
    t.add('C14 前端路由直接打开 / 刷新（返回入口页）', ok, '；'.join(out))

    insecure_refs = [x for x in re.findall(r'\b(?:src|href)="([^"]+)"', html) if x.startswith('http://')]
    t.add('C15 入口页没有 HTTP 明文资源', not insecure_refs, '明文地址：%s' % (insecure_refs or '无'))

    # 构建产物所在的 location 里另写了 proxy_hide_header，不再继承站点级的指令：那里也要单独确认
    asset_resp = Client(dc).get(asset.group(1), use_cookies=False) if asset else None
    asset_xpb = asset_resp.header('x-powered-by') if asset_resp else '（未找到构建产物）'
    hsts = home.header('strict-transport-security') or ''
    t.add('C16 响应头：不暴露版本与框架标识；未发 HSTS',
          not re.search(r'\d+\.\d+', home.header('server') or '') and not home.header('x-powered-by') and not hsts and not asset_xpb,
          'Server=%r；X-Powered-By=%r（构建产物 %s）；HSTS=%r'
          % (home.header('server'), home.header('x-powered-by'), asset_xpb or '无', hsts or '（未发）'))

    # ---------------------------------------------------------------- D. 授权流程与开发环境
    # 流程：应用域名（未授权）→ 控制台 /__devforge/entry-dev|entry-prod/<原路径> → 应用域名 /__devforge/auth/<原路径>?devforge_token=… → 原路径
    # 这个应用主机名对应的控制台入口路径：开发环境 entry-dev，生产环境 entry-prod
    def entry_kind(base):
        return 'entry-prod' if host_of(base) == names[2] else 'entry-dev'
    def entry_of(base, path):
        """未授权地请求应用域名上的 path，返回跳转目标（应当是控制台的授权入口）。"""
        return Client(base).get(path, use_cookies=False)

    def dance(base, path, console_cookie=None):
        """走一遍授权跳转。返回 (各步结果, 应用主机名上的授权 Cookie 值)。console_cookie 为空时模拟未登录的控制台。"""
        steps, cookie = [], ''
        r1 = entry_of(base, path)
        steps.append(('①未授权访问', r1.status == 302 and r1.header('location') == '%s/__devforge/%s%s' % (oc, entry_kind(base), path), r1.header('location')))
        target = urllib.parse.urlsplit(r1.header('location'))
        r2 = Client(dc).get(('' if target.path.startswith('/') else '/') + target.path + (('?' + target.query) if target.query else ''),
                            use_cookies=False, extra_headers={'Cookie': console_cookie} if console_cookie else {})
        loc = r2.header('location')
        # 查询串按解析后的参数比较：控制端跳转时会把它按标准方式重新编码（例如 https:// 变成 https%3A%2F%2F），含义不变
        want_q = urllib.parse.parse_qs(urllib.parse.urlsplit(path).query)
        got_q = urllib.parse.parse_qs(urllib.parse.urlsplit(loc).query)
        got_q.pop('devforge_token', None)
        steps.append(('②控制台入口', r2.status == 302 and loc.startswith('%s/__devforge/auth%s?' % (oof(base), path.split('?')[0]))
                      and 'devforge_token=' in loc and got_q == want_q
                      and urllib.parse.urlsplit(loc).scheme + '://' + urllib.parse.urlsplit(loc).netloc == oof(base), loc[:110]))
        if console_cookie:
            u = urllib.parse.urlsplit(loc)
            token = urllib.parse.parse_qs(u.query).get('devforge_token', [''])[0]
            steps.append(('③令牌不出现在控制台地址里、不带控制台 Cookie', bool(token) and not r2.header('set-cookie'), ''))
            r3 = Client(base).get(u.path + ('?' + u.query if u.query else ''), use_cookies=False)
            # 应用主机名这时会发两个 Cookie：devforge_access（授权）和 devforge_console（只是控制台的公开地址，不是凭据；TASK-11-CLOSE 起）。
            # 按名字取授权的那一个：以前按“第一条 Set-Cookie”取，取到的是后发的 devforge_console
            sc = r3.cookie_header('devforge_access')
            lowered = sc.lower()
            cookie = sc.split(';', 1)[0] if sc else ''
            back = urllib.parse.urlsplit(r3.header('location'))
            attrs = cookie.startswith('devforge_access=') and all(x in lowered for x in ('secure', 'httponly', 'samesite=lax', 'path=/')) and 'domain=' not in lowered
            steps.append(('④换发授权 Cookie 并跳回原路径', r3.status == 302 and back.path == path.split('?')[0]
                          and urllib.parse.parse_qs(back.query) == want_q and attrs,
                          '%s；Cookie 属性: %s' % (r3.header('location'), '，'.join(x.strip() for x in sc.split(';')[1:]) if sc else '无')))
            r4 = Client(base).get(u.path + ('?' + u.query if u.query else ''), use_cookies=False)
            steps.append(('⑤同一个令牌再用一次被拒', r4.status == 401 and not r4.header('set-cookie'), 'HTTP %s' % r4.status))
        return steps, cookie

    print('\n--- D. 授权流程与开发环境 ---')
    out, ok = [], True
    for path in ('/', '/todo-list', '/@vite/client', '/src/App.vue', '/api/app/health', '/api/todo/tasks'):
        rr = entry_of(dd, path)
        good = rr.status == 302 and rr.header('location') == '%s/__devforge/entry-dev%s' % (oc, path)
        ok &= good
        out.append('%s -> %s' % (path, rr.status if good else '%s %s' % (rr.status, rr.header('location'))))
    t.add('D1 开发环境未授权时拿不到任何内容：页面、源码、接口都转到授权入口', ok, '；'.join(out))
    stt, seen, _ = handshake(ws_url(dd) + '/', protocols=['vite-hmr'], origin=od)
    t.add('D2 未授权的 HMR 连接建立不起来', stt != 101 or 'connected' not in seen, '握手 %s' % stt)

    steps, dev_cookie = dance(dd, '/todo-list?cocreate=1&parentOrigin=%s' % oc, cookie)
    for name, good, detail in steps:
        t.add('D3 授权流程（%s）' % name, good, detail[:200])
    rr = entry_of(dd, '/')
    r2 = Client(dc).get(urllib.parse.urlsplit(rr.header('location')).path, use_cookies=False)
    t.add('D4 控制台未登录时，授权入口只回到控制台首页（登录页），不发任何东西', r2.status == 302 and r2.header('location') == '/' and not r2.header('set-cookie'),
          'HTTP %s → %s' % (r2.status, r2.header('location')))
    loc = Client(dc).get('/__devforge/entry-dev/todo-list', use_cookies=False, extra_headers={'Cookie': cookie, 'X-Devforge-Entry': 'https://evil.example'}).header('location')
    t.add('D5 客户端伪造“回到哪个应用”的请求头无效', loc.startswith('%s/__devforge/auth/' % od), '跳转目标 %s' % (loc or '(无)')[:70])
    out, ok = [], True
    for path in ('/__devforge/check', '/__devforge/auth/x?devforge_token=abc'):
        rr = Client(dc).get(path, use_cookies=False)
        ok &= rr.status == 404
        out.append('控制台 %s -> %s' % (path, rr.status))
    for path in ('/__devforge/entry-dev/x', '/__devforge/entry-prod/x', '/__devforge/check'):
        rr = Client(dd).get(path, use_cookies=False)
        ok &= rr.status == 404
        out.append('开发环境 %s -> %s' % (path, rr.status))
    t.add('D6 授权用的内部路径只出现在该出现的主机名上', ok, '；'.join(out))

    out, ok = [], True
    for path, kind in (('/', 'html'), ('/todo-list?cocreate=1', 'html'), ('/@vite/client', 'javascript'), ('/src/App.vue', 'javascript'),
                       ('/api/app/health', 'json'), ('/api/page-access/status', 'json')):     # 平台自带的接口；应用模板里已经没有待办事项的示例接口
        rr = Client(dd).get(path, use_cookies=False, extra_headers={'Cookie': dev_cookie})
        ok &= rr.status == 200 and kind in rr.header('content-type')
        out.append('%s -> %s' % (path, rr.status))
    t.add('D7 授权后开发环境正常可用（页面、源码、接口）', ok, '；'.join(out))
    # Vite 的 HMR 连接令牌要从 /@vite/client 里取（这个版本的 Vite 要求带令牌）
    client_src = Client(dd).get('/@vite/client', use_cookies=False, extra_headers={'Cookie': dev_cookie}).body.decode('utf-8', 'replace')
    token = re.search(r'wsToken\s*=\s*"([^"]+)"', client_src)
    hmr_path = '/?token=' + token.group(1) if token else '/'
    stt, seen, _ = handshake(ws_url(dd) + hmr_path, protocols=['vite-hmr'], origin=od, headers={'Cookie': dev_cookie})
    t.add('D8 授权后 Vite HMR 的 WSS 连接（根路径）', stt == 101 and 'connected' in seen, '握手 %s；收到 %s' % (stt, seen or '无'))
    if token:
        stt, seen, _ = handshake(ws_url(dd) + '/?token=' + token.group(1), protocols=['vite-hmr'], origin=od)
        t.add('D10 有了 HMR 令牌但没有授权 Cookie，仍然连不上', stt != 101 or 'connected' not in seen, '握手 %s' % stt)
    rr = entry_of(dd, '/')
    rr2 = Client(dd).get('/', use_cookies=False, extra_headers={'Cookie': cookie})
    t.add('D11 控制台登录 Cookie 不能当作开发环境的授权', rr2.status == 302 and rr2.header('location') == rr.header('location'),
          '带着控制台 Cookie 访问 -> HTTP %s' % rr2.status)

    # ---------------------------------------------------------------- E. 生产环境
    print('\n--- E. 生产环境（默认公开；后端接口没有鉴权的应用要求控制台登录）---')
    prod = Client(dp)
    out, ok = [], True
    for path, kind in (('/', 'html'), ('/compare-counter-direct', 'html'), ('/some/deep/route', 'html'),
                       ('/api/app/health', 'json'), ('/api/pwa/manifest.json', 'json')):
        rr = prod.get(path, use_cookies=False)
        ok &= rr.status == 200 and kind in rr.header('content-type')
        out.append('%s -> %s' % (path, rr.status))
    t.add('E1 公开页面、路由刷新与基础接口（不需要控制台登录）', ok, '；'.join(out))

    phtml = prod.get('/', use_cookies=False).body.decode('utf-8', 'replace')
    passet = re.search(r'(?:src|href)="(/assets/[^"]+)"', phtml)
    passet_resp = prod.get(passet.group(1), use_cookies=False) if passet else None
    cc = passet_resp.header('cache-control') if passet_resp else ''
    vite = prod.get('/@vite/client', use_cookies=False)
    t.add('E2 构建产物长缓存；生产环境不提供 Vite 开发服务器；构建产物不暴露框架标识',
          bool(passet) and 'immutable' in cc and b'vite' not in vite.body[:400] and not passet_resp.header('x-powered-by'),
          '%s: %s；X-Powered-By=%r；/@vite/client -> HTTP %s' % (passet.group(1) if passet else '未找到构建产物', cc or '无',
                                                          passet_resp.header('x-powered-by') if passet_resp else '', vite.status))

    variants = ['/API/TODO/TASKS', '/api/todo/stats', '/api/todo/tasks/abc', '/api//todo/tasks', '/api/to%64o/tasks', '/api/todo/../todo/tasks']
    out, ok = [], True
    for method, path in [('GET', v) for v in variants] + [('POST', '/api/todo/tasks'), ('DELETE', '/api/todo/tasks/t08-does-not-exist')]:
        rr = prod.request(method, path, json_body={} if method == 'POST' else None, use_cookies=False)
        good = rr.status == 401
        ok &= good
        out.append('%s %s -> %s' % (method, path, rr.status))
    for path in ('/todo-list', '/todo-list/', '/TODO-LIST/'):
        rr = prod.get(path, use_cookies=False)
        good = rr.status == 302 and rr.header('location') == '%s/__devforge/entry-prod%s' % (oc, path)
        ok &= good
        out.append('%s -> %s' % (path, rr.status if good else '%s %s' % (rr.status, rr.header('location'))))
    t.add('E3 /todo-list 未授权时：页面转到授权入口，接口的各种写法一律 401', ok, '；'.join(out))

    steps, prod_cookie = dance(dp, '/todo-list', cookie)
    t.add('E4 /todo-list 的授权流程（与开发环境相同，Cookie 只属于生产主机名）', all(good for _, good, _ in steps) and prod_cookie and prod_cookie != dev_cookie,
          '；'.join('%s%s' % (name, '' if good else '（未通过）') for name, good, _ in steps))
    out, ok = [], True
    for path, kind in (('/todo-list', 'html'), ('/TODO-LIST/', 'html'), ('/api/app/health', 'json'), ('/API/APP/HEALTH', 'json')):
        rr = prod.get(path, use_cookies=False, extra_headers={'Cookie': prod_cookie})
        ok &= rr.status == 200 and kind in rr.header('content-type')
        out.append('%s -> %s' % (path, rr.status))
    rr = prod.request('DELETE', '/api/app/health/t08-does-not-exist', use_cookies=False, extra_headers={'Cookie': prod_cookie})
    ok &= rr.status == 404
    out.append('DELETE /api/app/health/<不存在> -> %s' % rr.status)
    t.add('E5 授权后 /todo-list 页面与接口可用（不存在的条目仍是 404，没有改动数据）', ok, '；'.join(out))
    rr = prod.get('/api/todo/tasks', use_cookies=False, extra_headers={'Cookie': dev_cookie})
    rr2 = Client(dd).get('/', use_cookies=False, extra_headers={'Cookie': prod_cookie})
    t.add('E6 一个主机名上的授权 Cookie 不能用在另一个主机名上', rr.status == 401 and rr2.status == 302,
          '开发环境的 Cookie 访问生产接口 -> %s；生产的 Cookie 访问开发环境 -> %s' % (rr.status, rr2.status))

    # ---------------------------------------------------------------- F. Cookie 隔离与延迟
    print('\n--- F. Cookie 隔离与延迟 ---')
    bad = []
    for label, base, paths in (('开发环境', dd, ('/', '/api/auth/check')), ('生产环境', dp, ('/', '/api/auth/check', '/api/page-access/status?route=/'))):
        for path in paths:
            fresh = Client(base)
            rr = fresh.get(path, use_cookies=False)
            for name in fresh.cookies:
                bad.append('%s %s 设置了 Cookie %s' % (label, path, name))
    bad = []
    for label, base, paths in (('开发环境', dd, ('/', '/api/auth/check')), ('生产环境', dp, ('/', '/api/auth/check', '/api/page-access/status?route=/'))):
        for path in paths:
            fresh = Client(base)
            fresh.get(path, use_cookies=False)
            bad += ['%s %s 设置了 Cookie %s' % (label, path, name) for name in fresh.cookies if name != 'devforge_access']
    ctrl = Client(dc)
    ctrl.get('/api/health', use_cookies=False)
    t.add('F1 应用站点不设置业务 Cookie；控制台登录 Cookie 只属于控制台主机名', not bad and 'devforge_access' not in ctrl.cookies and 'domain=' not in setc,
          '；'.join(bad) or '应用站点没有设置业务 Cookie；两种授权 Cookie 都不带 Domain，不会发往别的主机名')

    def bench(base):
        ts = []
        for _ in range(10):
            t0 = time.time()
            Client(base, timeout=5).get('/api/health', use_cookies=False)
            ts.append((time.time() - t0) * 1000)
        ts.sort()
        return sum(ts) / len(ts), ts[len(ts) // 2]
    pm, pmd = bench(dc)
    dm, dmd = bench(a.direct)
    t.add('F2 代理延迟', pm - dm < 150, '直连: 平均 %.1f ms / 中位 %.1f ms；经公网入口（含 TLS）: 平均 %.1f ms / 中位 %.1f ms' % (dm, dmd, pm, pmd))

    if logged_in and dev_cookie:
        c3 = Client(dc)
        login(c3)
        steps, cookie3 = dance(dd, '/todo-list', '; '.join('%s=%s' % kv for kv in c3.cookies.items()))
        before = Client(dd).get('/api/app/health', use_cookies=False, extra_headers={'Cookie': cookie3}).status
        c3.post('/api/auth/logout', use_cookies=False, extra_headers={'Cookie': '; '.join('%s=%s' % kv for kv in c3.cookies.items()), 'Origin': oc, 'Sec-Fetch-Site': 'same-origin'})
        after = Client(dd).get('/api/app/health', use_cookies=False, extra_headers={'Cookie': cookie3})
        t.add('F3 控制台退出登录后，它签发的应用授权随即失效', before == 200 and after.status == 302,
              '退出前 -> %s；退出后 -> %s %s' % (before, after.status, after.header('location')))

    # ---------------------------------------------------------------- G. 长连接
    print('\n--- G. 长连接 ---')
    if a.skip_slow or not logged_in:
        t.add('G1 实时连接空闲保持 %d 秒' % a.idle_seconds, None, '未测（--skip-slow 或未登录）')
    else:
        status, ws = ws_connect(ws_url(dc) + '/', cookie=cookie, origin=oc, timeout=10)
        ws_talk(ws, timeout=8)
        t0, msgs, early = time.time(), 0, ''
        # 空闲保持：这段时间不发送任何数据，只读。连接提前被断开才算失败
        while time.time() - t0 < a.idle_seconds:
            left = a.idle_seconds - (time.time() - t0)
            try:
                ws.recv_message(timeout=max(0.5, min(5, left)))     # 服务端每隔几秒会广播日志，收到也算连接正常的证据
                msgs += 1
            except WSClosed as e:
                early = '空闲 %.0f 秒后被关闭（code=%s）' % (time.time() - t0, e.code)
                break
            except TimeoutError:
                continue
            except (ConnectionError, OSError) as e:
                early = '空闲 %.0f 秒后连接出错（%s）' % (time.time() - t0, type(e).__name__)
                break
        if not early:
            # 到点后发 ping、再做关闭握手：对端回应 pong 和关闭帧，说明连接仍然可用
            try:
                ws.sock.settimeout(10)
                ws._send_frame(9, b't08')
                ws._send_frame(8, struct.pack('!H', 1000))
                while True:
                    ws.recv_message(timeout=10)                   # pong 被自动跳过；后续的消息说明连接还在；关闭帧抛 WSClosed
            except WSClosed as e:
                alive, why = e.code == 1000, '关闭码 %s' % e.code
            except (TimeoutError, ConnectionError, OSError) as e:
                alive, why = False, '%s: %s' % (type(e).__name__, str(e)[:80])
        else:
            alive, why = False, early
        ws.close()
        t.add('G1 实时连接空闲保持 %d 秒' % a.idle_seconds, alive and status == 101,
              '握手 %s；空闲期间不发送任何数据，读到 %d 条服务端消息；到点后 ping 与关闭握手正常（%s）'
              % (status, msgs, why))

    # ---------------------------------------------------------------- I. 页面资源与可视化编辑
    print('\n--- I. 页面资源与可视化编辑 ---')

    def site_resources(base, path, headers=None):
        """页面引用的图标与清单文件是否都能加载，页面有没有 HTTP 明文资源。返回 (是否都正常, 说明)。"""
        page = Client(base).get(path, use_cookies=False, extra_headers=dict(headers or {}))
        text = page.body.decode('utf-8', 'replace')
        out, ok = [], page.status == 200 and 'text/html' in page.header('content-type')
        for ref in sorted(set(re.findall(r'<link[^>]*rel="[^"]*(?:icon|manifest)[^"]*"[^>]*href="(/[^"]+)"', text))):
            # 图标按 image/*、清单按 json 判断
            kind = 'image/' if ref.endswith(('.png', '.svg', '.ico')) else 'json'
            rr = Client(base).get(ref, use_cookies=False, extra_headers=dict(headers or {}))
            good = rr.status == 200 and kind in (rr.header('content-type') or '')
            ok &= good
            out.append('%s -> %s%s' % (ref, rr.status, '' if good else '（%s）' % ((rr.header('content-type') or '无类型')[:40])))
        plain = sorted(set(x for x in re.findall(r'\b(?:src|href)="([^"]+)"', text) if x.startswith('http://') and 'w3.org' not in x))
        return ok and not plain, '页面 %s -> %s；%s；HTTP 明文引用：%s' % (
            path, page.status, '；'.join(out) or '页面没有引用图标或清单文件', plain or '无')

    ok, detail = site_resources(dc, '/')
    t.add('I1 控制台页面的图标与清单文件可加载；页面没有 HTTP 明文资源', ok, detail)
    ok, detail = site_resources(dp, '/')
    t.add('I2 生产环境页面的图标与清单文件可加载（公开访问）；页面没有 HTTP 明文资源', ok, detail)
    ok, detail = site_resources(dd, '/todo-list', {'Cookie': dev_cookie})
    t.add('I3 开发环境页面的图标与清单文件授权后可加载；页面没有 HTTP 明文资源', ok, detail)

    # 可视化编辑：控制台页面里用 iframe 打开开发环境的应用页面，应用页面用 postMessage 把选中的元素报给控制台。
    # iframe 地址的拼法见 control/frontend/src/utils/visual-edit-protocol.js 的 pageIframeUrl
    frame = '/todo-list?cocreate=1&visualEdit=1&parentOrigin=' + urllib.parse.quote(oc, safe='')
    # 浏览器加载内嵌页面时的请求头（控制台页面 → 同一站点的另一个子域名）
    nested = {'Referer': oc + '/visual-edit/t08', 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-site'}
    rr = Client(dd).get(frame, use_cookies=False, extra_headers=dict(nested, Cookie=dev_cookie))
    csp = rr.header('content-security-policy') or ''
    t.add('I4 可视化编辑的 iframe 地址：已授权时作为内嵌页面直接加载，响应头允许被嵌入',
          rr.status == 200 and 'text/html' in rr.header('content-type') and b'/@vite/client' in rr.body
          and not rr.header('x-frame-options') and 'frame-ancestors' not in csp,
          'iframe %s -> HTTP %s；含 Vite 客户端=%s；X-Frame-Options=%r；frame-ancestors=%s'
          % (frame, rr.status, b'/@vite/client' in rr.body, rr.header('x-frame-options'), '有' if 'frame-ancestors' in csp else '无'))
    steps, fresh = dance(dd, frame, cookie)
    rr2 = Client(dd).get(frame, use_cookies=False, extra_headers=dict(nested, Cookie=fresh)) if fresh else None
    t.add('I5 可视化编辑的 iframe 地址：第一次打开（还没有授权）时跳转一圈回到同一个地址，参数不丢',
          all(good for _, good, _ in steps) and bool(rr2) and rr2.status == 200 and b'/@vite/client' in rr2.body,
          '；'.join('%s%s' % (name, '' if good else '（未通过）') for name, good, _ in steps)
          + '；带着新换发的授权再打开 -> HTTP %s' % (rr2.status if rr2 else '没有换发授权'))
    rr = Client(dd).get('/src/cocreate-inspector.js', use_cookies=False, extra_headers={'Cookie': dev_cookie})
    src = rr.body.decode('utf-8', 'replace')
    t.add('I6 应用页面的可视化编辑脚本可加载，它按地址里的 parentOrigin 指定消息接收方',
          rr.status == 200 and 'javascript' in rr.header('content-type') and 'parentOrigin' in src and 'visualEdit' in src,
          '/src/cocreate-inspector.js -> HTTP %s（%d 字节）' % (rr.status, len(rr.body)))

    # 敏感文件：三个域名上都不应取到内容。控制台对未知路径会返回前端入口页（200），所以不能只看状态码，要看响应正文里有没有文件内容
    markers = (b'AUTH_PASSWORD=', b'INTERNAL_API_TOKEN=', b'PRIVATE KEY', b'SQLite format 3', b'[core]', b'ref: refs/')
    paths = ('/.env', '/.env.local', '/.git/config', '/.git/HEAD', '/data/local.db', '/local.db', '/backup.zip', '/backups/', '/etc/passwd', '/app/.env')
    out, ok = [], True
    for label, base, hdr in (('控制台', dc, {}), ('开发环境', dd, {'Cookie': dev_cookie}), ('生产环境', dp, {})):
        for path in paths:
            rr = Client(base).get(path, use_cookies=False, extra_headers=hdr)
            hit = [m.decode() for m in markers if m in rr.body]
            if hit or rr.status >= 500:
                ok = False
                out.append('%s %s -> HTTP %s%s' % (label, path, rr.status, ('，正文里有 %s' % hit) if hit else ''))
    t.add('I7 .env、.git、数据库、备份等文件经三个域名都取不到内容', ok,
          '三个域名各探测 %d 个路径，共 %d 次%s' % (len(paths), 3 * len(paths), '，都没有返回文件内容' if ok else '；' + '；'.join(out)))

    # ---------------------------------------------------------------- H. 登录限速（放最后：会让本机登录变慢）
    print('\n--- H. 登录限速 ---')
    if a.skip_login_limit:
        t.add('H1 登录接口限速', None, '未测（--skip-login-limit）')
    else:
        codes = []
        for _ in range(10):
            codes.append(Client(dc).post('/api/auth/login', {'username': 't08', 'password': 'wrong-%s' % os.urandom(4).hex()}, use_cookies=False).status)
        first401 = codes[0] == 401
        limited = 429 in codes
        after = codes.index(429) if limited else -1
        t.add('H1 登录接口限速', first401 and limited and all(x == 429 for x in codes[after:]),
              '连续 10 次错误密码 -> %s' % codes)

    failed = sum(1 for r in t.rows if r['ok'] is False)
    print('\n=== 汇总: 通过 %d，失败 %d，未测 %d ===' % (sum(1 for r in t.rows if r['ok'] is True), failed,
                                                   sum(1 for r in t.rows if r['ok'] is None)))
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'time': time.strftime('%F %T'), 'control': dc, 'dev': dd, 'prod': dp, 'rows': t.rows},
                      f, ensure_ascii=False, indent=2)
    return failed


if __name__ == '__main__':
    sys.exit(main())
