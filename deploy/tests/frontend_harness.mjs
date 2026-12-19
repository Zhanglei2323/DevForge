/**
 * 前端构建产物测试的共用部分（TASK-04B / TASK-04C）
 *
 * 在 jsdom 里启动 control 镜像中**构建出的前端**（正式环境实际下发的那份代码，不是源码），
 * 接口请求和 WebSocket 换成由脚本控制的替身：
 *   - pg.calls     界面发出的每一个请求（路径、方法、请求体）
 *   - pg.sockets   界面建立的每一条 WebSocket 连接（替身对象，用 onmessage 投递事件、用 onclose 模拟断线）
 * 这不是浏览器测试：jsdom 不执行脚本、不做布局，能证明的是"界面操作走通了、发出的请求是什么、
 * 渲染出的 DOM 是什么"，页面观感仍需要人工确认。
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

export const DIST = process.env.SS_FRONTEND_DIST || '/app/control/frontend/dist';
export const CONV = '11111111-1111-4111-8111-111111111111';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/** 等界面把这一轮更新渲染完：Vue 的调度在微任务里，再让出两个事件循环 */
export const flush = async () => { await sleep(0); await sleep(0); };

export const REPLY = [
  '## 验收示例', '',
  '- 列表一 <img src=x onerror=alert(1)>',
  '- 列表二 <svg onload=alert(1)>',
  '- 列表三', '',
  '| 列一 | 列二 |', '| --- | --- |', '| a | b |', '',
  '```js', 'console.log("hi")', '```', '',
  '<script>alert(1)</script>', '',
  '[危险链接](javascript:alert(1))', '',
  '行内代码：`<img src=x onerror=alert(1)>`',
].join('\n');
export const STREAM = '正在生成 <img src=x onerror=alert(2)> <a href="javascript:alert(3)">x</a>';

const { JSDOM, VirtualConsole } = createRequire(process.env.SS_TEST_DEPS || '/test-deps/node_modules')('jsdom');

/**
 * 启动一份构建产物。
 *   opts.authenticated  初始是否已登录
 *   opts.loginStatus    登录接口返回的状态码
 *   opts.messages       对话消息接口返回的消息列表（默认是一问一答的示例）
 *   opts.reply(ctx)     自定义应答：ctx = { path, method, body, state }，返回 { status, body } 表示接管这个请求，
 *                       返回其他值则走默认应答。state.authenticated 是当前的登录状态。
 */
export async function launch(opts = {}) {
  const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
  const state = { authenticated: !!opts.authenticated };   // 登录成功后记住状态，之后的接口不再返回 401
  const messages = opts.messages || [
    { id: 'm1', conversation_id: CONV, role: 'user', content: '请输出验收示例' },
    { id: 'm2', conversation_id: CONV, role: 'assistant', content: REPLY },
  ];
  const answer = ctx => {
    const path = ctx.path;
    if (path === '/api/auth/check') return json({ success: true, authEnabled: true, authenticated: state.authenticated });
    if (path === '/api/auth/login') {
      if (opts.loginStatus !== 200) return json({ success: false, error: '用户名或密码错误' }, opts.loginStatus);
      state.authenticated = true;
      return json({ success: true, token: 'lab-token' });
    }
    if (!state.authenticated && path !== '/api/health') return json({ success: false, error: '未登录' }, 401);
    if (path === '/api/conversations') return json({ success: true, data: [{ id: CONV, title: '验收示例对话' }] });
    if (path === `/api/conversations/${CONV}/messages`) return json({ success: true, data: messages });
    if (path === `/api/conversations/${CONV}/todo`) return json({ success: true, content: null });
    if (path === '/api/app/logs' || path === '/api/control/logs') return json({ success: true, data: '' });
    return json({ success: true, data: [] });
  };

  const problems = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/HTMLCanvasElement/.test(String(e.message))) problems.push('jsdomError: ' + String(e.message || e).slice(0, 200)); });
  vc.on('error', (...a) => problems.push('console.error: ' + a.map(x => (x && x.message) || String(x)).join(' ').slice(0, 240)));
  const dom = new JSDOM(readFileSync(DIST + '/index.html', 'utf8'), { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;

  const calls = [];
  w.fetch = (url, init) => {
    const path = String(url).split('?')[0];
    calls.push({ url: path, method: (init && init.method) || 'GET', body: init && init.body });
    const ctx = { path, method: (init && init.method) || 'GET', body: init && init.body, state };
    const own = opts.reply ? opts.reply(ctx) : undefined;
    const r = own && own.status ? own : answer(ctx);
    return Promise.resolve(new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json' } }));
  };
  const sockets = [];
  w.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
    send() {}
    close() { this.readyState = 3; }
  };
  w.localStorage.setItem('activeConvId', CONV);

  const context = dom.getInternalVMContext();
  const entry = readdirSync(DIST + '/assets').find(f => /^index-.*\.js$/.test(f));
  const entryUrl = pathToFileURL(DIST + '/assets/' + entry).href;
  const mod = new vm.SourceTextModule(readFileSync(DIST + '/assets/' + entry, 'utf8'), {
    context, identifier: entryUrl, initializeImportMeta: meta => { meta.url = entryUrl; },
  });
  await mod.link(() => { throw new Error('入口存在静态导入，本脚本没有处理'); });
  await mod.evaluate();
  await sleep(500);
  return { w, calls, sockets, problems, entry, state, close: () => w.close() };
}

/** 列出一段 DOM 里能在浏览器中执行脚本的地方 */
export function dangers(root) {
  const found = [];
  for (const el of root.querySelectorAll('*')) {
    if (['script', 'iframe', 'object', 'embed', 'base'].includes(el.tagName.toLowerCase())) found.push('标签 <' + el.tagName.toLowerCase() + '>');
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name)) found.push('事件属性 ' + attr.name);
      if (/^(javascript|vbscript):/i.test(attr.value.trim()) && /^(href|src|action)$/i.test(attr.name)) found.push('危险地址 ' + attr.name);
    }
  }
  return [...new Set(found)];
}

export const loginForm = w => w.document.querySelector('input[autocomplete="current-password"]');
export const type = (pg, selector, value) => {
  const el = pg.w.document.querySelector(selector);
  el.value = value;
  el.dispatchEvent(new pg.w.Event('input', { bubbles: true }));
};
/** 向第 index 条连接（默认最后一条）投递一个事件 */
export const send = (pg, obj, index = -1) => {
  const ws = pg.sockets[index < 0 ? pg.sockets.length + index : index];
  if (ws && ws.onmessage) ws.onmessage({ data: JSON.stringify(obj) });
  return !!ws;
};

export const results = [];
export const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL').padEnd(5) + ' ' + name.padEnd(30) + ' ' + detail);
};
export const finish = () => {
  const fails = results.filter(r => !r.ok).length;
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
};
