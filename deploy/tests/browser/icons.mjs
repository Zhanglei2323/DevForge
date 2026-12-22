// 把品牌 SVG 渲染成 PNG（favicon、apple-touch-icon、PWA 图标）。
// 在 Playwright 镜像里运行：deploy/.run/pw/icons.sh
const { chromium } = await import(process.env.PW_ENTRY || 'playwright-core');     // 见 shot.mjs 开头的说明
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const REPO = '/repo', OUT = '/out';
mkdirSync(OUT + '/control', { recursive: true });
mkdirSync(OUT + '/app', { recursive: true });
const read = (p) => readFileSync(`${REPO}/${p}`, 'utf8');
const control = {
  'favicon.svg': read('control/frontend/public/favicon.svg'),
  'icon-maskable.svg': read('control/frontend/public/icon-maskable.svg'),
};
const app = {
  'favicon.svg': read('app/frontend/public/favicon.svg'),
  'favicon-dev.svg': read('app/frontend/public/favicon-dev.svg'),
  'favicon-prod.svg': read('app/frontend/public/favicon-prod.svg'),
};

const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const page = await browser.newPage({ deviceScaleFactor: 1 });
const jobs = [
  // [输出目录, 输出文件, SVG 文本, 边长, 是否保留圆角（透明角）]
  ['control', 'favicon-32x32.png', control['favicon.svg'], 32, true],
  ['control', 'apple-touch-icon.png', control['icon-maskable.svg'], 180, false],
  ['control', 'pwa-192x192.png', control['favicon.svg'], 192, true],
  ['control', 'pwa-512x512.png', control['favicon.svg'], 512, true],
  ['control', 'pwa-maskable-512x512.png', control['icon-maskable.svg'], 512, false],
  ['app', 'pwa-192x192.png', app['favicon.svg'], 192, true],
  ['app', 'pwa-512x512.png', app['favicon.svg'], 512, true],
  ['app', 'apple-touch-icon.png', app['favicon.svg'], 180, false],
];
for (const [dir, name, svg, size, transparent] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;padding:0;background:${transparent ? 'transparent' : '#181A1E'};}svg{display:block;width:${size}px;height:${size}px;}</style>${svg}`,
    { waitUntil: 'load' });
  await page.screenshot({ path: `${OUT}/${dir}/${name}`, omitBackground: transparent, animations: 'disabled' });
}

// 预览图：各种尺寸放在深色与浅色底上，供人工核对
const sheet = `
<style>
  body { margin: 0; width: 860px; font: 13px/1.4 'Inter', 'WenQuanYi Zen Hei', sans-serif; color: #E9EBEC; }
  .row { display: flex; align-items: center; gap: 28px; padding: 16px 20px; }
  .dark { background: #101213; } .light { background: #f2f3f5; color: #1c1917; }
  .item { display: flex; flex-direction: column; align-items: center; gap: 6px; }
  svg { display: block; }
  .tab { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 6px 6px 0 0; background: #2b2f36; color: #ddd; font-size: 12px; }
  .tab.light { background: #dedfe2; color: #333; }
</style>
<div class="row dark">
  <div class="item" data-svg="app:favicon.svg" data-size="128"></div>
  <div class="item" data-svg="control:favicon.svg" data-size="128"></div>
  <div class="item" data-svg="app:favicon-dev.svg" data-size="128"></div>
  <div class="item" data-svg="app:favicon-prod.svg" data-size="128"></div>
  <div class="item" data-svg="control:brand/logo.svg" data-size="128"></div>
</div>
<div class="row light">
  <div class="item" data-svg="control:favicon.svg" data-size="64"></div>
  <div class="item" data-svg="app:favicon-dev.svg" data-size="64"></div>
  <div class="item" data-svg="app:favicon-prod.svg" data-size="64"></div>
  <div class="tab"><span data-svg="control:favicon.svg" data-size="16"></span>DevForge</div>
  <div class="tab light"><span data-svg="control:favicon.svg" data-size="16"></span>DevForge</div>
  <div class="tab"><span data-svg="app:favicon-dev.svg" data-size="16"></span>待办清单 · DEV</div>
  <div class="tab"><span data-svg="app:favicon-prod.svg" data-size="16"></span>待办清单 · PROD</div>
</div>
<div class="row dark">
  <div class="item" data-svg="control:icon-maskable.svg" data-size="96"></div>
  <div class="item" data-svg="control:icon-maskable.svg" data-size="96" data-mask="circle"></div>
  <div class="item" data-svg="control:favicon.svg" data-size="32"></div>
  <div class="item" data-svg="control:favicon.svg" data-size="32" data-mask="circle"></div>
</div>
`;
const svgs = { control: { ...control, 'brand/logo.svg': read('control/frontend/public/brand/logo.svg') }, app };
await page.setViewportSize({ width: 860, height: 620 });
await page.setContent(sheet, { waitUntil: 'load' });
await page.evaluate((svgs) => {
  for (const el of document.querySelectorAll('[data-svg]')) {
    const [group, name] = el.dataset.svg.split(':');
    const size = Number(el.dataset.size);
    const span = document.createElement('span');
    span.innerHTML = svgs[group][name];
    const s = span.querySelector('svg');
    s.setAttribute('width', size); s.setAttribute('height', size);
    if (el.dataset.mask) s.style.clipPath = el.dataset.mask === 'circle' ? 'circle(50%)' : 'inset(0 round 22%)';
    el.prepend(s);
    const cap = document.createElement('span'); cap.textContent = size; cap.style.opacity = '.6'; cap.style.fontSize = '11px';
    el.appendChild(cap);
  }
}, svgs);
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/preview.png`, fullPage: true });
writeFileSync(`${OUT}/done.txt`, jobs.map((j) => `${j[0]}/${j[1]} ${j[3]}px`).join('\n') + '\n');
await browser.close();
console.log('rendered', jobs.length);
