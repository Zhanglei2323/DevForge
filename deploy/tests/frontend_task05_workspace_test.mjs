#!/usr/bin/env node
/**
 * TASK-05 工作区界面的行为检查 —— 对构建出的前端在 jsdom 里实测（不是浏览器测试：不执行脚本、不做布局）
 *
 *   会话管理   views/ChatView.vue、components/ConversationList.vue
 *              分页列表接口、时间分组、搜索（带关键词的请求 + 命中正文时显示片段）、按项目筛选、归档视图、加载更多、
 *              置顶 / 归档 / 归属项目发出的请求、发送前显示的模型配置与切换、切换后的恢复提示、消息被拒时的提示、
 *              实时事件 conversation_updated、任务进行中的标记
 *   项目与应用 views/CollectionView.vue、components/ProjectCard.vue、PageCard.vue、PageMenu.vue、PageAccessModal.vue
 *              项目卡片与独立应用列表、新建项目、升级后待处理的提示、访问密码的设置与关闭、让 AI 处理页面内登录需要确认、应用菜单、可视化编辑入口、
 *              发布按钮与发布结果提示
 *   入口       底部导航的任务中心入口与角标
 *
 * harness 的 pg.calls 不保留查询参数，这里把界面的 fetch 再包一层记下来（搜索词、筛选条件、分页都要看）。
 * 用法见 markdown_xss_test.sh。退出码 = 失败数。
 */
import { launch, sleep, flush, type, record, finish, CONV } from './frontend_harness.mjs';

const CONV2 = '22222222-2222-4222-8222-222222222222';
const CONV3 = '33333333-3333-4333-8333-333333333333';
const PAGE1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PAGE2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROJ = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const now = Date.now();

const row = (id, title, at, extra = {}) => ({
  id, title, created_at: iso(at), updated_at: iso(at), session_id: null,
  app_project_id: null, project_name: null, model_profile_id: null, model_profile_name: null, model_profile_enabled: true,
  pinned: false, archived: false, running: null, match: null, snippet: null, ...extra
});
const PROFILE_A = { id: 'prof-a', name: '配置 A', provider: 'anthropic', providerLabel: 'Anthropic 兼容接口', envBased: true, baseUrl: 'https://a.invalid', model: 'model-a', proxyUrl: '', extraEnv: {}, hasApiKey: true, apiKeyMasked: '****AAAA', hasProxyKey: false, proxyKeyMasked: '', isDefault: true, enabled: true, lastApiTest: null, lastApiTestAt: null, lastCliTest: null, lastCliTestAt: null, usageCount: 0 };
const PROFILE_B = { ...PROFILE_A, id: 'prof-b', name: '配置 B', model: 'model-b', apiKeyMasked: '****BBBB', isDefault: false };
const RUNTIME_NONE = { selected: null, default: PROFILE_A, effective: PROFILE_A, usesFallback: false, usesGlobalConfig: false, resumeCheck: { pending: false, notice: '' } };

const results = [];
const note = (name, r, detail) => record(name, r.ok, detail);
const problems = pg => pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出';
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 300)); }
}

/** 启动一份构建产物（已登录），接口由应答函数接管；另带 seen：界面发出的请求（路径 + 查询参数 + 方法 + 请求体） */
async function open(reply) {
  let last = null;
  const pg = await launch({ authenticated: true, reply: ctx => reply({ ...ctx, query: last ? last.query : {} }) });
  const seen = [];
  const inner = pg.w.fetch;
  pg.w.fetch = (url, init) => {
    const full = String(url);
    const query = Object.fromEntries(new URLSearchParams(full.split('?')[1] || ''));
    last = { full, query };
    seen.push({ path: full.split('?')[0], query, method: (init && init.method) || 'GET', body: init && init.body });
    return inner(url, init);
  };
  pg.seen = seen;
  await sleep(500);
  return pg;
}
const reqs = (pg, method, path) => pg.seen.filter(s => s.method === method && s.path === path);
const lastReq = (pg, method, path) => [...reqs(pg, method, path)].pop() || null;
const body = r => { try { return r ? JSON.parse(r.body) : null; } catch { return null; } };
const clickText = (root, text) => {
  const b = root && [...root.querySelectorAll('button')].find(x => x.textContent.trim() === text);
  if (b) b.click();
  return !!b;
};
const navTo = async (pg, href) => {
  const a = pg.w.document.querySelector(`a[href="${href}"]`);
  if (a) { a.click(); await sleep(700); }
  return !!a;
};
/** 往所有匹配的输入框里输入（设置弹窗等地方同一个表单可能挂了两份） */
const typeAll = (pg, selector, value) => {
  const list = [...pg.w.document.querySelectorAll(selector)];
  for (const el of list) { el.value = value; el.dispatchEvent(new pg.w.Event('input', { bubbles: true })); }
  return list.length;
};

// ============================================================== 会话管理
await section('会话管理', async () => {
  const world = {
    rows: [row(CONV, '验收示例对话', now), row(CONV2, '昨天关于登录的讨论', now - DAY, { project_name: '测试项目', app_project_id: PROJ }), row(CONV3, '很早的对话', now - 40 * DAY)],
    total: 3, selected: null, resumePending: false, sendStatus: 200,
    sendReply: { success: true, requestId: 'r1', model: { profileId: 'prof-a', profileName: '配置 A', modelName: 'model-a' }, notice: '' }
  };
  // 模拟服务端：会话选定了哪份模型配置、这次要不要提示"上下文来自另一份配置"
  const runtimeFor = () => {
    const selected = world.selected === 'prof-b' ? PROFILE_B : null;
    return { selected, default: PROFILE_A, effective: selected || PROFILE_A, usesFallback: false, usesGlobalConfig: false,
      resumeCheck: world.resumePending ? { pending: true, notice: '这个会话的上下文来自另一份模型配置，下一次任务会尝试在当前模型上恢复会话。' } : { pending: false, notice: '' } };
  };
  const projects = [{ id: PROJ, name: '测试项目', description: '', app_count: 1, conversation_count: 1, apps: [] }];
  const pg = await open(ctx => {
    const p = ctx.path;
    if (p === '/api/conversations/list') {
      const q = ctx.query.q || '';
      const pid = ctx.query.projectId || '';
      const all = world.rows.filter(r => (ctx.query.archived === '1' ? r.archived : !r.archived) && (!pid || r.app_project_id === pid));
      // 关键词命中标题的照常返回；"登录"这个词还当作命中了其他会话的正文，带一小段上下文
      const hits = q ? all.filter(r => r.title.includes(q) || q === '登录')
        .map(r => (r.title.includes(q) ? r : { ...r, match: 'content', snippet: '…顺便说一下' + q + '的配色…' })) : all;
      const offset = parseInt(ctx.query.offset, 10) || 0;
      const limit = parseInt(ctx.query.limit, 10) || 50;
      return json({ success: true, data: hits.slice(offset, offset + limit), total: q ? hits.length : world.total, limit, offset });
    }
    if (p === '/api/app-projects') return json({ success: true, data: projects });
    if (p === '/api/model-profiles/runtime') return json({ success: true, data: runtimeFor() });
    if (p === '/api/model-profiles') return json({ success: true, data: [PROFILE_A, PROFILE_B], defaultId: 'prof-a' });
    if (ctx.method === 'PATCH' && /^\/api\/conversations\/[^/]+\/meta$/.test(p)) {
      const patch = JSON.parse(ctx.body || '{}');
      if ('modelProfileId' in patch) world.selected = patch.modelProfileId;
      const current = world.rows.find(r => r.id === p.split('/')[3]) || {};
      if ('archived' in patch) current.archived = patch.archived;
      return json({ success: true, data: { ...current, ...patch } });
    }
    if (ctx.method === 'POST' && /^\/api\/conversations\/[^/]+\/messages$/.test(p)) return json(world.sendReply, world.sendStatus);
    return undefined;
  });
  const d = pg.w.document;
  const aside = () => d.querySelector('aside');
  const titlesOf = () => [...aside().querySelectorAll('div.truncate.font-medium.text-\\[15px\\]')].map(x => x.textContent.trim());
  const itemRow = title => [...aside().querySelectorAll('div.group')].find(el => el.querySelector('[title="更多操作"]') && el.querySelector('div.truncate.font-medium')?.textContent.trim() === title);
  const entered = await navTo(pg, '/chat');
  await sleep(300);

  const list = lastReq(pg, 'GET', '/api/conversations/list');
  note('会话/列表改用分页接口，默认只取未归档的', { ok: entered && !!list && list.query.archived === '0' && list.query.limit === '100' && reqs(pg, 'GET', '/api/conversations').length === 0 },
    `进入对话页=${entered}；列表请求=${list ? 'GET /api/conversations/list archived=' + list.query.archived + ' limit=' + list.query.limit : '无'}；旧的全量接口请求数=${reqs(pg, 'GET', '/api/conversations').length}`);
  const groups = [...aside().querySelectorAll('div')].map(x => x.textContent.trim()).filter(t => ['置顶', '今天', '昨天', '本周', '本月', '更早'].includes(t));
  const titles = titlesOf();
  note('会话/按时间分组', { ok: groups.includes('今天') && groups.includes('昨天') && groups.includes('更早') && titles[0] === '验收示例对话' && titles.includes('昨天关于登录的讨论') },
    `分组：${[...new Set(groups)].join('、')}；顺序：${titles.join('，')}`);
  note('会话/列表项显示所属项目', { ok: aside().textContent.includes('测试项目') }, aside().textContent.includes('测试项目') ? '项目名显示在会话下方' : '没有显示项目名');
  note('会话/项目筛选来自项目列表', { ok: reqs(pg, 'GET', '/api/app-projects').length >= 1 && clickText(aside(), '测试项目') && !!lastReq(pg, 'GET', '/api/conversations/list') && lastReq(pg, 'GET', '/api/conversations/list').query.projectId === PROJ },
    `点项目后请求的 projectId=${lastReq(pg, 'GET', '/api/conversations/list')?.query.projectId}`);
  await flush();
  clickText(aside(), '全部');
  await sleep(300);

  // 搜索：输入后稍等再发请求，请求里带关键词；命中正文时显示片段
  type(pg, 'aside input[type="search"]', '登录');
  await sleep(700);
  const search = lastReq(pg, 'GET', '/api/conversations/list');
  note('会话/搜索发出带关键词的请求', { ok: !!search && search.query.q === '登录' }, `请求的关键词=${JSON.stringify(search?.query.q ?? null)}`);
  note('会话/正文命中时显示片段', { ok: !!itemRow('很早的对话') && itemRow('很早的对话').textContent.includes('…顺便说一下登录的配色…') && !!itemRow('昨天关于登录的讨论') && !itemRow('昨天关于登录的讨论').textContent.includes('顺便说一下') },
    itemRow('很早的对话')?.textContent.includes('顺便说一下登录的配色') ? '正文命中的会话下方显示一小段上下文；标题命中的不显示片段' : '正文命中的会话没有显示片段');
  type(pg, 'aside input[type="search"]', '不存在的词');
  await sleep(700);
  note('会话/搜不到时有提示', { ok: aside().textContent.includes('没有找到“不存在的词”相关的对话') || aside().textContent.includes('暂无对话') }, aside().textContent.includes('没有找到') ? '显示"没有找到…"' : '显示空状态');
  type(pg, 'aside input[type="search"]', '');
  await sleep(700);

  // 归档视图
  d.querySelector('aside button[title="查看已归档的对话"]')?.click();
  await sleep(400);
  note('会话/切换到已归档视图', { ok: aside().querySelector('h2')?.textContent.trim() === '已归档' && lastReq(pg, 'GET', '/api/conversations/list')?.query.archived === '1' },
    `标题=${aside().querySelector('h2')?.textContent.trim()}；请求的 archived=${lastReq(pg, 'GET', '/api/conversations/list')?.query.archived}`);
  d.querySelector('aside button[title="返回对话列表"]')?.click();
  await sleep(400);

  // 加载更多：接口报告总数更多时出现按钮，点击后带更大的偏移量
  world.total = 5;
  world.rows.push(row('44444444-4444-4444-8444-444444444444', '第四个', now - 2 * DAY));
  type(pg, 'aside input[type="search"]', ' ');
  await sleep(700);
  type(pg, 'aside input[type="search"]', '');
  await sleep(700);
  const moreBtn = [...aside().querySelectorAll('button')].find(b => b.textContent.trim().startsWith('加载更多'));
  if (moreBtn) moreBtn.click();
  await sleep(400);
  note('会话/加载更多', { ok: !!moreBtn && reqs(pg, 'GET', '/api/conversations/list').some(r => r.query.offset === '4') && moreBtn.textContent.includes('还有 1 条') }, moreBtn ? `按钮文字="${moreBtn.textContent.trim()}"，点击后按已加载的条数接着取（offset=${[...reqs(pg, 'GET', '/api/conversations/list')].reverse().find(r => r.query.offset && r.query.offset !== '0')?.query.offset}）` : '没有出现"加载更多"按钮');
  world.total = 3; world.rows.pop();
  type(pg, 'aside input[type="search"]', ' ');
  await sleep(700);
  type(pg, 'aside input[type="search"]', '');
  await sleep(700);

  // 置顶 / 归档 / 归属项目：都走整理信息接口
  const menuItem = async (title, label) => {
    const item = itemRow(title);
    const trigger = item && item.querySelector('button[title="更多操作"]');
    if (!trigger) return false;
    trigger.click();
    await flush();
    const ok = clickText(item, label);
    await sleep(400);
    return ok;
  };
  const pinOk = await menuItem('昨天关于登录的讨论', '置顶');
  const pinReq = lastReq(pg, 'PATCH', `/api/conversations/${CONV2}/meta`);
  note('会话/置顶', { ok: pinOk && body(pinReq)?.pinned === true && Object.keys(body(pinReq) || {}).length === 1 }, `请求体=${JSON.stringify(body(pinReq))}`);
  const projOk = await menuItem('很早的对话', '测试项目');
  const projReq = lastReq(pg, 'PATCH', `/api/conversations/${CONV3}/meta`);
  note('会话/把会话移到项目', { ok: projOk && body(projReq)?.appProjectId === PROJ }, `请求体=${JSON.stringify(body(projReq))}`);
  const unprojOk = await menuItem('很早的对话', '不属于项目');
  note('会话/把会话移出项目', { ok: unprojOk && body(lastReq(pg, 'PATCH', `/api/conversations/${CONV3}/meta`))?.appProjectId === null }, `请求体=${JSON.stringify(body(lastReq(pg, 'PATCH', `/api/conversations/${CONV3}/meta`)))}`);
  d.querySelector('header button[title="归档"]')?.click();
  await sleep(700);
  const archReq = lastReq(pg, 'PATCH', `/api/conversations/${CONV}/meta`);
  const chatHeader = d.querySelector('button[title="归档"]')?.closest('header');
  note('会话/头部的归档按钮', { ok: body(archReq)?.archived === true && body(archReq)?.title === undefined }, `请求体=${JSON.stringify(body(archReq))}（只带归档标记，不带标题，因此不会改变更新时间）`);
  note('会话/归档当前打开的对话后接着显示相邻的对话', { ok: !titlesOf().includes('验收示例对话') && !!chatHeader && chatHeader.textContent.includes('昨天关于登录的讨论') && !chatHeader.textContent.includes('验收示例对话') },
    `列表里还有：${titlesOf().join('，')}；当前打开：${chatHeader ? chatHeader.textContent.replace(/\s+/g, ' ').trim().slice(0, 40) : '未知'}`);

  // 发送前就能看到这次要用的模型配置
  const chip = () => d.querySelector('button[title="这个会话使用的模型配置"]');
  note('会话/发送前显示本次使用的模型', { ok: !!chip() && chip().textContent.includes('配置 A') && chip().textContent.includes('model-a') }, `模型按钮文字=${JSON.stringify(chip()?.textContent.trim())}`);
  chip()?.click();
  await flush();
  const optionB = [...d.querySelectorAll('button')].find(b => b.textContent.includes('配置 B') && b.textContent.includes('model-b'));
  optionB?.click();
  await sleep(400);
  const switchReq = lastReq(pg, 'PATCH', `/api/conversations/${CONV2}/meta`);
  note('会话/为这个会话换一份模型配置', { ok: !!optionB && body(switchReq)?.modelProfileId === 'prof-b' }, `请求体=${JSON.stringify(body(switchReq))}`);
  note('会话/换配置后按钮显示新的模型', { ok: !!chip() && chip().textContent.includes('配置 B') && chip().textContent.includes('model-b') }, `模型按钮文字=${JSON.stringify(chip()?.textContent.trim())}`);
  world.resumePending = true;
  chip()?.click();
  await flush();
  [...d.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('跟随默认配置'))?.click();
  await sleep(400);
  await sleep(600);
  note('会话/改回跟随默认配置', { ok: body(lastReq(pg, 'PATCH', `/api/conversations/${CONV2}/meta`))?.modelProfileId === null && !!chip() && chip().textContent.includes('配置 A') }, `请求体=${JSON.stringify(body(lastReq(pg, 'PATCH', `/api/conversations/${CONV2}/meta`)))}；按钮文字=${JSON.stringify(chip()?.textContent.trim())}`);
  note('会话/切换模型后显示恢复说明', { ok: d.body.textContent.includes('这个会话的上下文来自另一份模型配置') && !!chip() && chip().textContent.includes('配置 A') }, '提示条显示服务端给出的恢复说明（上下文来自另一份配置、下次任务尝试恢复）');

  // 消息没有被接收：保留用户输入的内容，并显示原因
  const ta = d.querySelector('textarea[placeholder^="输入需求"]');        // 对话输入框（面板里另一个 textarea 属于风格抽屉）
  if (ta) { ta.value = '帮我改一下登录页'; ta.dispatchEvent(new pg.w.Event('input', { bubbles: true })); }
  await flush();
  world.sendStatus = 400; world.sendReply = { success: false, error: '模型配置「配置 B」通过官方安装脚本配置，只有把它设为默认配置后才能使用' };
  const sendBtn = [...d.querySelectorAll('button')].find(b => /\bw-10\b/.test(b.className) && /rounded-full/.test(b.className) && /bg-brand-500/.test(b.className));
  sendBtn?.click();
  await sleep(500);
  const bodyText = d.body.textContent;
  note('会话/消息被接收前就被拒绝时显示原因', { ok: !!sendBtn && bodyText.includes('消息没有被接收：模型配置「配置 B」') && bodyText.includes('帮我改一下登录页') && reqs(pg, 'POST', `/api/conversations/${CONV2}/messages`).length === 1 },
    `发送按钮=${sendBtn ? (sendBtn.disabled ? '禁用' : '已点击') : '没找到'}；输入框内容=${JSON.stringify(ta?.value ?? null)}；消息接口请求数=${reqs(pg, 'POST', `/api/conversations/${CONV2}/messages`).length}；并行确认弹窗=${bodyText.includes('并行执行确认') ? '打开' : '无'}；` + (bodyText.includes('消息没有被接收') ? '显示了"消息没有被接收：…"，用户输入的内容还留着' : '没有显示提示'));

  // 实时事件：别的窗口改了会话 → 重新读取列表
  const before = reqs(pg, 'GET', '/api/conversations/list').length;
  const ws = pg.sockets[pg.sockets.length - 1];
  if (ws && ws.onmessage) ws.onmessage({ data: JSON.stringify({ type: 'conversation_updated', conversation: row(CONV3, '很早的对话（已改名）', now - 40 * DAY, { pinned: true }) }) });
  await sleep(900);
  note('会话/收到会话更新的实时事件后刷新列表', { ok: reqs(pg, 'GET', '/api/conversations/list').length > before }, `实时事件前后的列表请求数：${before} → ${reqs(pg, 'GET', '/api/conversations/list').length}`);

  // 任务进行中：列表接口报告的状态要显示出来
  const pgRun = await open(ctx => {
    if (ctx.path === '/api/conversations/list') return json({ success: true, total: 2, data: [row(CONV, '正在跑的任务', now, { running: 'finishing' }), row(CONV2, '排队里的任务', now - DAY, { running: 'queued' })] });
    if (ctx.path === '/api/model-profiles/runtime') return json({ success: true, data: RUNTIME_NONE });
    return undefined;
  });
  await navTo(pgRun, '/chat');
  const runText = pgRun.w.document.querySelector('aside')?.textContent || '';
  note('会话/显示任务的真实状态（刷新后从列表接口取）', { ok: runText.includes('正在收尾') && runText.includes('排队中') && !runText.includes('%') }, runText.includes('正在收尾') && runText.includes('排队中') ? '显示"正在收尾""排队中"，没有百分比' : '没有显示状态');
  note('会话/运行期间没有报错', { ok: pg.problems.length === 0 && pgRun.problems.length === 0 }, problems(pg) + '；' + problems(pgRun));
  pgRun.close(); pg.close();
});

// ============================================================== 项目与应用
await section('项目与应用', async () => {
  const page1 = { id: PAGE1, title: '独立应用', route_path: '/ss-standalone', status: 'active', description: '还没有归入项目的应用', app_project_id: null, hasAuthPassword: true, hasAccessPassword: false, accessLocked: true, created_at: iso(now - DAY), updated_at: iso(now - DAY) };
  const page2 = { id: PAGE2, title: '项目里的应用', route_path: '/ss-in-project', status: 'active', app_project_id: PROJ, hasAuthPassword: false, hasAccessPassword: false, accessLocked: false, created_at: iso(now - DAY), updated_at: iso(now - DAY) };
  const world = {
    projects: [{ id: PROJ, name: '测试项目', description: '用户端 / 管理后台', app_count: 1, conversation_count: 4, apps: [page2] }],
    pages: [page1, page2],
    config: { internalTokenConfigured: true, lockedPages: [{ id: PAGE1, route: '/ss-standalone' }] },
    publish: { latest: { id: 'pub-1', status: 'success', statusLabel: '发布成功', final: true, shortCommit: 'abc1234', startedAt: iso(now - 70000), finishedAt: iso(now - 5000), durationMs: 65000, reason: '', detail: '' }, publishing: false, prodRunning: true },
    sends: []
  };
  const pg = await open(ctx => {
    const p = ctx.path;
    if (p === '/api/app-projects' && ctx.method === 'GET') return json({ success: true, data: world.projects });
    if (p === '/api/app-projects' && ctx.method === 'POST') {
      world.sends.push(JSON.parse(ctx.body || '{}'));
      const made = { id: 'new-proj', name: '新产品', description: '三个端', app_count: 0, conversation_count: 0, apps: [] };
      world.projects = [...world.projects, made];
      return json({ success: true, data: made });
    }
    if (p === '/api/pages') return json({ success: true, data: world.pages });
    if (p === '/api/page-access/config') return json({ success: true, data: world.config });
    if (p === `/api/pages/${PAGE1}/access-password` && ctx.method === 'PUT') { world.sends.push({ method: 'PUT', body: JSON.parse(ctx.body || '{}') }); page1.hasAccessPassword = true; page1.accessLocked = false; world.config = { internalTokenConfigured: true, lockedPages: [] }; return json({ success: true }); }
    if (p === `/api/pages/${PAGE1}/access-password` && ctx.method === 'DELETE') { world.sends.push({ method: 'DELETE' }); page1.hasAccessPassword = false; return json({ success: true }); }
    if (p === '/api/publish/status') return json({ success: true, data: world.publish });
    if (p === '/api/config') return json({ appExternalUrl: 'http://localhost:5174', appProdExternalUrl: 'http://localhost:53780' });
    return undefined;
  });
  const d = pg.w.document;
  await sleep(300);

  const projectSection = d.querySelector('[data-testid="projects-section"]');
  const cards = [...d.querySelectorAll('[data-testid="page-card"]')];
  note('项目/项目卡片显示应用数与对话数', { ok: !!projectSection && projectSection.textContent.includes('测试项目') && projectSection.textContent.includes('应用 1 个') && projectSection.textContent.includes('对话 4 个') && projectSection.querySelectorAll('[data-testid="project-app"]').length === 1 },
    projectSection ? `项目区文字：${projectSection.textContent.replace(/\s+/g, ' ').slice(0, 90)}` : '没有项目区');
  note('项目/独立应用列表不含已归入项目的应用', { ok: cards.length === 1 && cards[0].textContent.includes('独立应用') && d.body.textContent.includes('独立应用') }, `独立应用卡片 ${cards.length} 张`);

  // 新建项目
  d.querySelector('[data-testid="new-project"]')?.click();
  await flush();
  typeAll(pg, '[data-testid="project-name"]', '新产品');
  typeAll(pg, '[data-testid="project-description"]', '三个端');
  const forms = [...d.querySelectorAll('[data-testid="project-form"]')];
  for (const f of forms) f.dispatchEvent(new pg.w.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(500);
  note('项目/新建项目', { ok: world.sends.length === 1 && world.sends[0].name === '新产品' && world.sends[0].description === '三个端' && !d.querySelector('[data-testid="project-form"]') && d.body.textContent.includes('新产品') },
    `发出的请求体=${JSON.stringify(world.sends[0] || null)}；弹窗已关闭=${!d.querySelector('[data-testid="project-form"]')}`);

  // 升级后待处理的应用
  const banner = d.querySelector('[data-testid="legacy-lock-banner"]');
  note('项目/升级前靠控制台登录保护的应用有明确提示', { ok: !!banner && banner.textContent.includes('1 个应用升级前依靠控制台登录保护') && cards[0].textContent.includes('待处理') }, banner ? banner.querySelector('p')?.textContent : '没有提示');
  clickText(banner, '处理「独立应用」');
  await sleep(400);
  const modal = () => d.querySelector('[data-testid="page-access-modal"]');
  note('访问密码/待处理的应用打开后说明已锁住', { ok: !!modal() && !!modal().querySelector('[data-testid="access-status-locked"]') && modal().textContent.includes('已锁住') }, modal() ? '显示"已锁住"的说明和设置入口' : '没有打开弹窗');
  typeAll(pg, '[data-testid="access-password-input"]', 'ktv-2026');
  typeAll(pg, '[data-testid="access-password-confirm"]', 'ktv-2025');
  modal()?.querySelector('[data-testid="access-save"]')?.click();
  await sleep(300);
  note('访问密码/两次输入不一致时不提交', { ok: modal()?.querySelector('[data-testid="access-error"]')?.textContent.includes('不一致') && world.sends.length === 1 }, `提示=${JSON.stringify(modal()?.querySelector('[data-testid="access-error"]')?.textContent || '')}`);
  typeAll(pg, '[data-testid="access-password-confirm"]', 'ktv-2026');
  modal()?.querySelector('[data-testid="access-save"]')?.click();
  await sleep(600);
  const put = world.sends.find(s => s.method === 'PUT');
  note('访问密码/设置访问密码', { ok: !!put && put.body.password === 'ktv-2026' && !!modal()?.querySelector('[data-testid="access-saved"]') && !d.querySelector('[data-testid="legacy-lock-banner"]') },
    `请求体字段=${put ? Object.keys(put.body).join(',') : '无'}；保存提示=${!!modal()?.querySelector('[data-testid="access-saved"]')}；待处理提示已消失=${!d.querySelector('[data-testid="legacy-lock-banner"]')}`);
  note('访问密码/设置后弹窗里的状态跟着更新', { ok: !!modal()?.querySelector('[data-testid="access-status-set"]') && !modal()?.querySelector('[data-testid="access-status-locked"]') && modal()?.querySelector('[data-testid="access-save"]')?.textContent.trim() === '更新访问密码' },
    modal() ? `状态说明=${modal().querySelector('[data-testid^="access-status-"]')?.getAttribute('data-testid')}；按钮文字=${JSON.stringify(modal().querySelector('[data-testid="access-save"]')?.textContent.trim())}` : '弹窗已关闭');
  note('访问密码/界面说明它和应用自己的登录是两回事', { ok: !!modal() && modal().textContent.includes('这个应用的页面里还有自己的登录功能') && modal().textContent.includes('让 AI 移除页面内登录') }, '有"页面内登录"的说明和"让 AI 调整 / 移除"的入口' );
  pg.w.confirm = () => false;
  clickText(modal(), '关闭保护（之后任何人都能直接打开）');
  await sleep(300);
  pg.w.confirm = () => true;
  clickText(modal(), '关闭保护（之后任何人都能直接打开）');
  await sleep(600);
  note('访问密码/关闭保护需要确认', { ok: world.sends.filter(s => s.method === 'DELETE').length === 1 }, `确认前没有发请求；确认后 DELETE 请求 ${world.sends.filter(s => s.method === 'DELETE').length} 次`);
  // "让 AI 移除页面内登录"会改动应用代码（去掉应用页面里的登录）：发起任务前要确认
  const asksBefore = pg.seen.length;
  let askTip = '';
  pg.w.confirm = (t) => { askTip = String(t); return false; };
  clickText(modal(), '让 AI 移除页面内登录');
  await sleep(300);
  note('访问密码/让 AI 移除页面内登录需要确认，取消后不发起任务', { ok: /移除/.test(askTip) && /登录/.test(askTip) && pg.seen.length === asksBefore },
    `确认文字=${JSON.stringify(askTip.slice(0, 46))}…；取消后发出的请求=${pg.seen.length - asksBefore} 个`);
  pg.w.confirm = () => true;

  // 应用卡片的"更多操作"菜单
  d.querySelector('[data-testid="page-menu-' + PAGE1 + '"]')?.click();
  await flush();
  const menu = d.querySelector('[data-testid="page-menu-dropdown"]');
  const menuItems = menu ? [...menu.querySelectorAll('button')].map(b => b.textContent.trim()) : [];
  note('项目/应用菜单包含项目归属、访问密码、页面内登录的处理和原有操作', { ok: menuItems.some(t => /^(设置|修改)?访问密码/.test(t)) && menuItems.some(t => t.startsWith('让 AI 调整登录方式')) && menuItems.includes('不属于项目') && menuItems.includes('测试项目') && ['智创会议', 'PWA 设置', 'Shell 调试', '导出为独立容器', '删除应用'].every(t => menuItems.includes(t)) },
    `菜单项：${menuItems.join('，')}`);
  menu?.querySelector('button')?.click();
  await sleep(700);
  note('项目/可视化编辑入口带着应用 ID', { ok: pg.w.location.pathname === '/visual-edit' && pg.w.location.search.includes('pageId=' + PAGE1) }, `当前位置=${pg.w.location.pathname}${pg.w.location.search}`);

  // 发布结果来自发布记录
  const pgPub = await open(ctx => {
    if (ctx.path === '/api/publish/status') return json({ success: true, data: world.publish });
    if (ctx.path === '/api/app-prod/status') return json({ success: true, data: { running: true } });
    return undefined;
  });
  await sleep(400);
  const resultBanner = pgPub.w.document.querySelector('[data-testid="publish-banner"]');
  note('发布/显示发布记录给出的结果', { ok: !!resultBanner && resultBanner.textContent.includes('已发布到生产环境') && resultBanner.textContent.includes('1 分 05 秒') && !pgPub.w.document.querySelector('[data-testid="collection-publish-button"]')?.disabled },
    resultBanner ? resultBanner.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : '没有结果提示');
  pgPub.close();

  world.publish = { latest: { id: 'pub-2', status: 'building', statusLabel: '构建中', final: false, startedAt: iso(now - 3000), finishedAt: null, durationMs: null, reason: '', detail: '' }, publishing: true, prodRunning: true };
  const pgBusy = await open(ctx => {
    if (ctx.path === '/api/publish/status') return json({ success: true, data: world.publish });
    return undefined;
  });
  await sleep(400);
  const busyBtn = pgBusy.w.document.querySelector('[data-testid="collection-publish-button"]');
  note('发布/发布进行中按钮显示构建中并禁用', { ok: !!busyBtn && busyBtn.disabled && busyBtn.textContent.includes('构建中') && !pgBusy.w.document.querySelector('[data-testid="publish-banner"]') }, `按钮文字=${JSON.stringify(busyBtn?.textContent.trim())}，禁用=${busyBtn?.disabled}`);
  note('项目/运行期间没有报错', { ok: pg.problems.length === 0 && pgPub.problems.length === 0 && pgBusy.problems.length === 0 }, problems(pg) + '；' + problems(pgBusy));
  pgBusy.close(); pg.close();
});

// ============================================================== 让 AI 处理页面内登录：确认后才发起任务
await section('页面内登录', async () => {
  const page = { id: PAGE1, title: '独立应用', route_path: '/ss-standalone', status: 'active', app_project_id: PROJ, hasAuthPassword: true, hasAccessPassword: false, accessLocked: false, created_at: iso(now - DAY), updated_at: iso(now - DAY) };
  const posted = [];
  const pg = await open(ctx => {
    const p = ctx.path;
    if (p === '/api/pages') return json({ success: true, data: [page] });
    if (p === '/api/app-projects') return json({ success: true, data: [] });
    if (p === '/api/page-access/config') return json({ success: true, data: { internalTokenConfigured: true, lockedPages: [] } });
    // 对话页打开后会读取会话列表：新建的那个对话要在列表里，页面才会停在它上面
    if (p === '/api/conversations/list') return json({ success: true, total: 1, data: [row('conv-ask', '调整登录 · 独立应用', now)] });
    if (p === '/api/conversations/conv-ask/messages' && ctx.method !== 'POST') return json({ success: true, data: [] });
    if (ctx.method === 'POST' && p === '/api/conversations') { posted.push({ path: p, body: body(ctx) }); return json({ success: true, data: { id: 'conv-ask', title: '调整登录 · 独立应用' } }); }
    if (ctx.method === 'POST' && p === '/api/conversations/conv-ask/messages') { posted.push({ path: p, body: body(ctx) }); return json({ success: true, requestId: 'r9', model: { profileId: 'prof-a', profileName: '配置 A', modelName: 'model-a' }, notice: '' }); }
    return undefined;
  });
  const d = pg.w.document;
  await sleep(300);
  d.querySelector('[data-testid="page-menu-' + PAGE1 + '"]')?.click();
  await flush();
  const menu = d.querySelector('[data-testid="page-menu-dropdown"]');
  const accessBtn = menu && [...menu.querySelectorAll('button')].find(b => /访问密码/.test(b.textContent));
  accessBtn?.click();
  await sleep(400);
  const modal = d.querySelector('[data-testid="page-access-modal"]');
  pg.w.confirm = () => true;
  clickText(modal, '让 AI 调整登录方式');
  await sleep(700);
  const created = posted.find(x => x.path === '/api/conversations');
  const sent = posted.find(x => x.path === '/api/conversations/conv-ask/messages');
  note('页面内登录/确认后新建对话并发送要求，只针对这个应用', { ok: !!created && created.body.appProjectId === PROJ && !!sent && /调整/.test(sent.body.content) && Array.isArray(sent.body.targetApps) && sent.body.targetApps.length === 1 && sent.body.targetApps[0].id === PAGE1 },
    `新建对话的归属=${created ? created.body.appProjectId : '没有新建'}；发送的要求=${sent ? JSON.stringify(String(sent.body.content).slice(0, 30)) : '没有发送'}；指定的应用=${sent ? (sent.body.targetApps || []).map(x => x.id).join(',') : ''}`);
  note('页面内登录/发起后跳到这个对话', { ok: pg.w.location.pathname === '/chat' && pg.w.localStorage.getItem('activeConvId') === 'conv-ask' }, `当前位置=${pg.w.location.pathname}，当前对话=${pg.w.localStorage.getItem('activeConvId')}`);
  note('页面内登录/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

// ============================================================== 入口
await section('入口', async () => {
  const pg = await open(ctx => ctx.path === '/api/tasks' ? json({ success: true, data: [], total: 3, limit: 1, offset: 0 }) : undefined);
  const link = pg.w.document.querySelector('a[href="/tasks"]');
  const badge = link?.querySelector('[data-testid="active-task-badge"]');
  note('入口/底部导航有任务中心与进行中的数量角标', { ok: !!link && link.textContent.includes('任务') && !!badge && badge.textContent.trim() === '3' }, `链接文字=${JSON.stringify(link?.textContent.trim())}，角标=${JSON.stringify(badge?.textContent.trim() ?? null)}`);
  link?.click();
  await sleep(700);
  note('入口/控制台标题为 DevForge', { ok: pg.w.document.title === 'DevForge' && pg.w.document.querySelector('h1')?.textContent.includes('DevForge 控制台') === false }, `标签页标题=${JSON.stringify(pg.w.document.title)}；当前位置=${pg.w.location.pathname}`);
  note('入口/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

void results;
finish();
