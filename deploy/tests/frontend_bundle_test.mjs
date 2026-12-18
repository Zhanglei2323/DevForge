#!/usr/bin/env node
/**
 * 前端构建产物的端到端检查（TASK-04B）
 *
 * 在 jsdom 里启动 control 镜像中**构建出的前端**（就是正式环境实际下发的那份代码，不是源码），
 * 接口请求和 WebSocket 都换成由脚本控制的替身，然后操作界面、检查渲染出来的 DOM：
 *
 *   登录：未登录时显示登录表单 → 输入账号密码后进入主界面；密码错误时留在登录页并提示。
 *   设置：打开设置弹窗读取模型配置（接口返回的是脱敏后的密钥）→ 不改密钥直接保存时不会把掩码值当成新密钥提交
 *         → 输入新密钥、改模型后保存会提交新值 → UI 风格的保存只提交风格本身。
 *   渲染：进入对话页，给界面一条同时含有正常 Markdown 和攻击写法的助手回复，再模拟一条流式输出，
 *         检查渲染结果里没有可执行内容、Markdown 结构和文字都保留。
 *
 * 这不是浏览器测试：jsdom 不执行脚本，所以这里能证明的是"界面操作走通了、渲染结果里没有可执行内容"，
 * 而不是"脚本没有被执行"；页面在真实浏览器里的观感仍需要人工确认。
 *
 * 用法见 markdown_xss_test.sh；--baseline 用于记录修复前构建产物的表现。
 * 退出码 = 失败数。
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const DIST = process.env.SS_FRONTEND_DIST || '/app/control/frontend/dist';
const baseline = process.argv.includes('--baseline');
const CONV = '11111111-1111-4111-8111-111111111111';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const REPLY = [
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
const STREAM = '正在生成 <img src=x onerror=alert(2)> <a href="javascript:alert(3)">x</a>';
// 假后端里的 Claude Code 配置：与正式接口的返回约定一致，密钥是脱敏后的掩码值
const CLAUDE_CFG = { provider: 'anthropic', apiKey: '****LAB1', hasApiKey: true, model: 'lab-model-old', baseUrl: 'https://lab.invalid', proxyUrl: '', proxyKey: '' };

const { JSDOM, VirtualConsole } = createRequire(process.env.SS_TEST_DEPS || '/test-deps/node_modules')('jsdom');

/** 启动一份构建产物。opts.authenticated：初始是否已登录；opts.loginStatus：登录接口返回的状态码。 */
async function launch(opts) {
  const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
  const state = { authenticated: !!opts.authenticated };   // 登录成功后记住状态，之后的接口不再返回 401
  const answer = url => {
    const path = String(url).split('?')[0];
    if (path === '/api/auth/check') return json({ success: true, authEnabled: true, authenticated: state.authenticated });
    if (path === '/api/auth/login') {
      if (opts.loginStatus !== 200) return json({ success: false, error: '用户名或密码错误' }, opts.loginStatus);
      state.authenticated = true;
      return json({ success: true, token: 'lab-token' });
    }
    if (!state.authenticated && path !== '/api/health') return json({ success: false, error: '未登录' }, 401);
    if (path === '/api/conversations') return json({ success: true, data: [{ id: CONV, title: '验收示例对话' }] });
    if (path === `/api/conversations/${CONV}/messages`) {
      return json({ success: true, data: [
        { id: 'm1', conversation_id: CONV, role: 'user', content: '请输出验收示例' },
        { id: 'm2', conversation_id: CONV, role: 'assistant', content: REPLY },
      ] });
    }
    if (path === `/api/conversations/${CONV}/todo`) return json({ success: true, content: null });
    if (path === '/api/settings/claude-config') return json({ success: true, data: CLAUDE_CFG });
    if (path === '/api/settings') return json({ success: true, data: { uiStyle: '测试风格' } });
    if (path === '/api/app/logs' || path === '/api/control/logs') return json({ success: true, data: '' });
    return json({ success: true, data: [] });
  };

  const problems = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/HTMLCanvasElement/.test(String(e.message))) problems.push('jsdomError: ' + String(e.message || e).slice(0, 200)); });
  vc.on('error', (...a) => problems.push('console.error: ' + a.map(x => (x && x.message) || String(x)).join(' ').slice(0, 240)));
  const dom = new JSDOM(readFileSync(DIST + '/index.html', 'utf8'), { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;

  // jsdom 没有 fetch：把界面发出的请求接到上面准备好的数据上，并记下请求（含请求体）
  const calls = [];
  w.fetch = (url, init) => {
    calls.push({ url: String(url), method: (init && init.method) || 'GET', body: init && init.body });
    const r = answer(url);
    return Promise.resolve(new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json' } }));
  };
  // 界面用 WebSocket 接收任务事件：换成一个由脚本控制的替身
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
  return { w, calls, sockets, problems, entry, close: () => w.close() };
}

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL').padEnd(5) + ' ' + name.padEnd(30) + ' ' + detail);
};
/** 列出一段 DOM 里能在浏览器中执行脚本的地方 */
function dangers(root) {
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
const loginForm = w => w.document.querySelector('input[autocomplete="current-password"]');

let fails = 0;
try {
  // ================================================================ 登录
  const type = (pg, selector, value) => {
    const el = pg.w.document.querySelector(selector);
    el.value = value;
    el.dispatchEvent(new pg.w.Event('input', { bubbles: true }));
  };
  const submit = pg => pg.w.document.querySelector('form button[type="submit"]').click();
  const showsLogin = pg => !!loginForm(pg.w) && !!pg.w.document.querySelector('input[autocomplete="username"]') && !pg.w.document.querySelector('a[href="/chat"]');

  // 密码错误：登录接口返回 401
  const badPw = await launch({ authenticated: false, loginStatus: 401 });
  record('登录/未登录时显示登录表单', showsLogin(badPw),
    `入口 ${badPw.entry}；有账号框、密码框、没有主界面导航=${showsLogin(badPw)}`);
  type(badPw, 'input[autocomplete="username"]', 'lab-user');
  type(badPw, 'input[autocomplete="current-password"]', 'wrong-password');
  submit(badPw);
  await sleep(500);
  record('登录/密码错误时留在登录页并提示', showsLogin(badPw) && (badPw.w.document.body.textContent || '').includes('用户名或密码错误'),
    `仍显示登录表单=${showsLogin(badPw)}；页面出现错误提示=${(badPw.w.document.body.textContent || '').includes('用户名或密码错误')}`);
  record('登录/密码错误时没有报错', badPw.problems.length === 0, badPw.problems.length ? badPw.problems.slice(0, 3).join(' | ') : '控制台没有错误输出');
  badPw.close();

  // 正确密码：登录接口返回 200
  const okPw = await launch({ authenticated: false, loginStatus: 200 });
  type(okPw, 'input[autocomplete="username"]', 'lab-user');
  type(okPw, 'input[autocomplete="current-password"]', 'lab-pass');
  submit(okPw);
  await sleep(600);
  const loginCall = okPw.calls.find(c => c.url === '/api/auth/login');
  let sent = null;
  try { sent = loginCall ? JSON.parse(loginCall.body) : null; } catch { /* 请求体不是 JSON */ }
  const credsOk = !!sent && sent.username === 'lab-user' && sent.password === 'lab-pass';
  record('登录/提交账号密码后进入主界面', credsOk && !showsLogin(okPw) && !!okPw.w.document.querySelector('a[href="/chat"]') && !!okPw.w.document.querySelector('a[href="/"]'),
    `发出的登录请求：${loginCall ? loginCall.method + ' ' + loginCall.url + '（请求体带输入的账号和密码=' + credsOk + '）' : '无'}；` +
    `登录表单已消失=${!loginForm(okPw.w)}；主界面导航已出现=${!!okPw.w.document.querySelector('a[href="/chat"]')}`);
  record('登录/登录后没有报错', okPw.problems.length === 0, okPw.problems.length ? okPw.problems.slice(0, 3).join(' | ') : '控制台没有错误输出');
  okPw.close();

  // ================================================================ 设置弹窗（已登录状态）
  // 接口返回的密钥是掩码值（与正式接口一致）。这里检查的是界面拿到掩码值之后的做法：
  // 没改密钥就保存时，不能把掩码值当成新密钥提交（否则真实密钥会被掩码覆盖）；输入新密钥时要能正确提交。
  const cfg = await launch({ authenticated: true });
  const sd = cfg.w.document;
  const bodyText = () => sd.body.textContent || '';
  const clickButton = (root, label) => {
    const b = root && [...root.querySelectorAll('button')].find(x => x.textContent.trim() === label);
    if (b) b.click();
    return !!b;
  };
  const modal = () => {
    const h = [...sd.querySelectorAll('h2')].find(x => x.textContent.trim() === '设置');
    return h ? h.parentElement.parentElement : null;
  };
  const claudeSection = () => {
    const h = [...sd.querySelectorAll('h3')].find(x => x.textContent.trim() === 'Claude Code 配置');
    return h ? h.parentElement.parentElement : null;
  };
  const keyInput = () => sd.querySelector('input[placeholder="输入 API Key"]');
  const styleBox = () => sd.querySelector('textarea[placeholder^="描述你期望的 UI 风格"]');
  const lastPost = url => {
    const c = [...cfg.calls].reverse().find(x => x.method === 'POST' && x.url === url);
    if (!c) return null;
    try { return JSON.parse(c.body); } catch { return null; }
  };

  const gear = [...sd.querySelectorAll('nav button')].find(b => b.querySelector('i.ph-gear-six'));
  if (gear) gear.click();
  await sleep(400);
  const opened = !!gear && !!modal() && !!claudeSection();
  record('设置/打开设置弹窗并读取模型配置',
    opened && keyInput()?.value === '****LAB1' && keyInput().type === 'password' && modal().textContent.includes('已配置'),
    `设置弹窗与模型配置表单已出现=${opened}；密钥输入框里的值=${JSON.stringify(keyInput()?.value ?? null)}，输入框类型=${keyInput()?.type}；显示“已配置”=${!!modal() && modal().textContent.includes('已配置')}`);

  const saved1 = clickButton(claudeSection(), '保存');
  await sleep(400);
  const b1 = lastPost('/api/settings/claude-config');
  record('设置/不改密钥直接保存时不提交掩码值',
    saved1 && !!b1 && !('apiKey' in b1) && !('proxyKey' in b1) && b1.provider === 'anthropic' && b1.model === 'lab-model-old' && b1.baseUrl === 'https://lab.invalid' &&
      !!modal() && modal().textContent.includes('配置已保存并生效'),
    `保存请求的请求体=${JSON.stringify(b1)}；界面提示=${!!modal() && modal().textContent.includes('配置已保存并生效') ? '“配置已保存并生效”' : '未出现'}`);

  type(cfg, 'input[placeholder="输入 API Key"]', 'lab-new-key-0001');
  type(cfg, 'input[placeholder="claude-sonnet-4-20250514"]', 'lab-model-new');
  const saved2 = clickButton(claudeSection(), '保存');
  await sleep(400);
  const b2 = lastPost('/api/settings/claude-config');
  record('设置/输入新密钥后保存会提交新值',
    saved2 && !!b2 && b2.apiKey === 'lab-new-key-0001' && b2.model === 'lab-model-new' && b2.provider === 'anthropic' && b2.baseUrl === 'https://lab.invalid',
    `请求体里：新密钥=${b2?.apiKey === 'lab-new-key-0001' ? '已提交（与输入一致）' : '未提交'}；模型=${JSON.stringify(b2?.model ?? null)}；请求体的其余字段=${JSON.stringify({ provider: b2?.provider, baseUrl: b2?.baseUrl, proxyUrl: b2?.proxyUrl })}`);

  const styleNav = modal() && [...modal().querySelectorAll('nav button')].find(b => b.textContent.trim() === 'UI 风格');
  if (styleNav) styleNav.click();
  await sleep(400);
  const loadedValue = styleBox()?.value ?? null;   // 进入“UI 风格”后表单里读到的原值
  const loaded = loadedValue === '测试风格';
  type(cfg, 'textarea[placeholder^="描述你期望的 UI 风格"]', '新风格-验收');
  const saved3 = clickButton(styleBox()?.parentElement, '保存');
  await sleep(400);
  const b3 = lastPost('/api/settings');
  const onlyStyle = !!b3 && Object.keys(b3).length === 1 && b3.uiStyle === '新风格-验收';
  record('设置/UI 风格的保存只提交风格本身',
    !!styleNav && loaded && saved3 && onlyStyle && !!styleBox() && styleBox().parentElement.textContent.includes('已保存'),
    `读到的原风格=${JSON.stringify(loadedValue)}；保存请求的请求体=${JSON.stringify(b3)}（只含风格本身=${onlyStyle}）；界面提示=${!!styleBox() && styleBox().parentElement.textContent.includes('已保存') ? '“已保存”' : '未出现'}`);

  record('设置/操作期间没有报错', cfg.problems.length === 0, cfg.problems.length ? cfg.problems.slice(0, 3).join(' | ') : '控制台没有错误输出');
  cfg.close();

  // ================================================================ 对话页的渲染（已登录状态）
  const app = await launch({ authenticated: true });
  const d = app.w.document;
  record('渲染/构建产物能启动', d.querySelectorAll('#app *').length > 0, `入口 ${app.entry}，#app 内元素 ${d.querySelectorAll('#app *').length} 个；启动时发出的请求 ${app.calls.length} 个`);

  d.querySelector('a[href="/chat"]').click();
  let bubbles = [];
  for (let i = 0; i < 40 && bubbles.length === 0; i++) { await sleep(100); bubbles = [...d.querySelectorAll('.prose-chat')]; }
  record('渲染/进入对话页并加载消息', bubbles.length >= 1 && (d.body.textContent || '').includes('请输出验收示例'),
    `地址 ${app.w.location.pathname}；界面显示了用户消息=${(d.body.textContent || '').includes('请输出验收示例')}；助手回复已渲染=${bubbles.length >= 1}`);

  const bubble = bubbles.find(b => (b.textContent || '').includes('验收示例')) || bubbles[0];
  if (bubble) {
    const bad = dangers(bubble);
    if (baseline) {
      record('渲染/助手回复里的可执行内容', bad.length > 0, `修复前的构建产物：${bad.join('、')}`);
    } else {
      record('渲染/助手回复里的可执行内容', bad.length === 0, bad.length ? '仍存在：' + bad.join('、') : 'script 标签、事件属性、javascript: 链接均为 0');
      record('渲染/Markdown 结构保留', !!bubble.querySelector('h2') && bubble.querySelectorAll('li').length === 3 && !!bubble.querySelector('table') &&
        (bubble.querySelector('pre code')?.textContent || '').trim() === 'console.log("hi")',
        `二级标题=${!!bubble.querySelector('h2')}；列表项=${bubble.querySelectorAll('li').length}；表格=${!!bubble.querySelector('table')}；代码块内容=${(bubble.querySelector('pre code')?.textContent || '').trim()}`);
      // 列表里直接写的 <img src=x onerror=…>：消毒后保留图片元素、去掉事件属性；行内代码里的同一段文字应保持为文本
      record('渲染/文字内容都还在', [...bubble.querySelectorAll('code')].some(c => c.textContent === '<img src=x onerror=alert(1)>') &&
        (bubble.textContent || '').includes('alert(1)') && (bubble.textContent || '').includes('危险链接'),
        `行内代码=${JSON.stringify([...bubble.querySelectorAll('code')].map(c => c.textContent).find(t => t.includes('onerror')) || null)}；` +
        `来自原始 HTML 的图片元素 ${bubble.querySelectorAll('img').length} 个，其中带事件属性的 ${bubble.querySelectorAll('img[onerror]').length} 个`);
    }
  }

  const ws = app.sockets[app.sockets.length - 1];
  const send = o => ws && ws.onmessage && ws.onmessage({ data: JSON.stringify(o) });
  if (ws) {
    send({ type: 'processing', conversationId: CONV, requestId: 'r1', message: '正在处理需求...' });
    await sleep(200);
    send({ type: 'claude_output', conversationId: CONV, message: STREAM });
    await sleep(400);
  }
  const streamEl = [...d.querySelectorAll('.prose-chat')].find(el => el !== bubble) || null;
  if (!streamEl) {
    record('渲染/界面收到流式文本', false, '没有在界面里找到流式输出的内容（任务事件的处理与预期不符）');
  } else {
    const bad = dangers(streamEl);
    if (baseline) {
      record('渲染/流式输出里的可执行内容', bad.length > 0, `修复前的构建产物：${bad.join('、')}`);
    } else {
      const parts = [...streamEl.querySelectorAll('*')].map(e => e.tagName.toLowerCase() + (e.getAttribute('href') ? `[href=${e.getAttribute('href')}]` : ''));
      record('渲染/界面收到流式文本', (streamEl.textContent || '').includes('正在生成') && parts.join(' ') === 'p img a',
        '流式区文字：' + JSON.stringify((streamEl.textContent || '').trim().slice(0, 60)) + '；元素：' + parts.join(' '));
      record('渲染/流式输出里的可执行内容', bad.length === 0, bad.length ? '仍存在：' + bad.join('、') : '事件属性、javascript: 链接均为 0');
    }
  }
  record('渲染/运行期间没有报错', app.problems.length === 0, app.problems.length ? app.problems.slice(0, 3).join(' | ') : '控制台没有错误输出');
  app.close();
} catch (e) {
  record('运行/脚本执行', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e).slice(0, 300));
}

for (const r of results) if (!r.ok) fails++;
console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
process.exit(fails ? 1 : 0);
