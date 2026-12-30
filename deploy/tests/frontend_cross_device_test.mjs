#!/usr/bin/env node
/**
 * 跨设备访问与异常处理（TASK-11）—— 对构建出的前端在 jsdom 里实测
 *
 * 起因：一台电脑上看不到任何对话、项目列表是空的、点“新对话”没有反应；换一台电脑（或无痕窗口）一切正常。
 * 根因：每台浏览器自己的 localStorage 里记着“当前项目”。那个项目后来被删除之后，顶栏显示的是“全部项目”，
 *       对话列表却还在按这个已经不存在的项目筛选（服务端如实返回空列表），新建对话也带着它的 ID 被控制台拒绝——
 *       而这些失败在界面上都没有任何提示。
 *
 *   R1 浏览器里记着的项目已经不存在（用户遇到的情况）     列表自动回到全部对话，旧 ID 被清掉，新对话不带旧项目
 *   R2 地址栏 ?project= 指向不存在的项目                  同上
 *   R3 项目在别的窗口 / 设备上被删除，本窗口还选着它      下一轮刷新后自动回到全部对话，并说明原因
 *   N1 正常情况不变：选中的项目还在                        仍按项目筛选，顶栏显示项目名
 *   L1 对话列表没有读到（网络异常）                        显示“对话列表没有读到”与重试，不显示成“没有对话”；重试后恢复
 *   L2 对话列表：服务器异常 / 数据无法解析 / 被拒绝 / 登录失效   各自的原因如实显示；登录失效回到登录页并说明原因，重新登录后恢复；
 *                                                                     主动退出时不提示“登录已失效”
 *   L3 新建对话被拒绝                                      说明原因，不再没有任何反应
 *   L4 对话内容、模型配置没有读到                          说明原因并可重试，不显示成空对话或“CLI 全局配置”
 *   W1 项目页：项目与应用没有读到                          说明原因并可重试，不显示成“还没有应用”；确实为空时才显示“还没有应用”
 *   W2 通信异常提示条；网络恢复后自动补拉                  顶栏下方出现提示；恢复后消失，列表自动重新读到
 *   W3 记着旧项目、而项目列表读不到                          不显示成“没有对话”，也不一直转圈；可以直接看全部对话
 *   X1 没有被接住的异常                                    界面提示一次，不再悄悄略过
 *   A1 启动时读不到登录状态                                停在说明原因的页面并可重试，不再直接进入一片空的工作台
 *   B1 浏览器不满足要求                                    入口页显示说明；应用脚本不启动
 *   V1 字体与图标随构建产物提供                            入口页不引用外部地址；用到的图标名都在样式表里；许可文本在仓库里
 *   C1 接口请求不进浏览器缓存
 *   Y1 顶栏项目菜单                                         项目列表没有读到时不显示成“还没有项目”
 *   Y2–Y6 项目页                                            数量、应用归属、项目里的应用 / 对话 / 版本：没有读到时如实说明并可重试
 *   Y7–Y10 文件管理、终端与日志、Skills、发布记录            没有读到时说明原因并可重试，不显示成空目录 / 暂无日志 / 暂无 Skills / 还没有发布记录
 *   Y11 原因文字不重复类别名，不带出服务端内部的报错
 *   Y12 浏览器报告断网                                      提示条立即出现，不等下一个轮询周期
 *   Y13 输入框里的候选（@ 页面与 Skills、@@ UI 风格）           没有读到时说明原因并可重试，不悄悄略过、不显示成“暂无匹配”
 *   Y14 对话上的操作（置顶 / 归档 / 重命名 / 删除 / 中断）没有成功     说明原因；没有成功就不改界面上的状态；不留未处理的异常
 *   Y15 顶栏：启动 / 停止 / 重启环境没有成功                       说明原因，不再像按钮没反应
 *   Y16 项目页：删除应用（仅移除登记）没有成功                    说明原因；不留未处理的异常
 *
 * 这不是浏览器测试（jsdom 不做布局，入口页里只有内联脚本会执行）：能证明的是界面逻辑、发出的请求和渲染出的 DOM；
 * 页面观感、各浏览器的实际表现需要人工或真实浏览器确认。
 * 对修复前的构建产物运行：R1–R3、L1–L4、W1–W2、A1、V1、C1 里失败的行就是这次修复解决的问题。
 * 用法见 markdown_xss_test.sh。退出码 = 失败数。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { launch, sleep, send, record, finish, DIST } from './frontend_harness.mjs';

const REPO = process.env.SS_REPO || '';
const P_ALIVE = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P_GONE = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C1 = 'c0000000-0000-4000-8000-000000000001';
const C2 = 'c0000000-0000-4000-8000-000000000002';
const C3 = 'c0000000-0000-4000-8000-000000000003';
const C_NEW = 'c0000000-0000-4000-8000-0000000000ff';
const AT = '2026-12-20T08:00:00.000Z';
const ALL = ['自由对话一', '自由对话二', '项目里的对话'];

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const row = (id, title, extra = {}) => ({
  id, title, created_at: AT, updated_at: AT, session_id: null, app_project_id: null, project_name: null,
  model_profile_id: null, model_profile_name: null, model_profile_enabled: false, pinned: false, archived: false, running: null, match: null, snippet: null, ...extra
});

/** 模拟的控制台数据。fail：接口路径 → 失败方式（'throw' = 请求没有发出去；{ status, body } = 返回了这个应答） */
const world = (extra = {}) => ({
  projects: [{ id: P_ALIVE, name: '直播项目', description: '', app_count: 0, conversation_count: 1, apps: [] }],
  rows: [row(C1, ALL[0]), row(C2, ALL[1]), row(C3, ALL[2], { app_project_id: P_ALIVE, project_name: '直播项目' })],
  profiles: [{ id: 'prof-a', name: '默认配置', provider: 'anthropic', model: 'glm-test', enabled: true, isDefault: true }],
  pages: [],
  fail: {},
  ...extra
});

// 与服务端的行为一致：列表按 projectId 筛选；新建对话带上的项目 ID 不存在时返回 404“项目不存在”
function serve(w) {
  return (ctx) => {
    const fail = ctx.query && w.fail[`${ctx.path}?${ctx.query}`] !== undefined ? w.fail[`${ctx.path}?${ctx.query}`] : w.fail[ctx.path];
    if (fail === 'throw') return { netfail: true };
    if (fail) return json(fail.body, fail.status);
    const q = Object.fromEntries(new URLSearchParams(ctx.query || ''));
    if (ctx.path === '/api/app-projects') return json({ success: true, data: w.projects });
    if (ctx.path === '/api/app/status') return json({ success: true, data: { frontend: { running: true } } });
    if (ctx.path === '/api/app-prod/status') return json({ success: true, data: { running: true } });
    if (ctx.path === '/api/pages') return json({ success: true, data: w.pages });
    if (ctx.path === '/api/ui-styles') return json({ success: true, data: w.styles || [] });
    if (ctx.path === '/api/conversations/list') {
      const rows = w.rows.filter(r => !q.projectId || r.app_project_id === q.projectId);
      return json({ success: true, data: rows, total: rows.length, limit: 100, offset: 0 });
    }
    if (ctx.path === '/api/conversations' && ctx.method === 'POST') {
      const body = JSON.parse(ctx.body || '{}');
      if (body.appProjectId && !w.projects.some(p => p.id === body.appProjectId)) return json({ success: false, error: '项目不存在' }, 404);
      const conv = row(C_NEW, '新对话', { app_project_id: body.appProjectId || null });
      w.rows.unshift(conv);
      return json({ success: true, data: conv });
    }
    if (ctx.path === '/api/model-profiles') return json({ success: true, data: w.profiles });
    // 文件管理：w.files = { '/': [...], '/app': [...] }，按 path 参数给出目录内容
    if (ctx.path === '/api/app/files') {
      const items = (w.files || {})[decodeURIComponent(q.path || '/')];
      return json({ success: true, data: items || [], path: q.path || '/' });
    }
    return undefined;
  };
}

/** 启动一份构建产物（已登录） */
async function open(opts = {}) {
  const w = opts.world || world();
  const pg = await launch({ authenticated: true, ...opts, world: undefined, reply: serve(w) });
  pg.world = w;
  await sleep(opts.wait ?? 700);
  return pg;
}
const note = (name, r, detail) => record(name, r.ok, detail);
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 300)); }
}
const goChat = async (pg) => {
  const link = pg.w.document.querySelector('a[href="/chat"]');
  if (!link) throw new Error(`工作台没有渲染出来（#app 子元素 ${pg.w.document.querySelector('#app').children.length} 个；控制台输出：${pg.problems.slice(0, 2).join(' | ') || '无'}）`);
  link.click();
  await sleep(700);
};
const aside = pg => pg.w.document.querySelector('aside.conv-list');
const titles = pg => [...(aside(pg)?.querySelectorAll('[data-testid="conv-title"]') || [])].map(e => e.textContent.trim());
const text = el => (el ? el.textContent.replace(/\s+/g, ' ') : '');
const listCalls = pg => pg.calls.filter(c => c.url === '/api/conversations/list' && c.method === 'GET');
const queryOf = c => Object.fromEntries(new URLSearchParams(c.query || ''));
const topProject = pg => text(pg.w.document.querySelector('[data-testid="topbar-project"]'));
const noticeText = pg => text(pg.w.document.querySelector('[data-testid="chat-notice"]'));
const clickIn = (root, selector) => { const b = root && root.querySelector(selector); if (b) b.click(); return !!b; };
const online = async (pg) => { pg.w.dispatchEvent(new pg.w.Event('online')); await sleep(700); };
/** 实时连接断开后重新连上（第二次及以后的 connected 事件）：对话页据此重新读取列表 */
const reconnect = async (pg) => { send(pg, { type: 'connected', processing: [], queued: [] }); await sleep(100); send(pg, { type: 'connected', processing: [], queued: [] }); await sleep(700); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ============================================================== R：当前项目已经不存在
const healed = async (pg, w) => {
  // 项目读到之后：列表请求不再带 projectId，显示全部对话，浏览器里的旧 ID 被清掉
  const last = listCalls(pg).pop();
  return {
    ok: same(titles(pg), ALL) && !!last && !('projectId' in queryOf(last))
      && pg.w.localStorage.getItem('devforge.currentProject') === null && topProject(pg).includes('全部项目')
      && !aside(pg).textContent.includes('这个项目下还没有对话'),
    detail: `显示的对话=${JSON.stringify(titles(pg))}；最后一次列表请求的参数=${JSON.stringify(queryOf(last || {}))}；浏览器里记住的当前项目=${JSON.stringify(pg.w.localStorage.getItem('devforge.currentProject'))}；顶栏=${topProject(pg)}`
  };
};

await section('R1 浏览器里记着的项目已经不存在', async () => {
  const pg = await open({ storage: { 'devforge.currentProject': P_GONE } });
  await goChat(pg);
  const r = await healed(pg);
  note('R1 自动回到全部对话', r, r.detail);
  // 点“新对话”：请求里不再带那个旧项目 ID，新对话正常出现在列表里并被选中
  const before = pg.calls.filter(c => c.url === '/api/conversations' && c.method === 'POST').length;
  clickIn(aside(pg), '[data-testid="new-conversation"]');
  await sleep(700);
  const post = pg.calls.filter(c => c.url === '/api/conversations' && c.method === 'POST')[before];
  const body = post ? JSON.parse(post.body || '{}') : null;
  note('R1 新对话不再带着旧项目',
    { ok: !!post && body.appProjectId === undefined && titles(pg)[0] === '新对话' && text(pg.w.document.querySelector('[data-testid="model-chip"]')) !== '' },
    `新对话请求=${post ? JSON.stringify(body) : '没有发出'}；列表第一项=${JSON.stringify(titles(pg)[0])}`);
  note('R1 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
  await pg.close();
});

await section('R2 地址栏 ?project= 指向不存在的项目', async () => {
  const pg = await open({ url: `http://localhost/chat?project=${P_GONE}` });
  await sleep(300);
  const r = await healed(pg);
  note('R2 自动回到全部对话', r, r.detail);
  await pg.close();
  // 项目列表已经读到之后才带着 ?project= 进入对话页（例如从别的页面跳转过来、或直接打开这个地址时项目列表先返回）
  const pg2 = await open({ url: `http://localhost/chat?project=${P_GONE}`, wait: 50 });
  await sleep(1200);
  const r2 = await healed(pg2);
  note('R2 项目列表先读到时同样生效', r2, r2.detail);
  await pg2.close();
  const pg3 = await open();
  pg3.w.history.pushState({}, '', '/chat?project=' + P_GONE);
  pg3.w.dispatchEvent(new pg3.w.PopStateEvent('popstate', { state: {} }));
  await sleep(900);
  const r3 = await healed(pg3);
  note('R2 页内跳转过来时同样生效', r3, r3.detail);
  await pg3.close();
});

await section('R3 项目在别的窗口里被删除', async () => {
  const w = world();
  const pg = await open({ world: w, storage: { 'devforge.currentProject': P_ALIVE } });
  await goChat(pg);
  const filtered = same(titles(pg), ['项目里的对话']) && topProject(pg).includes('直播项目');
  note('R3 删除之前按项目筛选', { ok: filtered }, `显示的对话=${JSON.stringify(titles(pg))}；顶栏=${topProject(pg)}`);
  // 另一个窗口删掉了这个项目：服务端解除对话的归属，项目列表里不再有它。本窗口在下一轮刷新时发现
  w.projects = [];
  w.rows = w.rows.map(r => ({ ...r, app_project_id: null, project_name: null }));
  await online(pg);
  const r = await healed(pg);
  note('R3 刷新后自动回到全部对话', r, r.detail);
  note('R3 说明原因', { ok: noticeText(pg).includes('项目已经不存在') }, `提示条="${noticeText(pg)}"`);
  note('R3 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
  await pg.close();
});

await section('N1 选中的项目还在时行为不变', async () => {
  const pg = await open({ storage: { 'devforge.currentProject': P_ALIVE } });
  await goChat(pg);
  const last = listCalls(pg).pop();
  const ok = same(titles(pg), ['项目里的对话']) && topProject(pg).includes('直播项目') && queryOf(last || {}).projectId === P_ALIVE
    && pg.w.localStorage.getItem('devforge.currentProject') === P_ALIVE && !pg.w.document.querySelector('[data-testid="chat-notice"]');
  note('N1 仍按项目筛选', { ok }, `显示的对话=${JSON.stringify(titles(pg))}；顶栏=${topProject(pg)}；列表请求参数=${JSON.stringify(queryOf(last || {}))}；提示条="${noticeText(pg)}"`);
  // 真的属于这个项目的空列表：如实显示“这个项目下还没有对话”（重新读取一次列表之后）
  pg.world.rows = pg.world.rows.filter(r => r.id !== C3);
  await reconnect(pg);
  note('N1 项目下确实没有对话时如实显示', { ok: same(titles(pg), []) && aside(pg).textContent.includes('这个项目下还没有对话') }, `显示的对话=${JSON.stringify(titles(pg))}`);
  await pg.close();
});

// ============================================================== L：对话页的各项读取
await section('L1 对话列表没有读到（网络异常）', async () => {
  const w = world(); w.fail['/api/conversations/list'] = 'throw';
  const pg = await open({ world: w });
  await goChat(pg);
  const box = aside(pg).querySelector('[data-testid="conv-load-error"]');
  note('L1 显示“没有读到”与原因', { ok: !!box && text(box).includes('对话列表没有读到') && text(box).includes('网络异常') && !aside(pg).textContent.includes('暂无对话') },
    `提示区="${text(box)}"；是否显示成“暂无对话”=${aside(pg).textContent.includes('暂无对话')}`);
  note('L1 其余部分照常可用', { ok: !!pg.w.document.querySelector('.app-shell') && !!pg.w.document.querySelector('[data-testid="topbar-dev"]') && pg.w.document.querySelector('[data-testid="topbar-dev"]').title.includes('运行中') },
    `工作台已显示=${!!pg.w.document.querySelector('.app-shell')}；DEV 状态=${pg.w.document.querySelector('[data-testid="topbar-dev"]')?.title}`);
  delete w.fail['/api/conversations/list'];
  const clicked = clickIn(box, 'button');
  await sleep(700);
  note('L1 重试后恢复', { ok: clicked && same(titles(pg), ALL) && !aside(pg).querySelector('[data-testid="conv-load-error"]') }, `显示的对话=${JSON.stringify(titles(pg))}`);
  await pg.close();
});

await section('L2 没读到的其它原因', async () => {
  const cases = [
    ['服务器异常', { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } }, '服务器异常', 'database is locked'],
    ['数据无法解析', { status: 200, body: '<!DOCTYPE html><html><body>proxy</body></html>' }, '数据解析异常', ''],
    ['请求被拒绝', { status: 403, body: { success: false, error: '请求来源不被允许' } }, '请求被拒绝', '']
  ];
  for (const [label, fail, want, mustNot] of cases) {
    const w = world(); w.fail['/api/conversations/list'] = fail;
    const pg = await open({ world: w });
    await goChat(pg);
    const box = aside(pg).querySelector('[data-testid="conv-load-error"]');
    const t = text(box);
    note(`L2 ${label}`, { ok: t.includes('对话列表没有读到') && t.includes(want) && !t.includes('暂无对话') && (!mustNot || !t.includes(mustNot)) },
      `提示区="${t.slice(0, 160)}"`);
    await pg.close();
  }
  const w = world(); w.fail['/api/conversations/list'] = { status: 401, body: { success: false, error: '未登录' } };
  const pg = await open({ world: w, loginStatus: 200 });      // 测试环境里重新登录时的应答
  await goChat(pg);
  const notice = () => text(pg.w.document.querySelector('[data-testid="login-notice"]'));
  note('L2 登录失效回到登录页并说明原因', { ok: !!pg.w.document.querySelector('[data-testid="login-view"]') && !pg.w.document.querySelector('aside.conv-list') && notice().includes('登录已失效') },
    `登录页=${!!pg.w.document.querySelector('[data-testid="login-view"]')}；说明="${notice()}"`);
  // 重新登录：说明消失，对话重新读到
  delete w.fail['/api/conversations/list'];
  for (const [sel, v] of [['#login-user', 'tester'], ['#login-pass', 'not-a-real-password']]) {
    const el = pg.w.document.querySelector(sel); el.value = v; el.dispatchEvent(new pg.w.Event('input', { bubbles: true }));
  }
  pg.w.document.querySelector('form.login-form').dispatchEvent(new pg.w.Event('submit', { bubbles: true, cancelable: true })); await sleep(1800);
  note('L2 重新登录后恢复', { ok: !!pg.w.document.querySelector('.app-shell') && !pg.w.document.querySelector('[data-testid="login-view"]') && !notice() && same(titles(pg), ALL) },
    `工作台=${!!pg.w.document.querySelector('.app-shell')}；登录页=${!!pg.w.document.querySelector('[data-testid="login-view"]')}；说明还在=${!!notice()}；地址=${pg.w.location.pathname}；对话列表=${!!pg.w.document.querySelector('aside.conv-list')}；显示的对话=${JSON.stringify(titles(pg))}；控制台输出=${pg.problems.slice(0, 2).join(' | ') || '无'}`);
  // 主动退出：回到登录页，但不提示“登录已失效”
  pg.w.document.querySelector('[data-testid="topbar-user"]').click(); await sleep(300);
  const out = [...pg.w.document.querySelectorAll('[data-testid="topbar-user-menu"] button')].find((x) => x.textContent.includes('退出登录'));
  if (out) out.click();
  await sleep(700);
  note('L2 主动退出时不提示“登录已失效”', { ok: !!pg.w.document.querySelector('[data-testid="login-view"]') && !notice() },
    `登录页=${!!pg.w.document.querySelector('[data-testid="login-view"]')}；说明="${notice()}"`);
  await pg.close();
});

await section('L2 刷新失败时保留已读到的列表', async () => {
  const pg = await open();
  await goChat(pg);
  pg.world.fail['/api/conversations/list'] = 'throw';
  pg.w.dispatchEvent(new pg.w.CustomEvent('devforge:reconnected'));
  await sleep(600);
  const stale = aside(pg).querySelector('[data-testid="conv-load-stale"]');
  note('L2 列表没有刷新时内容保留并说明', { ok: same(titles(pg), ALL) && !!stale && text(stale).includes('列表没有刷新') },
    `显示的对话=${JSON.stringify(titles(pg))}；提示="${text(stale)}"`);
  await pg.close();
});

await section('L3 新建对话被拒绝', async () => {
  const w = world(); w.fail['/api/conversations'] = { status: 404, body: { success: false, error: '项目不存在' } };
  const pg = await open({ world: w });
  await goChat(pg);
  clickIn(aside(pg), '[data-testid="new-conversation"]');
  await sleep(600);
  note('L3 说明原因', { ok: noticeText(pg).includes('新建对话没有成功') && noticeText(pg).includes('项目不存在') }, `提示条="${noticeText(pg)}"`);
  note('L3 过程中没有未处理的异常', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
  await pg.close();
});

await section('L4 对话内容、模型配置没有读到', async () => {
  const w = world(); w.fail[`/api/conversations/${C1}/messages`] = 'throw'; w.fail['/api/model-profiles/runtime'] = 'throw';
  const pg = await open({ world: w });
  await goChat(pg);
  const box = pg.w.document.querySelector('[data-testid="messages-error"]');
  const chip = pg.w.document.querySelector('[data-testid="model-chip"]');
  note('L4 对话内容：说明原因', { ok: !!box && text(box).includes('对话内容没有读到') && text(box).includes('网络异常') }, `提示="${text(box)}"`);
  note('L4 模型配置：不显示成“CLI 全局配置”', { ok: !!chip && text(chip).includes('模型配置没有读到') }, `模型按钮="${text(chip)}"`);
  chip && chip.click();
  await sleep(200);
  const modelErr = pg.w.document.querySelector('[data-testid="model-load-error"]');
  note('L4 模型菜单里说明原因', { ok: !!modelErr && text(modelErr).includes('模型配置没有读到') }, `菜单里的说明="${text(modelErr)}"`);
  delete w.fail[`/api/conversations/${C1}/messages`]; delete w.fail['/api/model-profiles/runtime'];
  clickIn(box, 'button'); clickIn(modelErr, 'button');
  await sleep(700);
  note('L4 重试后恢复', { ok: !pg.w.document.querySelector('[data-testid="messages-error"]') && text(pg.w.document.querySelector('[data-testid="model-chip"]')) === 'CLI 全局配置' },
    `对话内容提示还在=${!!pg.w.document.querySelector('[data-testid="messages-error"]')}；模型按钮="${text(pg.w.document.querySelector('[data-testid="model-chip"]'))}"`);
  await pg.close();
});

// ============================================================== W：项目页与通信提示
await section('W1 项目与应用没有读到', async () => {
  const w = world(); w.fail['/api/app-projects'] = 'throw';
  const pg = await open({ world: w });
  const box = pg.w.document.querySelector('[data-testid="projects-load-error"]');
  const body = text(pg.w.document.querySelector('[data-testid="projects-section"]'));
  note('W1 说明原因并提供重试', { ok: !!box && text(box).includes('项目与应用没有读到') && text(box).includes('网络异常') && !!box.querySelector('button') && !body.includes('还没有应用') },
    `提示="${text(box)}"；是否显示成“还没有应用”=${body.includes('还没有应用')}`);
  delete w.fail['/api/app-projects'];
  clickIn(box, 'button');
  await sleep(700);
  note('W1 重试后显示项目', { ok: !pg.w.document.querySelector('[data-testid="projects-load-error"]') && !!pg.w.document.querySelector('[data-testid="project-card"]') },
    `项目卡片=${!!pg.w.document.querySelector('[data-testid="project-card"]')}`);
  await pg.close();

  const empty = world({ projects: [], rows: [] });
  const pg2 = await open({ world: empty });
  const sec = text(pg2.w.document.querySelector('[data-testid="projects-section"]'));
  note('W1 确实为空时显示“还没有应用”', { ok: sec.includes('还没有应用') && !pg2.w.document.querySelector('[data-testid="projects-load-error"]') && !pg2.w.document.querySelector('[data-testid="projects-loading"]') },
    `提示条=${!!pg2.w.document.querySelector('[data-testid="projects-load-error"]')}；“还没有应用”=${sec.includes('还没有应用')}`);
  await pg2.close();
});

await section('W2 通信异常提示条与恢复', async () => {
  const w = world(); w.fail['/api/app-projects'] = 'throw'; w.fail['/api/conversations/list'] = 'throw';
  const pg = await open({ world: w });
  await goChat(pg);
  const banner = pg.w.document.querySelector('[data-testid="connection-banner"]');
  const dev = pg.w.document.querySelector('[data-testid="topbar-dev"]');
  note('W2 出现提示条', { ok: !!banner && text(banner).includes('网络异常') && !!banner.querySelector('button') }, `提示条="${text(banner)}"`);
  note('W2 列表显示没有读到', { ok: !!aside(pg).querySelector('[data-testid="conv-load-error"]') && !aside(pg).textContent.includes('暂无对话') }, `提示区="${text(aside(pg).querySelector('[data-testid="conv-load-error"]'))}"`);
  note('W2 已读到的环境状态照常显示', { ok: !!dev && dev.title.includes('运行中') }, `DEV 状态=${dev?.title}`);
  delete w.fail['/api/app-projects']; delete w.fail['/api/conversations/list'];
  await online(pg);
  note('W2 恢复后提示条消失、列表自动读到', { ok: !pg.w.document.querySelector('[data-testid="connection-banner"]') && same(titles(pg), ALL) },
    `提示条还在=${!!pg.w.document.querySelector('[data-testid="connection-banner"]')}；显示的对话=${JSON.stringify(titles(pg))}`);
  await pg.close();

  const w2 = world(); w2.fail['/api/app/status'] = 'throw';
  const pg2 = await open({ world: w2 });
  const dev2 = pg2.w.document.querySelector('[data-testid="topbar-dev"]');
  const banner2 = pg2.w.document.querySelector('[data-testid="connection-banner"]');
  note('W2 环境状态没读到时不显示成“已停止”', { ok: !!dev2 && dev2.title.includes('状态未知') && !!banner2 }, `DEV 状态=${dev2?.title}；提示条="${text(banner2)}"`);
  await pg2.close();
});

await section('W3 记着旧项目、而项目列表读不到', async () => {
  const w = world(); w.fail['/api/app-projects'] = 'throw';
  const pg = await open({ world: w, storage: { 'devforge.currentProject': P_GONE } });
  await goChat(pg);
  const box = aside(pg).querySelector('[data-testid="conv-filter-blocked"]');
  const a = aside(pg).textContent;
  note('W3 说明无法按项目筛选', { ok: !!box && a.includes('项目列表没有读到') && !a.includes('这个项目下还没有对话') && !a.includes('暂无对话') && !aside(pg).querySelector('[data-testid="conv-loading"]') },
    `提示区="${text(box)}"`);
  clickIn(box, 'button');
  await sleep(700);
  note('W3 可以直接看全部对话', { ok: same(titles(pg), ALL) && !aside(pg).querySelector('[data-testid="conv-filter-blocked"]') }, `显示的对话=${JSON.stringify(titles(pg))}`);
  delete w.fail['/api/app-projects'];
  await online(pg);
  note('W3 网络恢复后旧项目被清掉', { ok: same(titles(pg), ALL) && pg.w.localStorage.getItem('devforge.currentProject') === null }, `浏览器里记住的当前项目=${JSON.stringify(pg.w.localStorage.getItem('devforge.currentProject'))}；显示的对话=${JSON.stringify(titles(pg))}`);
  await pg.close();
});

await section('X1 没有被接住的异常', async () => {
  const pg = await open();
  const reject = (message) => {
    const ev = new pg.w.Event('unhandledrejection');
    Object.defineProperty(ev, 'reason', { value: new Error(message) });
    pg.w.dispatchEvent(ev);
  };
  reject('演示：复制没有成功');
  await sleep(150);
  const toast = () => pg.w.document.querySelector('[data-testid="unexpected-toast"]');
  const first = text(toast());
  reject('演示：复制没有成功');
  await sleep(150);
  const second = text(toast());
  pg.w.__devforgeReportError(new Error('演示：组件里出错'));
  await sleep(150);
  const third = text(toast());
  clickIn(toast(), 'button');
  await sleep(150);
  note('X1 提示一次并可关闭', { ok: first.includes('操作没有完成') && first.includes('复制没有成功') && second === first && third.includes('组件里出错') && !toast() },
    `第一次="${first}"；同样的内容再次出现="${second === first ? '不重复提示' : '重复了'}"；组件里的异常="${third}"；关闭后还在=${!!toast()}`);
  await pg.close();
});

// ============================================================== A：启动
await section('A1 启动时读不到登录状态', async () => {
  const w = world(); w.authDown = true;
  const pg = await launch({ authenticated: true, reply: ctx => (ctx.path === '/api/auth/check' && w.authDown) ? { netfail: true } : serve(w)(ctx) });
  await sleep(800);
  const box = pg.w.document.querySelector('[data-testid="auth-error"]');
  note('A1 停在说明原因的页面', { ok: !!box && text(box).includes('登录状态没有读到') && text(box).includes('网络异常') && !pg.w.document.querySelector('.app-shell') },
    `提示="${text(box).slice(0, 140)}"；进入工作台=${!!pg.w.document.querySelector('.app-shell')}`);
  w.authDown = false;
  clickIn(box, '[data-testid="auth-retry"]');
  await sleep(900);
  note('A1 重试后进入工作台', { ok: !pg.w.document.querySelector('[data-testid="auth-error"]') && !!pg.w.document.querySelector('.app-shell') }, `工作台=${!!pg.w.document.querySelector('.app-shell')}`);
  await pg.close();
  // 不去点重试：网络恢复（这里是服务恢复应答）之后，页面自己每 5 秒再试一次，读到就进入工作台，期间不闪回“加载中”
  const w2 = world(); w2.authDown = true;
  const pg2 = await launch({ authenticated: true, reply: ctx => (ctx.path === '/api/auth/check' && w2.authDown) ? { netfail: true } : serve(w2)(ctx) });
  await sleep(700);
  const before = pg2.w.document.querySelector('[data-testid="auth-error"]');
  w2.authDown = false;
  await sleep(5600);
  note('A1 网络恢复后自动恢复', { ok: !!before && !pg2.w.document.querySelector('[data-testid="auth-error"]') && !!pg2.w.document.querySelector('.app-shell') },
    `恢复前停在说明页=${!!before}；5 秒后进入工作台=${!!pg2.w.document.querySelector('.app-shell')}`);
  await pg2.close();
});

// ============================================================== B：浏览器不满足要求
await section('B1 浏览器不满足要求', async () => {
  const { JSDOM } = createRequire(process.env.SS_TEST_DEPS || '/test-deps/node_modules')('jsdom');
  const html = readFileSync(DIST + '/index.html', 'utf8');
  // jsdom 自己没有 fetch，也没有 CSS @layer 对应的 CSSLayerBlockRule：满足要求的那个窗口把这两项补上，才相当于真实的现代浏览器
  const modern = (window) => { window.fetch = function () {}; window.CSSLayerBlockRule = function () {}; };
  const old = new JSDOM(html, { url: 'http://localhost/', runScripts: 'dangerously',
    beforeParse(window) { modern(window); delete window.Array.prototype.at; } });
  const box = old.window.document.querySelector('[data-testid="unsupported-browser"]');
  const shown = text(box);
  note('B1 入口页显示说明', { ok: !!box && shown.includes('当前浏览器版本过低') && shown.includes('Chrome / Edge 99') && shown.includes('Safari 15.4') && Array.isArray(old.window.__devforgeUnsupported) && old.window.__devforgeUnsupported.includes('Array.prototype.at') },
    `说明="${shown.slice(0, 130)}"`);
  old.window.close();
  const fine = new JSDOM(html, { url: 'http://localhost/', runScripts: 'dangerously', beforeParse: modern });
  const fineFlag = fine.window.__devforgeUnsupported;
  note('B1 满足要求时不显示', { ok: !fine.window.document.querySelector('[data-testid="unsupported-browser"]') && !fineFlag }, `标志=${JSON.stringify(fineFlag)}`);
  fine.window.close();
  // 脚本都能执行，但浏览器不认识样式里的 @layer（整页会没有样式）：同样先说明
  const noLayer = new JSDOM(html, { url: 'http://localhost/', runScripts: 'dangerously', beforeParse(window) { window.fetch = function () {}; } });
  note('B1 不支持样式 @layer 时也先说明', { ok: !!noLayer.window.document.querySelector('[data-testid="unsupported-browser"]') && JSON.stringify(noLayer.window.__devforgeUnsupported) === JSON.stringify(['CSS @layer']) },
    `标志=${JSON.stringify(noLayer.window.__devforgeUnsupported)}`);
  noLayer.window.close();

  const pg = await launch({ authenticated: true, windowInit: w => { w.__devforgeUnsupported = ['Array.prototype.at']; } });
  await sleep(500);
  note('B1 应用脚本不启动', { ok: pg.w.document.querySelector('#app').children.length === 0 }, `#app 的子元素数=${pg.w.document.querySelector('#app').children.length}`);
  await pg.close();
});

// ============================================================== Y：其它页面与入口：没有读到时不显示成“没有”
const clickText = (root, selector, needle) => { const b = [...(root || document).querySelectorAll(selector)].find(x => x.textContent.replace(/\s+/g, ' ').includes(needle)); if (b) b.click(); return !!b; };
const goTo = async (pg, href, wait = 800) => { pg.w.document.querySelector(`a[href="${href}"]`).click(); await sleep(wait); };
const openDetail = async (pg) => { pg.w.document.querySelector('[data-testid="project-card"] button[title^="打开项目"]').click(); await sleep(600); };
const mainOf = pg => text(pg.w.document.querySelector('[data-testid="projects-section"] section'));

await section('Y1 顶栏项目菜单', async () => {
  const w = world({ projects: [] }); w.fail['/api/app-projects'] = 'throw';
  const pg = await open({ world: w });
  const menu = () => pg.w.document.querySelector('[data-testid="topbar-project-menu"]');
  pg.w.document.querySelector('[data-testid="topbar-project"]').click(); await sleep(200);
  const box = () => menu() && menu().querySelector('[data-testid="topbar-projects-empty"]');
  const t1 = text(box());
  note('Y1 项目列表没有读到时不显示成“还没有项目”', { ok: t1.includes('项目列表没有读到') && t1.includes('网络异常') && !t1.includes('还没有项目') && !!box().querySelector('button') }, `菜单里的说明="${t1}"`);
  delete w.fail['/api/app-projects'];
  box().querySelector('button').click(); await sleep(800);
  const t2 = text(box());
  note('Y1 读到之后确实没有项目时如实显示', { ok: t2.includes('还没有项目') && !t2.includes('没有读到') }, `菜单里的说明="${t2}"`);
  await pg.close();
});

await section('Y2 项目页左栏的数量', async () => {
  const w = world(); w.fail['/api/pages'] = 'throw';
  const pg = await open({ world: w });
  const side = () => text(pg.w.document.querySelector('aside[aria-label="项目列表"]'));
  note('Y2 应用没有读到时数量不显示成 0', { ok: /项目\s*1\b/.test(side()) && /全部项目\s*1\b/.test(side()) && /未归属应用\s*…/.test(side()) }, `左栏="${side().slice(0, 80)}"`);
  await pg.close();
  const w2 = world(); w2.fail['/api/app-projects'] = 'throw';
  const pg2 = await open({ world: w2 });
  const side2 = text(pg2.w.document.querySelector('aside[aria-label="项目列表"]'));
  note('Y2 项目没有读到时数量不显示成 0', { ok: /项目\s*…/.test(side2) && /全部项目\s*…/.test(side2) }, `左栏="${side2.slice(0, 80)}"`);
  await pg2.close();

  // 应用没有读到、项目读到了：项目卡片里的应用数显示“…”，不说“这个项目下还没有应用”
  const w3 = world(); w3.fail['/api/pages'] = 'throw';
  const pg3 = await open({ world: w3 });
  const body3 = text(pg3.w.document.querySelector('[data-testid="projects-section"]'));
  note('Y2 应用没有读到时不说“这个项目下还没有应用”', { ok: body3.includes('应用还没有读到') && !body3.includes('这个项目下还没有应用') && /… 个应用/.test(body3) && !/\b0 个应用/.test(body3) },
    `项目页="${body3.slice(0, 150)}"`);
  await pg3.close();

  // 项目没有读到、应用读到了：判断不了归属，不把应用列成“未归属应用”
  const w4 = world({ pages: [{ id: 'page-1', title: '演示应用', route_path: '/demo', status: 'active', app_project_id: P_ALIVE }] }); w4.fail['/api/app-projects'] = 'throw';
  const pg4 = await open({ world: w4 });
  const body4 = text(pg4.w.document.querySelector('[data-testid="projects-section"]'));
  note('Y2 项目没有读到时不把应用列成“未归属应用”', { ok: body4.includes('项目与应用没有读到') && !body4.includes('演示应用') && /未归属应用\s*…/.test(body4) },
    `项目页="${body4.slice(0, 150)}"`);
  delete w4.fail['/api/app-projects'];
  clickText(pg4.w.document, '[data-testid="projects-load-error"] button', '重试'); await sleep(800);
  const body5 = text(pg4.w.document.querySelector('[data-testid="projects-section"]'));
  note('Y2 项目读到后应用归到所属项目', { ok: body5.includes('演示应用') && !body5.includes('未归属应用 0') && /应用 1 个/.test(body5) }, `项目页="${body5.slice(0, 170)}"`);
  await pg4.close();
});

await section('Y3 项目页「未归属应用」', async () => {
  const w = world(); w.fail['/api/pages'] = 'throw';
  const pg = await open({ world: w });
  pg.w.document.querySelector('[data-testid="side-standalone"]').click(); await sleep(500);
  const t = mainOf(pg);
  note('Y3 应用没有读到时不显示成“没有未归属的应用”', { ok: t.includes('应用没有读到') && !t.includes('没有未归属的应用') }, `主区域="${t.slice(0, 120)}"`);
  delete w.fail['/api/pages'];
  clickText(pg.w.document, '[data-testid="projects-load-error"] button', '重试'); await sleep(800);
  note('Y3 重试后如实显示', { ok: mainOf(pg).includes('没有未归属的应用') && !mainOf(pg).includes('没有读到') }, `主区域="${mainOf(pg).slice(0, 120)}"`);
  await pg.close();
});

await section('Y4–Y6 项目详情里的应用、对话、版本', async () => {
  // 应用没有读到
  const w = world(); w.fail['/api/pages'] = 'throw';
  const pg = await open({ world: w });
  await openDetail(pg);
  const t = mainOf(pg);
  note('Y6 应用没有读到时不显示成“这个项目下还没有应用”', { ok: t.includes('应用没有读到') && !t.includes('这个项目下还没有应用') }, `主区域="${t.slice(0, 140)}"`);
  delete w.fail['/api/pages'];
  clickText(pg.w.document, '[data-testid="project-apps-loading"] button', '重试'); await sleep(800);
  note('Y6 重试后如实显示', { ok: mainOf(pg).includes('这个项目下还没有应用') && !mainOf(pg).includes('没有读到') }, `主区域="${mainOf(pg).slice(0, 140)}"`);
  await pg.close();

  // 关联对话：服务器异常
  const w4 = world(); w4.fail['/api/conversations/list'] = { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } };
  const pg4 = await open({ world: w4 });
  await openDetail(pg4);
  clickText(pg4.w.document, '.tabs .tab', '关联对话'); await sleep(700);
  const err = () => pg4.w.document.querySelector('[data-testid="project-convs-error"]');
  const t4 = text(err());
  note('Y4 对话没有读到时说明原因', { ok: t4.includes('对话没有读到') && t4.includes('服务器异常（HTTP 500）') && !t4.includes('database is locked') && !mainOf(pg4).includes('这个项目下还没有对话') && !t4.includes('服务器异常：服务器异常') },
    `提示="${t4.slice(0, 120)}"`);
  delete w4.fail['/api/conversations/list'];
  clickIn(err(), 'button'); await sleep(800);
  const rows = [...pg4.w.document.querySelectorAll('.conv-row')].map(e => text(e));
  note('Y4 重试后显示这个项目的对话', { ok: !err() && rows.length === 1 && rows[0].includes('项目里的对话') }, `显示的对话=${JSON.stringify(rows.map(r => r.slice(0, 20)))}`);
  // 已有列表、这次没有刷新：保留原有内容并说明
  w4.fail['/api/conversations/list'] = 'throw';
  clickIn(pg4.w.document, '.tabs .tab', '应用'); await sleep(200);
  clickText(pg4.w.document, '.tabs .tab', '关联对话'); await sleep(700);
  const stale = pg4.w.document.querySelector('[data-testid="project-convs-stale"]');
  note('Y4 刷新失败时保留已读到的对话并说明', { ok: !!stale && text(stale).includes('没有刷新') && text(stale).includes('网络异常') && [...pg4.w.document.querySelectorAll('.conv-row')].length === 1 },
    `提示="${text(stale)}"；显示的对话=${[...pg4.w.document.querySelectorAll('.conv-row')].length} 条`);
  await pg4.close();

  // 版本
  const w5 = world(); w5.fail['/api/git/versions'] = 'throw';
  const pg5 = await open({ world: w5 });
  await openDetail(pg5);
  clickText(pg5.w.document, '.tabs .tab', '版本'); await sleep(700);
  const box5 = () => pg5.w.document.querySelector('[data-testid="project-versions-error"]');
  note('Y5 版本信息没有读到时不显示成“还没有可用的版本”', { ok: !!box5() && text(box5()).includes('网络异常') && mainOf(pg5).includes('版本信息没有读到') && !mainOf(pg5).includes('还没有可用的版本') },
    `提示="${text(box5())}"；主区域=${mainOf(pg5).slice(0, 100)}`);
  delete w5.fail['/api/git/versions'];
  clickIn(box5(), 'button'); await sleep(800);
  note('Y5 重试后恢复', { ok: !box5() && mainOf(pg5).includes('还没有可用的版本') }, `提示还在=${!!box5()}`);
  await pg5.close();
});

await section('Y7 文件管理', async () => {
  const w = world({ files: {
    '/': [{ name: 'app', type: 'directory', size: 4096, modified: 'Dec 1 10:00', permissions: 'drwxr-xr-x' }, { name: 'README.md', type: 'file', size: 12, modified: 'Dec 1 10:00', permissions: '-rw-r--r--' }],
    '/app': [{ name: 'main.js', type: 'file', size: 12, modified: 'Dec 1 10:00', permissions: '-rw-r--r--' }]
  } });
  w.fail['/api/app/files'] = { status: 500, body: { success: false, error: 'Error: No such container: app-dev' } };
  w.fail['/api/app/files?path=%2Fapp'] = { status: 500, body: { success: false, error: 'Error: No such container: app-dev' } };
  const pg = await open({ world: w });
  await goTo(pg, '/files');
  const tree = () => pg.w.document.querySelector('[data-testid="file-tree"]');
  const box = () => tree().querySelector('[data-testid="file-tree-error"]');
  const t = text(box());
  note('Y7 根目录没有读到时不显示成空目录', { ok: t.includes('文件列表没有读到') && t.includes('服务器异常（HTTP 500）') && !t.includes('No such container') && !!box().querySelector('button') && tree().querySelectorAll('.tree-node').length === 0 },
    `提示="${t}"`);
  delete w.fail['/api/app/files'];
  box().querySelector('button').click(); await sleep(800);
  const names = () => [...tree().querySelectorAll('.tree-node')].map(e => text(e));
  note('Y7 重试后显示根目录', { ok: !box() && JSON.stringify(names()) === JSON.stringify(['app', 'README.md']) }, `文件列表=${JSON.stringify(names())}`);
  // 展开一个没有读到的子目录：不把它显示成空文件夹
  tree().querySelector('.tree-node').click(); await sleep(800);
  const t2 = text(box());
  note('Y7 子目录没有读到时不显示成空文件夹', { ok: t2.includes('「/app」的内容没有读到') && names().length === 2 && text(tree()).includes('文件列表没有刷新') === false }, `提示="${t2}"；文件列表=${JSON.stringify(names())}`);
  delete w.fail['/api/app/files?path=%2Fapp'];
  box().querySelector('button').click(); await sleep(800);
  note('Y7 重试后展开子目录', { ok: !box() && names().length === 3 && names()[1] === 'main.js' }, `文件列表=${JSON.stringify(names())}`);
  await pg.close();
});

await section('Y8 终端与日志', async () => {
  const w = world(); w.fail['/api/app/logs'] = { status: 500, body: { success: false, error: 'Error: No such container: app-dev' } };
  const pg = await open({ world: w });
  await goTo(pg, '/terminal');
  const view = () => pg.w.document.querySelector('[data-testid="log-view"]');
  const t = text(view());
  note('Y8 应用日志没有读到时不显示成“暂无日志”', { ok: t.includes('日志没有读到') && t.includes('服务器异常（HTTP 500）') && !t.includes('暂无日志') && !t.includes('No such container') }, `日志区="${t}"`);
  pg.w.document.querySelector('[data-testid="log-tab-control"]').click(); await sleep(300);
  note('Y8 另一份日志读到了（确实为空）时如实显示', { ok: text(view()).includes('暂无日志') && !text(view()).includes('没有读到') }, `控制台日志区="${text(view())}"`);
  pg.w.document.querySelector('[data-testid="log-tab-app"]').click(); await sleep(300);
  delete w.fail['/api/app/logs'];
  clickIn(view(), 'button'); await sleep(800);
  note('Y8 重试后恢复', { ok: text(view()).includes('暂无日志') && !text(view()).includes('没有读到') }, `日志区="${text(view())}"`);
  await pg.close();
});

await section('Y9 设置里的 Skills', async () => {
  const w = world(); w.fail['/api/skills'] = 'throw';
  const pg = await open({ world: w });
  pg.w.document.querySelector('.nav-foot button.nav-item').click(); await sleep(400);
  clickText(pg.w.document, 'button', 'Skills'); await sleep(700);
  const box = () => pg.w.document.querySelector('[data-testid="skills-load-error"]');
  const t = text(box());
  note('Y9 没有读到时不显示成“暂无 Skills”', { ok: t.includes('Skills 没有读到') && t.includes('网络异常') && !pg.w.document.body.textContent.includes('暂无 Skills') && !!box().querySelector('button') }, `提示="${t}"`);
  delete w.fail['/api/skills'];
  box().querySelector('button').click(); await sleep(800);
  note('Y9 重试后如实显示', { ok: !box() && pg.w.document.body.textContent.includes('暂无 Skills') }, `提示还在=${!!box()}；显示“暂无 Skills”=${pg.w.document.body.textContent.includes('暂无 Skills')}`);
  await pg.close();
});

await section('Y10 发布与版本里的发布记录', async () => {
  const w = world(); w.fail['/api/publish/records'] = { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } };
  const pg = await open({ world: w });
  await goTo(pg, '/release');
  const box = () => pg.w.document.querySelector('[data-testid="publish-records-error"]');
  const t = text(box());
  note('Y10 没有读到时不显示成“还没有发布记录”', { ok: t.includes('发布记录没有读到') && t.includes('服务器异常（HTTP 500）') && !t.includes('database is locked') && !pg.w.document.body.textContent.includes('还没有发布记录') && !!box().querySelector('button') }, `提示="${t}"`);
  delete w.fail['/api/publish/records'];
  box().querySelector('button').click(); await sleep(800);
  note('Y10 重试后如实显示', { ok: !box() && pg.w.document.body.textContent.includes('还没有发布记录') }, `提示还在=${!!box()}；显示“还没有发布记录”=${pg.w.document.body.textContent.includes('还没有发布记录')}`);
  await pg.close();
});

await section('Y11 原因文字', async () => {
  const w = world(); w.fail['/api/pages'] = { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } };
  const pg = await open({ world: w });
  const t = text(pg.w.document.querySelector('[data-testid="projects-load-error"]'));
  note('Y11 不重复类别名，不带出服务端内部的报错', { ok: t.includes('项目与应用没有读到') && t.includes('服务器异常（HTTP 500）') && !t.includes('服务器异常：服务器异常') && !t.includes('database is locked') }, `提示="${t}"`);
  await pg.close();
});

await section('Y12 浏览器报告断网', async () => {
  const pg = await open();
  const count = () => pg.calls.filter(c => c.url === '/api/app-projects').length;
  const before = count();
  Object.defineProperty(pg.w.navigator, 'onLine', { value: false, configurable: true });
  pg.world.fail['/api/app-projects'] = 'throw'; pg.world.fail['/api/app/status'] = 'throw';
  pg.w.dispatchEvent(new pg.w.Event('offline'));
  await sleep(800);
  const banner = pg.w.document.querySelector('[data-testid="connection-banner"]');
  note('Y12 断网后立即重读并出现提示条', { ok: count() > before && !!banner && text(banner).includes('网络已断开') && !!banner.querySelector('button') },
    `断网前后读取项目列表的次数=${before} → ${count()}；提示条="${text(banner)}"`);
  delete pg.world.fail['/api/app-projects']; delete pg.world.fail['/api/app/status'];
  Object.defineProperty(pg.w.navigator, 'onLine', { value: true, configurable: true });
  await online(pg);
  note('Y12 网络恢复后提示条消失', { ok: !pg.w.document.querySelector('[data-testid="connection-banner"]') }, `提示条还在=${!!pg.w.document.querySelector('[data-testid="connection-banner"]')}`);
  await pg.close();
});

await section('Y13 输入框里的候选：页面与 Skills、UI 风格', async () => {
  const w = world(); w.pages = []; w.fail['/api/pages'] = 'throw'; w.fail['/api/ui-styles'] = { status: 500, body: { success: false, error: 'ENOENT: scandir /app/claude/ui-styles' } };
  const pg = await open({ world: w });
  await goChat(pg);
  const typeInto = async (value) => {
    const el = pg.w.document.querySelector('textarea.composer-input');
    el.focus(); el.value = value; el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new pg.w.Event('input', { bubbles: true }));
    await sleep(600);
  };
  const press = (sel) => { const b = pg.w.document.querySelector(sel); if (b) b.dispatchEvent(new pg.w.Event('mousedown', { bubbles: true, cancelable: true })); return !!b; };
  await typeInto('@');
  const box = () => pg.w.document.querySelector('[data-testid="mention-load-error"]');
  const t = text(box());
  note('Y13 @：页面与 Skills 没有读到时说明原因', { ok: t.includes('页面与 Skills 没有读到') && t.includes('网络异常') && !t.includes('暂无') && !!box()?.querySelector('button') }, `面板="${t}"`);
  delete w.fail['/api/pages']; w.pages = [{ id: 'page-1', title: '首页', route_path: '/' }];
  const pressed = press('[data-testid="mention-retry"]'); await sleep(800);
  note('Y13 @：重试后列出页面', { ok: pressed && !box() && [...pg.w.document.querySelectorAll('.mention-popover .mention-item')].map((e) => text(e)).join(' ').includes('首页') },
    `点了重试=${pressed}；提示还在=${!!box()}；候选=${JSON.stringify([...pg.w.document.querySelectorAll('.mention-popover .mention-item')].map((e) => text(e).slice(0, 30)))}`);
  await typeInto('@@');
  const sbox = () => pg.w.document.querySelector('[data-testid="ui-styles-error"]');
  const st = text(sbox());
  note('Y13 @@：UI 风格没有读到时不显示成“暂无匹配”', { ok: st.includes('UI 风格没有读到') && st.includes('服务器异常（HTTP 500）') && !st.includes('ENOENT') && !pg.w.document.querySelector('.style-popover').textContent.includes('暂无匹配的 UI 风格') && !!sbox()?.querySelector('button') },
    `面板="${st}"`);
  delete w.fail['/api/ui-styles']; w.styles = [];
  const pressed2 = press('[data-testid="ui-styles-retry"]'); await sleep(800);
  note('Y13 @@：重试后，确实没有风格时如实显示', { ok: pressed2 && !sbox() && pg.w.document.querySelector('.style-popover').textContent.includes('暂无匹配的 UI 风格') },
    `点了重试=${pressed2}；提示还在=${!!sbox()}；面板="${text(pg.w.document.querySelector('.style-popover')).slice(0, 60)}"`);
  await pg.close();
});

// ============================================================== Y14–Y16：操作没有成功时说明原因（原来失败时没有任何提示）
const toastText = (pg) => text(pg.w.document.querySelector('[data-testid="chat-notice"]'));
const topToast = (pg) => text(pg.w.document.querySelector('[data-testid="unexpected-toast"]'));
const openRowMenu = async (pg, index = 0) => {
  const b = pg.w.document.querySelectorAll('aside.conv-list .conv-more .more-btn')[index];
  if (b) b.click();
  await sleep(300);
  return !!b;
};
const pick = async (pg, selector, label) => {
  const b = [...pg.w.document.querySelectorAll(selector)].find((x) => x.textContent.includes(label));
  if (b && !b.disabled) b.click();
  await sleep(700);
  return !!b && !b.disabled;
};

await section('Y14 对话上的操作没有成功时说明原因', async () => {
  const w = world(); w.fail[`/api/conversations/${C1}/meta`] = 'throw';
  const pg = await open({ world: w });
  await goChat(pg);
  // 每一步之后点“知道了”关掉上一步的提示，免得两条提示混在一起
  const dismiss = async () => { const b = pg.w.document.querySelector('[data-testid="chat-notice"] button'); if (b) b.click(); await sleep(200); };
  // 置顶：请求没有发出去
  const opened = await openRowMenu(pg);
  const pinned = await pick(pg, '[data-testid="conv-menu-dropdown"] .menu-item', '置顶');
  note('Y14 置顶没有成功', { ok: opened && pinned && toastText(pg).includes('操作没有成功') && toastText(pg).includes('连不上控制台') && same(titles(pg), ALL) },
    `提示="${toastText(pg)}"；列表顺序=${JSON.stringify(titles(pg))}`);
  await dismiss();
  // 归档：服务器异常
  w.fail[`/api/conversations/${C1}/meta`] = { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } };
  await openRowMenu(pg);
  const archived = await pick(pg, '[data-testid="conv-menu-dropdown"] .menu-item', '归档');
  note('Y14 归档没有成功', { ok: archived && toastText(pg).includes('操作没有成功：服务器异常（HTTP 500）') && !toastText(pg).includes('database is locked') && same(titles(pg), ALL) },
    `提示="${toastText(pg)}"；显示的对话=${JSON.stringify(titles(pg))}`);
  await dismiss();
  // 重命名：服务器拒绝时界面上的名字不改（原来照改，刷新后又变回去）
  w.fail[`/api/conversations/${C1}`] = { status: 500, body: { success: false, error: 'SQLITE_BUSY: database is locked' } };
  await openRowMenu(pg);
  await pick(pg, '[data-testid="conv-menu-dropdown"] .menu-item', '重命名');
  const input = pg.w.document.querySelector('aside.conv-list input.edit-input');
  if (input) {
    input.value = '改过的名字'; input.dispatchEvent(new pg.w.Event('input', { bubbles: true }));
    input.dispatchEvent(new pg.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }
  await sleep(700);
  note('Y14 重命名没有成功', { ok: !!input && toastText(pg).includes('重命名没有成功：服务器异常（HTTP 500）') && !toastText(pg).includes('database is locked') && titles(pg)[0] === ALL[0] },
    `出现改名输入框=${!!input}；提示="${toastText(pg)}"；列表第一项="${titles(pg)[0]}"`);
  await dismiss();
  // 删除：请求没有发出去时对话留在列表里
  delete w.fail[`/api/conversations/${C1}`];
  w.fail[`/api/conversations/${C2}`] = 'throw';
  pg.w.confirm = () => true;
  await openRowMenu(pg, 1);
  const removed = await pick(pg, '[data-testid="conv-menu-dropdown"] .menu-item', '删除');
  note('Y14 删除没有成功', { ok: removed && toastText(pg).includes('删除对话没有成功') && same(titles(pg), ALL) },
    `提示="${toastText(pg)}"；显示的对话=${JSON.stringify(titles(pg))}`);
  await dismiss();
  // 删除成功时照常从列表移走
  delete w.fail[`/api/conversations/${C2}`];
  w.rows = w.rows.filter(r => r.id !== C2);
  await openRowMenu(pg, 1);
  await pick(pg, '[data-testid="conv-menu-dropdown"] .menu-item', '删除');
  note('Y14 删除成功时照常从列表移走', { ok: !toastText(pg) && same(titles(pg), [ALL[0], ALL[2]]) }, `显示的对话=${JSON.stringify(titles(pg))}；提示="${toastText(pg)}"`);
  // 中断：服务器异常
  w.fail[`/api/conversations/${C1}/cancel`] = { status: 500, body: { success: false, error: 'boom' } };
  pg.w.document.querySelector('aside.conv-list [data-testid="conv-title"]').click(); await sleep(500);
  send(pg, { type: 'processing', conversationId: C1, requestId: 'r1', message: '正在处理需求…' }); await sleep(300);
  const stop = pg.w.document.querySelector('[title="中断任务"]');
  if (stop) stop.click();
  await sleep(700);
  note('Y14 中断任务没有成功', { ok: !!stop && toastText(pg).includes('中断任务没有成功：服务器异常（HTTP 500）') }, `出现中断按钮=${!!stop}；提示="${toastText(pg)}"`);
  // 请求失败由界面自己说明，不留到浏览器控制台里成为没人处理的异常
  note('Y14 操作失败时没有留下未处理的异常', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  await pg.close();
});

await section('Y15 顶栏：启动 / 停止 / 重启环境没有成功', async () => {
  const w = world(); w.fail['/api/app/restart'] = { status: 500, body: { success: false, error: 'docker: Error response from daemon: No such container' } };
  const pg = await open({ world: w });
  pg.w.document.querySelector('[data-testid="topbar-dev"]').click(); await sleep(300);
  const clicked = await pick(pg, '[data-testid="topbar-dev-menu"] button', '重启开发环境');
  note('Y15 重启开发环境没有成功时说明原因', { ok: clicked && topToast(pg).includes('重启开发环境没有成功：服务器异常（HTTP 500）') && !topToast(pg).includes('No such container') },
    `提示="${topToast(pg)}"`);
  await pg.close();
});

await section('Y16 项目页：删除应用（仅移除登记）没有成功', async () => {
  const w = world(); w.pages = [{ id: 'page-1', title: '首页', route_path: '/', created_at: AT, updated_at: AT }];
  w.fail['/api/pages/page-1'] = 'throw';
  const pg = await open({ world: w });
  pg.w.document.querySelector('[data-testid="page-menu-page-1"]').click(); await sleep(300);
  const clicked = await pick(pg, '[data-testid="page-menu-dropdown"] .menu-item', '删除应用');
  // TASK-11-FINAL：删除应用改为在对话框里选方式（两种方式的完整测试见 frontend_app_delete_test.mjs）。这里走“仅移除登记”，核对没有成功时的表现
  const q = (sel) => pg.w.document.querySelector(sel);
  q('[data-testid="app-delete-next"]')?.click(); await sleep(300);
  q('[data-testid="app-delete-confirm-unregister"]')?.click(); await sleep(700);
  const said = text(q('[data-testid="app-delete-error"]'));
  note('Y16 删除应用没有成功时说明原因', { ok: clicked && said.includes('移除登记没有成功') && said.includes('连不上控制台') && !!q('.app-row[data-page-id="page-1"]') },
    `对话框里的说明="${said}"；应用还在列表里=${!!q('.app-row[data-page-id="page-1"]')}`);
  // 修复前：请求没有发出去时异常没有人接（界面上什么也没有，浏览器控制台里是一条未处理的异常）
  note('Y16 删除失败时没有留下未处理的异常', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  await pg.close();
});

// ============================================================== V、C：构建产物与请求
const walk = (dir, out = []) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(vue|js)$/.test(name)) out.push(p); } return out; };

await section('V1 字体与图标随构建产物提供', async () => {
  const html = readFileSync(DIST + '/index.html', 'utf8');
  const urls = [...html.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map(m => m[0]);
  note('V1 入口页不引用外部地址', { ok: html.includes('type="module"') && urls.length === 0 }, `外部地址=${JSON.stringify(urls)}`);

  const assets = readdirSync(DIST + '/assets');
  const cssFile = assets.find(f => /^index-.*\.css$/.test(f));
  const css = cssFile ? readFileSync(join(DIST, 'assets', cssFile), 'utf8') : '';
  const face = (family) => (css.match(new RegExp('@font-face\\{font-family:' + family + ';[^}]*\\}', 'g')) || []);
  const srcFiles = [...css.matchAll(/url\(\/?(assets\/[^)]+\.woff2)\)/g)].map(m => m[1]);
  const missingFiles = srcFiles.filter(f => !existsSync(join(DIST, f)));
  const inter = face('Inter'), phosphor = face('Phosphor');
  note('V1 样式表里的字体指向本地产物', { ok: inter.length >= 28 && phosphor.length === 1 && srcFiles.length >= 8 && missingFiles.length === 0 && !/fonts\.gstatic|unpkg|jsdelivr/.test(css) },
    `Inter 声明=${inter.length} 处；Phosphor 声明=${phosphor.length} 处；引用的字体文件=${srcFiles.length} 个；缺失=${JSON.stringify(missingFiles)}`);

  let iconOk = false, iconDetail = '未执行：没有把仓库挂到 SS_REPO';
  if (REPO && existsSync(REPO + '/control/frontend/src')) {
    const used = new Set();
    for (const file of walk(REPO + '/control/frontend/src')) {
      for (const m of readFileSync(file, 'utf8').matchAll(/(?<![A-Za-z0-9_-])ph-([a-z][a-z0-9-]*)/g)) used.add(m[1]);
    }
    const lost = [...used].filter(name => !css.includes(`.ph.ph-${name}:before`));
    iconOk = used.size >= 100 && lost.length === 0;
    iconDetail = `源码里用到的图标=${used.size} 个；样式表里没有的：${JSON.stringify(lost)}`;
  }
  note('V1 用到的图标名都在样式表里', { ok: iconOk }, iconDetail);

  // 工作台、登录页的高度：不认识 100dvh 的浏览器（Chrome 108 / Firefox 101 之前）退回 100vh，否则这一行被忽略、布局散掉
  const fallsBack = (selector, prop) => new RegExp(selector.replace(/[.]/g, '\\.') + '\\[[^\\]]*\\]\\{[^}]*' + prop + ':100vh;' + prop + ':100dvh').test(css);
  note('V1 视口高度有回退', { ok: fallsBack('.app-shell', 'height') && fallsBack('.login', 'min-height') }, `工作台=${fallsBack('.app-shell', 'height')}；登录页=${fallsBack('.login', 'min-height')}`);

  const lic = (file, needle) => !!REPO && existsSync(join(REPO, file)) && readFileSync(join(REPO, file), 'utf8').includes(needle);
  note('V1 第三方许可文本在仓库里', { ok: lic('control/frontend/src/assets/vendor/phosphor-icons/LICENSE', 'MIT License') && lic('control/frontend/src/assets/vendor/inter/OFL.txt', 'SIL OPEN FONT LICENSE') },
    `Phosphor（MIT）=${lic('control/frontend/src/assets/vendor/phosphor-icons/LICENSE', 'MIT License')}；Inter（SIL OFL 1.1）=${lic('control/frontend/src/assets/vendor/inter/OFL.txt', 'SIL OPEN FONT LICENSE')}`);
});

await section('C1 接口请求不进浏览器缓存', async () => {
  const pg = await open();
  await goChat(pg);
  const gets = pg.calls.filter(c => c.method === 'GET' && c.url.startsWith('/api/'));
  const plain = gets.filter(c => c.cache !== 'no-store');
  note('C1 接口的 GET 请求都带 cache: no-store', { ok: gets.length >= 10 && plain.length === 0 }, `接口 GET 请求=${gets.length} 个；没有带的=${JSON.stringify(plain.map(c => c.url))}`);
  await pg.close();
});

finish();
