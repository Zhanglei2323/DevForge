#!/usr/bin/env node
/**
 * 从控制台打开开发 / 生产环境时用的链接（TASK-11-CLOSE）
 *
 * 背景：按域名访问时控制台和应用是不同的主机名，浏览器不会把控制台的登录发给应用。开发环境整站要授权，打开时会被公网入口
 *       引导着走一遍授权；生产环境默认公开，首页直接打开，应用列表却读不到（KNOWN-ISSUES 第 62 项）。
 * 做法：两边不在同一个主机名上、并且公网入口的授权路径两边都接好了的时候，控制台里指向这两个环境的链接改走控制台的入口
 *       /__devforge/entry-<dev|prod>/<原路径>；试不通就仍然用原来的地址，自己另配反向代理的部署不受影响。
 *
 *   第一部分：control/frontend/src/utils/env-links.js 里的判断（纯 node 直接测）
 *     U1 什么情况下才需要走入口
 *     U2 控制台这边：入口路径有没有接到控制台
 *     U3 应用那边：/__devforge/auth 有没有接到控制台（探测图片）
 *   第二部分：构建出的前端在 jsdom 里实测（顶栏菜单与应用行里的链接）
 *     E1 域名访问、入口没有接好（另配了反向代理）        链接和原来一样，不去改
 *     E2 域名访问、入口两边都接好                        链接改走控制台的入口（首页和应用页面都是）
 *     E3 域名访问、只有控制台这边接了，应用那边没有       仍然用原来的地址
 *     E4 按 IP 和端口访问（同一个主机名）                不去探测，链接和原来一样
 *
 * 这不是浏览器测试：真实的跳转、Cookie 和应用首页读到列表，要在真实浏览器里经正式域名确认（reports/TASK-11-CLOSE-ACCEPTANCE.md）。
 * 用法见 markdown_xss_test.sh。退出码 = 失败数。
 */
import { pathToFileURL } from 'node:url';
import { launch, sleep, flush, record, finish } from './frontend_harness.mjs';

const section = async (name, fn) => {
  console.log('\n== ' + name);
  try { await fn(); } catch (e) { record(name + '（没有跑完）', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 300)); }
};

// ============================================================== 第一部分：判断本身
await section('判断本身（utils/env-links.js）', async () => {
  const links = await import(pathToFileURL((process.env.SS_REPO || '') + '/control/frontend/src/utils/env-links.js').href);
  const need = (base, host) => links.needsEntry(base, host);
  record('U1 控制台和应用不是同一个主机名时才需要走入口；同一个主机名的不同端口、空地址、非法地址都不需要',
    need('https://app.example.com', 'console.example.com') === true && need('https://app.example.com', 'Console.Example.com') === true && need('https://app.example.com', '') === true
      && need('http://192.168.1.10:5174', '192.168.1.10') === false && need('http://localhost:5174', 'localhost') === false
      && need('', 'console.example.com') === false && need('不是地址', 'console.example.com') === false,
    `不同主机名=${need('https://app.example.com', 'console.example.com')}；同主机名不同端口=${need('http://192.168.1.10:5174', '192.168.1.10')}；空地址=${need('', 'console.example.com')}；非法地址=${need('不是地址', 'console.example.com')}`);

  let asked = null;
  const withReply = (reply) => (url, options) => { asked = { url, options }; return typeof reply === 'function' ? reply() : Promise.resolve(reply); };
  let ok = await links.consoleHasEntry('prod', withReply({ type: 'opaqueredirect', status: 0 }));
  const request = asked ? { url: asked.url, redirect: asked.options && asked.options.redirect, cache: asked.options && asked.options.cache, credentials: asked.options && asked.options.credentials } : null;
  const no404 = await links.consoleHasEntry('prod', withReply({ type: 'basic', status: 404 }));
  const noType = await links.consoleHasEntry('prod', withReply({ ok: true, status: 200 }));
  const thrown = await links.consoleHasEntry('dev', () => Promise.reject(new TypeError('Failed to fetch')));
  const badKind = await links.consoleHasEntry('other', withReply({ type: 'opaqueredirect' }));
  const noFetch = await links.consoleHasEntry('dev', null);
  record('U2 控制台这边：入口路径回答跳转才算接到了；404、普通应答、请求失败、不是 dev / prod 都不算',
    ok === true && no404 === false && noType === false && thrown === false && badKind === false && noFetch === false
      && request && request.url === '/__devforge/entry-prod/__devforge-probe' && request.redirect === 'manual' && request.cache === 'no-store' && request.credentials === 'same-origin',
    `跳转=${ok}；404=${no404}；普通应答=${noType}；请求失败=${thrown}；探测请求=${JSON.stringify(request)}`);

  const seen = [];
  // how：load = 图片画出来了；error = 画不出来；never = 一直没有回应
  const fakeImage = (how) => class { set src(value) { seen.push(value); setTimeout(() => { if (how === 'load' && this.onload) this.onload(); if (how === 'error' && this.onerror) this.onerror(); }, 0); } };
  const loaded = await links.appHasEntry('https://app.example.com', fakeImage('load'));
  const bad = await links.appHasEntry('https://app.example.com', fakeImage('error'));
  const t0 = Date.now();
  const never = await links.appHasEntry('https://app.example.com', fakeImage('never'), 60);
  const noImage = await links.appHasEntry('https://app.example.com', null);
  record('U3 应用那边：探测图片画得出来才算接到了；画不出来、没有回应（超时）、浏览器不支持都不算',
    loaded === true && bad === false && never === false && Date.now() - t0 >= 50 && noImage === false && seen.length === 3 && seen.every((x) => x === 'https://app.example.com/__devforge/auth?devforge_ping=1'),
    `画出来=${loaded}；画不出来=${bad}；没有回应=${never}（等了 ${Date.now() - t0} 毫秒）；探测地址=${seen[0]}`);
});

// ============================================================== 第二部分：构建出的前端
const PRJ = 'a0000000-0000-4000-8000-000000000001';
const PAGE = { id: 'p0000000-0000-4000-8000-000000000001', title: '演示应用', route_path: '/demo', status: 'active', app_project_id: null, created_at: '2026-12-01T00:00:00.000Z' };
const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const world = (dev, prod) => (ctx) => {
  const p = ctx.path;
  if (p === '/api/config') return json({ appExternalUrl: dev, appProdExternalUrl: prod });
  if (p === '/api/app-projects') return json({ success: true, data: [] });
  if (p === '/api/pages') return json({ success: true, data: [PAGE] });
  if (p === '/api/app/status') return json({ success: true, frontend: { running: true } });
  if (p === '/api/app-prod/status') return json({ success: true, running: true });
  return undefined;
};
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

/** 页面里指向两个环境的链接：顶栏 DEV / PROD 菜单里的（首页在第一个），应用行上的 DEV / PROD 按钮 */
async function linksOf(pg) {
  const d = pg.w.document;
  const menu = async (kind) => { d.querySelector(`[data-testid="topbar-${kind}"]`).click(); await flush(); return [...(d.querySelector(`[data-testid="topbar-${kind}-menu"]`)?.querySelectorAll('a') || [])].map((a) => a.getAttribute('href') || ''); };
  const devMenu = await menu('dev'), prodMenu = await menu('prod');
  return {
    devHome: devMenu[0], prodHome: prodMenu[0], devPage: devMenu[1], prodPage: prodMenu[1],
    rowDev: d.querySelector('[data-testid="app-open-dev"]')?.getAttribute('href') || '', rowProd: d.querySelector('[data-testid="app-open-prod"]')?.getAttribute('href') || ''
  };
}
const probes = (pg, kind) => pg.calls.filter((c) => c.url === `/__devforge/entry-${kind}/__devforge-probe`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await section('E1 域名访问、入口没有接好', async () => {
  const pg = await launch({ authenticated: true, url: 'https://console.example.com/', reply: world('https://app-dev.example.com', 'https://app.example.com') });
  const d = pg.w.document;
  await sleep(400);
  const l = await linksOf(pg);
  const plain = { devHome: 'https://app-dev.example.com', prodHome: 'https://app.example.com', devPage: 'https://app-dev.example.com/demo', prodPage: 'https://app.example.com/demo', rowDev: 'https://app-dev.example.com/demo', rowProd: 'https://app.example.com/demo' };
  record('E1 两个环境各探测一次控制台这边；没有人接，链接和原来一样',
    same(l, plain) && probes(pg, 'dev').length >= 1 && probes(pg, 'prod').length >= 1 && probes(pg, 'dev').every((c) => c.cache === 'no-store' && c.method === 'GET')
      && d.querySelector('[data-testid="topbar-prod-menu"] a').target === '_blank' && pg.problems.length === 0,
    `探测=${probes(pg, 'dev').length} + ${probes(pg, 'prod').length} 次；链接=${JSON.stringify(l)}`);
  pg.close();
});

const wired = (how) => (w) => {
  const base = w.fetch;
  // 控制台这边接了入口：它回答一个跳转（浏览器在 redirect: 'manual' 下只看得到“这是一次跳转”）
  w.__entryProbes = [];
  w.fetch = (url, init) => (/^\/__devforge\/entry-(dev|prod)\//.test(String(url)) ? (w.__entryProbes.push(String(url)), Promise.resolve({ type: 'opaqueredirect', status: 0 })) : base(url, init));
  w.__probeImages = [];
  w.Image = class {
    set src(value) {
      w.__probeImages.push(value);
      setTimeout(() => { if (how === 'load') { if (this.onload) this.onload(); } else if (this.onerror) this.onerror(); }, 0);
    }
  };
};
const until = async (pg, check, limit = 3000) => { const t0 = Date.now(); let l; while (Date.now() - t0 < limit) { l = linksOf(pg); if (check(l)) return l; await sleep(100); } return l; };

await section('E2 域名访问、入口两边都接好', async () => {
  const pg = await launch({ authenticated: true, url: 'https://console.example.com/', reply: world('https://app-dev.example.com', 'https://app.example.com'), windowInit: wired('load') });
  const d = pg.w.document;
  const l = await until(pg, (x) => x.prodHome === '/__devforge/entry-prod' && x.rowDev === '/__devforge/entry-dev/demo');
  const entry = { devHome: '/__devforge/entry-dev/', prodHome: '/__devforge/entry-prod/', devPage: '/__devforge/entry-dev/demo', prodPage: '/__devforge/entry-prod/demo', rowDev: '/__devforge/entry-dev/demo', rowProd: '/__devforge/entry-prod/demo' };
  record('E2 顶栏菜单和应用行里的链接都改走控制台的入口（首页、应用页面都是）', same(l, entry), `链接=${JSON.stringify(l)}`);
  record('E2 应用那边的探测：两个主机名各问一次 /__devforge/auth', same([...pg.w.__probeImages].sort(), ['https://app-dev.example.com/__devforge/auth?devforge_ping=1', 'https://app.example.com/__devforge/auth?devforge_ping=1']), `探测图片=${JSON.stringify(pg.w.__probeImages)}`);
  record('E2 链接仍然是新窗口打开、不带 opener；页面没有报错', d.querySelector('[data-testid="topbar-prod-menu"] a').target === '_blank' && d.querySelector('[data-testid="topbar-prod-menu"] a').rel === 'noopener' && pg.problems.length === 0, `页面报错=${pg.problems.length}`);
  pg.close();
});

await section('E3 域名访问、只有控制台这边接了', async () => {
  const pg = await launch({ authenticated: true, url: 'https://console.example.com/', reply: world('https://app-dev.example.com', 'https://app.example.com'), windowInit: wired('error') });
  await sleep(500);
  const l = await linksOf(pg);
  record('E3 应用主机名上没有接授权入口：链接仍然用原来的地址（否则点开会落在一个打不开的地址上）',
    l.devHome === 'https://app-dev.example.com' && l.prodHome === 'https://app.example.com' && l.rowDev === 'https://app-dev.example.com/demo' && l.rowProd === 'https://app.example.com/demo' && pg.problems.length === 0,
    `链接=${JSON.stringify(l)}；探测图片=${(pg.w.__probeImages || []).length} 次`);
  pg.close();
});

await section('E4 按 IP 和端口访问', async () => {
  const pg = await launch({ authenticated: true, url: 'http://192.168.1.10:42617/', reply: world('http://192.168.1.10:5174', 'http://192.168.1.10:5175'), windowInit: wired('load') });
  await sleep(500);
  const l = await linksOf(pg);
  record('E4 控制台和应用是同一个主机名：登录本来就是共用的，不去探测，链接和原来一样',
    l.devHome === 'http://192.168.1.10:5174' && l.prodHome === 'http://192.168.1.10:5175' && l.rowDev === 'http://192.168.1.10:5174/demo' && l.rowProd === 'http://192.168.1.10:5175/demo'
      && probes(pg, 'dev').length === 0 && probes(pg, 'prod').length === 0 && (pg.w.__entryProbes || []).length === 0 && (pg.w.__probeImages || []).length === 0 && pg.problems.length === 0,
    `链接=${JSON.stringify(l)}；探测=${(pg.w.__entryProbes || []).length + probes(pg, 'dev').length + probes(pg, 'prod').length} 次`);
  pg.close();
});

finish();
