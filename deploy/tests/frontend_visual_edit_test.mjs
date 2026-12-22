#!/usr/bin/env node
/**
 * 可视化编辑页面的行为检查（TASK-05）—— 对构建出的前端在 jsdom 里实测
 *
 * 被测对象：control/frontend/src/views/VisualEditView.vue（控制台"可视化编辑"页面）。
 * 与其它前端行为测试一样：在 jsdom 里启动 control 镜像中构建出的前端，接口请求和 WebSocket 换成由脚本控制的替身，
 * 然后操作界面、检查发出的请求和渲染出来的 DOM。
 *
 *   进入   没有指定应用 / 应用不存在时给出说明，而不是空白页；接口没给开发环境地址时按主机名加 5174 端口拼一个（与智创页一致）
 *   iframe  地址 = 开发页面 + 可视化编辑参数，parentOrigin 是控制台自己的 origin
 *   消息   只接受"来自应用页面那个 iframe 窗口"的消息：来源 origin 不对、来源窗口不对、原来是智创的 hover 消息，都不起作用；
 *          合法的"选中元素"消息把元素信息按纯文本显示出来
 *   提交   新建对话（应用属于项目时带上项目）→ 发送"需求 + 元素信息"并指定目标应用；没有选中元素或没有填要求时按钮不可用
 *   状态   只认这次修改所在会话的实时事件：别的会话结束不影响；本会话完成后显示"修改已完成"并重新加载 iframe；
 *          执行失败时显示原因；发送被接口拒绝（例如模型配置不可用）时显示原因并保留"打开对话"；
 *          断线重连后发现会话已结束，按对话里的消息补判结果
 *
 * 这不是浏览器测试：jsdom 不会真的加载 iframe 里的页面（应用侧的点击选中在 app/frontend/src/cocreate-inspector.js 里，
 * 需要真实浏览器验证），这里发给页面的"消息"是测试脚本替应用页面发的。页面观感同样需要人工确认。
 *
 * 用法：与 markdown_xss_test.sh 里的三个脚本相同的环境，单独运行本文件（不在那个 shell 脚本的流程里）：
 *   docker run --rm --network none -v "$PWD/deploy/tests:/tests:ro" -v "$PWD/deploy/.run/test-deps/node_modules:/test-deps/node_modules:ro" \
 *     --entrypoint node self-system-control:<标签> --no-warnings --experimental-vm-modules /tests/frontend_visual_edit_test.mjs
 * 退出码 = 失败数。
 */
import { launch, flush, sleep, send, record, finish, type } from './frontend_harness.mjs';

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const CONV = '22222222-2222-4222-8222-222222222222';
const PAGE = { id: 'page-1111-aaaa', title: '演示应用', route_path: '/demo', app_project_id: 'proj-1', auth_password: '不应被页面用到' };
const APP = 'http://localhost:5174';                 // 应用页面（iframe）的 origin
const SOURCE = 'devforge-visual-edit';
const ELEMENT = {
  selector: '#save-btn', tag: 'button', text: '保存',
  classes: ['btn'], attrs: { id: 'save-btn', type: 'submit' },
  component: 'src/views/demo/components/SaveButton.vue',
  componentChain: ['src/views/demo/components/SaveButton.vue', 'src/views/demo/index.vue'],
  excerpt: '<button id="save-btn">保存</button>',
};
// 默认进入"演示应用"的可视化编辑页面
const READY = { path: '/visual-edit', query: { pageId: PAGE.id } };
const MESSAGES = `/api/conversations/${CONV}/messages`;

const body = (pg) => pg.w.document.body.textContent;
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(25);
  }
  return !!fn();
};
const routerOf = (pg) => pg.w.document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$router;
const iframeOf = (pg) => pg.w.document.querySelector('iframe[title^="应用页面"]');
const submitButton = (pg) => pg.w.document.querySelector('#visual-edit-submit');
const posted = (pg, path) => pg.calls.filter((c) => c.url === path && c.method === 'POST');
const selectedShown = (pg) => body(pg).includes('CSS 选择器') && body(pg).includes('#save-btn');

/** 假后端：state 可以调整各接口的表现 */
function backend(over = {}) {
  const state = {
    configOk: true,
    appUrl: APP,
    pages: [PAGE],
    sendStatus: 200,
    sendError: '',
    history: [{ id: 'u1', conversation_id: CONV, role: 'user', content: 'x' }],
    ...over,
  };
  const reply = (ctx) => {
    if (ctx.path === '/api/config') return state.configOk ? json({ appExternalUrl: state.appUrl, appProdExternalUrl: '' }) : json({ success: false }, 500);
    if (ctx.path === '/api/pages') return json({ success: true, data: state.pages });
    if (ctx.path === '/api/conversations' && ctx.method === 'POST') return json({ success: true, data: { id: CONV, title: '可视化编辑：演示应用' } });
    if (ctx.path === MESSAGES) {
      if (ctx.method === 'POST') {
        return state.sendStatus === 200
          ? json({ success: true, data: { id: 'u1' }, requestId: '1700000000000', model: { profileId: 'p1', profileName: '默认配置', modelName: 'lab-model' } })
          : json({ success: false, error: state.sendError || '模型配置不可用' }, state.sendStatus);
      }
      return json({ success: true, data: state.history });
    }
    return undefined;
  };
  return { state, reply };
}

/**
 * 跑一个场景：启动一份构建产物 → 进入可视化编辑页面 → 执行检查。
 *   location  路由目标（字符串或 { query }）
 *   over      覆盖假后端的默认取值
 *   ctx.ws()  向"进入这个页面后建立的第一条实时连接"投递事件：可视化编辑页面在挂载时建立自己的连接
 */
async function check(name, { location = READY, over = {} } = {}, run) {
  const { state, reply } = backend(over);
  let pg = null;
  try {
    pg = await launch({ authenticated: true, reply });
    const socketIndex = pg.sockets.length;
    const router = routerOf(pg);
    if (!router) throw new Error('拿不到路由实例');
    await router.push(typeof location === 'string' ? location : { path: '/visual-edit', ...location });
    await flush();
    await run({ pg, state, ws: (obj) => send(pg, obj, socketIndex) });
  } catch (e) {
    record(name, false, '脚本异常：' + String((e && e.stack) || e).slice(0, 300));
  } finally {
    if (pg) {
      if (pg.problems.length) record(`${name}（页面没有报错）`, false, pg.problems.slice(0, 3).join(' | '));
      pg.close();
    }
  }
}

/** 替应用页面发一条 postMessage。默认来源是"应用页面的 origin + 那个 iframe 的窗口"；可以改成别的，验证会被丢弃 */
function post(pg, iframe, data, { origin = APP, source } = {}) {
  const w = pg.w;
  const ev = new w.Event('message');
  Object.defineProperty(ev, 'origin', { value: origin });
  Object.defineProperty(ev, 'source', { value: source === undefined ? iframe.contentWindow : source });
  Object.defineProperty(ev, 'data', { value: data });
  w.dispatchEvent(ev);
}

async function selectElement(pg) {
  post(pg, iframeOf(pg), { source: SOURCE, type: 'element-selected', element: ELEMENT });
  await flush();
  return selectedShown(pg);
}

async function submit(pg, text = '改为蓝色，缩小圆角') {
  type(pg, '#visual-edit-requirement', text);
  await flush();
  submitButton(pg).click();
  await flush();
  await flush();
}

/** 选中元素并提交，等界面显示"任务执行中" */
async function startTask(pg) {
  const selected = await selectElement(pg);
  await submit(pg);
  const running = await until(() => body(pg).includes('任务执行中…'));
  return selected && running;
}

// ==================== 进入页面 ====================

await check('进入/没有指定应用时给出说明', { location: '/visual-edit' }, async ({ pg }) => {
  const shown = await until(() => body(pg).includes('还没有选择应用'));
  // TASK-06：左侧导航和这个说明里都有指向 / 的链接，按文字找说明区域里的那个“返回项目”（原来叫“返回页面集合”）
  const back = [...pg.w.document.querySelectorAll('a[href="/"]')].some((a) => a.textContent.includes('返回项目'));
  record('进入/没有指定应用时给出说明', shown && !iframeOf(pg) && back,
    `说明=${shown}；没有加载 iframe=${!iframeOf(pg)}；说明里有返回入口=${back}`);
});

await check('进入/应用不存在时给出说明', { over: { pages: [] } }, async ({ pg }) => {
  const shown = await until(() => body(pg).includes('找不到这个应用'));
  record('进入/应用不存在时给出说明', shown && !iframeOf(pg), `说明=${shown}；没有加载 iframe=${!iframeOf(pg)}`);
});

await check('进入/iframe 地址带可视化编辑参数', {}, async ({ pg }) => {
  const loaded = await until(() => !!iframeOf(pg));
  const src = iframeOf(pg)?.getAttribute('src') || '';
  const expected = `${APP}/demo?cocreate=1&visualEdit=1&parentOrigin=${encodeURIComponent(pg.w.location.origin)}`;
  const shown = body(pg).includes(PAGE.title) && body(pg).includes('/demo');
  record('进入/iframe 地址带可视化编辑参数', loaded && src === expected && shown,
    `地址=${src === expected ? '符合约定' : src}；顶栏显示应用=${shown}`);
  const disabled = submitButton(pg)?.disabled === true;
  const hasWindow = !!iframeOf(pg)?.contentWindow;
  record('进入/没有选中元素时不能提交', disabled && hasWindow, `提交按钮不可用=${disabled}；iframe 窗口可取得=${hasWindow}`);
});

await check('进入/接口没给地址时按主机名加 5174 端口', { over: { configOk: false } }, async ({ pg }) => {
  const loaded = await until(() => !!iframeOf(pg));
  const src = iframeOf(pg)?.getAttribute('src') || '';
  record('进入/接口没给地址时按主机名加 5174 端口', loaded && src === `http://localhost:5174/demo?cocreate=1&visualEdit=1&parentOrigin=${encodeURIComponent(pg.w.location.origin)}`,
    `地址=${src}`);
});

// ==================== 来自应用页面的消息 ====================

await check('消息/来源不合规的消息不起作用', {}, async ({ pg }) => {
  const iframe = iframeOf(pg);
  if (!iframe) throw new Error('页面没有加载 iframe');
  post(pg, iframe, { source: SOURCE, type: 'element-selected', element: ELEMENT }, { origin: 'http://evil.example' });
  await flush();
  const wrongOrigin = !selectedShown(pg);
  post(pg, iframe, { source: SOURCE, type: 'element-selected', element: ELEMENT }, { origin: pg.w.location.origin });
  await flush();
  const consoleOrigin = !selectedShown(pg);
  post(pg, iframe, { source: SOURCE, type: 'element-selected', element: ELEMENT }, { source: {} });
  await flush();
  const wrongWindow = !selectedShown(pg);
  post(pg, iframe, { source: 'cocreate-inspector', type: 'hover', selector: '#legacy-hover' });
  post(pg, iframe, { source: 'cocreate-inspector', type: 'hover-end' });
  post(pg, iframe, { source: SOURCE, type: 'element-hover', selector: 'a;b' });
  post(pg, iframe, { source: SOURCE, type: 'run', code: 'anything' });
  post(pg, iframe, { source: SOURCE, type: 'element-selected', element: { ...ELEMENT, selector: '<script>' } });
  post(pg, iframe, 'a string, not an object');
  post(pg, iframe, ['an array']);
  await flush();
  const junk = !selectedShown(pg) && !body(pg).includes('#legacy-hover') && !body(pg).includes('anything');
  record('消息/来源不合规的消息不起作用', wrongOrigin && consoleOrigin && wrongWindow && junk,
    `别的 origin=${wrongOrigin}；控制台自己的 origin=${consoleOrigin}；别的窗口=${wrongWindow}；智创的 hover 消息与不合规内容=${junk}`);
  record('消息/不合规的消息不会触发提交', posted(pg, MESSAGES).length === 0 && posted(pg, '/api/conversations').length === 0,
    `创建对话次数=${posted(pg, '/api/conversations').length}；发送次数=${posted(pg, MESSAGES).length}`);
});

await check('消息/悬停、选中与取消选中', {}, async ({ pg }) => {
  const iframe = iframeOf(pg);
  if (!iframe) throw new Error('页面没有加载 iframe');
  post(pg, iframe, { source: SOURCE, type: 'element-hover', selector: '#save-btn' });
  await flush();
  const hover = body(pg).includes('当前指向：') && body(pg).includes('#save-btn');
  post(pg, iframe, { source: SOURCE, type: 'element-hover-end' });
  await flush();
  const hoverEnd = !body(pg).includes('当前指向：');
  const selected = await selectElement(pg);
  const text = body(pg);
  const fields = [
    '<button>', 'btn', 'id="save-btn"', '保存', 'src/views/demo/components/SaveButton.vue',
    'src/views/demo/components/SaveButton.vue → src/views/demo/index.vue', '<button id="save-btn">保存</button>',
  ].every((part) => text.includes(part));
  // HTML 片段只是文字：页面上不会因此多出一个元素
  const noHtml = !pg.w.document.querySelector('aside button[id="save-btn"]') && !pg.w.document.querySelector('aside script');
  const stillDisabled = submitButton(pg)?.disabled === true;
  post(pg, iframe, { source: SOURCE, type: 'element-deselected' });
  await flush();
  const cleared = !body(pg).includes('CSS 选择器');
  record('消息/悬停、选中与取消选中', hover && hoverEnd && selected && fields && noHtml && stillDisabled && cleared,
    `悬停=${hover}；离开=${hoverEnd}；选中=${selected}；字段齐全=${fields}；HTML 片段没有变成元素=${noHtml}；只选中没填要求时不能提交=${stillDisabled}；取消选中=${cleared}`);
});

// ==================== 提交修改 ====================

await check('提交/发起普通的对话任务', {}, async ({ pg }) => {
  const started = await startTask(pg);
  const created = posted(pg, '/api/conversations');
  const createBody = created.length ? JSON.parse(created[created.length - 1].body) : {};
  const sent = posted(pg, MESSAGES);
  const sendBody = sent.length ? JSON.parse(sent[0].body) : {};
  const content = String(sendBody.content || '');
  const targets = Array.isArray(sendBody.targetApps) ? sendBody.targetApps : [];
  const okSend = content.includes('改为蓝色，缩小圆角') && content.includes('【可视化编辑】')
    && content.includes('CSS 选择器：#save-btn') && content.includes('组件文件：src/views/demo/components/SaveButton.vue')
    && targets.length === 1 && targets[0].id === PAGE.id && targets[0].route_path === '/demo' && targets[0].title === PAGE.title
    && !content.includes('不应被页面用到');
  const model = body(pg).includes('默认配置 · lab-model');
  record('提交/新建对话（应用属于项目时建在项目下）', started && created.length === 1 && createBody.appProjectId === 'proj-1' && !!createBody.title,
    `创建次数=${created.length}；带项目=${createBody.appProjectId === 'proj-1'}`);
  record('提交/发送需求与元素信息并指定目标应用', started && sent.length === 1 && okSend, `发送次数=${sent.length}；内容与目标应用符合约定=${okSend}`);
  record('提交/提交后显示执行中与所用模型', started && model, `执行中=${started}；模型说明=${model}`);
});

await check('提交/没有选中元素时不能提交', {}, async ({ pg }) => {
  type(pg, '#visual-edit-requirement', '改一下');
  await flush();
  const disabled = submitButton(pg)?.disabled === true;
  record('提交/没有选中元素时不能提交', disabled && posted(pg, MESSAGES).length === 0 && posted(pg, '/api/conversations').length === 0,
    `按钮不可用=${disabled}；没有发出请求=${posted(pg, MESSAGES).length === 0 && posted(pg, '/api/conversations').length === 0}`);
});

await check('提交/没有填要求时不能提交', {}, async ({ pg }) => {
  const selected = await selectElement(pg);
  const disabled = submitButton(pg)?.disabled === true;
  record('提交/没有填要求时不能提交', selected && disabled && posted(pg, MESSAGES).length === 0, `已选中=${selected}；按钮不可用=${disabled}`);
});

// ==================== 任务状态 ====================

await check('状态/只认本次会话的事件，完成后重新加载', {}, async ({ pg, ws }) => {
  const started = await startTask(pg);
  const before = iframeOf(pg);
  ws({ type: 'processing', conversationId: 'other-conv', requestId: '9', message: '别的会话' });
  ws({ type: 'completed', conversationId: 'other-conv', requestId: '9', message: '完成' });
  await flush();
  const otherIgnored = body(pg).includes('任务执行中…') && !body(pg).includes('修改已完成');
  ws({ type: 'processing', conversationId: CONV, requestId: '1700000000000', message: '正在重启应用并验证...' });
  await flush();
  const step = body(pg).includes('正在重启应用并验证...');
  ws({ type: 'completed', conversationId: CONV, requestId: '1700000000000', message: '完成' });
  await flush();
  const done = body(pg).includes('修改已完成');
  const reloaded = await until(() => { const now = iframeOf(pg); return !!now && now !== before; }, 5000);
  const cleared = !body(pg).includes('CSS 选择器');
  record('状态/别的会话的事件不影响本次任务', started && otherIgnored, `已在执行=${started}；仍在执行中=${otherIgnored}`);
  record('状态/显示当前步骤', step, `步骤文字=${step}`);
  record('状态/完成后显示已完成、重新加载 iframe、清掉选中', done && reloaded && cleared,
    `已完成=${done}；iframe 重新创建=${reloaded}；选中已清=${cleared}`);
});

await check('状态/取消后显示已取消', {}, async ({ pg, ws }) => {
  const started = await startTask(pg);
  ws({ type: 'cancelled', conversationId: CONV });
  await flush();
  const cancelled = body(pg).includes('任务已取消') && !body(pg).includes('任务执行中…');
  record('状态/取消后显示已取消', started && cancelled, `已取消=${cancelled}`);
});

await check('状态/失败时显示原因（按纯文本）', {}, async ({ pg, ws }) => {
  const started = await startTask(pg);
  ws({ type: 'error', conversationId: CONV, requestId: '1700000000000', message: 'Claude Code 失败 (exit 1) <img src=x onerror=alert(1)>' });
  await flush();
  const failed = body(pg).includes('执行失败') && body(pg).includes('Claude Code 失败 (exit 1)');
  const noHtml = !pg.w.document.querySelector('aside img');
  const iframeKept = !!iframeOf(pg);
  record('状态/失败时显示原因（按纯文本）', started && failed && noHtml && iframeKept,
    `显示原因=${failed}；没有渲染出 HTML=${noHtml}；失败时没有重新加载 iframe=${iframeKept}`);
});

await check('状态/发送被接口拒绝时显示原因', { over: { sendStatus: 400, sendError: '模型配置「测试」已停用，请先启用或换一份配置' } }, async ({ pg }) => {
  const selected = await selectElement(pg);
  await submit(pg);
  const shown = await until(() => body(pg).includes('模型配置「测试」已停用'));
  const notRunning = !body(pg).includes('任务执行中…');
  const canOpen = [...pg.w.document.querySelectorAll('aside button')].some((b) => b.textContent.includes('打开对话'));
  record('状态/发送被接口拒绝时显示原因', selected && shown && notRunning && canOpen,
    `显示原因=${shown}；没有显示执行中=${notRunning}；可以打开对话=${canOpen}`);
});

await check('状态/断线重连后按对话记录补判结果', { over: { history: [
  { id: 'u1', conversation_id: CONV, role: 'user', content: 'x' },
  { id: 'a1', conversation_id: CONV, role: 'assistant', content: '完成' },
] } }, async ({ pg, ws }) => {
  const started = await startTask(pg);
  // 断线期间错过了结束事件：重连后服务端说这个会话已经不在执行
  ws({ type: 'connected', processing: [], queued: [], conversationQueues: {} });
  const done = await until(() => body(pg).includes('修改已完成'));
  const fetched = pg.calls.some((c) => c.url === MESSAGES && c.method === 'GET');
  record('状态/断线重连后按对话记录补判结果', started && done && fetched, `补判为已完成=${done}；读取了对话记录=${fetched}`);
});

finish();
