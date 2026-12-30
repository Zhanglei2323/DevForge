#!/usr/bin/env node
/**
 * 前端行为测试（TASK-05）—— 多模型配置界面 + 全局任务中心，对构建出的前端在 jsdom 里实测
 *
 *   模型配置
 *     - 列表只显示接口返回的脱敏信息（掩码值），掩码值不会被放进任何输入框
 *     - 编辑时不改密钥直接保存：提交的内容里不带密钥字段（掩码值不会当成新密钥覆盖真实密钥）
 *     - 输入新密钥后保存：提交的是新值
 *     - 新增配置：按所选提供方提交对应字段；服务端校验失败时错误信息显示出来、表单不关闭
 *     - 卡片操作：设为默认 / 停用 / 删除（被会话使用的配置不能删）/ 测试接口 / 测试 CLI（有等待状态）
 *     - 脚本类提供商（智谱）：写明"通过官方安装脚本、只有默认的那一份可用"，没有"测试接口"按钮
 *   任务中心
 *     - 列表显示项目、会话、任务名、模型、实际开始时间、已用时、当前步骤 / 失败原因；未开始的任务已用时为"—"
 *     - 进行中的任务已用时每秒刷新；不显示任何百分比
 *     - 收到 task_updated 事件后就地更新
 *     - 取消：执行中 / 收尾中的任务先确认，再调用取消接口；收尾中的说明当前步骤完成后停止
 *     - 切换筛选会重新读取；"加载更多"往后追加；"打开对话"跳到对话页并打开对应会话
 *
 * 这不是浏览器测试：jsdom 不执行样式、不做布局，能证明的是"界面操作走通了、发出了什么请求、渲染出什么 DOM"。
 * 测试框架的请求替身不保留查询参数，所以筛选条件本身（状态、项目）没有在这里断言，
 * 只验证"切换筛选后会重新读取、界面换成新的结果"。页面观感仍需要人工确认。
 *
 * 用法与 frontend_behavior_test.mjs 相同（在 control 镜像里执行，见 markdown_xss_test.sh）：
 *   docker run --rm --network none -v <仓库>/deploy/tests:/tests:ro -v <jsdom 目录>:/test-deps/node_modules:ro \
 *     --entrypoint node <control 镜像> --no-warnings --experimental-vm-modules /tests/frontend_profiles_tasks_test.mjs
 * 退出码 = 失败数。
 */
import { launch, flush, sleep, send, record, finish, type, CONV } from './frontend_harness.mjs';

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const note = (name, r, detail) => record(name, r.ok, detail);
/** 每一节单独隔离：某一节中途出错时记为失败，其余各节照常执行 */
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(label + '（这一节没有跑完）', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 260)); }
}
/** 等条件成立（最多 ms 毫秒），返回最终是否成立 */
async function waitFor(cond, ms = 3000) {
  const t = performance.now();
  while (performance.now() - t < ms) { if (cond()) return true; await sleep(25); }
  return cond();
}
/** 点击 root 里文字正好是 label 的按钮，返回是否找到 */
const clickText = (root, label) => {
  const b = root && [...root.querySelectorAll('button')].find(x => x.textContent.trim() === label);
  if (b) b.click();
  return !!b;
};
const hasText = (root, label) => !!root && [...root.querySelectorAll('button')].some(x => x.textContent.trim() === label);
const textOf = (el, selector) => (el && el.querySelector(selector) ? el.querySelector(selector).textContent.trim() : '');
/** 从文字里截出 a 之后、b 之前的一段（b 找不到就截到末尾），用来在说明里引用界面上显示的一行 */
const between = (text, a, b) => {
  const i = text.indexOf(a);
  if (i < 0) return '';
  const j = text.indexOf(b, i + a.length);
  return text.slice(i, j < 0 ? text.length : j).slice(0, 160);
};
const bodyOf = ctx => { try { return ctx.body ? JSON.parse(ctx.body) : null; } catch { return null; } };
const ISO = offsetMs => new Date(Date.now() + offsetMs).toISOString();
const noProblems = (pg, label) => note(label, { ok: pg.problems.length === 0 }, pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');

// ================================================================ 假后端：模型配置
// 与正式接口的返回约定一致（control/server/routes/model-profiles.routes.js、modules/model-profiles.js）：密钥是脱敏后的掩码值
const PROVIDERS = [
  { key: 'anthropic', label: 'Anthropic 兼容接口', envBased: true, hasBaseUrl: true, hasProxy: false, fixedBaseUrl: '', defaultModel: 'claude-sonnet-4-20250514', hint: 'Anthropic 官方接口，以及兼容 Anthropic Messages 接口的网关 / 中转服务（可填自定义接口地址）', apiTestSupported: true },
  { key: 'qwen', label: '通义千问 Qwen', envBased: true, hasBaseUrl: false, hasProxy: false, fixedBaseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic', defaultModel: 'qwen3.5-plus', hint: '阿里云百炼的 Claude Code 兼容接口', apiTestSupported: true },
  { key: 'minimax', label: 'MiniMax', envBased: true, hasBaseUrl: false, hasProxy: false, fixedBaseUrl: 'https://api.minimaxi.com/anthropic', defaultModel: 'MiniMax-M2.5', hint: 'MiniMax 的 Claude Code 兼容接口', apiTestSupported: true },
  { key: 'openai', label: 'OpenAI 兼容接口', envBased: true, hasBaseUrl: true, hasProxy: false, fixedBaseUrl: '', defaultModel: '', hint: 'OpenAI 官方接口，以及任何提供 /v1/chat/completions 的服务。接口地址填到 /v1 这一级。', apiTestSupported: true,
    wire: 'openai', apiKeyOptional: true, baseUrlPlaceholder: 'https://api.openai.com/v1' },
  { key: 'zhipu', label: '智谱 GLM（官方安装脚本）', envBased: false, hasBaseUrl: false, hasProxy: false, fixedBaseUrl: '', defaultModel: '', hint: '通过官方安装脚本写入 CLI 全局配置，只有设为默认配置的那一份可用', apiTestSupported: false },
  { key: 'proxy', label: '代理模式（安装脚本）', envBased: false, hasBaseUrl: false, hasProxy: true, fixedBaseUrl: '', defaultModel: '', hint: '通过代理服务的安装脚本写入 CLI 全局配置，只有设为默认配置的那一份可用', apiTestSupported: true }
];
const profile = (over = {}) => ({
  id: 'pf-1', name: '默认配置', provider: 'anthropic', providerLabel: 'Anthropic 兼容接口', envBased: true,
  baseUrl: 'https://lab.invalid', model: 'lab-model-old', proxyUrl: '', extraEnv: {},
  hasApiKey: true, apiKeyMasked: '****LAB1', hasProxyKey: false, proxyKeyMasked: '',
  isDefault: true, enabled: true, lastApiTest: null, lastApiTestAt: null, lastCliTest: null, lastCliTestAt: null,
  usageCount: 2, createdAt: ISO(-86400000), updatedAt: ISO(-3600000), ...over
});

function newProfileState() {
  return {
    profiles: [
      profile(),
      profile({ id: 'pf-2', name: '备用线路', provider: 'qwen', providerLabel: '通义千问 Qwen', baseUrl: '', model: 'qwen3.5-plus', apiKeyMasked: '****QW9', isDefault: false, enabled: false, usageCount: 0 }),
      profile({ id: 'pf-3', name: '智谱', provider: 'zhipu', providerLabel: '智谱 GLM（官方安装脚本）', envBased: false, baseUrl: '', model: '', apiKeyMasked: '****ZP7', isDefault: false, enabled: true, usageCount: 0 }),
      profile({ id: 'pf-4', name: '中转', provider: 'proxy', providerLabel: '代理模式（安装脚本）', envBased: false, baseUrl: '', model: '', proxyUrl: 'https://proxy.invalid', hasApiKey: false, apiKeyMasked: '', hasProxyKey: true, proxyKeyMasked: '****PX3', isDefault: false, enabled: true, usageCount: 0 })
    ],
    posts: [],       // 新增配置的请求体
    puts: [],        // 编辑配置的请求（路径 + 请求体）
    events: [],      // 其余写操作："方法 路径 [请求体]"
    failCreate: '',  // 非空时新增配置返回 400，错误信息取这个值
    failCli: '',     // 非空时 pf-2 的 CLI 测试返回 429，错误信息取这个值
    gatewayDown: false   // 为真时协议转换网关显示为没有在运行
  };
}

const API_RESULT = { ok: false, category: 'auth', message: '密钥鉴权失败：API Key 或令牌无效', latencyMs: 812, httpStatus: 401, detail: 'invalid x-api-key', at: ISO(0) };
const CLI_RESULT = { ok: true, category: 'ok', message: 'CLI 可用，已按这份配置完成一次真实调用', latencyMs: 8200, detail: 'OK', at: ISO(0) };

function profilesReply(ctx, state) {
  const path = ctx.path;
  if (path === '/api/model-profiles/meta') return json({ success: true, data: { providers: PROVIDERS, openaiCompatGateway: { listening: !state.gatewayDown, loopbackOnly: true, port: 24731, lastError: '', stats: { requests: 0, inFlight: 0, errors: 0 } } } });
  if (path === '/api/model-profiles' && ctx.method === 'GET') return json({ success: true, data: state.profiles, defaultId: 'pf-1' });
  if (path === '/api/model-profiles' && ctx.method === 'POST') {
    state.posts.push(bodyOf(ctx));
    return state.failCreate ? json({ success: false, error: state.failCreate }, 400) : json({ success: true, data: profile({ id: 'pf-new' }) });
  }
  const match = path.match(/^\/api\/model-profiles\/([^/]+)(\/.*)?$/);
  if (!match) return undefined;
  const id = match[1];
  const rest = match[2] || '';
  if (rest === '' && ctx.method === 'PUT') {
    state.puts.push({ path, body: bodyOf(ctx) });
    return json({ success: true, data: profile({}) });
  }
  if (rest === '' && ctx.method === 'DELETE') {
    state.events.push(`DELETE ${path}`);
    return json({ success: true });
  }
  if (rest === '/default') {
    state.events.push(`POST ${path}`);
    return json({ success: true, data: profile({}) });
  }
  if (rest === '/enabled') {
    state.events.push(`POST ${path} ${ctx.body}`);
    return json({ success: true, data: profile({}) });
  }
  if (rest === '/test-api' || rest === '/test-cli') {
    state.events.push(`POST ${path}`);
    const isCli = rest === '/test-cli';
    if (isCli && id === 'pf-2' && state.failCli) return json({ success: false, error: state.failCli }, 429);
    const result = isCli ? CLI_RESULT : API_RESULT;
    state.profiles = state.profiles.map(p => p.id === id
      ? { ...p, [isCli ? 'lastCliTest' : 'lastApiTest']: result, [isCli ? 'lastCliTestAt' : 'lastApiTestAt']: result.at }
      : p);
    return json({ success: true, data: result, profile: { ...state.profiles.find(p => p.id === id) } });
  }
  return undefined;
}

// ================================================================ 假后端：任务中心
// 字段与 modules/task-center.js 的 shapeTask 一致
const task = (over = {}) => ({
  id: 'task-1', conversation_id: CONV, conversation_title: '验收示例对话', message_id: 'm1', source: 'chat',
  title: '给收银端加一个日汇总页面', model_profile_id: 'pf-1', model_profile_name: '默认配置', model_name: 'lab-model-old',
  status: 'running', step: '正在重启应用并验证...', reason: null, project_id: 'proj-1', project_name: '爱迪声 KTV',
  queue_position: null, queued_at: ISO(-70000), started_at: ISO(-65000), finished_at: null, created_at: ISO(-70000), ...over
});

/** 打开设置弹窗，等到模型配置界面出现（主线程可能把它放在不是默认选中的分区里，所以再点一下名称含"模型"或"Claude"的分区） */
async function openProfiles(d) {
  const gear = [...d.querySelectorAll('nav button')].find(b => b.querySelector('i.ph-gear-six'));
  if (!gear) return false;
  gear.click();
  if (await waitFor(() => !!d.querySelector('.model-profiles-section'), 1500)) return true;
  const nav = [...d.querySelectorAll('nav button')].find(b => /模型|Claude/.test(b.textContent));
  if (nav) nav.click();
  return waitFor(() => !!d.querySelector('.model-profiles-section'), 1500);
}
// 设置弹窗在桌面布局和手机布局里各放了一份分区组件（手机那份隐藏）：下面都只操作文档里的第一份
const sectionRoot = d => d.querySelector('.model-profiles-section');
const cardOf = (d, id) => sectionRoot(d)?.querySelector(`[data-profile-id="${id}"]`);

/** 进入任务中心：有导航链接就点链接，没有就直接改地址（路由按 popstate 事件跳转） */
async function openTasks(pg) {
  const d = pg.w.document;
  const link = d.querySelector('a[href="/tasks"]');
  if (link) link.click();
  else { pg.w.history.pushState({}, '', '/tasks'); pg.w.dispatchEvent(new pg.w.PopStateEvent('popstate')); }
  return waitFor(() => !!d.querySelector('.task-view'));
}
const viewOf = d => d.querySelector('.task-view');
const taskCard = (d, id) => viewOf(d)?.querySelector(`[data-task-id="${id}"]`);
const cardsOf = d => [...(viewOf(d)?.querySelectorAll('.task-card') || [])];
const chipOf = card => textOf(card, '.task-status');   // 状态标记的文字
const idsOf = d => cardsOf(d).map(c => c.getAttribute('data-task-id'));

// ================================================================ 模型配置：列表
await section('模型配置/列表', async () => {
  const state = newProfileState();
  const pg = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, state) });
  const d = pg.w.document;
  const shown = await openProfiles(d);
  if (!shown) {
    note('模型配置/打开设置后出现模型配置列表', { ok: false }, '打开设置弹窗后没有找到模型配置界面（.model-profiles-section）');
  } else {
    const root = sectionRoot(d);
    const text = root.textContent;
    const count = root.querySelectorAll('[data-profile-id]').length;
    const badge = (id, label) => !!cardOf(d, id) && [...cardOf(d, id).querySelectorAll('span')].some(s => s.textContent.trim() === label);
    // 列表状态下，任何输入框、文本框里都不应该有掩码值（掩码只作为文字显示）
    const maskedInFields = [...root.querySelectorAll('input, textarea')].filter(el => String(el.value).includes('****')).length;
    note('模型配置/打开设置后出现模型配置列表',
      { ok: count === 4 && text.includes('****LAB1') && badge('pf-1', '默认') && badge('pf-2', '已停用') && text.includes('2 个会话在用') && text.includes('lab-model-old') },
      `配置卡片 ${count} 张（应为 4）；显示掩码值=${text.includes('****LAB1')}；"默认配置"带"默认"标记=${badge('pf-1', '默认')}；"备用线路"带"已停用"标记=${badge('pf-2', '已停用')}；显示"2 个会话在用"=${text.includes('2 个会话在用')}；显示模型名=${text.includes('lab-model-old')}`);
    note('模型配置/掩码值不会被放进输入框', { ok: maskedInFields === 0 }, `列表里值为掩码的输入框 / 文本框 ${maskedInFields} 个`);
    note('模型配置/读取的是多模型配置接口',
      { ok: pg.calls.some(c => c.url === '/api/model-profiles') && pg.calls.some(c => c.url === '/api/model-profiles/meta') && !pg.calls.some(c => c.url === '/api/settings/claude-config') },
      `请求过 /api/model-profiles=${pg.calls.some(c => c.url === '/api/model-profiles')}、/api/model-profiles/meta=${pg.calls.some(c => c.url === '/api/model-profiles/meta')}；仍请求旧的单份配置接口=${pg.calls.some(c => c.url === '/api/settings/claude-config')}`);
  }
  noProblems(pg, '模型配置/打开时没有报错');
  pg.close();
});

// ================================================================ 模型配置：编辑
await section('模型配置/编辑', async () => {
  const state = newProfileState();
  const pg = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, state) });
  const d = pg.w.document;
  if (!await openProfiles(d)) return note('模型配置/编辑时不提交掩码值', { ok: false }, '没有打开模型配置界面，后面的步骤没有执行');
  const root = () => sectionRoot(d);
  const keyInput = () => root()?.querySelector('input[data-field="apiKey"]') || null;

  cardOf(d, 'pf-1').querySelector('button[data-action="edit"]').click();
  await flush();
  const opened = !!keyInput();
  const keyValue = keyInput()?.value ?? null;
  const placeholder = keyInput()?.placeholder || '';
  const keyType = keyInput()?.type || '';
  const saved = clickText(root(), '保存');
  await sleep(300);
  const put = state.puts[state.puts.length - 1];
  const kept = !!put && put.path === '/api/model-profiles/pf-1' && !('apiKey' in put.body) && !('proxyKey' in put.body);
  const restRight = !!put && put.body.name === '默认配置' && put.body.provider === 'anthropic' && put.body.model === 'lab-model-old' && put.body.baseUrl === 'https://lab.invalid';
  const told = root().textContent.includes('配置已保存并生效');
  note('模型配置/不改密钥直接保存时不提交掩码值',
    { ok: opened && keyValue === '' && keyType === 'password' && placeholder.includes('****LAB1') && saved && kept && restRight && state.puts.length === 1 && !keyInput() && told },
    `点"编辑"后出现表单=${opened}；密钥输入框的值=${JSON.stringify(keyValue)}、类型=${keyType}、占位文字=${JSON.stringify(placeholder)}；` +
    `保存请求=${put ? 'PUT ' + put.path : '无'}，请求体=${JSON.stringify(put?.body ?? null)}（不带 apiKey、proxyKey=${kept}）；保存后表单关闭=${!keyInput()}；界面提示=${told ? '"配置已保存并生效"' : '未出现'}`);

  cardOf(d, 'pf-1').querySelector('button[data-action="edit"]').click();
  await flush();
  type(pg, 'input[data-field="apiKey"]', 'lab-new-key-0001');
  type(pg, 'input[data-field="model"]', 'lab-model-new');
  const saved2 = clickText(root(), '保存');
  await sleep(300);
  const put2 = state.puts[state.puts.length - 1];
  note('模型配置/输入新密钥后保存会提交新值',
    { ok: saved2 && !!put2 && put2.body.apiKey === 'lab-new-key-0001' && put2.body.model === 'lab-model-new' && put2.body.provider === 'anthropic' && put2.body.baseUrl === 'https://lab.invalid' && state.posts.length === 0 },
    `请求体里：新密钥=${put2?.apiKey === 'lab-new-key-0001' ? '已提交（与输入一致）' : '未提交'}；模型=${JSON.stringify(put2?.model ?? null)}；其余字段=${JSON.stringify({ provider: put2?.provider, baseUrl: put2?.baseUrl })}；编辑没有走新增接口=${state.posts.length === 0}`);
  // 保存后再次打开：新密钥不会回显在输入框里（接口只返回掩码值）
  cardOf(d, 'pf-1').querySelector('button[data-action="edit"]').click();
  await flush();
  note('模型配置/密钥保存后不回显', { ok: keyInput()?.value === '' && !root().textContent.includes('lab-new-key-0001') },
    `再次打开编辑：密钥输入框的值=${JSON.stringify(keyInput()?.value ?? null)}；表单里出现刚输入的明文密钥=${root().textContent.includes('lab-new-key-0001')}`);
  noProblems(pg, '模型配置/编辑期间没有报错');
  pg.close();
});

// ================================================================ 模型配置：新增
await section('模型配置/新增', async () => {
  const state = newProfileState();
  state.failCreate = '请填写 API Key';        // 第一次保存：服务端校验失败
  const pg = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, state) });
  const d = pg.w.document;
  if (!await openProfiles(d)) return note('模型配置/新增配置', { ok: false }, '没有打开模型配置界面，后面的步骤没有执行');
  const root = () => sectionRoot(d);

  const opened = clickText(root(), '新增配置');
  await flush();
  type(pg, 'input[data-field="name"]', '测试新增');
  const select = root().querySelector('select[data-field="provider"]');
  select.value = 'qwen';
  select.dispatchEvent(new d.defaultView.Event('change', { bubbles: true }));
  await flush();
  const prefilled = root().querySelector('input[data-field="model"]')?.value ?? null;
  const noBaseUrl = !root().querySelector('input[data-field="baseUrl"]');
  const noProxy = !root().querySelector('input[data-field="proxyUrl"]') && !root().querySelector('input[data-field="proxyKey"]');
  type(pg, 'input[data-field="apiKey"]', 'lab-qwen-key-0002');
  const checkbox = root().querySelector('input[data-field="makeDefault"]');
  checkbox.checked = true;
  checkbox.dispatchEvent(new d.defaultView.Event('change', { bubbles: true }));
  await flush();

  const saved1 = clickText(root(), '保存');
  await sleep(300);
  const failed = root().textContent.includes('保存失败：请填写 API Key') && !!root().querySelector('input[data-field="name"]');
  state.failCreate = '';
  const saved2 = clickText(root(), '保存');
  await sleep(300);
  const post = state.posts[state.posts.length - 1];
  const keys = post ? Object.keys(post).sort().join(',') : '';
  note('模型配置/新增配置按所选提供方提交',
    { ok: opened && prefilled === 'qwen3.5-plus' && noBaseUrl && noProxy && saved1 && saved2 && state.posts.length === 2 && post?.name === '测试新增' && post?.provider === 'qwen' && post?.apiKey === 'lab-qwen-key-0002' && post?.model === 'qwen3.5-plus' && post?.makeDefault === true && keys === 'apiKey,makeDefault,model,name,provider' },
    `选"通义千问"后模型预填=${JSON.stringify(prefilled)}；不出现接口地址输入框=${noBaseUrl}、不出现代理字段=${noProxy}；新增请求的请求体=${JSON.stringify(post ?? null)}（通义千问没有接口地址、代理地址、代理密钥字段）`);
  note('模型配置/保存失败时显示原因且表单不关闭', { ok: failed }, `服务端返回"请填写 API Key"时：${failed ? '界面显示"保存失败：请填写 API Key"，表单仍打开' : '没有显示失败原因，或表单被关闭了'}`);
  noProblems(pg, '模型配置/新增期间没有报错');
  pg.close();
});

// ================================================================ 模型配置：新增“OpenAI 兼容接口”（TASK-12 期间追加的提供方）
await section('模型配置/新增 OpenAI 兼容接口', async () => {
  const state = newProfileState();
  const pg = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, state) });
  const d = pg.w.document;
  if (!await openProfiles(d)) return note('模型配置/新增 OpenAI 兼容接口', { ok: false }, '没有打开模型配置界面，后面的步骤没有执行');
  const root = () => sectionRoot(d);
  const form = () => root().querySelector('[data-testid="profile-form"]');
  const saveButton = () => [...form().querySelectorAll('button')].find(b => /^保存/.test(b.textContent.trim()));
  const choose = async (key) => {
    const select = form().querySelector('select[data-field="provider"]');
    select.value = key;
    select.dispatchEvent(new d.defaultView.Event('change', { bubbles: true }));
    await flush();
  };
  clickText(root(), '新增配置');
  await flush();
  const listed = [...form().querySelectorAll('select[data-field="provider"] option')].filter(o => o.value).map(o => [o.value, o.textContent]);
  type(pg, 'input[data-field="name"]', '本地模型');
  await choose('openai');
  const apiKeyLine = [...form().querySelectorAll('label')].map(l => l.textContent.replace(/\s+/g, ' ').trim()).find(t => /^API Key/.test(t));
  const placeholder = form().querySelector('input[data-field="baseUrl"]')?.placeholder ?? null;
  const modelPrefilled = form().querySelector('input[data-field="model"]')?.value;
  const hint = form().textContent.includes('/v1/chat/completions');
  note('模型配置/OpenAI 兼容接口出现在提供方清单里', { ok: listed.some(([value, text]) => value === 'openai' && text === 'OpenAI 兼容接口') && listed.length === 6 }, `清单：${listed.map(i => i[1]).join('、')}`);
  note('模型配置/OpenAI 兼容接口：密钥可留空、接口地址有示例、模型要自己填',
    { ok: !!apiKeyLine?.includes('可选') && placeholder === 'https://api.openai.com/v1' && modelPrefilled === '' && hint },
    `API Key 一行=${JSON.stringify(apiKeyLine ?? null)}；接口地址输入框示例=${JSON.stringify(placeholder)}；模型预填=${JSON.stringify(modelPrefilled)}；说明里提到 /v1/chat/completions=${hint}`);

  // 没填模型：提示还缺“模型名称”，不能保存
  const needsModel = form().textContent.includes('模型名称') && saveButton().disabled;
  type(pg, 'input[data-field="model"]', 'local-model');
  type(pg, 'input[data-field="baseUrl"]', 'http://127.0.0.1:11434/v1');
  await flush();
  const canSaveWithoutKey = !saveButton().disabled && !form().textContent.includes('还需填写或修正');
  const saved = clickText(root(), '保存');
  await sleep(300);
  const post = state.posts[state.posts.length - 1];
  note('模型配置/OpenAI 兼容接口不填密钥也能保存',
    { ok: needsModel && canSaveWithoutKey && saved && state.posts.length === 1 && post?.provider === 'openai' && post?.model === 'local-model' && post?.baseUrl === 'http://127.0.0.1:11434/v1' && !('apiKey' in post) },
    `没填模型时提示缺“模型名称”且不能保存=${needsModel}；填了模型和地址后不填密钥可以保存=${canSaveWithoutKey}；新增请求的请求体=${JSON.stringify(post ?? null)}`);

  // 网关在运行：选这个提供方时没有任何相关提示
  clickText(root(), '新增配置');
  await flush();
  await choose('openai');
  note('模型配置/OpenAI 兼容接口：网关在运行时不提示', { ok: !root().querySelector('[data-testid="openai-compat-gateway-down"]') }, '没有出现“协议转换服务没有在运行”的提示');
  noProblems(pg, '模型配置/新增 OpenAI 兼容接口期间没有报错');
  pg.close();

  // 协议转换网关没有在运行（这个状态是打开设置时读取的）：选这个提供方时如实提示，选别的提供方不提示；恢复之后提示消失
  const down = newProfileState();
  down.gatewayDown = true;
  const pg2 = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, down) });
  const d2 = pg2.w.document;
  if (!await openProfiles(d2)) return note('模型配置/OpenAI 兼容接口：网关没有在运行时提示', { ok: false }, '没有打开模型配置界面，后面的步骤没有执行');
  const root2 = sectionRoot(d2);
  const form2 = () => root2.querySelector('[data-testid="profile-form"]');
  const notice = () => root2.querySelector('[data-testid="openai-compat-gateway-down"]');
  const choose2 = async (key) => {
    const select = form2().querySelector('select[data-field="provider"]');
    select.value = key;
    select.dispatchEvent(new d2.defaultView.Event('change', { bubbles: true }));
    await flush();
  };
  clickText(root2, '新增配置');
  await flush();
  await choose2('openai');
  const shown = !!notice() && notice().textContent.includes('协议转换服务');
  await choose2('anthropic');
  const hidden = !notice();
  await choose2('openai');
  down.gatewayDown = false;                      // 控制服务重启之后网关恢复了
  clickText(root2, '取消');
  await flush();
  clickText(root2, '新增配置');                  // 再打开表单：重新看一眼网关的状态
  await flush();
  await choose2('openai');
  const recovered = !notice();
  note('模型配置/OpenAI 兼容接口：网关没有在运行时提示', { ok: shown && hidden && recovered }, `选“OpenAI 兼容接口”时出现提示=${shown}；改选“Anthropic 兼容接口”后提示消失=${hidden}；网关恢复、再次打开表单后提示消失=${recovered}`);
  noProblems(pg2, '模型配置/网关没有在运行时没有报错');
  pg2.close();
});

// ================================================================ 模型配置：卡片上的操作
await section('模型配置/卡片操作', async () => {
  const state = newProfileState();
  const pg = await launch({ authenticated: true, reply: ctx => profilesReply(ctx, state) });
  const d = pg.w.document;
  if (!await openProfiles(d)) return note('模型配置/卡片操作', { ok: false }, '没有打开模型配置界面，后面的步骤没有执行');
  // 让两个测试请求晚一点返回，才能看到"测试中"的等待状态
  const baseFetch = pg.w.fetch;
  pg.w.fetch = (url, init) => {
    const p = baseFetch(url, init);
    return /\/test-(api|cli)$/.test(String(url)) ? new Promise(r => setTimeout(() => r(p), 350)) : p;
  };
  const card = id => cardOf(d, id);

  const script = card('pf-3');
  const scriptCli = [...(script?.querySelectorAll('button') || [])].find(b => b.textContent.trim() === '测试 CLI');
  note('模型配置/脚本类提供商写明限制且没有"测试接口"',
    { ok: !!script && script.textContent.includes('官方安装脚本') && script.textContent.includes('只有设为默认配置的那一份可用') && !hasText(script, '测试接口') && scriptCli?.disabled === true && hasText(card('pf-4'), '测试接口') },
    `智谱卡片：写明"通过官方安装脚本"=${!!script && script.textContent.includes('官方安装脚本')}；有"测试接口"按钮=${hasText(script, '测试接口')}；不是默认配置时"测试 CLI"不可点=${scriptCli?.disabled === true}；代理模式卡片有"测试接口"按钮=${hasText(card('pf-4'), '测试接口')}`);

  clickText(card('pf-3'), '设为默认');
  clickText(card('pf-1'), '停用');
  await sleep(300);
  note('模型配置/设为默认与停用调用对应接口',
    { ok: state.events.includes('POST /api/model-profiles/pf-3/default') && state.events.includes('POST /api/model-profiles/pf-1/enabled {"enabled":false}') },
    `发出的操作：${JSON.stringify(state.events)}`);

  const confirms = [];
  pg.w.confirm = msg => { confirms.push(String(msg)); return true; };
  const deleteInUse = card('pf-1').querySelector('button[data-action="delete"]')?.disabled === true;
  card('pf-4').querySelector('button[data-action="delete"]').click();
  await sleep(300);
  note('模型配置/被会话使用的配置不能删除',
    { ok: deleteInUse && confirms.length === 1 && state.events.includes('DELETE /api/model-profiles/pf-4') && !state.events.some(e => e.includes('DELETE /api/model-profiles/pf-1')) },
    `被 2 个会话使用的"默认配置"：删除按钮不可点=${deleteInUse}；未被使用的"中转"：确认 ${confirms.length} 次后发出删除请求=${state.events.includes('DELETE /api/model-profiles/pf-4')}`);

  clickText(card('pf-2'), '测试接口');
  await flush(); await sleep(100);
  const pendingApi = card('pf-2').textContent.includes('测试中');
  await sleep(500); await flush();
  const shownApi = between(card('pf-2').textContent, '接口测试：', 'CLI 测试：');
  note('模型配置/测试接口有等待状态并显示真实结果',
    { ok: pendingApi && shownApi.includes('密钥鉴权失败') && shownApi.includes('812 毫秒') },
    `请求返回前显示"测试中"=${pendingApi}；返回后卡片上的接口测试一行：${JSON.stringify(shownApi)}`);

  clickText(card('pf-1'), '测试 CLI');
  await flush(); await sleep(100);
  const pendingCli = card('pf-1').textContent.includes('CLI 测试中') && card('pf-1').textContent.includes('最长约 1 分钟');
  await sleep(500); await flush();
  const shownCli = between(card('pf-1').textContent, 'CLI 测试：', '设为默认');
  note('模型配置/测试 CLI 有等待状态并显示真实结果',
    { ok: pendingCli && shownCli.includes('CLI 可用') && shownCli.includes('8.2 秒') },
    `请求返回前显示"CLI 测试中"并说明时长=${pendingCli}；返回后卡片上的 CLI 测试一行：${JSON.stringify(shownCli)}`);

  state.failCli = '测试太频繁，请 12 秒后再试';
  clickText(card('pf-2'), '测试 CLI');
  await sleep(600); await flush();
  const rejected = card('pf-2').textContent.includes('测试太频繁');
  note('模型配置/测试被拒绝时在这张卡片上显示原因', { ok: rejected }, `服务端返回 429"测试太频繁"后，卡片上显示原因=${rejected}`);
  noProblems(pg, '模型配置/操作期间没有报错');
  pg.close();
});

// ================================================================ 任务中心：列表、已用时、实时更新、取消、筛选
await section('任务中心/列表与更新', async () => {
  const RUNNING = task();
  const QUEUED = task({ id: 'task-2', title: '调整掌柜后台的订单列表', status: 'queued', step: null, started_at: null, finished_at: null, queue_position: 2 });
  const FAILED = task({ id: 'task-3', title: '修复收银端小票打印', status: 'failed', step: null, reason: 'Claude Code 失败 (exit 1)', started_at: ISO(-300000), finished_at: ISO(-295000) });
  const state = { phase: 'active', gets: 0, cancels: 0 };
  const pg = await launch({ authenticated: true, reply: ctx => {
    if (ctx.path === '/api/app-projects') return json({ success: true, data: [{ id: 'proj-1', name: '爱迪声 KTV' }] });
    if (ctx.path === '/api/tasks' && ctx.method === 'GET') {
      state.gets++;
      // 请求替身看不到查询参数：用阶段区分两次筛选的结果
      const rows = state.phase === 'active' ? [RUNNING, QUEUED] : [QUEUED, FAILED];
      return json({ success: true, data: rows, total: rows.length, limit: 50, offset: 0 });
    }
    if (ctx.path === '/api/tasks/task-1/cancel' && ctx.method === 'POST') {
      state.cancels++;
      return json({ success: true, wasRunning: false, interrupted: true, finishing: true });
    }
    return undefined;
  } });
  const d = pg.w.document;
  const entered = await openTasks(pg);
  await sleep(200);
  if (!entered) return note('任务中心/进入任务中心并加载列表', { ok: false }, '没有进入任务中心页面（.task-view）');
  const view = () => viewOf(d);
  const text = () => view()?.textContent || '';
  const elapsed = id => textOf(taskCard(d, id), '.task-elapsed');
  const step = id => textOf(taskCard(d, id), '.task-step');
  const chip = id => textOf(taskCard(d, id), '.task-status');

  const first = idsOf(d);
  note('任务中心/进入任务中心并加载列表',
    { ok: first.join() === 'task-1,task-2' && text().includes('爱迪声 KTV') && text().includes('验收示例对话') && text().includes('默认配置 · lab-model-old') && text().includes('给收银端加一个日汇总页面') && pg.calls.some(c => c.url === '/api/app-projects') },
    `任务卡片：${JSON.stringify(first)}；显示项目名=${text().includes('爱迪声 KTV')}、会话标题=${text().includes('验收示例对话')}、模型=${text().includes('默认配置 · lab-model-old')}；读取过项目列表=${pg.calls.some(c => c.url === '/api/app-projects')}`);

  // 执行中的任务 65 秒前开始：已用时形如"1 分 06 秒"，并且每秒变化
  const e1 = elapsed('task-1');
  await sleep(1250); await flush();
  const e2 = elapsed('task-1');
  const queuedElapsed = elapsed('task-2');
  note('任务中心/已用时只按真实开始时间计算并每秒刷新',
    { ok: /^\d+ 分 \d+ 秒$/.test(e1) && /^\d+ 分 \d+ 秒$/.test(e2) && e1 !== e2 && queuedElapsed.startsWith('—') && queuedElapsed.includes('排在第 2 位') && step('task-1').includes('正在重启应用并验证') },
    `执行中的任务：已用时先是 ${JSON.stringify(e1)}，1.25 秒后是 ${JSON.stringify(e2)}；排队中的任务：${JSON.stringify(queuedElapsed)}；执行中任务的当前步骤=${JSON.stringify(step('task-1'))}`);
  note('任务中心/不显示推测的进度百分比', { ok: !/\d+(\.\d+)?\s*%/.test(text()) }, `页面文字里出现百分比=${/\d+(\.\d+)?\s*%/.test(text())}`);

  // 收尾中的任务收到事件：就地更新（随后的重新拉取会把状态换回假后端里的旧值，所以紧接着检查）
  send(pg, { type: 'task_updated', task: { ...RUNNING, status: 'finishing', step: '收尾：登记页面、验证应用、提交版本' } });
  await flush(); await sleep(50);
  const cancelLabel = [...(taskCard(d, 'task-1')?.querySelectorAll('button') || [])].map(b => b.textContent.trim()).find(t => t.startsWith('中断')) || '';
  note('任务中心/收到任务事件后就地更新',
    { ok: chip('task-1') === '正在收尾' && cancelLabel.includes('当前步骤完成后停止') && step('task-1').includes('收尾') },
    `收到 task_updated（状态改为正在收尾）后：状态=${JSON.stringify(chip('task-1'))}；按钮文字=${JSON.stringify(cancelLabel)}；当前步骤=${JSON.stringify(step('task-1'))}`);

  const confirms = [];
  pg.w.confirm = msg => { confirms.push(String(msg)); return true; };
  const cancelBtn = [...(taskCard(d, 'task-1')?.querySelectorAll('button') || [])].find(b => b.textContent.trim().startsWith('中断'));
  if (cancelBtn) cancelBtn.click();
  await sleep(150); await flush();
  const told = text().includes('正在收尾：当前步骤完成后停止');
  await sleep(400);
  note('任务中心/取消收尾中的任务先确认再调用取消接口',
    { ok: confirms.length === 1 && confirms[0].includes('收尾') && state.cancels === 1 && told },
    `确认框 ${confirms.length} 次（说明里提到"收尾"=${!!confirms[0] && confirms[0].includes('收尾')}）；取消接口被调用 ${state.cancels} 次；界面提示=${told ? '"正在收尾：当前步骤完成后停止"' : '未出现'}`);

  state.phase = 'all';
  const getsBefore = state.gets;
  view().querySelector('button[data-status="all"]').click();
  await sleep(300); await flush();
  const ids = idsOf(d);
  note('任务中心/切换筛选后重新读取',
    { ok: state.gets > getsBefore && ids.join() === 'task-2,task-3' && text().includes('执行失败') && step('task-3').includes('Claude Code 失败 (exit 1)') && !hasText(taskCard(d, 'task-3'), '取消') && hasText(taskCard(d, 'task-3'), '打开对话') },
    `点"全部"后读取次数 ${getsBefore} → ${state.gets}；任务卡片：${JSON.stringify(ids)}；失败任务显示原因=${step('task-3').includes('Claude Code 失败 (exit 1)')}；失败任务没有取消按钮=${!hasText(taskCard(d, 'task-3'), '取消')}、有"打开对话"=${hasText(taskCard(d, 'task-3'), '打开对话')}`);
  noProblems(pg, '任务中心/运行期间没有报错');
  pg.close();
});

// ================================================================ 任务中心：加载更多、打开对话
await section('任务中心/加载更多与打开对话', async () => {
  const ALL = [
    task({ id: 'task-a', title: '用户端首页改版', status: 'completed', step: null, started_at: ISO(-600000), finished_at: ISO(-590000) }),
    task({ id: 'task-b', title: '管理后台加导出', status: 'completed', step: null, started_at: ISO(-500000), finished_at: ISO(-495000) }),
    task({ id: 'task-c', title: '画板：整理订单流程', source: 'canvas', conversation_title: null, status: 'completed', step: null, started_at: ISO(-400000), finished_at: ISO(-398000) }),
    task({ id: 'task-d', title: '收银端扫码登录', status: 'verify_failed', step: null, reason: '应用验证没有通过：重启后页面打不开', started_at: ISO(-300000), finished_at: ISO(-290000) }),
    // 所属会话已经不存在（接口用 conversation_exists 标明）：显示"（会话已删除）"，不提供"打开对话"
    task({ id: 'task-e', title: '所属会话已删除的任务', conversation_exists: false, conversation_title: null, status: 'completed', step: null, started_at: ISO(-200000), finished_at: ISO(-198000) })
  ];
  const state = { phase: 'first' };
  const pg = await launch({ authenticated: true, reply: ctx => {
    if (ctx.path === '/api/tasks' && ctx.method === 'GET') {
      // 第一页 2 条、共 5 条；"加载更多"返回后 3 条
      const rows = state.phase === 'first' ? ALL.slice(0, 2) : ALL.slice(2);
      return json({ success: true, data: rows, total: ALL.length, limit: 50, offset: state.phase === 'first' ? 0 : 2 });
    }
    return undefined;
  } });
  const d = pg.w.document;
  const entered = await openTasks(pg);
  await sleep(200);
  if (!entered) return note('任务中心/加载更多', { ok: false }, '没有进入任务中心页面（.task-view）');
  const view = () => viewOf(d);

  const before = idsOf(d);
  const summaryBefore = view().textContent.includes('共 5 条，已显示 2 条');
  state.phase = 'more';
  const clicked = clickText(view(), '加载更多');
  await sleep(300); await flush();
  const after = idsOf(d);
  note('任务中心/加载更多往后追加',
    { ok: clicked && before.length === 2 && summaryBefore && after.join() === 'task-a,task-b,task-c,task-d,task-e' && view().textContent.includes('共 5 条') && !hasText(view(), '加载更多') },
    `加载前 ${JSON.stringify(before)}（汇总文字=${summaryBefore ? '"共 5 条，已显示 2 条"' : '未出现'}）；点"加载更多"后 ${JSON.stringify(after)}；全部加载后按钮消失=${!hasText(view(), '加载更多')}`);
  const orphan = taskCard(d, 'task-e');
  note('任务中心/所属会话已删除的任务不提供"打开对话"',
    { ok: !!orphan && !hasText(orphan, '打开对话') && orphan.textContent.includes('（会话已删除）') },
    `这样的任务卡片：有"打开对话"=${hasText(orphan, '打开对话')}、标明会话已删除=${!!orphan && orphan.textContent.includes('（会话已删除）')}`);

  const canvas = taskCard(d, 'task-c');
  note('任务中心/画板任务不提供"打开对话"，验证失败显示原因',
    { ok: !!canvas && !hasText(canvas, '打开对话') && canvas.textContent.includes('画板任务') && chipOf(taskCard(d, 'task-d')) === '应用验证失败' && textOf(taskCard(d, 'task-d'), '.task-step').includes('应用验证没有通过') },
    `画板任务卡片：有"打开对话"=${hasText(canvas, '打开对话')}、标明"画板任务"=${!!canvas && canvas.textContent.includes('画板任务')}；验证失败任务的状态=${JSON.stringify(chipOf(taskCard(d, 'task-d')))}、原因=${JSON.stringify(textOf(taskCard(d, 'task-d'), '.task-step'))}`);

  // 离开任务中心前，最后建立的那条连接是任务中心自己的（控制台全局的日志连接更早建立）
  const ownSocket = pg.sockets[pg.sockets.length - 1];
  clickText(taskCard(d, 'task-a'), '打开对话');
  const opened = await waitFor(() => pg.calls.some(c => c.url === `/api/conversations/${CONV}/messages`) && pg.w.location.pathname === '/chat', 4000);
  await sleep(200);
  const stored = pg.w.localStorage.getItem('activeConvId');
  note('任务中心/打开对话会跳到对话页并打开对应会话',
    { ok: opened && stored === CONV },
    `跳转到=${pg.w.location.pathname}；对话页读取了该会话的消息=${pg.calls.some(c => c.url === `/api/conversations/${CONV}/messages`)}；记下的当前会话=${JSON.stringify(stored)}`);
  note('任务中心/离开后关闭自己的实时连接', { ok: !!ownSocket && ownSocket.readyState === 3 },
    `任务中心建立的那条连接：状态=${ownSocket ? ownSocket.readyState : '无'}（3 = 已关闭）`);
  noProblems(pg, '任务中心/操作期间没有报错');
  pg.close();
});

finish();
