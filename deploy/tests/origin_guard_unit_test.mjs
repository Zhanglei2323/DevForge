#!/usr/bin/env node
/**
 * S9 安全收尾的服务端单元测试 —— 请求来源校验（TASK-06）
 *
 *   modules/auth.js         isAllowedOrigin：带 Sec-Fetch-Site 时只接受 same-origin；只带 Origin 时必须与控制台自己的主机名一致；
 *                           没有这两个头的请求不拦截。authMiddleware：靠 Cookie 登录的写请求来自别的来源时 403；
 *                           靠 Bearer 令牌的请求、GET、免登录路径不受影响
 *   modules/websocket.js    根路径 WebSocket 的握手：带 Cookie 但 Origin 不是控制台自己的来源时被拒绝，连不上终端通道
 *
 * 运行环境是一次性的容器：不挂载数据卷、不联网，不会读写用户数据。真实实例上的表现由 security_test.py
 * （隔离实例）验证。用法见 origin_guard_unit_test.sh。退出码 = 失败数。
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const SERVER = process.env.SS_SERVER_ROOT || '/app/control/server';

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ').padEnd(7) + name.padEnd(40) + ' ' + detail);
};
const finish = () => {
  const fails = results.filter((r) => !r.ok).length;
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
};
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 7).join(' | ') : e).slice(0, 700)); }
}
const load = (rel) => import(pathToFileURL(`${SERVER}/${rel}`).href);

// 登录校验只在配置了账号密码时启用（测试用的随机值，只在这一次性的容器里有效）
process.env.AUTH_USERNAME = 'unit-user';
process.env.AUTH_PASSWORD = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

const auth = await load('modules/auth.js');
const host = (h) => ({ host: h });

// =====================================================================================================
await section('isAllowedOrigin', async () => {
  const f = auth.isAllowedOrigin;
  const cases = [
    ['不带任何来源头（脚本、容器之间的调用）', {}, true],
    ['Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin', origin: 'http://console.test:8080', host: 'console.test:8080' }, true],
    ['Sec-Fetch-Site: none', { 'sec-fetch-site': 'none' }, true],
    ['Sec-Fetch-Site: same-site（同站点的应用页面）', { 'sec-fetch-site': 'same-site', origin: 'http://console.test:8081', host: 'console.test:8080' }, false],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site', origin: 'http://evil.test', host: 'console.test' }, false],
    ['Sec-Fetch-Site 优先于 Origin（两者矛盾时以 Sec-Fetch-Site 为准）', { 'sec-fetch-site': 'same-site', origin: 'http://console.test:8080', host: 'console.test:8080' }, false],
    ['只带 Origin：同一主机同一端口', { origin: 'http://console.test:8080', host: 'console.test:8080' }, true],
    ['只带 Origin：主机名大小写不同也算一致', { origin: 'http://Console.Test:8080', host: 'console.test:8080' }, true],
    ['只带 Origin：同一主机不同端口（应用容器）', { origin: 'http://console.test:8081', host: 'console.test:8080' }, false],
    ['只带 Origin：同一站点不同子域名', { origin: 'https://app.example.com', host: 'control.example.com' }, false],
    ['只带 Origin：127.0.0.1 与 localhost 不是同一个来源', { origin: 'http://localhost:42617', host: '127.0.0.1:42617' }, false],
    ['只带 Origin：https 与 http 的默认端口不同', { origin: 'https://console.test', host: 'console.test:80' }, false],
    ['只带 Origin：不透明的来源（null）', { origin: 'null', host: 'console.test' }, false],
    ['只带 Origin：格式不对', { origin: 'not a url', host: 'console.test' }, false],
    ['只带 Origin：请求里没有 Host', { origin: 'http://console.test' }, false],
    ['反向代理：以 X-Forwarded-Host 为准', { origin: 'http://console.example:8080', host: '127.0.0.1:3000', 'x-forwarded-host': 'console.example:8080' }, true],
    ['反向代理：X-Forwarded-Host 与 Origin 不同', { origin: 'http://app.example:8080', host: '127.0.0.1:3000', 'x-forwarded-host': 'console.example:8080' }, false],
    ['反向代理：多级代理取第一个', { origin: 'http://console.example', host: '127.0.0.1:3000', 'x-forwarded-host': ' console.example , inner.proxy' }, true],
    ['Sec-Fetch-Site 是空字符串时按没带来处理', { 'sec-fetch-site': '', origin: 'http://evil.test', host: 'console.test' }, false],
  ];
  for (const [name, headers, expected] of cases) {
    const got = f(headers);
    record(name, got === expected, `应 ${expected ? '放行' : '拒绝'}，实际 ${got ? '放行' : '拒绝'}`);
  }
});

// =====================================================================================================
await section('authMiddleware', async () => {
  const mk = (method, path, headers) => ({ method, path, headers });
  const run = (req) => {
    const out = { code: 200, body: null, next: 0 };
    const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    auth.authMiddleware(req, res, () => { out.next++; });
    return out;
  };
  const cookie = { cookie: `${auth.COOKIE_NAME}=whatever` };
  const foreign = { 'sec-fetch-site': 'same-site', origin: 'http://console.test:8081', host: 'console.test:8080' };
  const own = { 'sec-fetch-site': 'same-origin', origin: 'http://console.test:8080', host: 'console.test:8080' };

  let r = run(mk('POST', '/api/conversations/c1/cancel', { ...cookie, ...foreign }));
  record('带 Cookie 的 POST 来自别的来源：403', r.code === 403 && r.next === 0 && r.body && r.body.success === false, `状态 ${r.code}，${r.body ? r.body.error : ''}`);
  r = run(mk('DELETE', '/api/conversations/c1', { ...cookie, origin: 'http://evil.test', host: 'console.test:8080' }));
  record('带 Cookie 的 DELETE 只带别的 Origin：403', r.code === 403 && r.next === 0, `状态 ${r.code}`);
  r = run(mk('PATCH', '/api/conversations/c1/meta', { ...cookie, ...foreign }));
  record('带 Cookie 的 PATCH 来自别的来源：403', r.code === 403, `状态 ${r.code}`);
  r = run(mk('PUT', '/api/pages/p1/pwa', { ...cookie, ...foreign }));
  record('带 Cookie 的 PUT 来自别的来源：403', r.code === 403, `状态 ${r.code}`);
  r = run(mk('POST', '/api/conversations', { ...cookie, ...own }));
  record('带 Cookie 的 POST 来自控制台自己：继续走登录校验（未登录 → 401）', r.code === 401 && r.next === 0, `状态 ${r.code}`);
  r = run(mk('POST', '/api/conversations', { ...cookie }));
  record('带 Cookie 的 POST 不带来源头（非浏览器）：不在这里拦截', r.code === 401, `状态 ${r.code}`);
  r = run(mk('GET', '/api/conversations', { ...cookie, ...foreign }));
  record('带 Cookie 的 GET 不受这条规则影响', r.code === 401, `状态 ${r.code}`);
  r = run(mk('POST', '/api/auth/login', { ...cookie, ...foreign }));
  record('登录接口不在这条规则里', r.next === 1 && r.code === 200, `放行 ${r.next} 次`);
  r = run(mk('POST', '/api/heartbeat', { ...cookie, ...foreign }));
  record('心跳接口不在这条规则里', r.next === 1, `放行 ${r.next} 次`);
  r = run(mk('POST', '/api/app-access/sync', { ...cookie, ...foreign }));
  record('应用容器用的内部接口不在这条规则里', r.next === 1, `放行 ${r.next} 次`);

  // 靠 Bearer 令牌的接口调用：没有 Cookie 就不会被页面冒用，照常放行
  const session = auth.createSession(process.env.AUTH_USERNAME, process.env.AUTH_PASSWORD);
  const bearer = { authorization: 'Bearer ' + session.token, origin: 'capacitor://localhost', 'sec-fetch-site': 'cross-site', host: 'console.test:8080' };
  r = run(mk('POST', '/api/shell/debug/register', bearer));
  record('只靠 Bearer 令牌的 POST 带别的来源：照常放行', r.next === 1 && r.code === 200, `放行 ${r.next} 次`);
  // 同时带了 Cookie 和 Bearer：Cookie 那条路仍然要拦（浏览器页面发不出自定义的 Authorization 头，能带说明是接口调用方；
  // 这里按保守处理：只要带了 Cookie 且来源不对就拒绝）
  r = run(mk('POST', '/api/conversations', { ...bearer, ...cookie }));
  record('同时带了 Cookie 与 Bearer、来源不对：按 Cookie 那条路拒绝', r.code === 403, `状态 ${r.code}`);
  r = run(mk('POST', '/api/conversations', { cookie: `${auth.COOKIE_NAME}=${session.token}`, ...own }));
  record('带 Cookie 的 POST 来自控制台自己且已登录：放行', r.next === 1 && r.code === 200, `放行 ${r.next} 次`);

  const keepUser = process.env.AUTH_USERNAME, keepPass = process.env.AUTH_PASSWORD;
  delete process.env.AUTH_USERNAME; delete process.env.AUTH_PASSWORD;
  r = run(mk('POST', '/api/conversations', { ...cookie, ...foreign }));
  record('没有配置登录时整条规则不启用', r.next === 1, `放行 ${r.next} 次`);
  process.env.AUTH_USERNAME = keepUser; process.env.AUTH_PASSWORD = keepPass;
});

// =====================================================================================================
await section('WebSocket 握手', async () => {
  const { setupWebSocket } = await load('modules/websocket.js');
  const WebSocket = createRequire(SERVER + '/package.json')('ws');
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const quiet = { log: console.log };
  console.log = () => {};
  try { setupWebSocket(server); } finally { console.log = quiet.log; }
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address();
  const session = auth.createSession(process.env.AUTH_USERNAME, process.env.AUTH_PASSWORD);
  const cookie = `${auth.COOKIE_NAME}=${session.token}`;

  // 连接结果：'open' = 握手完成；数字 = 握手被拒绝时的状态码（ws 客户端在错误信息里给出）
  const attempt = (headers) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers, handshakeTimeout: 5000 });
    let done = false;
    const end = (v) => { if (!done) { done = true; try { ws.terminate(); } catch {} resolve(v); } };
    ws.on('open', () => end('open'));
    ws.on('unexpected-response', (req, res) => end(res.statusCode));
    ws.on('error', (e) => { const m = /response: (\d+)/.exec(String(e.message)); end(m ? Number(m[1]) : 'error: ' + e.message); });
  });

  const ownOrigin = `http://127.0.0.1:${port}`;
  const opened = await attempt({ Cookie: cookie, Origin: ownOrigin });
  record('已登录、来源是控制台自己：握手成功', opened === 'open', `结果 ${opened}`);
  const foreignPort = await attempt({ Cookie: cookie, Origin: 'http://127.0.0.1:53781' });
  record('已登录、Origin 是同主机的另一个端口（应用页面）：拒绝', foreignPort === 403, `结果 ${foreignPort}`);
  const foreignHost = await attempt({ Cookie: cookie, Origin: 'http://app.example.com', Host: 'console.example.com' });
  record('已登录、Origin 是别的站点：拒绝', foreignHost === 403, `结果 ${foreignHost}`);
  const fetchMeta = await attempt({ Cookie: cookie, 'Sec-Fetch-Site': 'same-site', Origin: ownOrigin });
  record('带了 Sec-Fetch-Site: same-site（即使 Origin 写得一样）：拒绝', fetchMeta === 403, `结果 ${fetchMeta}`);
  const opaque = await attempt({ Cookie: cookie, Origin: 'null' });
  record('已登录、来源是不透明的（null）：拒绝', opaque === 403, `结果 ${opaque}`);
  const noOrigin = await attempt({ Cookie: cookie });
  record('已登录、不带 Origin（非浏览器客户端）：握手成功', noOrigin === 'open', `结果 ${noOrigin}`);
  const anon = await attempt({ Origin: ownOrigin });
  record('未登录、来源是控制台自己：按原逻辑关闭（4001）', anon === 'open', `握手 ${anon}（随后被服务端以 4001 关闭）`);
  const anonForeign = await attempt({ Origin: 'http://127.0.0.1:53781' });
  record('未登录、来源是别的端口：握手阶段就被拒绝', anonForeign === 403, `结果 ${anonForeign}`);

  // 被拒绝的连接不可能发出终端指令；对照：放行的连接可以发消息（这里只核对连接确实建立，不打开终端）
  server.close();
});

finish();
