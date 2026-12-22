#!/usr/bin/env node
/**
 * 品牌、登录、全局布局，以及本次界面改造涉及的页面与交互的检查（TASK-06）—— 对构建出的前端在 jsdom 里实测
 *
 * 检查对象分两部分：
 *   构建产物   control/frontend/dist（正式环境实际下发的那份：页面骨架、脚本、样式、图标文件）
 *   源码与素材 SS_REPO 指向的仓库（品牌路径的唯一来源、应用侧的默认品牌文件）—— 没有 SS_REPO 时这些项记为未执行，不算通过
 *
 *   品牌      控制台标题、主题色、图标文件；全站（界面组件、favicon、PWA 图标、应用侧默认图标）用的是同一条 Logo 路径；
 *             应用自己的名称、图标、主题色优先于默认品牌
 *   登录      登录页只有真实的登录表单（没有工作邮箱、SSO、忘记密码这类并不存在的入口）；
 *             按钮的四种状态：默认、提交中、登录失败、登录成功；成功后进入工作台；退出登录
 *   布局      顶部工作栏（品牌、当前项目、DEV / PROD、用户）与左侧主导航（六个入口都通向真实页面）；
 *             低频工具收在“更多工具”；设置从导航打开；“版本与发布”只在独立页面里；导航可折叠并记住
 *   对话      会话列表可收起、右侧上下文可收起（都记住偏好）；上下文里的项目、模型、任务状态、引用都来自真实数据；
 *             输入区的全部能力按钮都在；低频操作在“更多”菜单里；控制台里不内嵌应用预览
 *   页面      任务中心、文件管理、终端与日志、发布与版本四个页面都能打开并读真实接口；日志按上限裁剪
 *   项目      从菜单删除项目的两处入口（确认后删除，取消时不删）
 *   窄屏      手机宽度下的逻辑：项目列表和会话列表是抽屉、文件管理在目录树与编辑器之间切换、DEV / PROD 的入口在导航抽屉里
 *   主题      构建出的样式里有 Forge Dark 的设计变量
 *   沙箱      控制台里内嵌的应用页面（预览、可视化编辑）都带 sandbox，且不放行“跳转顶层窗口”
 *
 * 这不是浏览器测试：jsdom 不做布局、不能在编辑器里真实输入、打不开终端，这些在真实浏览器里另外验证。
 * 用法与 frontend_behavior_test.mjs 相同（见 markdown_xss_test.sh），另外需要把仓库只读挂到 SS_REPO。退出码 = 失败数。
 */
import { launch, flush, sleep, record, finish, type, send, CONV } from './frontend_harness.mjs';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const DIST = process.env.SS_FRONTEND_DIST || '/app/control/frontend/dist';
const REPO = process.env.SS_REPO || '';
const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();

const PROJ = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PAGE = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '演示应用', description: '一个用来验收的应用', route_path: '/demo', status: 'active', app_project_id: PROJ, created_at: iso(now), updated_at: iso(now) };
const PROJECTS = [{ id: PROJ, name: '测试项目', description: '', app_count: 1, conversation_count: 1, apps: [] }];
const CONV_ROW = { id: CONV, title: '验收示例对话', created_at: iso(now), updated_at: iso(now), pinned: false, archived: false, running: null, app_project_id: PROJ, project_name: '测试项目' };
const PROFILE = { id: 'prof-a', name: '配置 A', provider: 'anthropic', providerLabel: 'Anthropic 兼容接口', envBased: true, baseUrl: 'https://a.invalid', model: 'model-a', proxyUrl: '', extraEnv: {}, hasApiKey: true, apiKeyMasked: '****AAAA', isDefault: true, enabled: true, usageCount: 0 };
const MESSAGES = [
  { id: 'm1', conversation_id: CONV, role: 'user', content: '给演示应用加一个导出按钮', created_at: iso(now - 60000), attachments: [
    { type: 'mention_app', id: PAGE.id, title: PAGE.title, route_path: PAGE.route_path },
    { type: 'mention_skill', name: 'pdf-tools', description: '' },
    { type: 'file', name: '需求说明.txt', path: `app/temp/${CONV}/需求说明.txt`, size: 120 }
  ] },
  { id: 'm2', conversation_id: CONV, role: 'assistant', content: '已经加好了。', created_at: iso(now - 50000) }
];

/** 模拟服务端：项目、应用、环境状态、对话、模型配置；extra 可以接管其他请求 */
function world(extra) {
  return ctx => {
    const p = ctx.path;
    if (p === '/api/app-projects') return json({ success: true, data: PROJECTS });
    if (p === '/api/pages' || p === '/api/pages/active') return json({ success: true, data: [PAGE] });
    if (p === '/api/config') return json({ appExternalUrl: 'http://localhost:5174', appProdExternalUrl: 'http://localhost:4173' });
    if (p === '/api/app/status') return json({ success: true, data: { frontend: { running: true } } });
    if (p === '/api/app-prod/status') return json({ success: true, data: { running: true } });
    if (p === '/api/conversations/list') return json({ success: true, total: 1, data: [CONV_ROW] });
    if (p === `/api/conversations/${CONV}/messages`) return json({ success: true, data: MESSAGES });
    if (p === '/api/model-profiles/runtime') return json({ success: true, data: { selected: null, default: PROFILE, effective: PROFILE, usesFallback: false, usesGlobalConfig: false, resumeCheck: { pending: false, notice: '' } } });
    return extra ? extra(ctx) : undefined;
  };
}

async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 300)); }
}
const problemsOf = (pg) => pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出';
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const buttonByTitle = (root, prefix) => [...root.querySelectorAll('button')].find(b => (b.getAttribute('title') || '').startsWith(prefix));
const hasTitle = (root, prefix) => !!buttonByTitle(root, prefix);
const clickTitle = (root, prefix) => { const b = buttonByTitle(root, prefix); if (b) b.click(); return !!b; };
const buttonByText = (root, t) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === t);

// ============================================================== 品牌：构建产物与素材文件
await section('品牌', async () => {
  const html = readFileSync(DIST + '/index.html', 'utf8');
  const title = (/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '';
  record('品牌/控制台标题与主题色', title === 'DevForge' && /name="theme-color" content="#101213"/.test(html) && /name="color-scheme" content="dark"/.test(html),
    `标题=${JSON.stringify(title)}；主题色=${/name="theme-color" content="([^"]+)"/.exec(html)?.[1]}；深色配色声明=${/name="color-scheme" content="dark"/.test(html)}`);

  const inDist = (name) => existsSync(DIST + '/' + name);
  const declared = ['favicon.svg', 'favicon-32x32.png', 'apple-touch-icon.png'];
  const icons = ['icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'];
  record('品牌/控制台声明的图标文件都在构建产物里',
    declared.every(inDist) && icons.every(inDist) && inDist('manifest.json')
      && declared.every(f => html.includes('/' + f)) && !/unpkg[^\n]*lora|family=Lora/i.test(html),
    `页面声明=${declared.filter(f => html.includes('/' + f)).join(',')}；PWA 图标=${icons.filter(inDist).join(',')}；不再引用衬线字体=${!/family=Lora/i.test(html)}`);

  const manifest = JSON.parse(readFileSync(DIST + '/manifest.json', 'utf8'));
  record('品牌/PWA 清单', manifest.name === 'DevForge' && manifest.short_name === 'DevForge' && manifest.theme_color === '#101213' && manifest.background_color === '#101213'
      && manifest.icons.length >= 3 && manifest.icons.every(i => inDist(i.src.replace(/^\//, ''))),
    `名称=${manifest.name}；主题色=${manifest.theme_color}；图标 ${manifest.icons.length} 个（文件都在=${manifest.icons.every(i => inDist(i.src.replace(/^\//, '')))}）`);

  if (!REPO || !existsSync(REPO + '/control/frontend/src/brand/logo.js')) {
    record('品牌/全站只用一条 Logo 路径', false, '未执行：没有把仓库挂到 SS_REPO（或仓库里没有 control/frontend/src/brand/logo.js）');
    record('品牌/图标文件的尺寸', false, '未执行：没有把仓库挂到 SS_REPO');
    record('品牌/应用侧的默认标题、图标与主题色', false, '未执行：没有把仓库挂到 SS_REPO');
    return;
  }
  const src = (file) => readFileSync(REPO + '/' + file, 'utf8');
  const LOGO_PATH = (/LOGO_PATH = '([^']+)'/.exec(src('control/frontend/src/brand/logo.js')) || [])[1] || '';
  const pathOf = (file) => (/<path[^>]*\sd="([^"]+)"/.exec(src(file)) || [])[1] || '';
  const entry = readdirSync(DIST + '/assets').find(f => /^index-.*\.js$/.test(f));
  const inBundle = LOGO_PATH ? readFileSync(DIST + '/assets/' + entry, 'utf8').includes(LOGO_PATH) : false;
  const svgFiles = {
    'public/brand/logo.svg': 'control/frontend/public/brand/logo.svg', 'favicon.svg': 'control/frontend/public/favicon.svg', 'icon.svg': 'control/frontend/public/icon.svg',
    'icon-maskable.svg': 'control/frontend/public/icon-maskable.svg', '应用 favicon.svg': 'app/frontend/public/favicon.svg',
    '应用 favicon-dev.svg': 'app/frontend/public/favicon-dev.svg', '应用 favicon-prod.svg': 'app/frontend/public/favicon-prod.svg'
  };
  const different = Object.entries(svgFiles).filter(([, f]) => pathOf(f) !== LOGO_PATH).map(([label]) => label);
  record('品牌/全站只用一条 Logo 路径', !!LOGO_PATH && inBundle && different.length === 0,
    `路径来源 src/brand/logo.js（${LOGO_PATH.length} 个字符）；构建出的脚本里是这一条=${inBundle}；${Object.keys(svgFiles).length} 个 SVG 里路径不一致的：${different.join('、') || '无'}`);

  const pngSize = (file) => { const b = readFileSync(REPO + '/' + file); return b.length > 24 && b.readUInt32BE(12) === 0x49484452 /* IHDR */ ? b.readUInt32BE(16) + 'x' + b.readUInt32BE(20) : '不是 PNG'; };
  const pngs = {
    '控制台 favicon-32x32.png': ['control/frontend/public/favicon-32x32.png', '32x32'], '控制台 apple-touch-icon.png': ['control/frontend/public/apple-touch-icon.png', '180x180'],
    '控制台 pwa-192x192.png': ['control/frontend/public/pwa-192x192.png', '192x192'], '控制台 pwa-512x512.png': ['control/frontend/public/pwa-512x512.png', '512x512'],
    '控制台 pwa-maskable-512x512.png': ['control/frontend/public/pwa-maskable-512x512.png', '512x512'],
    '应用 pwa-192x192.png': ['app/frontend/public/pwa-192x192.png', '192x192'], '应用 pwa-512x512.png': ['app/frontend/public/pwa-512x512.png', '512x512'],
    '应用 pwa-maskable-512x512.png': ['app/frontend/public/pwa-maskable-512x512.png', '512x512'], '应用 apple-touch-icon.png': ['app/frontend/public/apple-touch-icon.png', '180x180']
  };
  const wrongSize = Object.entries(pngs).filter(([, [f, size]]) => pngSize(f) !== size).map(([label, , , real]) => label);
  record('品牌/图标文件的尺寸', wrongSize.length === 0, Object.entries(pngs).map(([label, [f]]) => `${label}=${pngSize(f)}`).join('；') + '（像素是否与 Logo 一致在真实浏览器里比对）');

  const appIndex = src('app/frontend/index.html'), appMain = src('app/frontend/src/main.js'), appPwa = src('app/server/routes/pwa.js'), appVue = src('app/frontend/src/App.vue');
  record('品牌/应用侧的默认标题、图标与主题色',
    /<title>DevForge<\/title>/.test(appIndex) && /rel="icon"[^>]*data-default/.test(appIndex)
      && appMain.includes("'DevForge · DEV'") && appMain.includes("'DevForge · PROD'") && appMain.includes("'/favicon-dev.svg'") && appMain.includes("'/favicon-prod.svg'")
      && /DEFAULT_THEME_COLOR = '#101213'/.test(appPwa),
    `应用外壳标题=${/<title>([^<]*)<\/title>/.exec(appIndex)?.[1]}；默认标题按环境标注=${appMain.includes("'DevForge · DEV'") && appMain.includes("'DevForge · PROD'")}；默认 favicon 按环境区分=${appMain.includes("'/favicon-dev.svg'") && appMain.includes("'/favicon-prod.svg'")}；清单默认主题色=${/DEFAULT_THEME_COLOR = '([^']+)'/.exec(appPwa)?.[1]}`);
  const ownFirst = /page\.pwa_icon\s*\?/.test(appPwa) && /page\.pwa_name \|\| page\.title/.test(appPwa) && /page\.pwa_theme_color \|\| DEFAULT_THEME_COLOR/.test(appPwa);
  // 应用外壳只把平台的三个默认图标当作“没有自己设置”：应用上传的图标在 /pwa-icons/ 下，favicon 要跟着换成它自己的
  const defaultOnly = appVue.includes('!/^\\/pwa-(192x192|512x512|maskable-512x512)\\.png$/.test(icon)');
  record('品牌/应用自己的名称、图标、主题色优先于默认品牌', ownFirst && defaultOnly,
    `清单：应用设置了就用应用的=${ownFirst}；外壳：只有平台的三个默认图标才换成 DevForge 默认 favicon=${defaultOnly}`);
});

// ============================================================== 登录
await section('登录', async () => {
  const pg = await launch({ authenticated: false, loginStatus: 401 });
  const d = pg.w.document;
  await sleep(300);
  const view = () => d.querySelector('[data-testid="login-view"]');
  const submit = () => d.querySelector('[data-testid="login-submit"]');
  const bodyText = text(view());
  const logoPaths = [...(view()?.querySelectorAll('svg[viewBox="0 0 32 32"] path') || [])].map(p => p.getAttribute('d'));
  const logoSrc = REPO && existsSync(REPO + '/control/frontend/src/brand/logo.js') ? (/LOGO_PATH = '([^']+)'/.exec(readFileSync(REPO + '/control/frontend/src/brand/logo.js', 'utf8')) || [])[1] : '';
  record('登录/登录页只有真实的登录表单',
    !!view() && bodyText.includes('登录开发控制台') && !!d.querySelector('#login-user') && !!d.querySelector('#login-pass') && !!view().querySelector('form')
      && !/工作邮箱|SSO|单点登录|忘记密码|帮助中心|隐私政策/.test(bodyText) && !d.querySelector('input[type="email"]')
      && logoPaths.length === 1 && (!logoSrc || logoPaths[0] === logoSrc) && bodyText.includes('DevForge')
      && !d.querySelector('header.topbar') && !d.querySelector('nav.sidenav'),
    `标题与账号密码输入框=${bodyText.includes('登录开发控制台') && !!d.querySelector('#login-user') && !!d.querySelector('#login-pass')}；没有工作邮箱 / SSO / 忘记密码这类入口=${!/工作邮箱|SSO|单点登录|忘记密码/.test(bodyText)}；Logo 路径与全站一致=${logoPaths.length === 1 && (!logoSrc || logoPaths[0] === logoSrc)}；未登录时不出现工作台=${!d.querySelector('header.topbar')}`);
  record('登录/默认状态', submit()?.dataset.state === 'idle' && submit().type === 'submit' && !submit().disabled && text(submit()) === '登录'
      && submit().closest('form') !== null,
    `按钮文字=${JSON.stringify(text(submit()))}；状态=${submit()?.dataset.state}；可用=${!(submit()?.disabled)}`);

  // 提交中：让登录接口晚一点应答
  let release = null;
  const inner = pg.w.fetch;
  pg.w.fetch = (url, init) => String(url).includes('/api/auth/login') ? new Promise(r => { release = () => r(inner(url, init)); }) : inner(url, init);
  type(pg, '#login-user', 'lab-user');
  type(pg, '#login-pass', 'lab-pass');
  submit().click();
  await flush();
  const loadingState = submit()?.dataset.state, loadingDisabled = !!submit()?.disabled, loadingText = text(submit());
  record('登录/提交中', loadingState === 'loading' && loadingDisabled && loadingText === '登录中…',
    `状态=${loadingState}；按钮不可重复点击=${loadingDisabled}；文字=${JSON.stringify(loadingText)}`);
  release();
  await sleep(400);
  const sent = pg.calls.filter(c => c.url === '/api/auth/login').pop();
  const sentBody = (() => { try { return JSON.parse(sent.body); } catch { return null; } })();
  const alertBox = view()?.querySelector('[data-testid="login-error"]');
  record('登录/登录失败',
    submit()?.dataset.state === 'failed' && text(submit()) === '重新登录' && !submit().disabled
      && alertBox?.getAttribute('role') === 'alert' && text(alertBox).includes('用户名或密码错误')
      && sentBody?.username === 'lab-user' && sentBody?.password === 'lab-pass' && !pg.calls.some(c => c.url === '/api/pages')
      && submit().dataset.state !== 'loading',
    `状态=${submit()?.dataset.state}；文字=${JSON.stringify(text(submit()))}；提示=${JSON.stringify(text(alertBox))}（role=${alertBox?.getAttribute('role')}）；提交的是输入的账号密码=${sentBody?.username === 'lab-user' && sentBody?.password === 'lab-pass'}；没有进入工作台=${!pg.calls.some(c => c.url === '/api/pages')}`);
  record('登录/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();

  // 登录成功：用表单提交（回车）的方式；先让登录接口晚一点应答，才能看到“提交中”
  const ok = await launch({ authenticated: false, loginStatus: 200 });
  const d2 = ok.w.document;
  await sleep(300);
  let releaseOk = null;
  const innerOk = ok.w.fetch;
  ok.w.fetch = (url, init) => String(url).includes('/api/auth/login') ? new Promise(r => { releaseOk = () => r(innerOk(url, init)); }) : innerOk(url, init);
  type(ok, '#login-user', 'lab-user');
  type(ok, '#login-pass', 'lab-pass');
  d2.querySelector('[data-testid="login-view"] form').dispatchEvent(new ok.w.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  const btn = () => d2.querySelector('[data-testid="login-submit"]');
  const submitting = btn()?.dataset.state === 'loading' && !!btn()?.disabled;
  releaseOk();
  await sleep(200);
  const successLabel = btn() ? btn().dataset.state === 'success' && text(btn()) === '登录成功' : false;
  await sleep(700);
  const entered = !!d2.querySelector('header.topbar') && !!d2.querySelector('nav.sidenav') && !d2.querySelector('[data-testid="login-view"]');
  record('登录/登录成功后进入工作台', submitting && successLabel && entered && ok.w.localStorage.getItem('devforge.loginUser') === 'lab-user'
      && ok.calls.some(c => c.url === '/api/app-projects') && ok.sockets.length === 1,
    `提交中=${submitting}；成功时按钮=${successLabel ? '"登录成功"' : '没有显示'}；进入工作台=${entered}；记住了账号=${ok.w.localStorage.getItem('devforge.loginUser') === 'lab-user'}；进入后读取了项目=${ok.calls.some(c => c.url === '/api/app-projects')}；实时连接 ${ok.sockets.length} 条`);

  // 退出登录
  d2.querySelector('[data-testid="topbar-user"]').click();
  await flush();
  const logout = buttonByText(d2, '退出登录');
  if (logout) logout.click();
  await sleep(300);
  const loggedOut = !!d2.querySelector('[data-testid="login-view"]') && !d2.querySelector('header.topbar');
  const prefilled = d2.querySelector('#login-user')?.value === 'lab-user' && d2.querySelector('#login-pass')?.value === '';   // 下次登录预填账号，密码不留
  record('登录/退出登录回到登录页', !!logout && loggedOut && ok.calls.some(c => c.url === '/api/auth/logout' && c.method === 'POST')
      && prefilled && ok.sockets.every(s => s.readyState === 3),
    `用户菜单里有“退出登录”=${!!logout}；回到登录页=${loggedOut}；下次登录预填账号、不留密码=${prefilled}；调用了退出接口=${ok.calls.some(c => c.url === '/api/auth/logout' && c.method === 'POST')}；实时连接已断开=${ok.sockets.every(s => s.readyState === 3)}`);
  record('登录/运行期间没有报错', ok.problems.length === 0, problemsOf(ok));
  ok.close();
});

// ============================================================== 布局与导航
await section('布局', async () => {
  const tasks = [
    { id: 't1', title: '正在跑的任务', status: 'running', step: '正在重启应用并验证', started_at: iso(now - 65000), finished_at: null, source: 'chat', conversation_id: CONV, conversation_title: '验收示例对话', conversation_exists: true, project_id: PROJ, project_name: '测试项目' },
    { id: 't2', title: '已经完成的任务', status: 'completed', step: null, started_at: iso(now - 3600000), finished_at: iso(now - 3590000), source: 'chat', conversation_id: CONV, conversation_title: '验收示例对话', conversation_exists: true, project_id: null, project_name: null }
  ];
  const pg = await launch({ authenticated: true, viewport: { width: 1440, height: 900 }, reply: world(ctx => {
    const p = ctx.path;
    if (p === '/api/tasks' && ctx.method === 'GET') return json({ success: true, data: tasks, total: tasks.length, limit: 50, offset: 0 });
    if (p === '/api/git/versions') return json({ success: true, data: { dev: { shortCommit: 'abc1234', branch: 'main', message: '最近一次提交', date: iso(now - 60000), dirtyCount: 0, source: '当前提交' }, prod: { reliable: false, reason: '还没有发布过' } } });
    if (p === '/api/git/commits') return json({ success: true, data: [{ hash: 'abc1234', message: '最近一次提交', date: iso(now - 60000), current: true }], total: 1 });
    if (p === '/api/publish/status') return json({ success: true, data: { latest: null, publishing: false, prodRunning: true } });
    if (p === '/api/app/files' && ctx.method === 'GET') return json({ success: true, data: [{ name: 'app', type: 'directory', size: 0 }, { name: 'main.js', type: 'file', size: 120 }] });
    if (p === '/api/app/files/content' && ctx.method === 'GET') return json({ success: true, data: { content: "import x from 'y'\n" } });
    if (p === '/api/app/logs') return json({ success: true, data: '[启动] 应用已启动\n[App Server] http://localhost:3001' });
    if (p === '/api/control/logs') return json({ success: true, data: '[控制台] 已连接数据库' });
    return undefined;
  }) });
  const d = pg.w.document;
  await sleep(400);
  const nav = () => d.querySelector('nav.sidenav');
  const bar = () => d.querySelector('header.topbar');

  // ---- 顶栏 ----
  const brand = bar()?.querySelector('[data-testid="brand-home"]');
  const brandLogo = brand?.querySelector('svg path')?.getAttribute('d') || '';
  record('布局/顶部工作栏', !!bar() && brand?.getAttribute('href') === '/' && text(brand).includes('DevForge') && !!brandLogo
      && !!bar().querySelector('[data-testid="topbar-project"]') && !!bar().querySelector('[data-testid="topbar-dev"]') && !!bar().querySelector('[data-testid="topbar-prod"]')
      && !!bar().querySelector('[data-testid="topbar-user"]') && text(bar().querySelector('[data-testid="topbar-project"]')).includes('全部项目'),
    `品牌=${text(brand)}（指向 ${brand?.getAttribute('href')}）；当前项目=${JSON.stringify(text(bar()?.querySelector('[data-testid="topbar-project"]')))}；DEV 入口=${!!bar()?.querySelector('[data-testid="topbar-dev"]')}；PROD 入口=${!!bar()?.querySelector('[data-testid="topbar-prod"]')}；用户=${!!bar()?.querySelector('[data-testid="topbar-user"]')}`);
  d.querySelector('[data-testid="topbar-dev"]').click();
  await flush();
  const devMenu = d.querySelector('[data-testid="topbar-dev-menu"]');
  const devLinks = [...(devMenu?.querySelectorAll('a') || [])];
  record('布局/DEV 与 PROD 在独立的浏览器页面打开',
    !!devMenu && devLinks.some(a => a.getAttribute('href') === 'http://localhost:5174') && devLinks.some(a => a.getAttribute('href') === 'http://localhost:5174/demo')
      && devLinks.every(a => a.target === '_blank' && a.rel.includes('noopener'))
      && ['启动开发环境', '停止开发环境', '重启开发环境'].every(t => !!buttonByText(devMenu, t)) && !d.querySelector('header.topbar iframe'),
    `菜单里的链接=${devLinks.map(a => a.getAttribute('href') + '→' + a.target).join('，')}；环境操作=${['启动开发环境', '停止开发环境', '重启开发环境'].filter(t => !!buttonByText(devMenu, t)).join('/')}`);
  buttonByText(devMenu, '停止开发环境').click();
  await sleep(100);
  const stopCall = pg.calls.filter(c => c.url === '/api/app/stop').pop();
  d.querySelector('[data-testid="topbar-prod"]').click();
  await flush();
  const prodMenu = d.querySelector('[data-testid="topbar-prod-menu"]');
  const prodLinks = [...(prodMenu?.querySelectorAll('a') || [])];
  record('布局/环境操作走原有接口',
    !!stopCall && stopCall.method === 'POST' && !!prodMenu && prodLinks.some(a => a.getAttribute('href') === 'http://localhost:4173/demo') && prodLinks.every(a => a.target === '_blank'),
    `停止开发环境发出的请求=${stopCall ? stopCall.method + ' ' + stopCall.url : '无'}；PROD 菜单里的链接=${prodLinks.map(a => a.getAttribute('href')).join('，')}`);

  // ---- 左侧主导航 ----
  const mainItems = [...nav().querySelectorAll('.nav-scroll > a.nav-item')].map(a => [text(a.querySelector('.nav-label')), a.getAttribute('href')]);
  const expected = [['项目', '/'], ['开发对话', '/chat'], ['任务中心', '/tasks'], ['文件管理', '/files'], ['终端与日志', '/terminal'], ['发布与版本', '/release']];
  record('布局/左侧主导航', JSON.stringify(mainItems) === JSON.stringify(expected),
    `主导航=${mainItems.map(m => m[0] + '（' + m[1] + '）').join('、')}`);
  const hiddenAtFirst = !nav().querySelector('a[href="/cocreate"]') && !nav().querySelector('a[href="/canvas"]');
  buttonByText(nav(), '更多工具').click();
  await flush();
  const more = [...nav().querySelectorAll('.nav-group a.nav-item')].map(a => [text(a.querySelector('.nav-label')), a.getAttribute('href')]);
  record('布局/低频工具收在“更多工具”里', hiddenAtFirst && JSON.stringify(more) === JSON.stringify([['智创', '/cocreate'], ['画板', '/canvas']]),
    `默认收起=${hiddenAtFirst}；展开后=${more.map(m => m[0] + '（' + m[1] + '）').join('、')}`);

  // 每个入口都通向真实页面。画板除外：它在 jsdom 里打不开（新旧构建产物都会把内存用光，是 jsdom 的限制），
  // 这里只确认入口指向已注册的路由，页面本身在真实浏览器里验证
  const visited = [];
  for (const [label, href] of expected.concat(more).filter(([, h]) => h !== '/canvas')) {
    nav().querySelector(`a[href="${href}"]`).click();
    await sleep(450);
    const h1 = text(href === '/chat' ? d.querySelector('header.chat-head .chat-title') : href === '/cocreate' ? d.querySelector('main.workspace h2') : d.querySelector('main.workspace h1'));
    visited.push({ label, href, h1, active: nav().querySelector(`a[href="${href}"]`)?.classList.contains('is-active') });
  }
  const router = d.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$router;
  const canvasRoute = router ? router.resolve('/canvas') : null;
  const canvasEntry = nav().querySelector('.nav-group a[href="/canvas"]');
  record('布局/画板入口指向已注册的路由', !!canvasEntry && !!canvasRoute && canvasRoute.matched.length > 0 && text(canvasEntry) === '画板'
      && [...d.querySelectorAll('.nav-item a, a.nav-item')].filter(a => a.getAttribute('href') === '/canvas').length === 1,
    `入口=${canvasEntry ? '“' + text(canvasEntry) + '” → /canvas' : '没有找到'}；路由已注册=${!!canvasRoute && canvasRoute.matched.length > 0}（页面在 jsdom 里打不开，未在这里验证）`);
  const titles = { '/': '项目', '/chat': '验收示例对话', '/tasks': '任务中心', '/files': '文件管理', '/terminal': '终端与日志', '/release': '发布与版本', '/cocreate': '智创会议' };
  const okVisit = visited.every(v => v.active && v.h1.includes(titles[v.href]));
  record('布局/每个导航入口都通向真实页面', okVisit && pg.problems.length === 0,
    visited.map(v => `${v.label}→${v.h1}${v.active ? '' : '（没有标成当前项）'}`).join('；') + '；画板见上一项' + (pg.problems.length ? '；' + problemsOf(pg) : ''));
  const calls = (path) => pg.calls.filter(c => c.url === path).length;
  record('布局/各页面读取的是真实接口', calls('/api/tasks') >= 1 && calls('/api/app/files') >= 1 && calls('/api/app/logs') >= 1 && calls('/api/control/logs') >= 1
      && calls('/api/git/versions') >= 1 && calls('/api/git/commits') >= 1,
    `任务=/api/tasks ${calls('/api/tasks')} 次；文件=/api/app/files ${calls('/api/app/files')} 次；日志=${calls('/api/app/logs')} + ${calls('/api/control/logs')} 次；版本=/api/git/versions ${calls('/api/git/versions')} 次、提交历史 ${calls('/api/git/commits')} 次`);

  // ---- 设置 ----
  nav().querySelector('a[href="/"]').click();
  await sleep(450);
  [...nav().querySelectorAll('button')].find(b => b.querySelector('i.ph-gear-six')).click();
  await flush(); await sleep(150);
  const modal = () => d.querySelector('[data-testid="settings-modal"]');
  const sectionNames = [...(modal()?.querySelectorAll('nav button') || [])].map(b => text(b));
  const sectionsOk = ['模型配置', '二次结构化', '语音输入', 'Skills', 'UI 风格', 'UI 风格生成', '智创分析 AI', 'Git 远程仓库', '导出泛域名'].every(n => sectionNames.includes(n));
  record('布局/设置从导航打开，分区完整', !!modal() && sectionsOk && !sectionNames.some(n => /版本|发布/.test(n)) && !modal().querySelector('[data-testid="publish-button"]'),
    `设置分区=${sectionNames.join('、')}；“版本与发布”只在独立页面里=${!sectionNames.some(n => /版本|发布/.test(n))}`);
  d.querySelector('[data-testid="settings-close"]').click();
  await flush();
  record('布局/设置弹窗可以关闭', !modal(), `关闭后弹窗还在=${!!modal()}`);

  // ---- 折叠导航 ----
  const collapse = () => [...nav().querySelectorAll('button')].find(b => /折叠导航|展开导航/.test(b.getAttribute('title') || ''));
  collapse().click();
  await flush();
  const collapsed = nav().classList.contains('is-collapsed');
  const tips = [...nav().querySelectorAll('.nav-scroll > a.nav-item')].every(a => !!a.getAttribute('title') && a.getAttribute('title') === text(a.querySelector('.nav-label')));
  // jsdom 不套用样式：折叠后“展开导航”按钮在浏览器里是否还显示，要到构建出的样式里确认（按钮带 hidden sm:flex，不能再有把它隐藏的规则）
  const cssFile = readdirSync(DIST + '/assets').find(f => /^index-.*\.css$/.test(f));
  const css = cssFile ? readFileSync(DIST + '/assets/' + cssFile, 'utf8') : '';
  const hideExpand = /is-collapsed[^{}]*nav-collapse[^{}]*\{[^}]*display:none/.test(css);
  record('布局/导航可折叠并记住', collapsed && tips && pg.w.localStorage.getItem('devforge.navCollapsed') === '1' && collapse().getAttribute('title') === '展开导航' && !hideExpand,
    `折叠=${collapsed}；折叠后每一项都有名称提示=${tips}；记住了折叠状态=${pg.w.localStorage.getItem('devforge.navCollapsed') === '1'}；折叠后“展开导航”按钮没有被样式隐藏=${!hideExpand}`);
  collapse().click();
  await flush();

  // ---- 当前项目：顶栏切换后各页面跟着变 ----
  d.querySelector('[data-testid="topbar-project"]').click();
  await flush();
  const projectMenu = d.querySelector('[data-testid="topbar-project-menu"]');
  const pick = [...(projectMenu?.querySelectorAll('button') || [])].find(b => text(b) === '测试项目');
  if (pick) pick.click();
  await sleep(400);
  const chosen = pg.w.localStorage.getItem('devforge.currentProject');
  const shown = text(d.querySelector('[data-testid="topbar-project"]'));
  nav().querySelector('a[href="/chat"]').click();
  await sleep(500);
  const listCall = pg.calls.filter(c => c.url === '/api/conversations/list').pop();
  record('布局/顶栏切换当前项目后各页面跟着切换', pick && chosen === PROJ && shown.includes('测试项目') && !!listCall && listCall.url === '/api/conversations/list'
      && text(d.querySelector('[data-testid="topbar-crumb"]')).length > 0,
    `顶栏显示=${JSON.stringify(shown)}；记住了当前项目=${chosen === PROJ}；对话页读取列表=${listCall ? '已读取' : '没有读取'}；顶栏显示当前对话=${JSON.stringify(text(d.querySelector('[data-testid="topbar-crumb"]')))}`);
  record('布局/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();
});

// ============================================================== 对话工作区
await section('对话', async () => {
  const pg = await launch({ authenticated: true, viewport: { width: 1440, height: 900 }, reply: world() });
  const d = pg.w.document;
  await sleep(300);
  d.querySelector('a[href="/chat"]').click();
  await sleep(600);
  const list = () => d.querySelector('aside.conv-list');
  const ctx = () => d.querySelector('aside.ctx');
  const head = () => d.querySelector('header.chat-head');
  const composer = () => d.querySelector('.composer');
  record('对话/会话列表、消息区、上下文三部分都在', !!list() && !!head() && !!ctx() && !!composer() && !!d.querySelector('[data-testid="chat-thread"]')
      && list().querySelector('[data-testid="conv-title"]')?.textContent.trim() === '验收示例对话'
      && ['会话上下文', '当前项目', '当前模型', '任务状态'].every(t => text(ctx()).includes(t)),
    `会话列表=${!!list()}；消息区=${!!d.querySelector('[data-testid="chat-thread"]')}；右侧上下文=${!!ctx()}；输入区=${!!composer()}；上下文里的小节=${['当前项目', '当前模型', '任务状态'].filter(t => text(ctx()).includes(t)).join('、')}`);

  // 上下文里的内容都来自真实数据
  const ctxText = text(ctx());
  const appLink = [...ctx().querySelectorAll('a')].find(a => a.getAttribute('href') === 'http://localhost:5174/demo');
  record('对话/上下文显示这个对话的项目、模型、引用与附件',
    ctxText.includes('测试项目') && ctxText.includes('1 个应用 · 1 个对话') && ctxText.includes('配置 A · model-a') && ctxText.includes('演示应用')
      && ctxText.includes('pdf-tools') && ctxText.includes('需求说明.txt') && !!appLink && appLink.target === '_blank'
      && !/执行日志|并行|进度|%/.test(ctxText),
    `项目=${ctxText.includes('测试项目')}；模型=${ctxText.includes('配置 A · model-a')}；引用的应用=${ctxText.includes('演示应用')}（在开发环境新窗口打开=${appLink?.target === '_blank'}）；引用的 Skill=${ctxText.includes('pdf-tools')}；附件=${ctxText.includes('需求说明.txt')}`);

  // 任务状态只反映真实状态
  const statusText = () => text(ctx()?.querySelector('.status'));
  const idle = statusText();
  send(pg, { type: 'processing', conversationId: CONV, message: '正在处理需求...' });
  await flush();
  const running = statusText();
  send(pg, { type: 'completed', conversationId: CONV });
  await flush(); await sleep(150);
  const after = statusText();
  send(pg, { type: 'connected', processing: [], queued: [CONV], conversationQueues: { [CONV]: ['q1', 'q2'] } });
  await flush();
  const queued = statusText();
  record('对话/任务状态只反映真实状态', idle === '没有进行中的任务' && running === '任务执行中' && after === '没有进行中的任务' && queued === '有消息排队中'
      && text(ctx()).includes('还有 2 条消息在排队') && !/\d+\s*%/.test(text(ctx())),
    `初始=${JSON.stringify(idle)}；收到执行中事件=${JSON.stringify(running)}；收到完成事件=${JSON.stringify(after)}；有排队消息=${JSON.stringify(queued)}${text(ctx()).includes('还有 2 条消息在排队') ? '（还有 2 条消息在排队）' : ''}`);
  send(pg, { type: 'connected', processing: [], queued: [], conversationQueues: {} });
  await flush();

  // 收起 / 展开会话列表与上下文
  d.querySelector('[data-testid="toggle-list"]').click();
  await flush();
  const listHidden = list().classList.contains('is-collapsed') && pg.w.localStorage.getItem('devforge.chatListCollapsed') === '1';
  d.querySelector('[data-testid="toggle-context"]').click();
  await flush();
  const ctxHidden = !ctx() && pg.w.localStorage.getItem('devforge.chatContextOpen') === '0';
  d.querySelector('[data-testid="toggle-list"]').click();
  d.querySelector('[data-testid="toggle-context"]').click();
  await flush();
  record('对话/会话列表与上下文都能收起、展开，并记住', listHidden && ctxHidden && !!ctx() && !list().classList.contains('is-collapsed')
      && pg.w.localStorage.getItem('devforge.chatListCollapsed') === null && pg.w.localStorage.getItem('devforge.chatContextOpen') === null,
    `收起会话列表=${listHidden}；收起上下文=${ctxHidden}；再点一次恢复=${!!ctx() && !list().classList.contains('is-collapsed')}`);

  // 输入区的全部能力
  const tools = ['添加附件', '引用页面或 Skill', '引用 UI 风格', '粘贴为文件', 'Flow 模式', '语音输入', '发送'];
  const have = tools.filter(t => hasTitle(composer(), t));
  const textarea = composer().querySelector('textarea.composer-input');
  record('对话/输入区的全部能力都在', have.length === tools.length && !!textarea && !!composer().querySelector('input[type="file"][multiple]') && (textarea?.getAttribute('placeholder') || '').includes('输入需求'),
    `按钮=${have.join('、')}；多行输入框=${!!textarea}；附件选择=${!!composer().querySelector('input[type="file"][multiple]')}`);
  type(pg, 'textarea.composer-input', '帮我加一个导出按钮');
  await flush();
  const sendBtn = composer().querySelector('[data-testid="send-button"]');
  record('对话/输入内容后可以发送', !!sendBtn && !sendBtn.disabled && sendBtn.classList.contains('btn-primary'), `发送按钮=${sendBtn ? (sendBtn.disabled ? '不可用' : '可用') : '没有找到'}`);

  // 头部的低频操作
  const headerTools = ['这个会话使用的模型配置', '置顶', '归档', '更多操作'].filter(t => hasTitle(head(), t));
  d.querySelector('[data-testid="chat-more"]').click();
  await flush();
  const moreMenu = d.querySelector('[data-testid="chat-more-menu"]');
  const moreItems = [...(moreMenu?.querySelectorAll('button') || [])].map(b => text(b));
  const menuOk = ['重命名', '标记为待查看', '在任务中心查看', '不属于项目', '测试项目', '删除'].every(t => moreItems.includes(t)) && text(moreMenu).includes('移到项目');
  [...moreMenu.querySelectorAll('button')].find(b => text(b) === '测试项目').click();
  await sleep(200);
  const moveReq = pg.calls.filter(c => c.method === 'PATCH' && c.url === `/api/conversations/${CONV}/meta`).pop();
  record('对话/低频操作收在“更多”菜单里', headerTools.length === 4 && menuOk && !!moveReq && JSON.parse(moveReq.body).appProjectId === PROJ,
    `头部按钮=${headerTools.join('、')}；“更多”菜单=${moreItems.join('、')}；选择项目后发出的请求=${moveReq ? moveReq.body : '无'}`);
  record('对话/控制台里不内嵌应用预览', !d.querySelector('.workspace iframe'), `对话页里的 iframe=${d.querySelectorAll('.workspace iframe').length} 个`);
  record('对话/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();
});

// ============================================================== 文件管理：打开文件进入编辑器
await section('文件管理', async () => {
  const w0 = await launch({ authenticated: true, reply: world(ctx => {
    if (ctx.path === '/api/app/files' && ctx.method === 'GET') return json({ success: true, data: [{ name: 'app', type: 'directory', size: 0 }, { name: 'main.js', type: 'file', size: 120 }, { name: 'logo.png', type: 'file', size: 2048 }] });
    if (ctx.path === '/api/app/files/content' && ctx.method === 'GET') return json({ success: true, data: { content: "import x from 'y'\nexport default x\n" } });
    return undefined;
  }) });
  const d = w0.w.document;
  // jsdom 没有布局：编辑器初始化时会向选区对象要位置信息，这里给出空的结果（只为让它能在这里打开；真实的编辑在浏览器里验证）
  w0.w.Range.prototype.getClientRects = w0.w.Range.prototype.getClientRects || function () { return []; };
  w0.w.Range.prototype.getBoundingClientRect = w0.w.Range.prototype.getBoundingClientRect || function () { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; };
  await sleep(300);
  d.querySelector('a[href="/files"]').click();
  await sleep(500);
  const names = [...d.querySelectorAll('.tree-node')].map(n => text(n));
  const fileNode = [...d.querySelectorAll('.tree-node')].find(n => text(n) === 'main.js');
  if (fileNode) fileNode.click();
  await sleep(500);
  const editor = d.querySelector('.cm-editor');
  const shown = editor ? editor.textContent : '';
  const contentCall = w0.calls.filter(c => c.url === '/api/app/files/content').pop();
  record('文件管理/读取目录并在编辑器里打开文件', names.includes('app') && names.includes('main.js') && !!contentCall && !!editor && shown.includes("import x from 'y'")
      && text(d.querySelector('[data-testid="file-editor"]')).includes('/main.js') && w0.problems.length === 0,
    `目录里的内容=${names.join('、')}；读取文件内容的请求=${contentCall ? '已发出' : '没有'}；编辑器=${editor ? '已打开并显示文件内容' : '没有打开'}；${problemsOf(w0)}`);
  record('文件管理/运行期间没有报错', w0.problems.length === 0, problemsOf(w0));
  w0.close();
});

// ============================================================== 终端与日志：实时日志与上限
await section('终端与日志', async () => {
  const lines = Array.from({ length: 600 }, (_, i) => `[日志] 第 ${i + 1} 行`);
  const pg = await launch({ authenticated: true, reply: world(ctx => {
    if (ctx.path === '/api/app/logs') return json({ success: true, data: '[启动] 应用已启动\n[App Server] http://localhost:3001' });
    if (ctx.path === '/api/control/logs') return json({ success: true, data: '[控制台] 已连接数据库' });
    return undefined;
  }) });
  const d = pg.w.document;
  await sleep(300);
  d.querySelector('a[href="/terminal"]').click();
  await sleep(500);
  const view = () => d.querySelector('[data-testid="log-view"]');
  const shown = () => [...view().querySelectorAll('div.whitespace-pre-wrap')].map(x => x.textContent);
  const first = shown();
  const before = pg.calls.filter(c => c.url === '/api/app/logs').length;
  send(pg, { type: 'app_logs', logs: lines.join('\n') });
  await flush();
  const after = shown();
  const ws = pg.sockets[pg.sockets.length - 1];
  const again = pg.calls.filter(c => c.url === '/api/app/logs').length;
  record('终端与日志/显示读取到的日志，并追加实时连接推来的日志', first.join('|').includes('[启动] 应用已启动') && first.length === 2 && after.length === 500 && after[499] === '[日志] 第 600 行' && after[0] === '[日志] 第 101 行'
      && before === again && !!ws,
    `读取到的=${first.length} 行；推送 600 行后保留最近 ${after.length} 行（第一行=${JSON.stringify(after[0])}，最后一行=${JSON.stringify(after[after.length - 1])}）；推送不会触发重新读取=${before === again}`);
  d.querySelector('button[title="清空当前显示的日志"]').click();
  await flush();
  record('终端与日志/清空只清空当前显示的日志', shown().length === 0 && text(view()).includes('暂无日志'), `清空后=${shown().length} 行`);
  const tabs = [...d.querySelectorAll('.log-tab')].map(b => text(b));
  d.querySelector('[data-testid="log-tab-control"]').click();
  await flush();
  const ctrl = [...view().querySelectorAll('div.whitespace-pre-wrap')].map(x => x.textContent);
  record('终端与日志/应用、控制台、Shell 三个来源分开显示', tabs.join('/') === '应用/控制台/Shell 调试' && ctrl.join('|').includes('[控制台] 已连接数据库') && shown().length === 1,
    `来源=${tabs.join('、')}；切到控制台后=${ctrl.join(' | ')}`);
  record('终端与日志/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();
});

// ============================================================== 发布与版本
await section('发布与版本', async () => {
  const pg = await launch({ authenticated: true, reply: world(ctx => {
    if (ctx.path === '/api/git/versions') return json({ success: true, data: { dev: { shortCommit: 'abc1234', branch: 'main', message: '最近一次提交', date: iso(now - 60000), dirtyCount: 2, source: '当前提交' }, prod: { reliable: false, reason: '还没有发布过' } } });
    if (ctx.path === '/api/git/commits') return json({ success: true, data: [{ hash: 'abc1234', message: '最近一次提交', date: iso(now - 60000), current: true }, { hash: 'def5678', message: '上一次提交', date: iso(now - 86400000) }], total: 2 });
    if (ctx.path === '/api/publish/status') return json({ success: true, data: { latest: { id: 'pub-1', status: 'success', final: true, startedAt: iso(now - 60000), finishedAt: iso(now - 50000), durationMs: 10000 }, records: [], publishing: false, prodRunning: true } });
    return undefined;
  }) });
  const d = pg.w.document;
  await sleep(300);
  d.querySelector('a[href="/release"]').click();
  await sleep(600);
  const page = () => d.querySelector('main.workspace');
  const devVersion = d.querySelector('[data-testid="dev-version"]')?.textContent.replace(/\s+/g, ' ');
  const commits = d.querySelectorAll('[data-testid="commit-row"]').length;
  const status = [d.querySelector('[data-testid="release-dev-status"]'), d.querySelector('[data-testid="release-prod-status"]')].map(e => text(e));
  record('发布与版本/版本、提交历史、发布都在这一页',
    text(page().querySelector('h1')) === '发布与版本' && !!devVersion && devVersion.includes('abc1234') && devVersion.includes('2 处未提交的改动') && commits === 2
      && !!page().querySelector('[data-testid="publish-button"]') && status.join('|') === 'DEV 运行中|PROD 运行中'
      && !d.querySelector('[data-testid="settings-modal"]'),
    `DEV 版本=${devVersion ? JSON.stringify(devVersion.slice(0, 40)) : '没有显示'}；提交历史 ${commits} 条；环境状态=${status.join('、')}；发布按钮=${!!page().querySelector('[data-testid="publish-button"]')}`);
  record('发布与版本/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();
});

// ============================================================== 项目：从菜单删除项目
// 真实环境的界面测试里发现过：菜单发出的 delete 事件不带参数，处理函数拿到的是 undefined（点“删除项目”直接报错，项目没有删除）。
// 这里把两处入口（总览里的项目卡片、项目详情的头部）都走一遍，并确认点了“取消”时不会删除
await section('项目', async () => {
  const PROJ2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  for (const where of ['总览', '详情']) {
    let list = [{ id: PROJ, name: '测试项目', description: '', app_count: 1, conversation_count: 1, apps: [] },
      { id: PROJ2, name: '另一个项目', description: '', app_count: 0, conversation_count: 0, apps: [] }];
    const target = where === '总览' ? PROJ2 : PROJ;
    const keeps = where === '总览' ? PROJ : PROJ2;
    const base = world();
    const pg = await launch({ authenticated: true, reply: (ctx) => {
      // 项目列表是会变的一份（删掉就没有了），先于 world() 里那份固定的应答
      if (ctx.path === '/api/app-projects' && ctx.method === 'GET') return json({ success: true, data: list });
      if (ctx.method === 'DELETE' && ctx.path.startsWith('/api/app-projects/')) { list = list.filter((p) => p.id !== ctx.path.split('/').pop()); return json({ success: true }); }
      return base(ctx);
    } });
    const d = pg.w.document;
    let confirmed = true;
    pg.w.confirm = () => confirmed;
    await sleep(300);
    if (where === '详情') { d.querySelector('[data-testid="side-project"]').click(); await sleep(300); }
    const clickDelete = (id) => {
      const trigger = d.querySelector(`[data-testid="project-menu-${id}"]`);
      if (!trigger) return false;
      trigger.click();
      return true;
    };
    const pressDelete = () => {
      const menu = d.querySelector('[data-testid="project-menu-dropdown"]');
      const button = menu && buttonByText(menu, '删除项目');
      if (!button) return false;
      button.click();
      return true;
    };
    clickDelete(target);
    await flush();
    pressDelete();
    await sleep(500);
    const del = pg.calls.filter((c) => c.method === 'DELETE' && c.url === '/api/app-projects/' + target).pop();
    const gone = list.length === 1 && list[0].id === keeps && !d.querySelector(`[data-testid="project-menu-${target}"]`);
    const h1 = text(d.querySelector('main.workspace h1'));
    // 点“取消”：不发请求，项目还在
    confirmed = false;
    const before = pg.calls.filter((c) => c.method === 'DELETE').length;
    clickDelete(keeps);
    await flush();
    pressDelete();
    await sleep(300);
    const cancelled = pg.calls.filter((c) => c.method === 'DELETE').length === before && list.length === 1 && !!d.querySelector(`[data-testid="project-menu-${keeps}"]`);
    const pageRow = d.querySelector('[data-testid="page-card"], [data-testid="project-app"]');
    record(`项目/从${where}的菜单删除项目（确认后删除，取消时不删）`, !!del && gone && cancelled && (where !== '详情' || h1 === '项目') && pg.problems.length === 0,
      `确认后发出的请求=${del ? 'DELETE /api/app-projects/' + target : '没有'}；列表里已没有它=${gone}；删除后显示的页面=${JSON.stringify(h1)}；点“取消”时没有发请求、项目还在=${cancelled}；${problemsOf(pg)}`);
    pg.close();
  }
});

// ============================================================== 窄屏（手机宽度）
// jsdom 不套用样式表里的媒体查询。这里把窗口设成 390px 宽、把 matchMedia 换成“全部命中”的替身，
// 检查界面在窄屏下走的逻辑和元素带上的状态（样式靠这些状态生效）；实际的排布在真实浏览器里截图确认
await section('窄屏', async () => {
  const pg = await launch({
    authenticated: true, viewport: { width: 390, height: 844 }, matchMedia: () => true,
    reply: world(ctx => {
      if (ctx.path === '/api/app/files' && ctx.method === 'GET') return json({ success: true, data: [{ name: 'main.js', type: 'file', size: 120 }] });
      if (ctx.path === '/api/app/files/content' && ctx.method === 'GET') return json({ success: true, data: { content: "import x from 'y'\nexport default x\n" } });
      return undefined;
    })
  });
  const d = pg.w.document;
  // 同“文件管理”一节：jsdom 没有布局，编辑器初始化时要的位置信息给空值
  pg.w.Range.prototype.getClientRects = pg.w.Range.prototype.getClientRects || function () { return []; };
  pg.w.Range.prototype.getBoundingClientRect = pg.w.Range.prototype.getBoundingClientRect || function () { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; };
  await sleep(300);

  // ---- 项目页：左栏是按需打开的抽屉 ----
  const side = () => d.querySelector('aside.project-side');
  const shut = () => !!side() && !side().classList.contains('is-open') && side().hasAttribute('inert') && !d.querySelector('.project-backdrop');
  const startShut = shut();
  d.querySelector('[data-testid="projects-list-toggle"]').click();
  await flush();
  const opened = side().classList.contains('is-open') && !side().hasAttribute('inert') && !!d.querySelector('.project-backdrop');
  d.querySelector('.project-backdrop').click();
  await flush();
  const shutByBackdrop = shut();
  d.querySelector('[data-testid="projects-list-toggle"]').click();
  await flush();
  d.querySelector('[data-testid="side-project"]').click();
  await flush();
  // 三个视图（项目详情 / 未归属应用 / 全部项目）同一时间只显示一个，每个视图里都有一个开关
  const toggleCount = () => d.querySelectorAll('[data-testid="projects-list-toggle"]').length;
  const views = [[text(d.querySelector('main.workspace h1')), toggleCount()]];
  for (const item of ['[data-testid="side-standalone"]', 'aside.project-side .side-item']) {
    d.querySelector('[data-testid="projects-list-toggle"]').click();
    await flush();
    d.querySelector(item).click();
    await flush();
    views.push([text(d.querySelector('main.workspace h1')), toggleCount(), shut()]);
  }
  record('窄屏/项目列表收成抽屉，选中项目后自动收起', startShut && opened && shutByBackdrop && shut() && views[0][0] === '测试项目'
      && views.every(v => v[1] === 1 && (v[2] === undefined || v[2] === true)) && views.map(v => v[0]).join('/') === '测试项目/未归属应用/项目',
    `初始收起=${startShut}；点“项目列表”展开=${opened}；点遮罩收起=${shutByBackdrop}；选中项目后收起=${shut()}；三个视图各有开关=${views.every(v => v[1] === 1)}（${views.map(v => v[0]).join(' → ')}，选中后都收起=${views.slice(1).every(v => v[2] === true)}）`);

  // ---- 顶栏：手机上不重复显示页面名称；正在看的项目 / 对话名称照常显示 ----
  const crumb = () => d.querySelector('[data-testid="topbar-crumb"]');
  const noPageName = !crumb();
  d.querySelector('a[href="/chat"]').click();
  await sleep(500);
  record('窄屏/顶栏在手机上只显示正在看的项目或对话名称', noPageName && !!crumb() && text(crumb()).includes('验收示例对话'),
    `项目页=${noPageName ? '不重复显示“项目”' : '显示了“' + text(crumb()) + '”'}；对话页=${JSON.stringify(text(crumb()))}`);

  // ---- 对话页：会话列表是抽屉 ----
  const listBtn = d.querySelector('button[title="会话列表"]');
  const list = () => d.querySelector('aside.conv-list');
  listBtn.click();
  await flush();
  const listOpened = list().classList.contains('is-open');
  list().querySelector('[data-testid="conv-title"]').click();
  await flush();
  record('窄屏/会话列表是抽屉，选中后自动收起', listOpened && !list().classList.contains('is-open') && text(d.querySelector('header.chat-head .chat-title')).includes('验收示例对话'),
    `点“会话列表”展开=${listOpened}；选中会话后收起=${!list().classList.contains('is-open')}；打开的会话=${JSON.stringify(text(d.querySelector('header.chat-head .chat-title')))}`);

  // ---- 导航抽屉：DEV / PROD 的入口，内容与顶栏的下拉菜单是同一个组件 ----
  const drawerDev = d.querySelector('[data-testid="drawer-dev"]');
  const drawerProd = d.querySelector('[data-testid="drawer-prod"]');
  drawerDev.click();
  await flush();
  const drawerMenu = d.querySelector('[data-testid="drawer-dev-menu"]');
  const drawerLinks = [...(drawerMenu?.querySelectorAll('a') || [])].map(a => a.getAttribute('href'));
  const drawerButtons = [...(drawerMenu?.querySelectorAll('button') || [])].map(b => text(b));
  d.querySelector('[data-testid="topbar-dev"]').click();
  await flush();
  const topLinks = [...(d.querySelector('[data-testid="topbar-dev-menu"]')?.querySelectorAll('a') || [])].map(a => a.getAttribute('href'));
  buttonByText(drawerMenu, '停止开发环境').click();
  await sleep(100);
  const stopCall = pg.calls.filter(c => c.url === '/api/app/stop').pop();
  drawerProd.click();
  await flush();
  const prodMenu = d.querySelector('[data-testid="drawer-prod-menu"]');
  const mainItems = [...d.querySelectorAll('nav.sidenav .nav-scroll > a.nav-item')].map(a => text(a.querySelector('.nav-label')));
  record('窄屏/DEV 与 PROD 的入口在导航抽屉里', !!drawerDev && !!drawerProd && drawerLinks.length === 2 && JSON.stringify(drawerLinks) === JSON.stringify(topLinks)
      && ['启动开发环境', '停止开发环境', '重启开发环境'].every(t => drawerButtons.includes(t)) && !!stopCall && stopCall.method === 'POST'
      && !!prodMenu && text(prodMenu).includes('打开生产环境首页') && !!buttonByText(prodMenu, '停止生产环境')
      && JSON.stringify(mainItems) === JSON.stringify(['项目', '开发对话', '任务中心', '文件管理', '终端与日志', '发布与版本']),
    `开发环境的链接（抽屉=${drawerLinks.join('，')}；顶栏=${topLinks.join('，')}）；抽屉里的操作=${drawerButtons.join('、')}；在抽屉里点“停止开发环境”发出的请求=${stopCall ? stopCall.method + ' ' + stopCall.url : '无'}；生产环境菜单=${!!prodMenu}；主导航仍是六项=${mainItems.join('、')}`);

  // ---- 文件管理：目录树和编辑器各占满整个区域，用按钮切换 ----
  d.querySelector('a[href="/files"]').click();
  await sleep(500);
  const tree = () => d.querySelector('[data-testid="file-tree"]');
  const main = () => d.querySelector('.fe-main');
  const fileToggle = () => d.querySelector('[data-testid="file-tree-toggle"]');
  const treeShown = () => tree().classList.contains('is-mobile-shown') && !main().classList.contains('is-mobile-shown');
  const editorShown = () => main().classList.contains('is-mobile-shown') && !tree().classList.contains('is-mobile-shown');
  const startTree = treeShown();
  [...d.querySelectorAll('.tree-node')].find(n => text(n) === 'main.js').click();
  await sleep(500);
  const afterOpen = editorShown() && !!d.querySelector('.cm-editor');
  fileToggle().click();
  await flush();
  const backToTree = treeShown();
  fileToggle().click();
  await flush();
  record('窄屏/文件管理的目录树与编辑器用按钮切换', startTree && afterOpen && backToTree && editorShown() && !!d.querySelector('.cm-editor'),
    `刚打开时显示目录树=${startTree}；打开 main.js 后显示编辑器=${afterOpen}；点按钮回到目录树=${backToTree}；再点回到编辑器=${editorShown()}`);
  record('窄屏/运行期间没有报错', pg.problems.length === 0, problemsOf(pg));
  pg.close();
});

// ============================================================== 主题与沙箱
await section('主题与沙箱', async () => {
  const cssFile = readdirSync(DIST + '/assets').find(f => /^index-.*\.css$/.test(f));
  const css = readFileSync(DIST + '/assets/' + cssFile, 'utf8').toLowerCase();
  const tokens = { '--background': '#101213', '--sidebar': '#16171b', '--surface': '#181a1e', '--accent': '#fead59', '--text-primary': '#e9ebec', '--text-secondary': '#9da3ad', '--border': '#303236' };
  const missing = Object.entries(tokens).filter(([k, v]) => !css.includes(k + ':' + v)).map(([k]) => k);
  const radius = (/\.rounded-full\{[^}]*\}/.exec(css) || [''])[0];
  record('主题/构建出的样式里有 Forge Dark 的设计变量', missing.length === 0 && /\.rounded-md\{border-radius:4px\}/.test(css) && /\.rounded-xl\{border-radius:6px\}/.test(css),
    `设计变量=${Object.keys(tokens).length - missing.length}/${Object.keys(tokens).length}（缺少：${missing.join('、') || '无'}）；圆角 4px / 6px=${/\.rounded-md\{border-radius:4px\}/.test(css) && /\.rounded-xl\{border-radius:6px\}/.test(css)}；${radius ? '（.rounded-full 只用于圆点、头像）' : ''}`);

  const pg = await launch({ authenticated: true, reply: world() });
  const d = pg.w.document;
  await sleep(300);
  // 预览抽屉
  d.querySelector('[data-testid="app-open-dev"]').closest('.app-row').querySelector('button').click();
  await sleep(300);
  const preview = d.querySelector('[data-testid="preview-iframe"]');
  const previewBox = preview?.getAttribute('sandbox') || '';
  const previewSrc = preview?.getAttribute('src') || '';
  // 可视化编辑
  d.querySelector('[data-testid="page-menu-' + PAGE.id + '"]').click();
  await flush();
  [...d.querySelectorAll('[data-testid="page-menu-dropdown"] button')].find(b => text(b) === '可视化编辑').click();
  await sleep(500);
  const edit = d.querySelector('iframe[title^="应用页面"]');
  const editBox = edit?.getAttribute('sandbox') || '';
  const SAFE = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
  record('沙箱/内嵌的应用页面都带 sandbox，且不放行“跳转顶层窗口”',
    !!preview && previewSrc === 'http://localhost:5174/demo' && previewBox === SAFE && !!edit && editBox === SAFE
      && ![previewBox, editBox].some(b => /top-navigation/.test(b)) && pg.problems.length === 0,
    `预览=${preview ? '地址 ' + previewSrc + '，sandbox=' + (previewBox.split(' ').length) + ' 项' : '没有打开'}；可视化编辑=${edit ? 'sandbox=' + editBox.split(' ').length + ' 项' : '没有打开'}；都不含 allow-top-navigation=${![previewBox, editBox].some(b => /top-navigation/.test(b))}；${problemsOf(pg)}`);
  pg.close();
});

finish();
