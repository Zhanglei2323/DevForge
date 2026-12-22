// DevForge 品牌检查（TASK-06）：在真实浏览器里核对控制台与应用（DEV / PROD）的默认标题和图标，
// 并把每个 PNG 图标与“同一条 Logo 路径”的 SVG 渲染结果逐像素比较。
//
// 运行在一次性容器里（网络、挂载方式与 shot.mjs 相同）。只读取页面与静态文件，不修改任何数据；
// 唯一的例外是“应用自己设置了图标”这一项：真实数据里没有这样的应用时，只在浏览器里把清单接口的应答换成一份
// 带自定义图标的清单（请求不会到达服务器），用来确认界面逻辑——这一项会在报告里标明是模拟数据。
//
// 用法：node brand-check.mjs --base http://127.0.0.1:42617 --out /out
//        --app-dev http://127.0.0.1:53781 --app-prod http://127.0.0.1:53780
//        --dist /dist            用这个目录里的构建产物代替服务器上的控制台前端
//        --app-dist /app-dist    用这个目录里的构建产物代替服务器上的应用前端（两个环境都用它）
const { chromium } = await import(process.env.PW_ENTRY || 'playwright-core');     // 见 shot.mjs 开头的说明
import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, dflt = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : dflt;
};
const BASE = opt('base', 'http://127.0.0.1:42617').replace(/\/$/, '');
const OUT = opt('out', '/out');
const DIST = opt('dist', '');
const APP_DIST = opt('app-dist', '');
const APP_DEV = opt('app-dev', '').replace(/\/$/, '');
const APP_PROD = opt('app-prod', '').replace(/\/$/, '');
mkdirSync(OUT, { recursive: true });

const USER = process.env.SHOT_USER || '', PASS = process.env.SHOT_PASS || '';
const checks = [];
const notes = [];
const pixelDetails = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + '　' + detail); };
const note = (text) => { notes.push(text); console.log('NOTE  ' + text); };

// 用本地构建产物代替服务器上的前端时，浏览器会拦下页面发往回环地址的请求，这里关掉这项检查（只影响这个一次性容器）
const LNA = DIST || APP_DIST ? ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks,LocalNetworkAccessRespectPreflightResults'] : [];
// 这台机器访问不到 Google Fonts 的字体文件，让它直接失败（与 shot.mjs 相同的原因）
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', ...LNA] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', colorScheme: 'dark' });
await context.route(/^https:\/\/fonts\.gstatic\.com\//, (route) => route.abort());

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.map': 'application/json' };
// 把某个来源的静态文件（接口以外的 GET 请求）换成 dir 里的构建产物；单页应用：找不到的路径回 index.html
async function serveBuild(origin, dir) {
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET' || !url.href.startsWith(origin) || url.pathname.startsWith('/api') || url.pathname === '/ws') return route.continue();
    let rel = decodeURIComponent(url.pathname);
    let file = normalize(join(dir, rel));
    if (!file.startsWith(dir)) file = join(dir, 'index.html');
    if (!existsSync(file) || !statSync(file).isFile()) {
      if (extname(rel)) { route.fulfill({ status: 404, body: '' }); return; }
      file = join(dir, 'index.html'); rel = '/index.html';
    }
    try {
      route.fulfill({ status: 200, headers: { 'content-type': TYPES[extname(rel)] || 'application/octet-stream', 'cache-control': 'no-store' }, body: readFileSync(file) });
    } catch (e) { route.fulfill({ status: 500, body: String(e && e.message) }); }
  });
}
if (DIST) await serveBuild(BASE, DIST);

// ---- 工具：取文件、比较像素 ----
// 用本地构建产物代替服务器上的前端时（控制台 --dist、应用 --app-dist），脚本自己读静态文件也要读那个目录，
// 和浏览器拿到的一致；接口仍然连真实服务
const servedDirs = [];
if (DIST) servedDirs.push([BASE, DIST]);
if (APP_DIST) { if (APP_DEV) servedDirs.push([APP_DEV, APP_DIST]); if (APP_PROD) servedDirs.push([APP_PROD, APP_DIST]); }
const localFile = (url) => {
  for (const [origin, dir] of servedDirs) {
    const u = new URL(url);
    if (!u.href.startsWith(origin) || u.pathname.startsWith('/api')) continue;
    const file = normalize(join(dir, decodeURIComponent(u.pathname)));
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
};
async function getText(url) { const f = localFile(url); if (f) return readFileSync(f, 'utf8'); const r = await fetch(url); return r.ok ? await r.text() : ''; }
async function getBin(url) { const f = localFile(url); if (f) return { status: 200, bytes: readFileSync(f) }; const r = await fetch(url); return { status: r.status, bytes: r.ok ? Buffer.from(await r.arrayBuffer()) : null }; }
const pathOf = (svg) => (/<path[^>]*\sd="([^"]+)"/.exec(svg) || [])[1] || '';
const pngSize = (b) => (b && b.length > 24 && b.readUInt32BE(12) === 0x49484452 ? b.readUInt32BE(16) + 'x' + b.readUInt32BE(20) : '不是 PNG');

// 在页面里把 PNG 与 SVG 各自画到同样大小的画布上，逐像素比较（比较预乘了透明度的颜色：位置、大小、颜色、透明度只要有偏差都会体现出来）。
// 抗锯齿的边缘像素由两套光栅化各自生成，允许少量不同；图形的位置另用“不透明像素的重心”和“不透明面积”核对。
async function comparePixels(page, label, pngBytes, svgText, expect) {
  const size = pngSize(pngBytes);
  if (!/^\d+x\d+$/.test(size)) return { label, ok: false, detail: `${label}：${size}` };
  const r = await page.evaluate(async ({ pngUrl, svgUrl }) => {
    const load = (src) => new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error('图片加载失败')); img.src = src; });
    const [a, b] = await Promise.all([load(pngUrl), load(svgUrl)]);
    const w = a.naturalWidth, h = a.naturalHeight;
    const draw = (img) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const pa = draw(a), pb = draw(b);
    let bad = 0, sum = 0, wa = 0, wb = 0, cxa = 0, cya = 0, cxb = 0, cyb = 0;
    for (let i = 0, p = 0; i < pa.length; i += 4, p++) {
      const x = p % w, y = (p / w) | 0;
      const aa = pa[i + 3] / 255, ab = pb[i + 3] / 255;
      let d = Math.abs(pa[i + 3] - pb[i + 3]);
      d = Math.max(d, Math.abs(pa[i] * aa - pb[i] * ab), Math.abs(pa[i + 1] * aa - pb[i + 1] * ab), Math.abs(pa[i + 2] * aa - pb[i + 2] * ab));
      if (d > 48) bad++;
      sum += d; wa += aa; wb += ab; cxa += x * aa; cya += y * aa; cxb += x * ab; cyb += y * ab;
    }
    const total = w * h;
    return { w, h, badRatio: bad / total, meanDiff: sum / total,
      centroid: Math.hypot(cxa / wa - cxb / wb, cya / wa - cyb / wb) / w, coverage: Math.abs(wa - wb) / total };
  }, { pngUrl: 'data:image/png;base64,' + Buffer.from(pngBytes).toString('base64'), svgUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText) });
  const ok = `${r.w}x${r.h}` === expect && r.badRatio <= 0.03 && r.centroid <= 0.01 && r.coverage <= 0.03;
  return { label, ok, detail: `${label}：${r.w}x${r.h}（应为 ${expect}）；明显不同的像素 ${(r.badRatio * 100).toFixed(2)}%；图形重心偏差 ${(r.centroid * 100).toFixed(2)}%；不透明面积偏差 ${(r.coverage * 100).toFixed(2)}%` };
}

// 一组图标：svgs = { 文件名: 内容 }（从各自来源读取）；pairs = [PNG, 参考 SVG, 应有尺寸]。
// 所有 SVG 里的路径都要等于 logoPath；每个 PNG 与参考 SVG 的渲染结果逐像素比较
async function checkIcons(page, title, svgs, pairs, logoPath) {
  const differs = Object.entries(svgs).filter(([, svg]) => pathOf(svg) !== logoPath).map(([f]) => f);
  check(`${title}/图标 SVG 用的是同一条 Logo 路径`, differs.length === 0,
    `${Object.keys(svgs).length} 个 SVG（${Object.keys(svgs).join('、')}）；路径与 logo.js 不一致的：${differs.join('、') || '无'}`);
  const results = [];
  for (const [png, svg, expect] of pairs) {
    const bin = await getBin(png);
    if (!bin.bytes) { results.push({ label: png, ok: false, detail: `${png}：读取失败（HTTP ${bin.status}）` }); continue; }
    results.push(await comparePixels(page, png.replace(/^(https?:\/\/[^/]+)?\//, ''), bin.bytes, svgs[svg], expect));
  }
  const bad = results.filter((x) => !x.ok);
  check(`${title}/PNG 图标与 Logo 路径的渲染结果一致`, bad.length === 0,
    bad.length ? bad.map((x) => x.detail).join('；') : `${results.map((x) => x.label).join('、')} 共 ${results.length} 个（尺寸、像素、重心、面积都在容差内）`);
  pixelDetails.push(...results.map((x) => x.detail));
}

const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e).slice(0, 200)));

// ============================================================== 控制台
const CONSOLE_SVGS = ['favicon.svg', 'icon.svg', 'icon-maskable.svg', 'brand/logo.svg'];
const consoleSvgs = {};
for (const f of CONSOLE_SVGS) consoleSvgs[f] = await getText(BASE + '/' + f);
const logoPath = pathOf(consoleSvgs['brand/logo.svg']);
// iOS 主屏幕图标（apple-touch-icon）是满底的方形：圆角由系统自己裁，四角不能透明。
// 控制台的这一张按“可裁切”版式生成（图标缩小、四周留出安全区，与 maskable 相同），所以对照的是 icon-maskable.svg
const SQUARE_REF = 'favicon.svg（方形底）';     // 应用的 apple-touch-icon 用的参考（见下）
await checkIcons(page, '控制台', consoleSvgs, [
  [BASE + '/favicon-32x32.png', 'favicon.svg', '32x32'], [BASE + '/apple-touch-icon.png', 'icon-maskable.svg', '180x180'], [BASE + '/pwa-192x192.png', 'icon.svg', '192x192'],
  [BASE + '/pwa-512x512.png', 'icon.svg', '512x512'], [BASE + '/pwa-maskable-512x512.png', 'icon-maskable.svg', '512x512']
], logoPath);

await context.request.post(BASE + '/api/auth/login', { data: { username: USER, password: PASS } }).catch(() => {});
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
const consolePage = await page.evaluate(() => ({
  title: document.title,
  icons: [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.getAttribute('href')),
  apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') || '',
  manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') || '',
  theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') || '',
  name: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content') || '',
}));
const manifest = await getText(BASE + '/manifest.json').then((t) => JSON.parse(t)).catch(() => ({}));
const manifestIconsOk = Array.isArray(manifest.icons) && manifest.icons.length >= 3
  && (await Promise.all(manifest.icons.map(async (i) => (await getBin(BASE + '/' + i.src.replace(/^\//, ''))).status === 200))).every(Boolean);
check('控制台/标题与声明的图标', consolePage.title === 'DevForge' && consolePage.icons.includes('/favicon.svg') && consolePage.icons.includes('/favicon-32x32.png')
    && consolePage.apple === '/apple-touch-icon.png' && consolePage.manifest === '/manifest.json' && consolePage.theme === '#101213' && consolePage.name === 'DevForge',
  `标题=${JSON.stringify(consolePage.title)}；favicon=${consolePage.icons.join('、')}；apple-touch-icon=${consolePage.apple}；清单=${consolePage.manifest}；主题色=${consolePage.theme}；主屏幕名称=${consolePage.name}`);
check('控制台/PWA 清单', manifest.name === 'DevForge' && manifest.short_name === 'DevForge' && manifest.theme_color === '#101213' && manifest.background_color === '#101213' && manifestIconsOk,
  `名称=${manifest.name}/${manifest.short_name}；主题色=${manifest.theme_color}；背景色=${manifest.background_color}；图标=${(manifest.icons || []).map((i) => i.src).join('、')}（都能读取=${manifestIconsOk}）`);

// ============================================================== 应用（DEV / PROD）
// 真实数据里设置了自定义图标的应用（只读取）
const pagesReq = await context.request.get(BASE + '/api/pages').catch(() => null);
const pages = pagesReq ? ((await pagesReq.json().catch(() => ({}))).data || []) : [];
const ownIconPages = pages.filter((p) => p.pwa_icon);

// “应用自己设置了图标”的界面逻辑：清单接口对这个路由的应答换成一份带自定义图标、名称、主题色的清单（只在浏览器里，请求不到达服务器）
const OWN_ROUTE = '/__brand-own-icon-check';
const OWN_ICON = '/pwa-icons/brand-check-own-icon.png';
const OWN_THEME = '#1F6FEB';

for (const [env, origin, title, favicon] of [['DEV', APP_DEV, 'DevForge · DEV', '/favicon-dev.svg'], ['PROD', APP_PROD, 'DevForge · PROD', '/favicon-prod.svg']]) {
  if (!origin) { note(`没有提供 ${env} 环境的地址，${env} 这一部分未执行`); continue; }
  if (APP_DIST) await serveBuild(origin, APP_DIST);
  // 本地构建产物是生产构建：两个环境都会显示成 PROD 的标题与图标（开发环境的默认值由开发服务器在运行时给出，部署后再对真实地址核对）
  const localProd = !!APP_DIST;
  const expectTitle = localProd ? 'DevForge · PROD' : title;
  const expectFavicon = localProd ? '/favicon-prod.svg' : favicon;

  const appSvgs = {};
  for (const f of ['favicon.svg', 'favicon-dev.svg', 'favicon-prod.svg']) appSvgs[f] = await getText(origin + '/' + f);
  // 应用的 maskable 图标对应控制台那条带安全区留白的 SVG（应用目录里没有单独放一份），这里直接用控制台的那一份作参考
  appSvgs['(控制台) icon-maskable.svg'] = consoleSvgs['icon-maskable.svg'];
  appSvgs[SQUARE_REF] = appSvgs['favicon.svg'].replace('rx="7"', 'rx="0"');      // iOS 主屏幕图标对照方形底（同控制台）
  await checkIcons(page, `应用 ${env}`, appSvgs, [
    [origin + '/pwa-192x192.png', 'favicon.svg', '192x192'], [origin + '/pwa-512x512.png', 'favicon.svg', '512x512'], [origin + '/apple-touch-icon.png', SQUARE_REF, '180x180'],
    [origin + '/pwa-maskable-512x512.png', '(控制台) icon-maskable.svg', '512x512']
  ], logoPath);

  const read = () => page.evaluate(() => ({
    title: document.title,
    icons: [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.getAttribute('href')),
    apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') || '',
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') || '',
    theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') || '',
  }));

  // 应用前端启动后会按路由取一次清单，再设置图标和主题色。开发服务器是按源码逐个模块加载的，容器刚启动时第一次打开还要先预打包依赖、
  // 然后自动刷新一次页面，可能要好几秒甚至更久。所以不用固定等待，而是等到页面出现“应用已经启动”的标志（最多 60 秒）：
  //   默认外观：标题由前端脚本启动后设置，等到标题等于预期值
  //   应用自己的图标：等到主题色变成清单里的值
  // 等不到也照常读，由判定给出结果
  const until = (fn, arg, ms = 60000) => page.waitForFunction(fn, arg, { timeout: ms }).catch(() => {});
  const settleApp = (title) => until((t) => document.title === t, title);
  // 首页：没有设置图标时是 DevForge 的默认标题与图标
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await settleApp(expectTitle);
  const home = await read();
  check(`应用 ${env}/没有设置图标时用 DevForge 的默认标题与图标${localProd ? '（本地生产构建）' : ''}`,
    home.title === expectTitle && home.icons.includes(expectFavicon) && home.apple === '/apple-touch-icon.png' && home.manifest.includes('/api/pwa/manifest.json?route='),
    `标题=${JSON.stringify(home.title)}（应为 ${JSON.stringify(expectTitle)}）；favicon=${home.icons.join('、')}（应为 ${expectFavicon}）；apple-touch-icon=${home.apple}；清单=${home.manifest}`);

  // 自己设置了图标的应用：真实数据里有的话看真实的
  const real = ownIconPages[0];
  if (real) {
    await page.goto(origin + real.route_path, { waitUntil: 'domcontentloaded' });
    await until((src) => [...document.querySelectorAll('link[rel~="icon"]')].some((l) => (l.getAttribute('href') || '').includes(src)), real.pwa_icon, 30000);
    const own = await read();
    check(`应用 ${env}/自己设置了图标的应用保留自己的图标（真实数据：${real.route_path}）`, own.icons.includes(real.pwa_icon) && own.apple === real.pwa_icon,
      `应用的图标=${real.pwa_icon}；favicon=${own.icons.join('、')}；apple-touch-icon=${own.apple}`);
  }

  // 模拟的清单应答。页面刚打开时应用会先后发出两次清单请求（路由初始化前的根路径一次、这个页面一次）：
  // 这里只拦下后者、立刻应答，前者照常转给真实服务器、会晚一些才回来 —— 所以这一项同时检验了“晚到的默认清单不会把应用自己的
  // 图标和主题色覆盖掉”（TASK-06 修复过一个这样的竞态）
  let mockHits = 0;
  const manifestPattern = '**/api/pwa/manifest.json*';
  await context.route(manifestPattern, async (route) => {
    if (new URL(route.request().url()).searchParams.get('route') !== OWN_ROUTE) return route.fallback();
    mockHits++;
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ name: '品牌检查用应用', short_name: '品牌检查', start_url: OWN_ROUTE, display: 'standalone', background_color: '#101213', theme_color: OWN_THEME,
        icons: [{ src: OWN_ICON, sizes: '512x512', type: 'image/png', purpose: 'any' }] }) });
  });
  await page.goto(origin + OWN_ROUTE, { waitUntil: 'domcontentloaded' });
  await until((t) => document.querySelector('meta[name="theme-color"]')?.getAttribute('content') === t, OWN_THEME, 30000);
  const own = await read();
  await context.unroute(manifestPattern);
  check(`应用 ${env}/自己设置了图标的应用保留自己的图标与主题色（模拟的清单应答）`,
    mockHits > 0 && own.icons.includes(OWN_ICON) && !own.icons.includes(expectFavicon) && own.apple === OWN_ICON && own.theme === OWN_THEME,
    `模拟的清单被读取=${mockHits > 0}；favicon=${own.icons.join('、')}；apple-touch-icon=${own.apple}；主题色=${own.theme}（模拟值 ${OWN_THEME}）`);
  if (!real) note(`${env}：真实数据里没有设置了自定义图标的应用，“应用保留自己的图标”这一项用的是模拟的清单应答`);
}

check('品牌检查/运行期间页面没有未捕获的异常', pageErrors.length === 0, pageErrors.length ? pageErrors.slice(0, 3).join(' | ') : '没有未捕获的异常');

const failed = checks.filter((c) => !c.ok).length;
writeFileSync(`${OUT}/brand-check.json`, JSON.stringify({
  base: BASE, dist: DIST || '(服务器上的控制台前端)', appDist: APP_DIST || '(服务器上的应用前端)', appDev: APP_DEV, appProd: APP_PROD,
  logoPath, checks, notes, pixelDetails,
}, null, 2));
console.log(JSON.stringify({ pass: checks.length - failed, fail: failed, notes: notes.length }));
await browser.close();
process.exit(failed ? 1 : 0);
