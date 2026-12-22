// TASK-06 截图用的“模拟接口数据”：在真实浏览器里运行真实的前端，但接口与实时连接都由这里的固定数据应答。
// 只用于验证各种数据形态下的页面布局（多个项目、应用、进行中的任务、长对话…）——不改真实控制台里的任何数据。
// 登录仍然走真实控制台（/api/auth/*）；除此之外的写请求一律就地应答，不会到达真实服务端。
import { createHash } from 'node:crypto';

const DAY = 24 * 3600 * 1000;
const H = 3600 * 1000;
const iso = (ms) => new Date(Date.now() - ms).toISOString();

const P1 = '11111111-1111-4111-8111-111111111111', P2 = '22222222-2222-4222-8222-222222222222', P3 = '33333333-3333-4333-8333-333333333333';
const PROJECTS = [
  { id: P1, name: '门店点歌系统', description: '包间点歌、排队与后台管理', app_count: 2, conversation_count: 4, created_at: iso(20 * DAY) },
  { id: P2, name: '进销存台账', description: '', app_count: 1, conversation_count: 2, created_at: iso(9 * DAY) },
  { id: P3, name: '周报小工具', description: '把一周的对话整理成周报', app_count: 0, conversation_count: 2, created_at: iso(2 * DAY) }
];
const base = { status: 'active', created_at: iso(15 * DAY), updated_at: iso(2 * DAY), hasAccessPassword: false, hasAuthPassword: false, accessLocked: false };
const PAGES = [
  { ...base, id: 'a1111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '用户点歌页', route_path: '/order', description: '扫码点歌、排队、切歌', app_project_id: P1, hasAccessPassword: true },
  { ...base, id: 'a2222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '管理后台', route_path: '/admin', status: 'building', description: '歌曲库、包间与订单管理', app_project_id: P1, hasAuthPassword: true },
  { ...base, id: 'b3333333-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: '进销存台账', route_path: '/stock', description: '入库、出库与库存汇总', app_project_id: P2 },
  { ...base, id: 'c4444444-cccc-4ccc-8ccc-cccccccccccc', title: '会议记录', route_path: '/notes', description: '', app_project_id: null, accessLocked: true }
];
const page = (id) => PAGES.find((p) => p.id.startsWith(id));
const CONVS = [
  { id: 'c1', title: '给点歌页加一个按歌名搜索的输入框', pinned: true, running: 'running', app_project_id: P1, project_name: '门店点歌系统', created_at: iso(3 * H), updated_at: iso(4 * 60000) },
  { id: 'c2', title: '后台的登录校验挪到后端', pinned: false, running: null, app_project_id: P1, project_name: '门店点歌系统', created_at: iso(26 * H), updated_at: iso(5 * H) },
  { id: 'c3', title: '台账加一个导出 Excel 的按钮', pinned: false, running: 'queued', app_project_id: P2, project_name: '进销存台账', created_at: iso(2 * DAY), updated_at: iso(30 * 60000) },
  { id: 'c4', title: '周报模板：按项目分组', pinned: false, running: null, app_project_id: P3, project_name: '周报小工具', created_at: iso(2 * DAY), updated_at: iso(26 * H) },
  { id: 'c5', title: '调整点歌页的配色和字号', pinned: false, running: null, app_project_id: P1, project_name: '门店点歌系统', created_at: iso(4 * DAY), updated_at: iso(3 * DAY) },
  { id: 'c6', title: '接口联调记录', pinned: false, running: null, app_project_id: null, project_name: null, created_at: iso(12 * DAY), updated_at: iso(11 * DAY) },
  { id: 'c7', title: '整理需求', pinned: false, running: null, app_project_id: null, project_name: null, created_at: iso(45 * DAY), updated_at: iso(45 * DAY) }
];
const RAW = [
  { tool: 'Read', detail: 'app/frontend/src/views/OrderView.vue', output: '读取 212 行' },
  { tool: 'Edit', detail: 'app/frontend/src/views/OrderView.vue', output: '新增搜索框与过滤逻辑' },
  { tool: 'Bash', detail: 'curl -s -o /dev/null -w "%{http_code}" http://localhost:5174/order', output: '200' }
];
const c1Messages = [
  { id: 'm1', conversation_id: 'c1', role: 'user', content: '帮我在点歌页加一个按歌名搜索的输入框，回车后过滤列表；空结果时提示“没有找到这首歌”。', created_at: iso(50 * 60000), attachments: [{ type: 'mention_app', id: page('a1').id, title: '用户点歌页', route_path: '/order' }] },
  { id: 'm2', conversation_id: 'c1', role: 'assistant', created_at: iso(42 * 60000), raw_output: RAW.map((r) => `[TOOL_USE] ${r.tool}: ${r.detail}\n[TOOL_RESULT] ${r.output}`).join('\n'), attachments: [{ type: 'file', name: '改动说明.md', path: 'app/temp/c1/改动说明.md', size: 1840 }], content: [
    '已经加好了。改动如下：',
    '',
    '### 改动内容',
    '',
    '- 在 `src/views/OrderView.vue` 顶部新增搜索框，绑定 `keyword`。',
    '- 歌曲列表按歌名做不区分大小写的包含匹配；没有命中时显示“没有找到这首歌”。',
    '',
    '```vue',
    '<input v-model="keyword" placeholder="搜索歌名" class="search" @keydown.enter.prevent="onSearch" />',
    '```',
    '',
    '| 文件 | 改动 |',
    '| --- | --- |',
    '| OrderView.vue | 新增搜索框与过滤逻辑 |',
    '| order.css | 搜索框样式 |',
    '',
    '开发页面已经热更新，直接刷新就能看到。'
  ].join('\n') },
  { id: 'm3', conversation_id: 'c1', role: 'user', content: '再把搜索框的宽度限制到 320px，并靠右对齐。', created_at: iso(6 * 60000), attachments: null }
];
const STREAM_CHUNK = '正在修改 `OrderView.vue`：把搜索框的最大宽度限制到 320px，并在窄屏下占满一行。\n\n';
const other = (id, q) => [
  { id: id + '-m1', conversation_id: id, role: 'user', content: q, created_at: iso(6 * H), attachments: null },
  { id: id + '-m2', conversation_id: id, role: 'assistant', created_at: iso(5 * H), content: '好的，已经处理完成。\n\n- 第一步\n- 第二步', attachments: null }
];
const MESSAGES = {
  c1: c1Messages,
  c2: other('c2', '把后台的账号校验从前端代码挪到后端接口。'),
  c3: other('c3', '在台账页加一个“导出 Excel”的按钮。'),
  c4: other('c4', '周报按项目分组，每个项目列出本周的对话标题。'),
  c5: other('c5', '点歌页的主色改成暖橙，字号整体大一号。'),
  c6: other('c6', '记一下这周的接口联调结论。'),
  c7: other('c7', '把零散的需求整理成一份清单。')
};
const PROFILE = (id, name, provider, label, model, extra = {}) => ({ id, name, provider, providerLabel: label, envBased: true, baseUrl: '', model, proxyUrl: '', proxyKey: '', extraEnv: {}, hasApiKey: true, apiKeyMasked: '****' + createHash('sha1').update(id).digest('hex').slice(0, 4).toUpperCase(), isDefault: false, enabled: true, usageCount: 0, lastApiTest: null, lastCliTest: null, ...extra });
const PROFILES = [
  PROFILE('prof-1', '日常使用', 'anthropic', 'Anthropic 兼容接口', 'glm-5.3-flash', { isDefault: true, baseUrl: 'https://example.invalid/api', usageCount: 3, lastApiTest: { ok: true, message: '连接正常', latencyMs: 412, at: iso(50 * 60000) }, lastCliTest: { ok: true, message: 'CLI 可用', latencyMs: 2600, at: iso(3 * H) } }),
  PROFILE('prof-2', '长文档', 'anthropic', 'Anthropic 兼容接口', 'glm-5.3-air', { usageCount: 1, lastApiTest: { ok: false, category: 'auth', message: '密钥鉴权失败', latencyMs: 388, at: iso(DAY) }, lastCliTest: null }),
  PROFILE('prof-3', '备用线路', 'openai', 'OpenAI 兼容接口', 'gpt-x', { enabled: false })
];
const TASKS = [
  { id: 't1', title: '给点歌页加一个按歌名搜索的输入框', status: 'running', step: '正在修改 OrderView.vue', started_at: iso(4 * 60000), finished_at: null, source: 'chat', conversation_id: 'c1', conversation_title: '给点歌页加一个搜索框', conversation_exists: true, project_id: P1, project_name: '门店点歌系统', model_profile_name: '日常使用', model_name: 'glm-5.3-flash', reason: '' },
  { id: 't2', title: '台账加一个导出 Excel 的按钮', status: 'queued', step: null, queue_position: 1, started_at: null, finished_at: null, source: 'chat', conversation_id: 'c3', conversation_title: '台账加一个导出 Excel 的按钮', conversation_exists: true, project_id: P2, project_name: '进销存台账', model_profile_name: '日常使用', model_name: 'glm-5.3-flash', reason: '' },
  { id: 't3', title: '后台的登录校验挪到后端', status: 'completed', step: null, started_at: iso(5 * H), finished_at: iso(5 * H - 95000), source: 'chat', conversation_id: 'c2', conversation_title: '后台的登录校验挪到后端', conversation_exists: true, project_id: P1, project_name: '门店点歌系统', model_profile_name: '日常使用', model_name: 'glm-5.3-flash', reason: '' },
  { id: 't4', title: '生成周报模板', status: 'failed', step: null, started_at: iso(26 * H), finished_at: iso(26 * H - 21000), source: 'chat', conversation_id: 'c4', conversation_title: '周报模板：按项目分组', conversation_exists: true, project_id: P3, project_name: '周报小工具', model_profile_name: '长文档', model_name: 'glm-5.3-air', reason: 'Claude Code 失败 (exit 1)：模型接口返回 401' },
  { id: 't5', title: '画板：整理订单流程', status: 'cancelled', step: null, started_at: iso(3 * DAY), finished_at: iso(3 * DAY - 8000), source: 'canvas', conversation_id: 'c9', conversation_title: null, conversation_exists: false, project_id: null, project_name: null, model_profile_name: '日常使用', model_name: 'glm-5.3-flash', reason: '用户中断' }
];
const COMMITS = Array.from({ length: 8 }, (_, i) => ({ hash: (0xabc0000 + i * 17).toString(16).padStart(7, '0'), message: ['给点歌页加搜索框', '后台登录校验挪到后端', '台账导出按钮', '调整点歌页配色', '新建进销存台账', '新建会议记录', '初始化点歌系统', '初始化应用'][i], date: iso((i * 7 + 1) * H), current: i === 0 }));
const RECORDS = [
  { id: 'pub-3', status: 'success', final: true, startedAt: iso(2 * DAY), finishedAt: iso(2 * DAY - 68000), durationMs: 68000, shortCommit: COMMITS[2].hash, commitMessage: COMMITS[2].message, reason: '', detail: '', dirtyLabel: '' },
  { id: 'pub-2', status: 'degraded', final: true, startedAt: iso(5 * DAY), finishedAt: iso(5 * DAY - 91000), durationMs: 91000, shortCommit: COMMITS[5].hash, commitMessage: COMMITS[5].message, reason: '前端构建没有通过', detail: '', dirtyLabel: '' },
  { id: 'pub-1', status: 'success', final: true, startedAt: iso(20 * DAY), finishedAt: iso(20 * DAY - 72000), durationMs: 72000, shortCommit: COMMITS[7].hash, commitMessage: COMMITS[7].message, reason: '', detail: '', dirtyLabel: '发布时工作区有 3 处未提交的改动' }
];
const SKILLS = [
  { name: 'pdf-tools', folder: 'pdf-tools', description: '生成和拆分 PDF 文件', content: '# pdf-tools\n\n用于生成 PDF。' },
  { name: 'chart-maker', folder: 'chart-maker', description: '根据数据生成 ECharts 图表组件', content: '# chart-maker' },
  { name: 'xlsx-export', folder: 'xlsx-export', description: '把表格数据导出为 Excel 文件', content: '# xlsx-export' }
];
const STYLES = [
  { name: '新粗野风格', folder: 'neo-brutalism', description: '黑白为主、粗边框、实色阴影' },
  { name: '暖色卡片', folder: 'warm-cards', description: '暖色底、圆角卡片、细分割线' },
  { name: '数据看板', folder: 'data-board', description: '深色底、紧凑表格与指标卡' }
];
const FILES = {
  '/': [{ name: 'app', type: 'directory', size: 0 }, { name: 'etc', type: 'directory', size: 0 }, { name: 'entrypoint.sh', type: 'file', size: 912 }, { name: 'usr', type: 'directory', size: 0 }],
  '/app': [{ name: 'frontend', type: 'directory', size: 0 }, { name: 'server', type: 'directory', size: 0 }, { name: 'package.json', type: 'file', size: 420 }],
  '/app/frontend': [{ name: 'public', type: 'directory', size: 0 }, { name: 'src', type: 'directory', size: 0 }, { name: 'index.html', type: 'file', size: 520 }, { name: 'vite.config.js', type: 'file', size: 310 }],
  '/app/frontend/src': [{ name: 'router', type: 'directory', size: 0 }, { name: 'views', type: 'directory', size: 0 }, { name: 'App.vue', type: 'file', size: 2140 }, { name: 'main.js', type: 'file', size: 640 }]
};
const MAIN_JS = `import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
import './style.css'

createApp(App).use(router).mount('#app')

// 默认标题：开发环境标注 DEV，生产构建标注 PROD
document.title = import.meta.env.DEV ? 'DevForge · DEV' : 'DevForge · PROD'
`;
const APP_LOGS = [
  'Digital Avatar - 应用容器', '====================', '[启动] 安装应用项目依赖...', '[启动] 应用后端 (Port 3001)...', '[启动] 应用前端 (Port 5174)...', '应用服务已启动！',
  '应用前端: http://localhost:5174', '应用后端: http://localhost:3001', '[App Server] http://localhost:3001', 'VITE v5.4.21  ready in 418 ms',
  '➜  Local:   http://localhost:5174/', '➜  Network: http://172.18.0.2:5174/', 'hmr update /src/views/OrderView.vue',
  '[App Server] POST /api/songs/search 200 12ms', '[App Server] GET /api/queue 200 3ms', '[Vite] page reload src/style.css', '[App Server] Error: ECONNRESET 读取歌曲封面超时'
].join('\n');
const CONTROL_LOGS = ['[控制台] 服务已启动，监听 3000', '[SQLite] 数据库已连接', '[Claude] 任务开始：给点歌页加搜索框', '[Claude] 工具调用：Edit app/frontend/src/views/OrderView.vue', '[发布] 生产容器运行中'].join('\n');

function listConversations(q) {
  const archived = q.get('archived') === '1';
  const pid = q.get('projectId') || '';
  const kw = q.get('q') || '';
  const rows = CONVS.filter((c) => !archived && (!pid || c.app_project_id === pid) && (!kw || c.title.includes(kw)));
  const offset = Number(q.get('offset')) || 0, limit = Number(q.get('limit')) || 50;
  return { success: true, total: rows.length, data: rows.slice(offset, offset + limit), limit, offset };
}

export function apiFixture(pathname, search) {
  const q = new URLSearchParams(search);
  const ok = (data, extra = {}) => ({ success: true, data, ...extra });
  let m;
  if (pathname === '/api/app-projects') return ok(PROJECTS);
  if (pathname === '/api/pages' || pathname === '/api/pages/active') return ok(PAGES);
  if (pathname === '/api/page-access/config') return ok({ internalTokenConfigured: true, lockedPages: [{ id: page('c4').id }] });
  if (pathname === '/api/conversations/list') return listConversations(q);
  if ((m = /^\/api\/conversations\/([^/]+)\/(messages|todo)$/.exec(pathname))) return m[2] === 'todo' ? { content: null } : ok(MESSAGES[m[1]] || []);
  if (pathname === '/api/model-profiles') return ok(PROFILES);
  if (pathname === '/api/model-profiles/meta') return ok({ providers: [] });
  if (pathname === '/api/model-profiles/runtime') {
    const selected = q.get('conversationId') === 'c4' ? PROFILES[1] : null;
    return ok({ selected, default: PROFILES[0], effective: selected || PROFILES[0], usesFallback: false, usesGlobalConfig: false, resumeCheck: { pending: false, notice: '' } });
  }
  if (pathname === '/api/tasks') {
    const status = q.get('status') || 'active';
    const rows = status === 'all' ? TASKS : status === 'active' ? TASKS.filter((t) => ['queued', 'running', 'finishing'].includes(t.status)) : TASKS.filter((t) => t.status === status);
    const limit = Number(q.get('limit')) || 50, offset = Number(q.get('offset')) || 0;
    return ok(rows.slice(offset, offset + limit), { total: rows.length, limit, offset });
  }
  if (pathname === '/api/config') return { appExternalUrl: 'http://127.0.0.1:53781', appProdExternalUrl: 'http://127.0.0.1:53780' };
  if (pathname === '/api/app/status') return ok({ frontend: { running: true } });
  if (pathname === '/api/app-prod/status') return ok({ running: true });
  if (pathname === '/api/publish/status') return ok({ latest: RECORDS[0], publishing: false, prodRunning: true });
  if (/^\/api\/publish(\/|$)/.test(pathname)) return ok(RECORDS, { total: RECORDS.length });
  if (pathname === '/api/git/versions') return ok({ dev: { shortCommit: COMMITS[0].hash, branch: 'master', message: COMMITS[0].message, date: COMMITS[0].date, dirtyCount: 2, source: '开发环境直接运行工作区代码' }, prod: { reliable: true, shortCommit: RECORDS[0].shortCommit, message: RECORDS[0].commitMessage, date: RECORDS[0].startedAt, publishedAt: RECORDS[0].finishedAt, publishStatus: 'success', dirtyCount: 0, source: '最近一次成功发布时构建的版本' } });
  if (pathname === '/api/git/commits') return ok(COMMITS, { total: COMMITS.length });
  if (pathname === '/api/skills') return ok(SKILLS);
  if (pathname === '/api/ui-styles') return ok(STYLES);
  if (pathname === '/api/app/files/content') return ok({ content: MAIN_JS });
  if (pathname === '/api/app/files') return ok(FILES[q.get('path') || '/'] || []);
  if (pathname === '/api/app/logs') return ok(APP_LOGS);
  if (pathname === '/api/control/logs') return ok(CONTROL_LOGS);
  if (pathname === '/api/settings') return ok({ uiStyle: '暖色卡片：暖色底、圆角卡片、细分割线，正文 14px。' });
  if (pathname === '/api/shell/config') return { success: true, config: { debugHost: '' } };
  return null;
}

/** 安装模拟数据：接口与实时连接都由这里应答（登录接口除外） */
export async function installFixtures(context, BASE) {
  const wsBase = BASE.replace(/^http/, 'ws');
  await context.route((url) => url.href.startsWith(BASE) && url.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/api/auth/')) return route.continue();          // 登录走真实控制台
    if (req.method() !== 'GET') return json({ success: true, data: {} });          // 写请求不到达真实服务端
    return json(apiFixture(url.pathname, url.search) || { success: true, data: [] });
  });
  // 实时连接：不连真实服务端。页面每建一条连接都会走到这里；连上后报告 c1 正在执行，并持续推送一段输出，用来查看“执行中”的样子
  await context.routeWebSocket((url) => url.href.startsWith(wsBase), (ws) => {
    ws.send(JSON.stringify({ type: 'connected', processing: ['c1'], queued: ['c3'], conversationQueues: {} }));
    ws.onMessage(() => {});
    let n = 0;
    const timer = setInterval(() => {
      // 同一条输出反复追加，页面上能看到实时输出的滚动区域
      try { ws.send(JSON.stringify({ type: 'claude_output', conversationId: 'c1', message: STREAM_CHUNK })); } catch { clearInterval(timer); return; }
      if (++n >= 60) clearInterval(timer);
    }, 600);
  });
}
