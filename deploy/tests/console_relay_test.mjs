#!/usr/bin/env node
/**
 * 应用端“控制台接口的转发”的单元测试（TASK-11-CLOSE）—— 纯 node，不访问任何真实的控制端。
 *
 * 被测文件是应用模板里的 app/server/routes/console-relay.js：生产环境的前端用相对地址读应用列表、发心跳，
 * 由它原样转给控制端。这里起一个假的控制端记下收到的请求，核对：
 *   - 只转发两个固定的接口；只带浏览器自己的两个 Cookie 和入口头，不带别的 Cookie、不带任何内部令牌；
 *   - 控制端的状态码和内容原样返回（没放行就是 401）；连不上、返回意外内容时有明确的应答；
 *   - “回控制台重新授权”的地址只认规范的来源地址，别的输入一律返回空。
 *
 * 在 control 镜像的一次性容器里执行（借用它里面装的 express）：见 deploy/tests/markdown_xss_test.sh 的第 13 个脚本
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';

// 被测文件要用到 express：把应用路由目录里的两个平台文件拷到一个临时目录里，旁边放上控制镜像自带的 node_modules
const require = createRequire('/app/control/server/package.json');
const express = require('express');
const WORK = fs.mkdtempSync('/tmp/relay-test-');
fs.mkdirSync(path.join(WORK, 'routes'), { recursive: true });
for (const name of ['console-relay.js', 'page-access.js']) fs.copyFileSync(`/repo/app/server/routes/${name}`, path.join(WORK, 'routes', name));
fs.symlinkSync('/app/control/server/node_modules', path.join(WORK, 'node_modules'));
const MODULE = path.join(WORK, 'routes', 'console-relay.js');

// ---- 假的控制端：记下收到的每一个请求 ----
const seen = [];
let upstreamReply = { status: 200, body: '{"success":true,"data":[{"id":"p-1"}]}', type: 'application/json' };
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(upstreamReply.status, { 'content-type': upstreamReply.type });
    res.end(upstreamReply.body);
  });
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
process.env.CONTROL_BACKEND_URL = `http://127.0.0.1:${upstream.address().port}/`;
process.env.NODE_ENV = 'production';

const relay = (await import(MODULE)).default;
const app = express();
app.use(express.json());
app.use('/', relay);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

function call(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text, headers: res.headers }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const last = () => seen[seen.length - 1] || {};

test('应用列表：原样转给控制端，只带控制端认的两个 Cookie 和入口头，不带别的 Cookie 和任何内部令牌', async () => {
  seen.length = 0;
  upstreamReply = { status: 200, body: '{"success":true,"data":[{"id":"p-1"}]}', type: 'application/json' };
  const r = await call('GET', '/api/pages/active?x=1', { headers: {
    cookie: 'self_app_access=zzz; devforge_access=access-1; other=1; self_session=session-1; app_session=yyy',
    'x-devforge-entry': 'https://app.example', 'x-internal-token': 'should-not-pass', authorization: 'Bearer should-not-pass', 'x-api-key': 'should-not-pass'
  } });
  assert.equal(r.status, 200);
  assert.equal(r.body, upstreamReply.body);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(seen.length, 1);
  assert.equal(last().method, 'GET');
  assert.equal(last().url, '/api/pages/active');                     // 查询串不带过去：这个接口不用参数
  const h = last().headers;
  const names = h.cookie.split('; ').map((x) => x.split('=')[0]).sort();
  assert.deepEqual(names, ['devforge_access', 'self_session']);
  assert.match(h.cookie, /devforge_access=access-1/);
  assert.match(h.cookie, /self_session=session-1/);
  assert.equal(h['x-devforge-entry'], 'https://app.example');
  for (const name of ['x-internal-token', 'authorization', 'x-api-key', 'x-forwarded-host', 'x-devforge-console']) assert.equal(h[name], undefined, name);
});

test('控制端没有放行时，401 原样返回（不做任何授权判断，也不替用户补凭据）', async () => {
  seen.length = 0;
  upstreamReply = { status: 401, body: '{"success":false,"error":"未登录"}', type: 'application/json; charset=utf-8' };
  const r = await call('GET', '/api/pages/active', { headers: { cookie: 'self_app_access=zzz' } });
  assert.equal(r.status, 401);
  assert.equal(JSON.parse(r.body).error, '未登录');
  assert.equal(last().headers.cookie, undefined);                    // 没有控制端认的 Cookie 就不带 Cookie 头
  assert.equal(last().headers['x-devforge-entry'], undefined);
});

test('心跳：POST 的方法、路径和请求体原样转过去', async () => {
  seen.length = 0;
  upstreamReply = { status: 200, body: '{"success":true}', type: 'application/json' };
  const r = await call('POST', '/api/heartbeat', { headers: { 'content-type': 'application/json', 'x-devforge-entry': 'https://app.example' }, body: JSON.stringify({ routePath: '/todo-list' }) });
  assert.equal(r.status, 200);
  assert.equal(last().method, 'POST');
  assert.equal(last().url, '/api/heartbeat');
  assert.deepEqual(JSON.parse(last().body), { routePath: '/todo-list' });
  assert.equal(last().headers['content-type'], 'application/json');
});

test('只转发这两个接口：别的路径、别的方法不转发（应用自己的接口不受影响）', async () => {
  seen.length = 0;
  for (const [method, path] of [['GET', '/api/pages'], ['GET', '/api/pages/p-1/pwa'], ['GET', '/api/heartbeat'], ['POST', '/api/pages/active'], ['DELETE', '/api/heartbeat'], ['GET', '/api/conversations'], ['GET', '/api/pages/active/extra'], ['GET', '/api/todo/stats']]) {
    // GET、DELETE 不带请求体（浏览器也不会带）；其余带一个空的 JSON
    const r = await call(method, path, { headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  assert.equal(seen.length, 0);
});

test('请求体太大时不转发；控制端返回意料之外的内容、或者连不上时，给出明确的 502', async () => {
  seen.length = 0;
  const big = await call('POST', '/api/heartbeat', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ routePath: '/x', pad: 'a'.repeat(20000) }) });
  assert.equal(big.status, 413);
  assert.equal(seen.length, 0);
  upstreamReply = { status: 200, body: '<!doctype html><title>不是接口的应答</title>', type: 'text/html' };
  const html = await call('GET', '/api/pages/active');
  assert.equal(html.status, 502);
  assert.equal(JSON.parse(html.body).success, false);
  upstreamReply = { status: 200, body: 'not json', type: 'application/json' };
  const broken = await call('GET', '/api/pages/active');
  assert.equal(broken.status, 502);
  upstream.closeAllConnections?.();                       // 转发用的是 keep-alive 连接：先断开，否则 close() 要一直等
  await new Promise((resolve) => upstream.close(resolve));
  const down = await call('GET', '/api/pages/active');
  assert.equal(down.status, 502);
  assert.match(JSON.parse(down.body).error, /连不上控制台/);
});

test('没有接入控制台时（导出的独立容器）：转发接口返回 404，重新授权地址为空', async () => {
  const saved = process.env.CONTROL_BACKEND_URL;
  delete process.env.CONTROL_BACKEND_URL;
  try {
    const alone = (await import(MODULE + '?alone=1')).default;
    const app2 = express();
    app2.use(alone);
    const server2 = http.createServer(app2);
    await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve));
    const b2 = `http://127.0.0.1:${server2.address().port}`;
    const get = (path, headers) => new Promise((resolve, reject) => {
      http.get(b2 + path, { headers }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, body: t })); }).on('error', reject);
    });
    const r = await get('/api/pages/active');
    assert.equal(r.status, 404);
    const re = await get('/api/console/reauthorize?route=/todo-list', { cookie: 'devforge_console=https%3A%2F%2Fconsole.example' });
    assert.deepEqual(JSON.parse(re.body), { success: true, url: '' });
    server2.close();
  } finally { process.env.CONTROL_BACKEND_URL = saved; }
});

test('回控制台重新授权的地址：来自握手时记下的控制台地址，生产环境走 entry-prod，路径按段编码', async () => {
  const get = async (path, cookie) => {
    const r = await call('GET', path, { headers: cookie === undefined ? {} : { cookie } });
    return { ...r, json: JSON.parse(r.body) };
  };
  let r = await get('/api/console/reauthorize?route=/todo-list', 'devforge_console=https%3A%2F%2Fconsole.example; other=1');
  assert.equal(r.status, 200);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.deepEqual(r.json, { success: true, url: 'https://console.example/__devforge/entry-prod/todo-list' });
  r = await get('/api/console/reauthorize?route=' + encodeURIComponent('/a b/c?x=1#h'), 'devforge_console=http%3A%2F%2F127.0.0.1%3A8082');
  assert.equal(r.json.url, 'http://127.0.0.1:8082/__devforge/entry-prod/a%20b/c');
  r = await get('/api/console/reauthorize', 'devforge_console=https%3A%2F%2Fconsole.example');       // 没有给路径：回到首页
  assert.equal(r.json.url, 'https://console.example/__devforge/entry-prod/');
  process.env.NODE_ENV = 'development';
  try {
    r = await get('/api/console/reauthorize?route=/x', 'devforge_console=https%3A%2F%2Fconsole.example');
    assert.equal(r.json.url, 'https://console.example/__devforge/entry-dev/x');
  } finally { process.env.NODE_ENV = 'production'; }
});

test('回控制台重新授权的地址：控制台地址不是规范来源时一律给空串，不拼出可以被带偏的地址', async () => {
  const get = async (route, cookie) => JSON.parse((await call('GET', '/api/console/reauthorize?route=' + encodeURIComponent(route), { headers: cookie === undefined ? {} : { cookie } })).body).url;
  assert.equal(await get('/todo-list', undefined), '');
  for (const bad of [
    'javascript:alert(1)', 'https://console.example/path', 'https://console.example/', 'https://user@console.example', 'https://console.example?x=1', 'https://console.example#x',
    'data:text/html,x', '//console.example', 'https:///x', 'https://con sole.example', 'https://console.example:abc', 'https://[::1]', 'https://console.example/%0a',
    'https://console.example%3F', '%E0%A4%A', 'https://console.example\t'
  ]) {
    assert.equal(await get('/todo-list', 'devforge_console=' + encodeURIComponent(bad)), '', bad);
    if (!/\s/.test(bad)) assert.equal(await get('/todo-list', 'devforge_console=' + bad), '', bad);     // 没有百分号编码的写法（含空白的值本身就不是合法的 Cookie 值）
  }
  assert.equal(await get('/todo-list', 'devforge_console='), '');
  assert.equal(await get('//evil.example/x', 'devforge_console=https%3A%2F%2Fconsole.example'), 'https://console.example/__devforge/entry-prod/');
});

test('收尾：关闭测试用的两个服务', async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});
