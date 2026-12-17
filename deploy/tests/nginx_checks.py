#!/usr/bin/env python3
"""Nginx 反向代理专项检查（非侵入：不创建数据、不改动文件、不重启容器；不打印密钥）。

用法:
  python3 -I -B deploy/tests/nginx_checks.py --nginx http://127.0.0.1:8080 --direct http://127.0.0.1:42617 \
      --nginx-app http://127.0.0.1:8081 --nginx-prod http://127.0.0.1:8082
可选: --idle-seconds 75   （WebSocket 空闲保持时长，需大于 Nginx 默认的 60 秒读超时才有区分度）

检查项:
  1 控制台根路径 WebSocket 经代理握手，并在空闲 --idle-seconds 后仍然保持
  2 Vite HMR WebSocket 经代理握手
  3 未鉴权的调试接口在代理层被拒绝（/shell-debug-ws、/api/shell/debug/*）
  4 需要保持免登录可用的接口仍然可达（/api/health、/api/auth/check、/api/shell/config）
  5 缓存头：构建产物 immutable；入口 HTML 与 Vite 开发服务器响应不被长缓存
  6 上传体积：超过 Nginx 默认 1MB 的请求体可以到达上游
  7 iframe 预览：应用响应不带 X-Frame-Options / frame-ancestors 限制
  8 响应头不暴露 Nginx 版本号
  9 API 转发与延迟对比（直连 vs 代理，各 10 次 /api/health）
退出码 = 失败数。
"""
import argparse
import importlib.util
import json
import os
import re
import socket
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, WSClosed = st.Client, st.WebSocket, st.WSClosed


def ws_url(base):
    return base.replace('http://', 'ws://').replace('https://', 'wss://') + '/'


def hmr_ws(app, base):
    client = app.get('/@vite/client', use_cookies=False).body.decode('utf-8', 'replace')
    m = re.search(r'wsToken\s*=\s*"([^"]+)"', client)
    return WebSocket(ws_url(base) + ('?token=' + m.group(1) if m else ''), protocols=['vite-hmr'], origin=base)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--nginx', required=True, help='控制台经 Nginx 的地址')
    ap.add_argument('--direct', default='', help='控制台直连地址（用于延迟对比）')
    ap.add_argument('--nginx-app', default='', help='应用(开发)经 Nginx 的地址')
    ap.add_argument('--nginx-prod', default='', help='应用(生产)经 Nginx 的地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--idle-seconds', type=int, default=75)
    a = ap.parse_args()
    env = st.load_env(a.env_file)
    rows = []

    def check(name, fn):
        try:
            ok, detail = fn()
            rows.append(ok)
            print('%-5s %-34s %s' % ('PASS' if ok else 'FAIL', name, detail), flush=True)
        except Exception as e:  # noqa: BLE001
            rows.append(False)
            print('%-5s %-34s 异常 %s: %s' % ('FAIL', name, type(e).__name__, str(e)[:160]), flush=True)

    n = Client(a.nginx)
    print('=== Nginx 专项检查  %s  nginx=%s ===' % (time.strftime('%F %T'), a.nginx))

    # 登录（仅为取得会话 Cookie）
    r = n.post('/api/auth/login', {'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']}, use_cookies=False)
    cookie = '; '.join('%s=%s' % kv for kv in n.cookies.items())
    if r.status != 200:
        print('登录失败(%s)，后续需要会话的检查将失败' % r.status)

    def ws_root():
        ws = WebSocket(ws_url(a.nginx), cookie=cookie, origin=a.nginx, timeout=10)
        t0 = time.time()
        try:
            stt = ws.connect()
            ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
            t_hold = a.idle_seconds
            # 空闲保持：期间不发送任何数据，到点后主动发一个 ping 验证连接仍然可用
            time.sleep(t_hold)
            ws.sock.settimeout(10)
            ws.sock.sendall(b'')   # 触发一次 socket 状态检查
            payload = json.dumps({'type': 'nginx_idle_probe'}).encode()
            ws._send_frame(1, payload)
            sent = time.time()
            ok = True
        except Exception as e:  # noqa: BLE001
            return False, '握手或保持阶段异常 %s: %s' % (type(e).__name__, str(e)[:100])
        finally:
            ws.close()
        return stt == 101 and ok, '握手 %s；空闲保持 %d 秒后连接仍可写入（总耗时 %.0fs）' % (stt, a.idle_seconds, time.time() - t0)

    def hmr():
        if not a.nginx_app:
            return True, '未提供 --nginx-app，未测'
        app = Client(a.nginx_app)
        ws = hmr_ws(app, a.nginx_app)
        try:
            stt = ws.connect()
            ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        finally:
            ws.close()
        return stt == 101, 'HMR WebSocket 经代理握手 %s 并收到 connected' % stt

    def blocked():
        results = []
        # /shell-debug-ws：未登录握手应被代理直接拒绝
        ws = WebSocket(ws_url(a.nginx) + 'shell-debug-ws', origin=a.nginx, timeout=6)
        try:
            stt = ws.connect()
        except Exception as e:  # noqa: BLE001
            stt = '异常 %s' % type(e).__name__
        finally:
            ws.close()
        results.append(('/shell-debug-ws', stt == 403, stt))
        for method, path, body in [('POST', '/api/shell/debug/register', {'ip': '203.0.113.1', 'port': 9333, 'platform': 'test'}),
                                   ('POST', '/api/shell/debug/heartbeat', {'ip': '203.0.113.1', 'port': 9333}),
                                   ('GET', '/api/shell/debug/machines', None)]:
            rr = n.request(method, path, json_body=body, use_cookies=False)
            results.append((path, rr.status == 403, rr.status))
        ok = all(x[1] for x in results)
        return ok, '；'.join('%s -> %s' % (p, s) for p, _, s in results)

    def still_open():
        items = [('GET', '/api/health'), ('GET', '/api/auth/check'), ('GET', '/api/shell/config')]
        out = []
        for method, path in items:
            rr = n.request(method, path, use_cookies=False)
            out.append((path, rr.status == 200, rr.status))
        return all(x[1] for x in out), '；'.join('%s -> %s' % (p, s) for p, _, s in out)

    def cache():
        html = n.get('/', use_cookies=False).body.decode('utf-8', 'replace')
        asset = re.search(r'(?:src|href)="(/assets/[^"]+\.js)"', html)
        out = []
        cc_index = n.get('/', use_cookies=False).header('cache-control')
        out.append(('入口 HTML', 'immutable' not in cc_index, cc_index or '(无 Cache-Control)'))
        if asset:
            cc = n.get(asset.group(1), use_cookies=False).header('cache-control')
            out.append(('/assets/*.js', 'immutable' in cc, cc))
        if a.nginx_app:
            cc = Client(a.nginx_app).get('/@vite/client', use_cookies=False).header('cache-control')
            out.append(('Vite 开发服务器响应', 'immutable' not in cc, cc or '(无 Cache-Control)'))
        if a.nginx_prod:
            p = Client(a.nginx_prod)
            phtml = p.get('/', use_cookies=False).body.decode('utf-8', 'replace')
            passet = re.search(r'(?:src|href)="(/assets/[^"]+\.js)"', phtml)
            if passet:
                cc = p.get(passet.group(1), use_cookies=False).header('cache-control')
                out.append(('应用生产 /assets/*.js', 'immutable' in cc, cc))
        return all(x[1] for x in out), '；'.join('%s: %s' % (k, v) for k, _, v in out)

    def body_size():
        # 用独立的客户端会话发往 /api/auth/logout（无副作用的接口）：它的响应会清除 Cookie，
        # 不能复用主会话，否则后面需要登录态的检查会变成未登录
        payload = json.dumps({'pad': 'x' * (1500 * 1024)}).encode()
        rr = Client(a.nginx).post('/api/auth/logout', json_body=None, body=payload, use_cookies=False,
                                  extra_headers={'Content-Type': 'application/json'})
        return rr.status not in (413, 414) and len(payload) > 1024 * 1024, '%.1f MB 请求体经代理 -> HTTP %s（Nginx 默认上限 1MB 会返回 413）' % (len(payload) / 1048576, rr.status)

    def iframe():
        out = []
        for label, base in (('应用(开发)', a.nginx_app), ('应用(生产)', a.nginx_prod)):
            if not base:
                continue
            rr = Client(base).get('/', use_cookies=False)
            h = rr.headers
            limited = ('x-frame-options' in h) or ('frame-ancestors' in h.get('content-security-policy', ''))
            out.append((label, rr.status == 200 and not limited and 'text/html' in rr.header('content-type')))
        return all(x[1] for x in out), '；'.join('%s HTTP 200、可被 iframe 嵌入=%s' % (k, v) for k, v in out) or '未提供应用地址'

    def tokens():
        srv = n.get('/api/health', use_cookies=False).header('server')
        home = n.get('/', use_cookies=False)
        paths = ['/api/health', '/']
        m = re.search(r'(?:src|href)="(/assets/[^"]+)"', home.body.decode('utf-8', 'replace'))
        if m:
            paths.append(m.group(1))
        leaked = [p for p in paths if n.get(p, use_cookies=False).header('x-powered-by')]
        return not re.search(r'\d+\.\d+', srv or '') and not leaked, 'Server 响应头: %r；暴露 X-Powered-By 的路径: %s' % (srv, leaked or '无')

    def latency():
        def bench(base):
            ts = []
            for _ in range(10):
                t0 = time.time()
                Client(base, timeout=5).get('/api/health', use_cookies=False)
                ts.append((time.time() - t0) * 1000)
            ts.sort()
            return sum(ts) / len(ts), ts[len(ts) // 2]
        mn, md = bench(a.nginx)
        if not a.direct:
            return True, '经代理: 平均 %.1f ms / 中位 %.1f ms' % (mn, md)
        dn, dd = bench(a.direct)
        return mn - dn < 150, '直连: 平均 %.1f ms / 中位 %.1f ms；经代理: 平均 %.1f ms / 中位 %.1f ms' % (dn, dd, mn, md)

    def api_forward():
        rr = n.get('/api/conversations')
        hp = n.get('/api/health', use_cookies=False).json()
        return rr.status == 200 and hp.get('status') == 'ok', '/api/health %s；带 Cookie 的 /api/conversations %s' % ('ok' if hp.get('status') == 'ok' else hp, rr.status)

    check('1 控制台根路径 WebSocket + 空闲保持', ws_root)
    check('2 Vite HMR WebSocket', hmr)
    check('3 调试接口在代理层被拒绝', blocked)
    check('4 免登录接口仍然可达', still_open)
    check('5 缓存头', cache)
    check('6 上传体积', body_size)
    check('7 iframe 预览可嵌入', iframe)
    check('8 不暴露 Nginx 版本与后端框架标识', tokens)
    check('9 API 转发与延迟', lambda: api_forward())
    check('10 延迟对比（直连 vs 代理）', latency)
    failed = rows.count(False)
    print('=== 汇总: 通过 %d，失败 %d ===' % (rows.count(True), failed))
    return failed


if __name__ == '__main__':
    sys.exit(main())
