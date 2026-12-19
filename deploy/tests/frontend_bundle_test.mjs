#!/usr/bin/env node
/**
 * 前端构建产物的端到端检查（TASK-04B）
 *
 * 在 jsdom 里启动 control 镜像中**构建出的前端**（就是正式环境实际下发的那份代码，不是源码），
 * 接口请求和 WebSocket 都换成由脚本控制的替身，然后操作界面、检查渲染出来的 DOM：
 *
 *   登录：未登录时显示登录表单 → 输入账号密码后进入主界面；密码错误时留在登录页并提示。
 *   设置：打开设置弹窗读取模型配置（TASK-05 起是多份模型配置，接口返回的仍是脱敏后的密钥）→ 不改密钥直接保存时
 *         不会把掩码值当成新密钥提交 → 输入新密钥、改模型后保存会提交新值 → UI 风格的保存只提交风格本身。
 *   渲染：进入对话页，给界面一条同时含有正常 Markdown 和攻击写法的助手回复，再模拟一条流式输出，
 *         检查渲染结果里没有可执行内容、Markdown 结构和文字都保留。
 *
 * 这不是浏览器测试：jsdom 不执行脚本，所以这里能证明的是"界面操作走通了、渲染结果里没有可执行内容"，
 * 而不是"脚本没有被执行"；页面在真实浏览器里的观感仍需要人工确认。
 *
 * 用法见 markdown_xss_test.sh；--baseline 用于记录修复前构建产物的表现。
 * 退出码 = 失败数。
 */
import { launch, dangers, loginForm, type, sleep, CONV, REPLY, STREAM, record, finish } from './frontend_harness.mjs';

const baseline = process.argv.includes('--baseline');
// 假后端里的模型配置（TASK-05：多份配置）：与正式接口 /api/model-profiles 的返回约定一致，密钥是脱敏后的掩码值
const PROFILE = {
  id: 'prof-lab-1', name: '默认配置', provider: 'anthropic', providerLabel: 'Anthropic 兼容接口', envBased: true,
  baseUrl: 'https://lab.invalid', model: 'lab-model-old', proxyUrl: '', extraEnv: {},
  hasApiKey: true, apiKeyMasked: '****LAB1', hasProxyKey: false, proxyKeyMasked: '',
  isDefault: true, enabled: true, lastApiTest: null, lastApiTestAt: null, lastCliTest: null, lastCliTestAt: null,
  usageCount: 0, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
};
const PROVIDERS_META = [{
  key: 'anthropic', label: 'Anthropic 兼容接口', envBased: true, hasBaseUrl: true, hasProxy: false, fixedBaseUrl: '',
  defaultModel: 'claude-sonnet-4-20250514', hint: '', apiTestSupported: true
}];
const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const settingsReply = ctx => {
  if (ctx.path === '/api/model-profiles') return json({ success: true, data: [PROFILE], defaultId: PROFILE.id });
  if (ctx.path === '/api/model-profiles/meta') return json({ success: true, data: { providers: PROVIDERS_META } });
  if (ctx.path === '/api/settings') return json({ success: true, data: { uiStyle: '测试风格' } });
  return undefined;
};

try {
  // ================================================================ 登录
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
  const cfg = await launch({ authenticated: true, reply: settingsReply });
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
  // TASK-05：设置里的"模型配置"一节（多份配置）。桌面上可见的是右侧内容区里的那一份（设置弹窗在手机布局下还会各挂载一份隐藏的）
  const profilesSections = () => [...sd.querySelectorAll('.model-profiles-section')];
  const visibleSection = () => profilesSections().find(sec => sec.querySelector('button[data-action="edit"]')) || profilesSections()[0] || null;
  const visibleForm = () => profilesSections().map(sec => sec.querySelector('input[data-field="apiKey"]')).find(Boolean) || null;
  const styleBox = () => sd.querySelector('textarea[placeholder^="描述你期望的 UI 风格"]');
  const openEditor = () => {
    // 设置弹窗里的区块都是双实例：两份都要操作，断言才稳定
    for (const sec of profilesSections()) {
      const b = sec.querySelector('button[data-action="edit"]');
      if (b) b.click();
    }
  };
  const saveAll = () => profilesSections().map(sec => clickButton(sec, '保存')).every(Boolean);
  const lastPost = url => {
    const c = [...cfg.calls].reverse().find(x => x.method === 'POST' && x.url === url);
    if (!c) return null;
    try { return JSON.parse(c.body); } catch { return null; }
  };

  const gear = [...sd.querySelectorAll('nav button')].find(b => b.querySelector('i.ph-gear-six'));
  if (gear) gear.click();
  await sleep(400);
  const sec = visibleSection();
  const opened = !!gear && !!modal() && !!sec && profilesSections().length >= 1;
  record('设置/打开设置弹窗并读取模型配置',
    opened && sec.textContent.includes('****LAB1') && !sd.body.textContent.includes('lab-model-old\nlab-model-old') && sec.querySelectorAll('input[data-field="apiKey"]').length === 0,
    `设置弹窗与模型配置列表已出现=${opened}；列表里显示的是掩码=${!!sec && sec.textContent.includes('****LAB1')}；没有打开的编辑表单=${!!sec && sec.querySelectorAll('input[data-field="apiKey"]').length === 0}`);

  openEditor();
  await sleep(200);
  const keyBox = visibleForm();
  record('设置/掩码值只用于显示，不回填到密钥输入框',
    !!keyBox && keyBox.value === '' && keyBox.type === 'password' && String(keyBox.placeholder).includes('****LAB1'),
    `密钥输入框里的值=${JSON.stringify(keyBox?.value ?? null)}，输入框类型=${keyBox?.type}，占位文字带掩码=${String(keyBox?.placeholder).includes('****LAB1')}`);

  const saved1 = saveAll();
  await sleep(400);
  const puts1 = cfg.calls.filter(x => x.method === 'PUT' && x.url === '/api/model-profiles/prof-lab-1');
  const b1 = puts1.length ? JSON.parse(puts1[puts1.length - 1].body) : null;
  record('设置/不改密钥直接保存时不提交掩码值',
    saved1 && !!b1 && !('apiKey' in b1) && !('proxyKey' in b1) && b1.provider === 'anthropic' && b1.model === 'lab-model-old' && b1.baseUrl === 'https://lab.invalid'
      && !!modal() && modal().textContent.includes('配置已保存并生效'),
    `保存请求：${puts1.length ? 'PUT /api/model-profiles/prof-lab-1' : '无'}，请求体=${JSON.stringify(b1)}；界面提示=${!!modal() && modal().textContent.includes('配置已保存并生效') ? '“配置已保存并生效”' : '未出现'}`);

  openEditor();
  await sleep(200);
  for (const sec2 of profilesSections()) {
    type(cfg, '.model-profiles-section input[data-field="apiKey"]', 'lab-new-key-0001', sec2);
    type(cfg, '.model-profiles-section input[data-field="model"]', 'lab-model-new', sec2);
  }
  const saved2 = saveAll();
  await sleep(400);
  const puts2 = cfg.calls.filter(x => x.method === 'PUT' && x.url === '/api/model-profiles/prof-lab-1');
  const b2 = puts2.length ? JSON.parse(puts2[puts2.length - 1].body) : null;
  record('设置/输入新密钥后保存会提交新值',
    saved2 && !!b2 && b2.apiKey === 'lab-new-key-0001' && b2.model === 'lab-model-new' && b2.provider === 'anthropic' && b2.baseUrl === 'https://lab.invalid',
    `请求体里：新密钥=${b2?.apiKey === 'lab-new-key-0001' ? '已提交（与输入一致）' : '未提交'}；模型=${JSON.stringify(b2?.model ?? null)}；请求体的其余字段=${JSON.stringify({ provider: b2?.provider, baseUrl: b2?.baseUrl })}`);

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

finish();
