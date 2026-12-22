// DevForge 控制台的真实浏览器检查与截图（TASK-06）
// 运行在一次性容器里（Playwright 镜像自带的 Chromium，--network host 访问本机回环地址上的控制台）。
// 登录账号与密码由外层脚本从 .env 读出后经环境变量传入（SHOT_USER / SHOT_PASS），本脚本不打印它们。
//
// 用法：node shot.mjs --base http://127.0.0.1:42617 --out /out/<目录> --width 1440 --height 900 --pages login,projects,chat
//        --names  login=文件名前缀        --dsf 2  设备像素比     --dist /dist  用这个目录里的构建产物代替服务器上的前端
//        （接口和实时连接仍然连 --base 指向的真实控制台：页面是新的，数据和登录是真的）
// playwright-core 不在项目依赖里：run.sh 把装着它的目录挂进容器，并把它的入口地址放在 PW_ENTRY 里；直接用 node 运行时按包名导入
const { chromium } = await import(process.env.PW_ENTRY || 'playwright-core');
import { mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, dflt = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes('--' + name);
const BASE = opt('base', 'http://127.0.0.1:42617').replace(/\/$/, '');
const OUT = opt('out', '/out');
const WIDTH = Number(opt('width', '1440')), HEIGHT = Number(opt('height', '900'));
const DSF = Number(opt('dsf', '1'));
const DIST = opt('dist', '');
const PAGES = opt('pages', 'login').split(',').map((s) => s.trim()).filter(Boolean);
const PREFIX = opt('names', '');
const FIXTURES = flag('fixtures');    // 接口与实时连接用模拟数据（只验证布局，不改真实数据）
// 两种窄屏布局：768px 以下左侧导航是抽屉；1100px 以下项目页的左栏是抽屉
const NARROW = WIDTH < 768;
const MID = WIDTH < 1100;
mkdirSync(OUT, { recursive: true });
const notes = [];
const USER = process.env.SHOT_USER || '', PASS = process.env.SHOT_PASS || '';
const log = (...a) => console.log(...a);

// 用本地构建产物代替服务器上的前端时，浏览器把页面当成“非本机来源”，会拦下它发往回环地址的实时连接和内嵌页面；
// 这里关掉这项检查（只影响这个一次性容器里的浏览器，不是产品的设置）
const LNA = DIST ? ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults'] : [];
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', ...LNA] });
const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: DSF, locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai', colorScheme: 'dark',
});

// 用本地构建产物代替服务器上的前端：除接口以外的请求都从 DIST 目读取（单页应用：找不到的路径回 index.html）
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.map': 'application/json' };
if (DIST) {
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET' || !url.href.startsWith(BASE) || url.pathname.startsWith('/api') || url.pathname === '/ws') return route.continue();
    let rel = decodeURIComponent(url.pathname);
    let file = normalize(join(DIST, rel));
    if (!file.startsWith(DIST)) file = join(DIST, 'index.html');
    if (!existsSync(file) || !statSync(file).isFile()) {
      if (extname(rel)) { route.fulfill({ status: 404, body: '' }); return; }
      file = join(DIST, 'index.html'); rel = '/index.html';
    }
    try {
      route.fulfill({ status: 200, headers: { 'content-type': TYPES[extname(rel)] || 'application/octet-stream', 'cache-control': 'no-store' }, body: readFileSync(file) });
    } catch (e) { route.fulfill({ status: 500, body: String(e && e.message) }); }
  });
}

// 这台机器访问不到 Google Fonts 的字体文件（fonts.googleapis.com 的样式表能取到，fonts.gstatic.com 上的字体文件超时），
// 浏览器里字体一直处于加载中，截图会等到超时。这里让这些字体文件的请求直接失败：界面按字体取不到时的样子显示回退字体
// （字体从 Google Fonts 加载是原项目就有的做法，本次没有改动；不是只在截图容器里关掉某个产品功能）
await context.route(/^https:\/\/fonts\.gstatic\.com\//, (route) => route.abort());

if (FIXTURES) {
  const { installFixtures } = await import('./fixtures.mjs');
  await installFixtures(context, BASE);
}

const page = await context.newPage();
const problems = [];
const api = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error[${stepNow}]: ` + m.text().slice(0, 240)); });
// 未捕获的异常：记下消息和出错的位置（文件与行号），方便判断是控制台、应用页面还是被内嵌的页面里的代码
page.on('pageerror', (e) => {
  const where = String((e && e.stack) || '').split('\n').find((l) => /:\d+:\d+\)?$/.test(l.trim()) && !/^\s*at .*\(?<anonymous>/.test(l)) || '';
  problems.push(`pageerror[${stepNow}]: ` + String(e && e.message ? e.message : e).slice(0, 240) + (where ? ' @ ' + where.trim().slice(0, 160) : ''));
});
page.on('requestfailed', (r) => { if (!r.url().includes('fonts.g') && !r.url().includes('unpkg.com')) problems.push('requestfailed: ' + r.method() + ' ' + r.url().slice(0, 160) + ' ' + (r.failure()?.errorText || '')); });
page.on('response', (r) => {
  const u = r.url();
  if (u.startsWith(BASE) && u.includes('/api/')) api.push(r.request().method() + ' ' + u.slice(BASE.length).split('?')[0] + ' -> ' + r.status());
  // 接口报错单独记下地址（登录页里故意输错密码那一次的 401 是预期的）
  if (r.status() >= 400 && u.startsWith(BASE)) problems.push(`http ${r.status()}[${stepNow}]: ` + r.request().method() + ' ' + u.slice(BASE.length).split('?')[0]);
});
page.on('dialog', (d) => { problems.push(`dialog[${d.type()}][${stepNow}]: ` + d.message().slice(0, 160)); d.dismiss().catch(() => {}); });
let stepNow = '(启动)';
// 预期中的两类报错：登录页那一步故意输错密码（401）；被本脚本拦下的 Google 字体文件（ERR_FAILED）
const isExpected = (p) => (/^(http \d+|console\.error)\[login\]: /.test(p) && p.includes('401'))
  || /^console\.error\[[^\]]+\]: Failed to load resource: net::ERR_FAILED$/.test(p);

const results = [];
notes.push('这台机器访问不到 Google Fonts 的字体文件（fonts.gstatic.com 超时），截图脚本让这些请求直接失败：截图里的西文是回退字体，不是 Inter');
let iconAuditSkipped = 0;
// 只有图标的按钮（没有文字）里必须真的画出了图标。图标名写错时样式表里没有这个类，<i> 里什么都没有，按钮就成了看不见的空白，
// 点得到却没人找得到（TASK-06 验收自查时就是这样发现“更多操作”按钮的图标名不存在）。每截完一张图查一遍。
// 图标字体没有加载成功时（这台机器访问 unpkg 时快时慢）查不了，只记一条备注
const auditIcons = async () => {
  const r = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.className = 'ph ph-plus';
    probe.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(probe);
    const content = getComputedStyle(probe, '::before').content;
    probe.remove();
    if (!content || content === 'none' || content === 'normal' || !document.fonts.check('16px "Phosphor"')) return null;
    const drawn = (b) => [...b.querySelectorAll('i, svg, img')].some((i) => {
      const box = i.getBoundingClientRect();
      if (box.width < 3 || box.height < 3) return false;
      if (i.tagName.toLowerCase() !== 'i') return true;
      const c = getComputedStyle(i, '::before').content;
      return !!c && c !== 'none' && c !== 'normal';
    });
    const bad = [], unknown = new Set();
    // 图标名在图标库里不存在时 <i> 没有内容：带文字的按钮和菜单项里只是少一个图标，按图标所在的位置逐个查
    for (const i of document.querySelectorAll('i.ph')) {
      const c = getComputedStyle(i, '::before').content;
      if (c && c !== 'none' && c !== 'normal') continue;
      const holder = i.parentElement || i;
      const shown = holder.checkVisibility ? holder.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : holder.offsetParent !== null;
      if (shown) unknown.add(i.className.trim());
    }
    for (const b of document.querySelectorAll('button, a, [role="button"]')) {
      const box = b.getBoundingClientRect();
      if (!box.width || !box.height) continue;                                  // 没有显示出来的不用查
      if ((b.innerText || '').replace(/\s+/g, '').length) continue;             // 有文字的按钮
      if (!drawn(b)) bad.push(`${b.getAttribute('data-testid') || b.getAttribute('title') || b.getAttribute('aria-label') || b.className} @${Math.round(box.x)},${Math.round(box.y)}`);
    }
    return { bad: bad.map((s) => String(s).slice(0, 80)), unknown: [...unknown].map((s) => s.slice(0, 60)) };
  }).catch(() => null);
  if (!r) { iconAuditSkipped++; return; }
  if (r.unknown.length) problems.push(`图标名在图标库里不存在[${stepNow}]: ${r.unknown.join('，')}`);
  if (r.bad.length) problems.push(`空图标按钮[${stepNow}]: ${r.bad.length} 个，前 3 个：${r.bad.slice(0, 3).join('；')}`);
};
// 入口够不够得着：768px 以下左侧导航和会话列表是抽屉，顶栏（对话页是标题栏）上必须有打开它的按钮；DEV / PROD 在顶栏放不下时要在导航抽屉里。
// TASK-06 自查时发现 640–767px 之间“打开导航”的按钮被提前隐藏，整个导航（还有 DEV / PROD 和设置）都打不开。每截完一张图查一遍。
const auditShell = async () => {
  const r = await page.evaluate(() => {
    const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const out = [];
    const top = document.querySelector('header.topbar');
    if (top) {
      const nav = document.querySelector('nav.sidenav');
      const drawer = !!nav && getComputedStyle(nav).position === 'fixed';
      if (!drawer && !(nav && nav.getBoundingClientRect().width > 0)) out.push('左侧导航既没有固定显示，也不是抽屉');
      if (drawer && !shown(top.querySelector('button[title="打开导航"]'))) out.push('导航是抽屉，但顶栏上没有“打开导航”按钮');
      for (const env of ['dev', 'prod']) {
        const inTop = top.querySelector(`[data-testid="topbar-${env}"]`), inDrawer = document.querySelector(`[data-testid="drawer-${env}"]`);
        if ((inTop || inDrawer) && !shown(inTop) && !(drawer && inDrawer)) out.push(`${env.toUpperCase()} 入口既不在顶栏，也不在导航抽屉里`);
      }
    }
    if (document.querySelector('aside.conv-list') && !shown(document.querySelector('button[title="会话列表"]')) && !shown(document.querySelector('[data-testid="toggle-list"]'))) {
      out.push('会话列表没有打开它的按钮');
    }
    return out;
  }).catch(() => null);
  if (r && r.length) problems.push(`入口够不着[${stepNow}]: ${r.join('；')}`);
};
const shot = async (name, opts = {}) => {
  const file = `${OUT}/${PREFIX}${name}.png`;
  // 截图前把鼠标移到顶栏中间的空白处：上一步点击留下的悬停状态不进入截图
  await page.mouse.move(Math.round(WIDTH / 2), 6).catch(() => {});
  // 截图会等网页字体加载完；图标字体从 unpkg 加载，这台机器访问它时快时慢，所以多等一会儿，超时了把字体状态记下来
  await page.screenshot({ path: file, fullPage: !!opts.full, timeout: 90000 }).catch(async (e) => {
    const fonts = await page.evaluate(() => ({ status: document.fonts.status, loading: [...document.fonts].filter((f) => f.status === 'loading').map((f) => f.family).slice(0, 5) })).catch(() => null);
    notes.push(`截图 ${PREFIX}${name}.png 没有完成：${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 120)}；字体=${JSON.stringify(fonts)}`);
    return;
  });
  await auditIcons();     // 截图之后查：这时图标字体已经加载完
  await auditShell();
  results.push(`${PREFIX}${name}.png`);
};
const settle = async (ms = 500) => { await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(ms); };
const has = (sel) => page.locator(sel).first().evaluate((el) => !!el && el.offsetParent !== null).catch(() => false);
const visible = (sel) => page.locator(sel).first().isVisible().catch(() => false);
const clickTestId = async (id) => {
  const loc = page.locator(`[data-testid="${id}"]`).first();
  if (!(await loc.count()) || !(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 4000 }).catch(() => {});
  return true;
};
const until = async (fn, timeout, step = 200) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await page.waitForTimeout(step);
  }
  return null;
};
// 点一下页面空白处把下拉菜单收起（点在消息区的左下方：各档宽度下都不会落在右侧的下拉菜单上）
const dismissMenus = () => page.mouse.click(Math.round(WIDTH * 0.3), Math.round(HEIGHT * 0.62)).catch(() => {});
// 窄屏：打开左侧导航抽屉
async function openDrawer() {
  const open = page.locator('header.topbar button[title="打开导航"]').first();
  if (!(await open.count()) || !(await open.isVisible().catch(() => false))) return false;
  await open.click({ timeout: 4000 });
  await settle(450);
  return true;
}

const clickText = async (sel, text) => {
  const loc = page.locator(sel, { hasText: text }).first();
  if (await loc.count()) { await loc.click({ timeout: 4000 }).catch(() => {}); return true; }
  return false;
};

async function loginState() {
  const r = await page.request.get(BASE + '/api/auth/check');
  const j = await r.json().catch(() => ({}));
  return j.authEnabled ? !!j.authenticated : true;
}
// 在页面里读接口：带页面的登录状态，使用模拟数据时也走同一套路由
async function getJson(path) {
  return page.evaluate(async (p) => {
    try { const r = await fetch(p); return await r.json(); } catch { return {}; }
  }, path).catch(() => ({}));
}

const SETTINGS_SECTIONS = ['模型配置', '语音输入', 'Skills', 'UI 风格', 'Git 远程仓库'];
async function openSettings() {
  const gear = page.locator('nav button:has(i.ph-gear-six)').first();
  if (NARROW) await openDrawer();      // 窄屏：设置按钮在导航抽屉里
  if (!(await gear.count()) || !(await has('[data-testid="settings-modal"]'))) {
    await gear.click({ timeout: 4000 });
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 6000 });
    await settle(700);
  }
}

const steps = {
  // 登录页：未登录时的样子 → 密码错误 → 登录成功
  async login() {
    await context.clearCookies();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[type="password"]', { timeout: 15000 });
    await settle(900);
    await shot('login');
    if (!USER || !PASS) { notes.push('没有提供登录账号，只截了登录页'); return; }
    const user = page.locator('#login-user, input[autocomplete="username"]').first();
    const pass = page.locator('#login-pass, input[type="password"]').first();
    const submit = page.locator('[data-testid="login-submit"], button[type="submit"]').first();
    if (await user.count()) await user.fill('not-' + USER);
    await pass.fill('wrong-' + Math.random().toString(36).slice(2));
    await submit.click();
    await page.waitForTimeout(1300);
    await shot('login-failed');
    if (await user.count()) await user.fill(USER);
    await pass.fill(PASS);
    await submit.click();
    await page.waitForSelector('input[type="password"]', { state: 'detached', timeout: 15000 });
    await settle(1000);
    await shot('after-login');
  },
  async projects() {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(1300);
    await shot('projects');
    const projects = (await getJson('/api/app-projects')).data || [];
    // 窄屏（1100px 以下）：项目列表是抽屉
    if (MID && (await visible('[data-testid="projects-list-toggle"]'))) {
      await clickTestId('projects-list-toggle'); await settle(500); await shot('projects-list');
      await page.mouse.click(WIDTH - 8, Math.round(HEIGHT / 2)).catch(() => {}); await settle(300);
    }
    // 进入一个项目（有的话）
    const item = page.locator('[data-testid="side-project"]').first();
    if (projects.length && await item.count()) {
      // 收在屏幕外的元素 Playwright 也算"可见"，所以按宽度判断是否需要先打开抽屉
      if (MID) { await clickTestId('projects-list-toggle'); await settle(450); }
      await item.click({ timeout: 4000 }).catch(() => {});
      await settle(700);
      await shot('projects-project');
      if (await clickText('.tabs .tab', '关联对话')) { await settle(900); await shot('projects-project-conversations'); }
    }
    // 展开应用的更多操作菜单
    const menu = page.locator('[data-testid^="page-menu-"]').first();
    if (await menu.count()) {
      await menu.click({ timeout: 4000 }).catch(() => {});
      await settle(400);
      await shot('projects-menu');
      await page.keyboard.press('Escape');
      await page.mouse.click(6, HEIGHT - 6).catch(() => {});
    }
    // 收起导航（窄屏的导航是抽屉，没有这个按钮）
    const collapse = page.locator('nav button[title*="收起"], nav button[title*="折叠"]').first();
    if (await collapse.count() && await collapse.isVisible().catch(() => false)) { await collapse.click({ timeout: 4000 }).catch(() => {}); await settle(500); await shot('projects-nav-collapsed'); }
    if (await collapse.count() && await collapse.isVisible().catch(() => false)) { await collapse.click({ timeout: 4000 }).catch(() => {}); await settle(300); }   // 恢复展开，后面的页面用默认状态
  },
  async chat() {
    await page.goto(BASE + '/chat', { waitUntil: 'domcontentloaded' }); await settle(1800);
    await shot('chat');
    // 打开一个有内容的对话（列表里最长的那个不一定是第一个，这里点第二行）。窄屏：对话列表是抽屉
    const row = page.locator('[data-testid="conv-title"]').nth(1);
    // 对话列表的开关：桌面端是"收起会话列表"，手机上是"会话列表"（打开抽屉）
    const listToggle = page.locator(NARROW ? 'button[title="会话列表"]' : '[data-testid="toggle-list"]').first();
    if (await row.count()) {
      if (NARROW) { await listToggle.click({ timeout: 4000 }).catch(() => {}); await settle(600); await shot('chat-list'); }
      await row.click({ timeout: 4000 }).catch(() => {}); await settle(1600); await shot('chat-other');
    }
    const model = page.locator('[data-testid="model-chip"]').first();
    if (await model.count()) { await model.click({ timeout: 4000 }).catch(() => {}); await settle(400); await shot('chat-model-menu'); await dismissMenus(); }
    const more = page.locator('[data-testid="chat-more"]').first();
    if (await more.count()) { await more.click({ timeout: 4000 }).catch(() => {}); await settle(400); await shot('chat-more-menu'); await dismissMenus(); }
    const ctxToggle = page.locator('[data-testid="toggle-context"]').first();
    if (await ctxToggle.count() && await ctxToggle.isVisible()) { await ctxToggle.click({ timeout: 4000 }).catch(() => {}); await settle(500); await shot('chat-context-closed'); }
    // 对话列表：桌面端可以整个收起来；手机上是抽屉（点遮罩关闭）
    if (await listToggle.count() && await listToggle.isVisible().catch(() => false)) {
      await listToggle.click({ timeout: 4000 }).catch(() => {}); await settle(500); await shot('chat-list-collapsed');
      if (NARROW) { await page.mouse.click(WIDTH - 8, Math.round(HEIGHT / 2)).catch(() => {}); await settle(300); }
    }
    // 输入区的引用候选
    const input = page.locator('textarea.composer-input').first();
    if (await input.count()) {
      await input.click().catch(() => {});
      await input.pressSequentially('@', { delay: 40 }).catch(() => {});
      await settle(500);
      await shot('chat-mention');
    }
  },
  async tasks() {
    await page.goto(BASE + '/tasks', { waitUntil: 'domcontentloaded' }); await settle(1300);
    await shot('tasks');
    if (await clickText('.tabs button', '全部')) { await settle(1100); await shot('tasks-all'); }
  },
  async settings() {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(900);
    await openSettings();
    await shot('settings');
    if (NARROW) {
      // 窄屏：设置是手风琴，展开两个分区看看
      if (await clickText('[data-testid="settings-modal"] button', '模型配置')) { await settle(900); await shot('settings-模型配置'); }
      if (await clickText('[data-testid="settings-modal"] button', 'UI 风格')) { await settle(700); await shot('settings-UI 风格'); }
    } else {
      for (const label of SETTINGS_SECTIONS) {
        if (await clickText('[data-testid="settings-modal"] nav button', label)) { await settle(900); await shot('settings-' + label); }
      }
      // 新增配置表单
      if (await clickText('[data-testid="settings-modal"] button', '新增配置')) { await settle(500); await shot('settings-profile-form'); }
    }
    await page.keyboard.press('Escape');
    const close = page.locator('[data-testid="settings-close"]').first();
    if (await close.count()) await close.click({ timeout: 3000 }).catch(() => {});
  },
  async preview() {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(1200);
    const row = page.locator('[data-testid="project-app"], [data-testid="page-card"]').first();
    if (await row.count()) {
      await row.locator('button').first().click({ timeout: 4000 }).catch(() => {});
      await settle(2500);
      await shot('projects-preview');
    }
  },
  async drawer() {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(1000);
    if (!(await openDrawer())) { notes.push('这个宽度下左侧导航固定显示，没有抽屉（DEV / PROD 在顶栏）'); return; }
    await shot('drawer-open');
    // 窄屏：顶栏没有 DEV / PROD，入口在抽屉里
    if (await clickTestId('drawer-dev')) { await settle(500); await shot('drawer-dev'); }
    if (await clickTestId('drawer-prod')) { await settle(500); await shot('drawer-prod'); }
    await page.mouse.click(WIDTH - 8, Math.round(HEIGHT / 2)).catch(() => {}); await settle(300);
  },
  async files() {
    await page.goto(BASE + '/files', { waitUntil: 'domcontentloaded' }); await settle(1500);
    await shot('files');
    for (const name of ['app', 'frontend', 'src']) {
      const node = page.locator('.tree-node', { hasText: new RegExp('^\\s*' + name + '\\s*$') }).last();
      if (!(await node.count())) break;
      const caret = node.locator('i.ph-caret-right').first();
      if (await caret.count()) { await node.click({ timeout: 3000 }).catch(() => {}); await settle(900); }
    }
    const fileNode = page.locator('.tree-node', { hasText: /main\.js$/ }).last();
    if (await fileNode.count()) { await fileNode.click({ timeout: 4000 }).catch(() => {}); await settle(1500); await shot('files-edit'); }
    // 窄屏：目录树和编辑器各占满整个区域，按钮切换
    if (NARROW && (await visible('[data-testid="file-tree-toggle"]'))) { await clickTestId('file-tree-toggle'); await settle(500); await shot('files-tree'); }
  },
  async terminal() {
    await page.goto(BASE + '/terminal', { waitUntil: 'domcontentloaded' }); await settle(1600);
    await shot('terminal');
    if (await clickText('.log-seg', '终端')) { await settle(2200); await shot('terminal-shell'); }
  },
  async release() {
    await page.goto(BASE + '/release', { waitUntil: 'domcontentloaded' }); await settle(1800);
    await shot('release');
    await page.screenshot({ path: `${OUT}/${PREFIX}release-full.png`, fullPage: true }).catch(() => {});
    results.push(`${PREFIX}release-full.png`);
  },
  async visual() {
    const pages = (await getJson('/api/pages')).data || [];
    const target = pages.find((p) => p.status === 'active') || pages[0];
    if (!target) { notes.push('没有应用，跳过可视化编辑'); return; }
    await page.goto(BASE + '/visual-edit?pageId=' + encodeURIComponent(target.id), { waitUntil: 'domcontentloaded' });
    await settle(3500);
    await shot('visual-edit');
  },
  // 流式输出时的滚动跟随（F7）。要用模拟的实时连接才会持续有输出（--fixtures）：接口和连接是替身，渲染和滚动是真实浏览器里的
  async scroll() {
    if (!FIXTURES) { notes.push('“scroll”这一步需要模拟的实时连接（--fixtures），未执行'); return; }
    // 模拟的实时输出是推给对话 c1 的：先把当前对话定在 c1 再重新加载（前面的步骤可能停在别的对话上）；
    // 重新加载会新建一条实时连接，输出从头开始推送
    await page.goto(BASE + '/chat', { waitUntil: 'domcontentloaded' }); await settle(1200);
    await page.evaluate(() => localStorage.setItem('activeConvId', 'c1'));
    await page.reload({ waitUntil: 'domcontentloaded' }); await settle(1500);
    const thread = page.locator('[data-testid="chat-thread"]');
    const body = page.locator('.msg-ai .streaming-body').first();
    const len = () => body.innerText().then((t) => t.length).catch(() => 0);
    const dist = () => thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight).catch(() => -1);
    const gap = () => thread.evaluate((el) => el.scrollHeight - el.clientHeight).catch(() => 0);
    const ready = await until(async () => (await gap()) > 150 && (await len()) > 500, 30000, 200);
    if (!ready) { notes.push('滚动跟随：等了 30 秒内容也没有多到可以滚动，未执行'); return; }
    await page.waitForTimeout(1300);                       // 再来两片输出
    const follow1 = await dist();
    await thread.evaluate((el) => { el.scrollTop = 0; });   // 用户往上翻看
    const top = await dist();
    const len0 = await len();
    await until(async () => (await len()) > len0 + 100, 12000, 150);
    const kept = await dist();
    await shot('chat-scrolled-up');
    await thread.evaluate((el) => { el.scrollTop = el.scrollHeight; });   // 用户翻回底部
    const len1 = await len();
    await until(async () => (await len()) > len1 + 100, 12000, 150);
    const follow2 = await dist();
    const inner = await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight).catch(() => -1);
    const good = follow1 < 40 && top > 100 && kept > 100 && follow2 < 40 && inner < 40;
    notes.push(`自动滚动（模拟的实时连接持续推送输出；渲染与滚动是真实浏览器里的）→ ${good ? '符合预期' : '不符合预期'}：停在底部时新输出到达后距底部 ${Math.round(follow1)}px（跟随=${follow1 < 40}）；翻到顶部后又有 100 多字输出仍停在距底部 ${Math.round(kept)}px（没有被拽回底部=${kept > 100}）；翻回底部后距底部 ${Math.round(follow2)}px（继续跟随=${follow2 < 40}）；输出块内部距底部 ${Math.round(inner)}px（块内也跟随=${inner < 40}）`);
  },
  // 真实浏览器里的长对话耗时（F7）：打开一个 200 条消息的对话用时多久；流式输出时每来一片，主线程要忙多久。
  // 要用模拟数据（--fixtures），数据固定，改造前后的两份构建才能在同一个浏览器里对比：
  //   不带 --dist     测的是服务器上正在运行的前端
  //   带 --dist       测的是指定目录里的构建产物（接口和登录仍然连真实控制台，但数据来自模拟接口）
  // 这一步只在桌面宽度下有意义（窄屏的会话列表是收起的）
  async perf() {
    if (!FIXTURES) { notes.push('“perf”这一步需要模拟数据（--fixtures），未执行'); return; }
    const CONV = 'c1', OTHER = 'c2', PAIRS = 100, CHUNKS = 20;
    const DOC = ['## 改动说明', '', '这是用于性能测试的正文，包含 **粗体**、*斜体* 和 `行内代码`。这一段会重复出现，用来模拟真实对话里较长的回复。', '',
      '- 第一个要点', '- 第二个要点', '- 第三个要点', '', '| 文件 | 改动 |', '| --- | --- |', '| index.vue | 新增按钮 |', '| api.js | 新增接口 |', '',
      '```js', 'export function add(a, b) {', '  return a + b', '}', '```', ''].join('\n').repeat(2);
    const RAW = Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: 'system', subtype: 'status', message: '思考中', seq: i })).join('\n') + '\n'
      + JSON.stringify({ type: 'assistant', message: { id: 'msg_x', content: [{ type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/app/frontend/src/views/x/index.vue' } }] } }) + '\n'
      + JSON.stringify({ type: 'result', subtype: 'success' });
    const history = [];
    for (let i = 0; i < PAIRS; i++) {
      const at = new Date(Date.now() - (PAIRS - i) * 60000).toISOString();
      history.push({ id: 'pu' + i, conversation_id: CONV, role: 'user', content: '请输出第 ' + i + ' 段示例', created_at: at, attachments: null });
      history.push({ id: 'pa' + i, conversation_id: CONV, role: 'assistant', content: DOC, raw_output: RAW, created_at: at, attachments: null });
    }
    // 只在浏览器里把这一个接口的应答换成 200 条消息（请求不会到达服务器）
    await page.route((url) => url.href.startsWith(BASE) && url.pathname === '/api/conversations/' + CONV + '/messages', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ success: true, data: history }) }));
    await page.goto(BASE + '/chat', { waitUntil: 'domcontentloaded' }); await settle(1200);
    await page.evaluate((id) => localStorage.setItem('activeConvId', id), OTHER);
    await page.reload({ waitUntil: 'domcontentloaded' }); await settle(2500);      // 停在另一条对话上，模拟的实时输出从这次加载起持续推送
    // 主线程耗时取自浏览器的性能计数（单位是秒）；长任务（50 毫秒以上）由页面里的观察器记录
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    await page.evaluate(() => {
      window.__lt = [];
      try { new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask' }); } catch { /* 不支持时忽略 */ }
    });
    const longTasks = () => page.evaluate(() => { const a = window.__lt.slice(); window.__lt.length = 0; return a; });
    const ltText = (a) => (a.length ? `${a.length} 个（最长 ${Math.max(...a)} 毫秒）` : '没有');
    await longTasks();
    const o0 = await metrics();
    await page.evaluate(() => { window.__t0 = performance.now(); });
    // 定位不依赖各个版本的样式类名：按列表里显示的标题点，按正文里的小标题数消息
    await page.getByText('给点歌页加一个按歌名搜索的输入框').first().click();
    const opened = await until(() => page.evaluate(() => [...document.querySelectorAll('h2')].filter((h) => h.textContent.trim() === '改动说明').length >= 100), 30000, 10);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const openMs = await page.evaluate(() => Math.round(performance.now() - window.__t0));
    const o1 = await metrics();
    const openLt = await longTasks();
    if (!opened) { notes.push(`长对话耗时：30 秒内没有渲染出 ${PAIRS * 2} 条消息，未完成`); return; }
    const busy = (a, b, k) => Math.round((b[k] - a[k]) * 1000);
    // 流式输出：页面里的观察器记下每一片输出到达的时刻——页面里新出现的内容带有模拟输出的文字（“正在修改”）才算一片。
    // 不去读页面的文字来轮询：读取会强制排版，影响计时
    await page.waitForTimeout(1500);
    await page.evaluate((mark) => {
      window.__chunks = 0;
      const has = (n) => n.nodeType === 3 ? (n.textContent || '').includes(mark) : !!(n.textContent || '').includes(mark);
      new MutationObserver((list) => {
        for (const m of list) {
          const hit = m.type === 'characterData' ? has(m.target) : [...m.addedNodes].some(has);
          if (hit) { window.__chunks++; break; }
        }
      }).observe(document.body, { childList: true, characterData: true, subtree: true });
    }, '正在修改');
    const s0 = await metrics();
    await longTasks();
    const started = Date.now();
    await until(() => page.evaluate((n) => window.__chunks >= n, CHUNKS), 45000, 150);
    const s1 = await metrics();
    const streamLt = await longTasks();
    const arrived = await page.evaluate(() => window.__chunks);
    const seconds = (Date.now() - started) / 1000;
    // 输出结束后的空载数据：同样的时间里主线程本来就有的开销（定时刷新等），从每片的耗时里扣掉
    await page.waitForTimeout(22000);                    // 模拟的输出一共 60 片、每 600 毫秒一片，从加载算起 36 秒后结束
    const i0 = await metrics();
    await page.waitForTimeout(6000);
    const i1 = await metrics();
    const idlePerSec = (i1.TaskDuration - i0.TaskDuration) / 6;
    const perChunk = arrived ? Math.max(0, ((s1.TaskDuration - s0.TaskDuration) - idlePerSec * seconds) / arrived * 1000) : 0;
    const build = DIST ? '本地构建产物（--dist 指定的目录）' : '服务器上正在运行的前端';
    notes.push(`真实浏览器（Chromium，不对 CPU 限速）里的长对话耗时 → ${build}，数据是模拟的：打开一个 ${PAIRS * 2} 条消息的对话，从点一下到全部显示出来 ${openMs} 毫秒，其间主线程忙 ${busy(o0, o1, 'TaskDuration')} 毫秒（脚本 ${busy(o0, o1, 'ScriptDuration')}、排版 ${busy(o0, o1, 'LayoutDuration')}、样式计算 ${busy(o0, o1, 'RecalcStyleDuration')}），50 毫秒以上的长任务 ${ltText(openLt)}；流式输出每来一片，主线程忙约 ${perChunk.toFixed(1)} 毫秒（${arrived} 片，${seconds.toFixed(1)} 秒；已扣除空转时每秒 ${Math.round(idlePerSec * 1000)} 毫秒的固有开销；其间脚本 ${busy(s0, s1, 'ScriptDuration')} 毫秒、排版 ${busy(s0, s1, 'LayoutDuration')} 毫秒、样式计算 ${busy(s0, s1, 'RecalcStyleDuration')} 毫秒，长任务 ${ltText(streamLt)}）`);
  },
  async cocreate() { await page.goto(BASE + '/cocreate', { waitUntil: 'domcontentloaded' }); await settle(1500); await shot('cocreate'); },
  async canvas() { await page.goto(BASE + '/canvas', { waitUntil: 'domcontentloaded' }); await settle(1500); await shot('canvas'); },
};

for (const name of PAGES) {
  if (!steps[name]) { notes.push(`未知的页面：${name}`); continue; }
  stepNow = name;
  try {
    if (name !== 'login' && !(await loginState())) { stepNow = 'login'; await steps.login(); stepNow = name; }
    await steps[name]();
  } catch (e) {
    notes.push(`${name} 没有完成：${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 200)}`);
    await shot(name + '-error').catch(() => {});
  }
}

if (iconAuditSkipped) notes.push(`有 ${iconAuditSkipped} 次截图时图标字体还没有加载成功（图标从 unpkg 加载），这些时候没有检查“图标名是否存在、只有图标的按钮是否画出了图标”`);
writeFileSync(`${OUT}/${PREFIX}report.json`, JSON.stringify({
  base: BASE, dist: DIST || '(服务器上的前端)', viewport: `${WIDTH}x${HEIGHT}@${DSF}`, pages: PAGES, screenshots: results, notes,
  // 登录页那一步故意输错密码，接口返回 401 是预期的，单独列出
  problems: [...new Set(problems)].filter((p) => !isExpected(p)).slice(0, 40),
  expected: [...new Set(problems)].filter((p) => isExpected(p)),
  api: [...new Set(api)].slice(0, 160),
}, null, 2));
log(JSON.stringify({ viewport: `${WIDTH}x${HEIGHT}`, shots: results.filter((r) => r.endsWith('.png')).length, notes, problems: [...new Set(problems)].filter((p) => !isExpected(p)).slice(0, 8) }));
await browser.close();
