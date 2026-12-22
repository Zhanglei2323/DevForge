// 经 Nginx 访问控制台时的来源校验检查（TASK-06，S9 收尾的实测）：真实浏览器（Chromium）登录后，
// 根路径的实时连接能不能建立、靠 Cookie 的写请求会不会被“请求来源不被允许”拦下；再用两种“只带 Origin”的握手对照。
// 只读：唯一的写请求是对一个不存在的任务点“取消”（预期 404），不会改动任何数据。
//
// 用法：SHOT_SCRIPT=nginx-ws-check.mjs bash deploy/tests/browser/run.sh <输出目录名> 1440 900 --base http://127.0.0.1:8080
const { chromium } = await import(process.env.PW_ENTRY || 'playwright-core');     // 见 shot.mjs 开头的说明
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const opt = (name, dflt = '') => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : dflt; };
const BASE = opt('base', 'http://127.0.0.1:8080').replace(/\/$/, '');
const OUT = opt('out', '/out');
mkdirSync(OUT, { recursive: true });
const USER = process.env.SHOT_USER || '', PASS = process.env.SHOT_PASS || '';
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + '　' + detail); };

const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', colorScheme: 'dark' });
// 这台机器访问不到 Google Fonts 的字体文件，让它直接失败（与 shot.mjs 相同的原因）
await context.route(/^https:\/\/fonts\.gstatic\.com\//, (route) => route.abort());
const page = await context.newPage();
// 浏览器发出的每一处 WebSocket：地址、是否被关闭、收到的帧数（Playwright 在握手成功后才报告这条连接）
const sockets = [];
let frames = 0;
page.on('websocket', (ws) => { const item = { url: ws.url(), closed: false }; sockets.push(item); ws.on('framereceived', () => { frames++; }); ws.on('close', () => { item.closed = true; }); });
// 握手的请求头与应答状态取自浏览器的网络面板数据（CDP），用来看浏览器实际带了什么、代理和服务的应答是什么
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
const hs = {};                        // requestId -> { url, headers, status }
const keep = ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'host', 'cookie'];
cdp.on('Network.webSocketWillSendHandshakeRequest', (e) => {
  const h = e.request.headers; const shown = {};
  for (const k of Object.keys(h)) { const lk = k.toLowerCase(); if (keep.includes(lk)) shown[lk] = lk === 'cookie' ? (h[k] ? '（有，' + String(h[k]).length + ' 个字符）' : '（没有）') : h[k]; }
  hs[e.requestId] = { url: e.url, headers: shown, status: 0 };
});
cdp.on('Network.webSocketHandshakeResponseReceived', (e) => { if (hs[e.requestId]) hs[e.requestId].status = e.response.status; });
// 握手请求本身的名字解析 / 连接错误（例如被代理或服务端拒绝）会表现为请求失败
const wsFailed = [];
page.on('requestfailed', (r) => { if (['websocket', 'eventsource', 'fetch'].includes(r.resourceType()) || r.url().startsWith('ws')) wsFailed.push(r.url().slice(0, 80) + ' ' + (r.failure()?.errorText || '')); });
const posts = [];
page.on('response', (r) => { if (r.request().method() === 'POST' && r.url().startsWith(BASE)) posts.push(r.url().slice(BASE.length).split('?')[0] + ' -> ' + r.status()); });

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('input[autocomplete="current-password"]', { timeout: 30000 });
await page.fill('input[autocomplete="username"]', USER);
await page.fill('input[autocomplete="current-password"]', PASS);
await page.click('[data-testid="login-submit"]');
await page.waitForSelector('header.topbar', { timeout: 30000 });
await page.waitForTimeout(2500);
const ws = sockets.filter((h) => h.url.startsWith(BASE.replace(/^http/, 'ws')));
check('真实浏览器：登录后根路径的实时连接建立成功，并且收到了消息',
  ws.length >= 1 && ws.every((h) => !h.closed) && frames > 0 && wsFailed.length === 0,
  `根路径实时连接 ${ws.length} 条（${ws.map((h) => h.url + (h.closed ? '，已断开' : '，保持连接')).join('；') || '没有建立'}）；收到 ${frames} 帧；失败的连接请求=${wsFailed.length ? wsFailed.join('、') : '没有'}；握手的请求头与应答=${JSON.stringify(Object.values(hs))}`);
// 靠 Cookie 的写请求：对一个不存在的任务点“取消”。来源校验通过时是 404（任务不存在），被拦下时是 403
const probe = await page.evaluate(async () => { const r = await fetch('/api/tasks/00000000-0000-4000-8000-000000000000/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); return r.status; });
check('真实浏览器：靠 Cookie 登录的写请求没有被来源校验拦下', probe === 404, `POST /api/tasks/<不存在的任务>/cancel -> ${probe}（404 = 来源校验已通过；403 = 被拦下）`);
check('真实浏览器：登录过程中没有接口返回 403', !posts.some((p) => p.endsWith('403')), posts.slice(0, 6).join(' | ') || '（没有发过 POST）');

// 对照：模拟不带 Sec-Fetch-Site 的客户端（较早的浏览器、测试脚本），只带 Origin
const probeWs = async (origin) => {
  const net = createRequire(import.meta.url)('node:http');
  return new Promise((resolve) => {
    const req = net.request({ host: '127.0.0.1', port: Number(new URL(BASE).port) || 80, path: '/', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(origin ? { Origin: origin } : {}) } });
    req.on('upgrade', (res) => { res.socket.destroy(); resolve(res.statusCode); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve(0));
    req.end();
    setTimeout(() => resolve(-1), 8000);
  });
};
const withOrigin = await probeWs(BASE);
const noOrigin = await probeWs('');
check('对照：只带 Origin、不带 Sec-Fetch-Site 的握手（较早的浏览器）', withOrigin === 101,
  `Origin=${BASE} -> ${withOrigin === 101 ? '101，握手成功' : withOrigin === 403 ? '403，被来源校验拦下（代理没有把原始主机名和端口传给控制台）' : withOrigin}；不带 Origin -> ${noOrigin === 101 ? '101' : noOrigin}`);

await browser.close();
const failed = checks.filter((c) => !c.ok).length;
writeFileSync(`${OUT}/nginx-ws-check.json`, JSON.stringify({ base: BASE, checks, sockets: ws, frames, wsFailed }, null, 2));
console.log(JSON.stringify({ pass: checks.length - failed, fail: failed }));
process.exit(failed ? 1 : 0);
