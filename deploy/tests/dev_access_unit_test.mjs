// 公网域名下的应用访问授权（TASK-08）单元测试 —— 在 control 镜像的一次性容器里执行，不碰真实数据。
// 用法见 deploy/tests/dev_access_unit_test.sh
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

process.env.AUTH_USERNAME = 'unit-user';
process.env.AUTH_PASSWORD = 'unit-password-not-real';

const auth = await import('/work/server/modules/auth.js');
const dev = await import('/work/server/modules/dev-access.js');
const routes = (await import('/work/server/routes/dev-access.routes.js')).default;

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name, '']); }
  catch (e) { results.push([false, name, String(e && e.message || e).slice(0, 200)]); }
}

const ENTRY = 'https://app.example';   // 应用主机名的入口（正式环境里由 Nginx 用 X-Devforge-Entry 传入）

// ---------------------------------------------------------------- 模块
const bad = auth.createSession('unit-user', 'wrong');
assert.equal(bad.success, false);
const consoleToken = auth.createSession('unit-user', process.env.AUTH_PASSWORD).token;
const cookieOf = (token) => `${dev.COOKIE_NAME}=${token}`;

test('没有有效的控制台登录就签不出令牌', () => {
  assert.equal(dev.issueToken(''), '');
  assert.equal(dev.issueToken('not-a-session'), '');
});
const token = dev.issueToken(consoleToken);
test('已登录时签发一次性令牌（至少 32 字节）', () => { assert.ok(token.length >= 43); });
const session = dev.consumeToken(token, ENTRY, Date.now() + 1000);
test('令牌只能用一次', () => {
  assert.ok(session.length >= 43);
  assert.equal(dev.consumeToken(token, ENTRY, Date.now() + 2000), '');
  assert.equal(dev.consumeToken('forged', ENTRY, Date.now()), '');
});
test('令牌 60 秒后过期', () => {
  const t = dev.issueToken(consoleToken);
  assert.equal(dev.consumeToken(t, ENTRY, Date.now() + 61 * 1000), '');
});
test('签发后控制台退出登录，令牌随之作废', () => {
  const other = auth.createSession('unit-user', process.env.AUTH_PASSWORD).token;
  const t = dev.issueToken(other);
  auth.destroySession(other);
  assert.equal(dev.consumeToken(t, ENTRY), '');
});
test('应用授权 Cookie 的核对：有效 / 伪造 / 过期', () => {
  assert.equal(dev.checkAccess(cookieOf(session), ENTRY, Date.now() + 1000), true);
  assert.equal(dev.checkAccess(`other=x; ${cookieOf(session)}; y=z`, ENTRY), true);
  assert.equal(dev.checkAccess(`other=x`, ENTRY), false);
  assert.equal(dev.checkAccess('', ENTRY), false);
  assert.equal(dev.checkAccess(cookieOf('forged'), ENTRY), false);
  assert.equal(dev.checkAccess(cookieOf(session), ENTRY, Date.now() + 13 * 3600 * 1000), false);
});
test('控制台退出登录后，应用授权随即失效', () => {
  const other = auth.createSession('unit-user', process.env.AUTH_PASSWORD).token;
  const s = dev.consumeToken(dev.issueToken(other), ENTRY);
  assert.equal(dev.checkAccess(cookieOf(s), ENTRY), true);
  auth.destroySession(other);
  assert.equal(dev.checkAccess(cookieOf(s), ENTRY), false);
});
test('回到的原路径只接受站内路径', () => {
  assert.equal(dev.safeNextPath('/todo-list'), '/todo-list');
  assert.equal(dev.safeNextPath('/a/b/c'), '/a/b/c');
  for (const v of ['', '//evil.example/x', 'http://evil.example', '/a b', '/a\\b', '/a\nb', '/x'.repeat(400), undefined, 5]) {
    assert.equal(dev.safeNextPath(v), '/', `应拒绝: ${JSON.stringify(v)}`);
  }
});
test('授权只对签发它的那个应用主机名有效', () => {
  const other = auth.createSession('unit-user', process.env.AUTH_PASSWORD).token;
  assert.equal(dev.consumeToken(dev.issueToken(other), ''), '');           // 没有指明主机名就不换发
  const s = dev.consumeToken(dev.issueToken(other), ENTRY);
  assert.equal(dev.checkAccess(cookieOf(s), ENTRY), true);
  assert.equal(dev.checkAccess(cookieOf(s), 'https://prod.example'), false);  // 拿到别的应用主机名上不算数
  assert.equal(dev.checkAccess(cookieOf(s), 'https://app.example.evil'), false);
  assert.equal(dev.checkAccess(cookieOf(s), ''), false);
});
test('查询串里只去掉令牌这一项', () => {
  assert.equal(dev.searchWithoutToken('?devforge_token=abc'), '');
  assert.equal(dev.searchWithoutToken('?cocreate=1&devforge_token=abc&visualEdit=1'), '?cocreate=1&visualEdit=1');
  assert.equal(dev.searchWithoutToken('?parentOrigin=https%3A%2F%2Fconsole.example'), '?parentOrigin=https%3A%2F%2Fconsole.example');
  assert.equal(dev.searchWithoutToken(''), '');
});

// ---------------------------------------------------------------- 接口
const app = express();
app.use('/', routes);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

function call(path, { cookie = '', entry = ENTRY } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...(entry ? { 'X-Devforge-Entry': entry } : {}) } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location || '', setCookie: res.headers['set-cookie'] || [], body }));
    });
    req.on('error', reject);
    req.end();
  });
}
async function atest(name, fn) {
  try { await fn(); results.push([true, name, '']); }
  catch (e) { results.push([false, name, String(e && e.message || e).slice(0, 240)]); }
}
const sessionCookie = `self_session=${consoleToken}`;

await atest('入口：没有配置应用入口时 404', async () => { assert.equal((await call('/__devforge/entry-dev/todo-list', { cookie: sessionCookie, entry: '' })).status, 404); });
await atest('入口：未登录 → 跳控制台首页', async () => {
  const r = await call('/__devforge/entry-dev/todo-list?cocreate=1');
  assert.equal(r.status, 302); assert.equal(r.location, '/'); assert.equal(r.setCookie.length, 0);
});
await atest('入口：伪造的控制台 Cookie 不算登录', async () => {
  const r = await call('/__devforge/entry-dev/todo-list', { cookie: 'self_session=forged' });
  assert.equal(r.location, '/');
});
let issued = '';
await atest('入口：已登录 → 跳到应用入口，带上一次性令牌并保留原查询串', async () => {
  const r = await call('/__devforge/entry-dev/todo-list?cocreate=1&visualEdit=1', { cookie: sessionCookie });
  const u = new URL(r.location);
  issued = u.searchParams.get(dev.TOKEN_QUERY);
  assert.equal(r.status, 302);
  assert.equal(`${u.origin}${u.pathname}`, `${ENTRY}/__devforge/auth/todo-list`);
  assert.ok(issued && issued.length >= 43);
  assert.deepEqual([...u.searchParams.keys()], [dev.TOKEN_QUERY, 'cocreate', 'visualEdit']);
  assert.equal(r.setCookie.length, 0);          // 控制台主机名上不发任何 Cookie
  assert.ok(!/self_session/.test(r.location));  // 跳转地址里不带控制台登录令牌
});
await atest('入口：原路径不是站内路径时，跳转目标仍然在应用主机名的授权路径下', async () => {
  for (const path of ['/__devforge/entry-dev//evil.example/x', '/__devforge/entry-dev///evil.example/x', '/__devforge/entry-dev/%2F%2Fevil.example/x']) {
    const r = await call(path, { cookie: sessionCookie });
    const u = new URL(r.location);
    assert.equal(r.status, 302, path);
    assert.equal(`${u.origin}${u.pathname.slice(0, '/__devforge/auth/'.length)}`, `${ENTRY}/__devforge/auth/`, path);
    assert.ok(u.pathname.startsWith('/__devforge/auth/') && !u.pathname.startsWith('/__devforge/auth//'), path);
    assert.ok(!u.username && !u.password && u.host === 'app.example', path);
  }
});
await atest('入口：原路径里的编码斜杠不会被还原成别的站点', async () => {
  const r = await call('/__devforge/entry-prod/%2F%2Fevil.example%2Fx', { cookie: sessionCookie });
  const u = new URL(r.location);
  assert.equal(u.host, 'app.example');
  assert.ok(u.pathname === '/__devforge/auth/' || u.pathname.startsWith('/__devforge/auth/%2F'), u.pathname);
});
let accessCookie = '';
await atest('换发：令牌有效 → 发只属于应用主机名的 Cookie，跳回原路径', async () => {
  const r = await call(`/__devforge/auth/todo-list?${dev.TOKEN_QUERY}=${issued}&cocreate=1&visualEdit=1`);
  assert.equal(r.status, 302); assert.equal(r.location, '/todo-list?cocreate=1&visualEdit=1');
  assert.equal(r.setCookie.length, 1);
  const c = r.setCookie[0];
  const lower = c.toLowerCase();
  accessCookie = c.split(';')[0];
  assert.ok(accessCookie.startsWith(`${dev.COOKIE_NAME}=`));
  for (const flag of ['httponly', 'samesite=lax', 'path=/', 'max-age=']) assert.ok(lower.includes(flag), flag);
  assert.ok(!lower.includes('domain='));       // 不带 Domain：只属于应用自己的主机名
  assert.ok(!c.includes('self_session'));
});
await atest('换发：没有指明应用主机名时不换发', async () => {
  const t = new URL((await call('/__devforge/entry-prod/x', { cookie: sessionCookie })).location).searchParams.get(dev.TOKEN_QUERY);
  const r = await call(`/__devforge/auth/x?${dev.TOKEN_QUERY}=${t}`, { entry: '' });
  assert.equal(r.status, 401); assert.equal(r.setCookie.length, 0);
});
await atest('核对：把授权 Cookie 拿到别的应用主机名上 → 401', async () => {
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: 'https://prod.example' })).status, 401);
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: ENTRY + '/evil' })).status, 401);
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: ENTRY + '/' })).status, 204);   // 末尾斜杠不算另一个主机名
});
await atest('换发：同一个令牌再用一次 → 401', async () => {
  const r = await call(`/__devforge/auth/todo-list?${dev.TOKEN_QUERY}=${issued}`);
  assert.equal(r.status, 401); assert.equal(r.setCookie.length, 0);
});
await atest('核对：把授权 Cookie 拿到别的应用主机名上 → 401', async () => {
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: 'https://prod.example' })).status, 401);
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: ENTRY + '/evil' })).status, 401);
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: ENTRY + '/' })).status, 204);   // 末尾斜杠不算另一个主机名
});
await atest('换发：同一个令牌再用一次 → 401', async () => {
  const r = await call(`/__devforge/auth/todo-list?${dev.TOKEN_QUERY}=${issued}`);
  assert.equal(r.status, 401); assert.equal(r.setCookie.length, 0);
});
await atest('核对：带有效的应用授权 Cookie → 204；不带 / 伪造 → 401', async () => {
  assert.equal((await call('/__devforge/check', { cookie: accessCookie, entry: ENTRY })).status, 204);
  assert.equal((await call('/__devforge/check', { cookie: 'self_session=forged', entry: ENTRY })).status, 401);
  assert.equal((await call('/__devforge/check', { entry: ENTRY })).status, 401);
});
await atest('核对：控制台退出登录后 → 401', async () => {
  const other = `self_session=${auth.createSession('unit-user', process.env.AUTH_PASSWORD).token}`;
  const t = new URL((await call('/__devforge/entry-dev/x', { cookie: other })).location).searchParams.get(dev.TOKEN_QUERY);
  const s = (await call(`/__devforge/auth/x?${dev.TOKEN_QUERY}=${t}`)).setCookie[0].split(';')[0];
  assert.equal((await call('/__devforge/check', { cookie: s, entry: ENTRY })).status, 204);
  auth.destroySession(other.slice('self_session='.length));
  assert.equal((await call('/__devforge/check', { cookie: s, entry: ENTRY })).status, 401);
});
server.close();

// 控制台的登录 Cookie 不能拿来当应用授权用，反过来也一样
await atest('两种 Cookie 不能互换', async () => {
  assert.equal(dev.checkAccess(sessionCookie), false);
  assert.equal(auth.validateSession(accessCookie.split('=')[1] || ''), false);
});

const failed = results.filter((r) => !r[0]);
for (const [ok, name, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '\n      ' + detail : ''}`);
console.log(`=== 汇总: 通过 ${results.length - failed.length}，失败 ${failed.length} ===`);
process.exit(failed.length ? 1 : 0);
