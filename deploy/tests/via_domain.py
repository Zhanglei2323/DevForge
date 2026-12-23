#!/usr/bin/env python3
"""让现有的回归脚本经正式域名运行（TASK-08）。被测脚本本身不改。

  python3 -I -B deploy/tests/via_domain.py [--via 127.0.0.1|<服务器公网 IP>] <脚本> [参数…]
  例（域名取自 .env 的 PUBLIC_DOMAIN_*，下面是文档里用的示例域名）：
  python3 -I -B deploy/tests/via_domain.py deploy/tests/selfsystem_test.py --label 公网域名 \\
          --control https://console.example.com --app https://dev.example.com --app-prod https://app.example.com

做三件事：
  1. 把三个正式域名解析到 --via 指定的地址（默认 127.0.0.1，即本机的 Nginx；指定公网 IP 时相当于从本机经公网地址访问）；
  2. 用控制台账号登录，走一遍“授权跳转”拿到开发环境主机名上的授权 Cookie（另开一个会话，不和被测脚本共用）；
  3. 在套接字发送层给发往开发环境域名的每个请求补上这个 Cookie（HTTP 请求与 WebSocket 握手都适用），然后运行脚本。

为什么需要它：开发环境整站要求控制台登录后的授权（见 deploy/README.md“公网访问”）。浏览器会自动完成那几跳跳转并带上 Cookie，
脚本不会——不补 Cookie 的话，所有发往开发环境域名的请求都会被 302 到授权入口。生产环境里要求登录的应用（/todo-list）同理，
需要时由被测脚本自己走授权流程（nginx_public_checks.py、task05_real_test.py 里已有）。

只适合“不改业务数据”或“自带测试数据与清理”的脚本；被测脚本的退出码原样返回。
输出不包含 Cookie 值、密码或令牌。
"""
import importlib.util
import os
import re
import runpy
import socket
import ssl
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    argv = sys.argv[1:]
    via = '127.0.0.1'
    if argv and argv[0] == '--via':
        via = argv[1]
        argv = argv[2:]
    if not argv:
        sys.exit(__doc__)
    script = os.path.abspath(argv[0])
    env = {}
    with open(os.path.join(ROOT, '.env'), encoding='utf-8') as f:
        for line in f:
            m = re.match(r'\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$', line)
            if m:
                env[m.group(1)] = m.group(2).strip().strip('"\'')
    for key in ('PUBLIC_DOMAIN_CONTROL', 'PUBLIC_DOMAIN_APP_DEV', 'PUBLIC_DOMAIN_APP_PROD', 'AUTH_USERNAME', 'AUTH_PASSWORD'):
        if not env.get(key):
            sys.exit('.env 里没有 %s：还没有启用公网访问（见 deploy/README.md）' % key)
    dc = 'https://' + env['PUBLIC_DOMAIN_CONTROL']
    dd = 'https://' + env['PUBLIC_DOMAIN_APP_DEV']
    names = [urllib.parse.urlsplit(x).hostname for x in (dc, dd, 'https://' + env['PUBLIC_DOMAIN_APP_PROD'])]

    checks = load('nginx_public_checks', os.path.join(HERE, 'nginx_public_checks.py'))
    checks.install_routing(names, via, False)
    st = load('selfsystem_test_runner', os.path.join(HERE, 'selfsystem_test.py'))

    # 走一遍授权：开发环境（未授权）→ 控制台入口 → 开发环境换发 Cookie
    c = st.Client(dc)
    r = c.post('/api/auth/login', {'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
    if r.status == 429:
        sys.exit('控制台登录被限速（一分钟内登录次数太多），过一分钟再试')
    if r.status != 200:
        sys.exit('控制台登录失败（HTTP %s），不运行测试' % r.status)
    console_cookie = '; '.join('%s=%s' % kv for kv in c.cookies.items())
    r1 = st.Client(dd).get('/todo-list')
    loc = r1.header('location')
    u = urllib.parse.urlsplit(loc)
    if r1.status != 302 or not u.path.startswith('/__devforge/entry'):
        sys.exit('开发环境没有转到授权入口（HTTP %s），不运行测试' % r1.status)
    r2 = st.Client(dc).get(u.path, use_cookies=False, extra_headers={'Cookie': console_cookie})
    u2 = urllib.parse.urlsplit(r2.header('location') or '')
    if r2.status != 302 or not u2.path.startswith('/__devforge/auth'):
        sys.exit('控制台没有签发授权（HTTP %s），不运行测试' % r2.status)
    r3 = st.Client(dd).get(u2.path + '?' + u2.query)
    access = (r3.header('set-cookie') or '').split(';', 1)[0]
    if r3.status != 302 or not access.startswith('devforge_access='):
        sys.exit('开发环境没有换发授权 Cookie（HTTP %s），不运行测试' % r3.status)
    print('[运行器] 域名解析到 %s；开发环境授权已取得（只发给 %s）' % (via, names[1]), flush=True)

    dev_host = names[1].encode()
    # 普通套接字与 TLS 套接字的 sendall 不是同一个实现（TLS 的走 _sslobj.write），必须各自保存、各自调用原来的实现；
    # 让 TLS 套接字去调普通套接字的实现，等于把明文写进 TLS 连接。
    real_plain, real_tls = socket.socket.sendall, ssl.SSLSocket.sendall

    def hook(real):
        def sendall(self, data, *a, **kw):
            # 每个请求都处理（长连接上的第二个请求同样需要）。请求头里的 Host 是开发环境时补上 Cookie：已有 Cookie 头则合并，已带授权的不重复。
            # 不能按对象 id 记“这个连接处理过了”：已关闭套接字的 id 会被新连接复用。
            if isinstance(data, (bytes, bytearray)) and data[:4] in (b'GET ', b'POST', b'PUT ', b'DELE', b'PATC', b'HEAD'):
                head, sep, rest = bytes(data).partition(b'\r\n\r\n')
                if sep and re.search(rb'(?im)^Host:\s*' + re.escape(dev_host) + rb'(?::\d+)?\s*$', head) and b'devforge_access=' not in head:
                    if re.search(rb'(?im)^Cookie:', head):
                        head = re.sub(rb'(?im)^(Cookie:[^\r]*)', lambda m: m.group(1) + b'; ' + access.encode(), head, count=1)
                    else:
                        head += b'\r\nCookie: ' + access.encode()
                    data = head + sep + rest
            return real(self, data, *a, **kw)
        return sendall

    socket.socket.sendall = hook(real_plain)
    ssl.SSLSocket.sendall = hook(real_tls)
    sys.argv = [script] + argv[1:]
    sys.path.insert(0, os.path.dirname(script))
    try:
        runpy.run_path(script, run_name='__main__')
    except SystemExit as e:
        # 被测脚本用 sys.exit(码) 结束：恢复 sendall 之后按它的退出码退出
        code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
        raise SystemExit(code)
    finally:
        socket.socket.sendall, ssl.SSLSocket.sendall = real_plain, real_tls
        # 运行结束：退出运行器自己那次控制台登录，它签发的开发环境授权随之失效（被测脚本自己的登录由脚本自己处理）
        try:
            c.post('/api/auth/logout')
        except Exception:  # noqa: BLE001
            pass


if __name__ == '__main__':
    main()
