#!/usr/bin/env node
/**
 * TASK-06 真实环境的界面操作测试 —— 部署后的正式实例上，用真实浏览器把界面上的操作真的做一遍
 *
 * 与 jsdom 里的前端测试（frontend_*_test.mjs）互补：那边的接口和实时连接是替身，只证明“界面操作走通了、发出的请求是什么”；
 * 这里是真实的 Chromium、真实的控制台、真实的模型任务，能证明“页面上真的能用”：文件真的上传并保存了、终端里真的执行了命令、
 * 流式输出真的边到边显示、取消真的停了、发布真的完成并显示结果。
 *
 * 由 task06_ui_real_test.py 调用（它在前后做临时数据的准备与清理），不在日常的测试脚本里（需要 Playwright 镜像）。
 * 所有操作都带可识别的测试标记（对话标题、项目名、探测文件名），结束时由调用方清理。
 * 输出只有判定结果、计数和耗时，不含对话内容、密钥或令牌。
 *
 * 用法：node frontend_real_ops.mjs --base http://127.0.0.1:3000 --out /out --ops files,terminal,chat,project,model,publish,visual
 *        --dist /dist             部署前试跑：用这个目录里的控制台前端构建产物代替服务器上的前端（接口、实时连接、模型任务都是真的）
 *        --visual-page <应用 id>   可视化编辑要修改的应用（调用方事先放好的临时页面，页面上有 #t05-btn 按钮）
 *        --task-timeout 300        等真实模型任务的上限（秒）
 * 环境：SHOT_USER / SHOT_PASS 控制台登录账号（由调用方传入，不打印）；SS_PW_DIR 下有 playwright-core（默认 /work）
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, existsSync, statSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, dflt = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : dflt;
};
const BASE = opt('base', 'http://127.0.0.1:3000').replace(/\/$/, '');
const OUT = opt('out', '/out');
const OPS = opt('ops', 'files,terminal,chat,project,model').split(',').map((s) => s.trim()).filter(Boolean);
const VISUAL_PAGE = opt('visual-page', '');
const TASK_TIMEOUT = Number(opt('task-timeout', '300')) * 1000;
const DIST = opt('dist', '');
const USER = process.env.SHOT_USER || '', PASS = process.env.SHOT_PASS || '';
mkdirSync(OUT, { recursive: true });

const { chromium } = createRequire(process.env.SS_PW_DIR || '/work/package.json')('playwright-core');

const rows = [];
const shots = [];
const problems = [];
const ids = {};          // 界面测试建出来的数据（调用方按 ID 清理）
const sec = (ms) => (ms / 1000).toFixed(1) + ' 秒';
const ok = (cond, detail) => [!!cond, detail];
const skip = (detail) => [null, detail];

// 用本地构建产物代替服务器上的前端时，浏览器会拦下页面发往回环地址的请求，这里关掉这项检查（只影响这个一次性容器）
const LNA = DIST ? ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks,LocalNetworkAccessRespectPreflightResults'] : [];
const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', ...LNA] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'dark' });
if (DIST) {
  // 除接口以外的 GET 请求都从 DIST 读（单页应用：找不到的路径回 index.html）
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json' };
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
// 这台机器访问不到 Google Fonts 的字体文件：让它直接失败（界面显示回退字体），截图不用等它
await context.route(/^https:\/\/fonts\.gstatic\.com\//, (route) => route.abort());
const page = await context.newPage();
let stepNow = '(启动)';
page.on('pageerror', (e) => problems.push(`pageerror[${stepNow}]: ` + String(e && e.message ? e.message : e).slice(0, 200)));
// 预期中的失败请求，不算页面报错（每一种都写明原因，并且只认对应的地址）：
//  - 外部的字体、图标资源（fonts.g…、unpkg.com），以及测试自己断网那几秒造成的 ERR_INTERNET_DISCONNECTED
//  - 离开页面时还在进行中的接口请求会被浏览器中止（net::ERR_ABORTED，只认控制台自己的 /api/ 地址）
//  - 可视化编辑那一步：模型改完代码后应用会重启一次，这期间发往应用开发地址的请求连接不上（连接被重置、被拒绝等），
//    编辑区里的页面随后重新加载 —— 这是任务收尾时的原有流程，不是界面的问题
const APP_DEV = opt('app-dev', 'http://127.0.0.1:53781').replace(/\/$/, '');
const DOWN = 'CONNECTION_RESET|CONNECTION_REFUSED|SOCKET_NOT_CONNECTED|ABORTED|EMPTY_RESPONSE';
const expectedFailures = {};          // 原因 -> 次数
const expectedFailure = (r) => {
  const u = r.url(), e = r.failure()?.errorText || '';
  if (/fonts\.g|unpkg\.com/.test(u)) return '外部字体与图标资源';
  if (/ERR_INTERNET_DISCONNECTED/.test(e)) return '测试主动断网';
  if (/ERR_ABORTED/.test(e) && u.startsWith(BASE + '/api/')) return '离开页面时被中止的接口请求';
  if (stepNow === 'visual' && u.startsWith(APP_DEV + '/') && new RegExp('^net::ERR_(' + DOWN + ')$').test(e)) return '应用重启期间（可视化编辑收尾）';
  return '';
};
const expectedConsole = (m) => {
  const t = m.text(), u = (m.location() || {}).url || '';
  if (/ERR_INTERNET_DISCONNECTED/.test(t)) return '测试主动断网';
  if (/net::ERR_FAILED/.test(t) && /fonts\.g/.test(u)) return '外部字体与图标资源';
  if (/^Failed to load resource: net::/.test(t) && stepNow === 'visual' && u.startsWith(APP_DEV + '/')) return '应用重启期间（可视化编辑收尾）';
  if (/^Failed to load resource: net::/.test(t) && /fonts\.g|unpkg\.com/.test(u)) return '外部字体与图标资源';
  return '';
};
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const why = expectedConsole(m);
  if (why) expectedFailures[why] = (expectedFailures[why] || 0) + 1; else problems.push(`console.error[${stepNow}]: ` + m.text().slice(0, 200) + (m.location().url ? ' @ ' + m.location().url.slice(0, 100) : ''));
});
page.on('requestfailed', (r) => {
  const why = expectedFailure(r);
  if (why) expectedFailures[why] = (expectedFailures[why] || 0) + 1; else problems.push(`requestfailed[${stepNow}]: ` + r.url().slice(0, 120) + ' ' + (r.failure()?.errorText || ''));
});

// 弹窗：默认一律取消。要确认的操作（发布、删除项目）和重命名（要输入文字）由具体的测试在点击前声明
let expectDialog = null;          // null | { type: 'confirm' | 'prompt', text?: string }
page.on('dialog', (d) => {
  if (expectDialog && d.type() === expectDialog.type) {
    const text = expectDialog.text;
    expectDialog = null;
    d.accept(text).catch(() => {});
  } else {
    problems.push(`dialog[${d.type()}][${stepNow}]: ` + d.message().slice(0, 160));
    d.dismiss().catch(() => {});
  }
});

const sleep = (ms) => page.waitForTimeout(ms);
const settle = async (ms = 600) => { await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}); await sleep(ms); };
const until = async (fn, timeout, step = 250) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
};
const shot = async (name) => {
  await page.mouse.move(720, 6).catch(() => {});
  const f = `op-${name}.png`;
  await page.screenshot({ path: `${OUT}/${f}`, timeout: 60000 }).catch(() => {});
  shots.push(f);
};
// 在页面里读接口（带着页面的登录状态）
const api = (path, init) => page.evaluate(async ([p, i]) => {
  try {
    const r = await fetch(p, i || {});
    const t = await r.text();
    let json = null;
    try { json = JSON.parse(t); } catch { /* 不是 JSON */ }
    return { status: r.status, json, text: t.slice(0, 3000) };
  } catch (e) { return { status: 0, json: null, text: String(e && e.message) }; }
}, [path, init]);
const data = async (path) => (await api(path)).json?.data;

async function check(name, fn) {
  const start = Date.now();
  let result;
  try {
    result = await fn();
  } catch (e) {
    result = [false, '异常 ' + String(e && e.message ? e.message : e).split('\n')[0].slice(0, 260)];
  }
  if (!Array.isArray(result)) result = [false, '这一项没有给出判定结果'];
  const [passed, detail] = result;
  // 没通过时留一张截图，方便对着页面找原因
  if (passed === false) { const f = `op-${rows.length + 1}-fail.png`; await page.screenshot({ path: `${OUT}/${f}`, timeout: 20000 }).catch(() => {}); shots.push(f); }
  const tag = passed === null ? 'SKIP' : passed ? 'PASS' : 'FAIL';
  rows.push({ name, result: tag, detail: `[${sec(Date.now() - start)}] ${detail}` });
  console.log(`${tag.padEnd(5)} ${name}  ${rows[rows.length - 1].detail}`);
  return passed === true;
}

async function login() {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  if (!(await page.locator('input[type="password"]').count())) return;
  await page.locator('#login-user').fill(USER);
  await page.locator('#login-pass').fill(PASS);
  await page.locator('[data-testid="login-submit"]').click();
  await page.waitForSelector('header.topbar', { timeout: 20000 });
  await settle(1200);
}

// ============================================================== 文件管理：上传、编辑、保存
async function opFiles() {
  stepNow = 'files';
  const PROBE = 'devforge-t06-ui-probe.txt';
  const L1 = 'DevForge TASK-06 文件管理界面测试：这一行是上传时写入的';
  const L2 = '第二行：在浏览器里编辑后用 Ctrl+S 保存';
  const L3 = '第三行：用“保存”按钮保存';
  const content = async () => ((await data('/api/app/files/content?path=%2F' + encodeURIComponent(PROBE))) || {}).content;
  const node = () => page.locator('.tree-node', { hasText: PROBE }).first();
  const dirtyDot = page.locator('[title="有未保存的修改"]');

  await page.goto(BASE + '/files', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tree-node', { timeout: 15000 });
  await settle(500);
  const before = (await data('/api/app/files?path=%2F')) || [];
  if (before.some((f) => f.name === PROBE)) return check('文件管理/没有残留的探测文件', () => ok(false, `${PROBE} 已经存在（上一次测试没有清理干净），这一部分没有继续`));
  await check('文件管理/从界面上传探测文件到根目录', async () => {
    await page.setInputFiles('[data-testid="file-editor"] input[type="file"]', { name: PROBE, mimeType: 'text/plain', buffer: Buffer.from(L1 + '\n', 'utf8') });
    const shown = await until(() => node().isVisible(), 12000);
    const got = await content();
    return ok(shown && got === L1 + '\n', `目录树里出现=${!!shown}；接口读到的内容与上传的一致=${got === L1 + '\n'}；文件管理器的根目录原有 ${before.length} 项（应用代码在其中的 app 下）`);
  });
  await check('文件管理/点开文件进入编辑器（深色主题）', async () => {
    await node().click();
    const opened = await until(() => page.locator('.cm-content').first().evaluate((el, text) => el.textContent.includes(text), L1).catch(() => false), 10000);
    const bg = await page.locator('.cm-editor').first().evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => '');
    return ok(opened && bg === 'rgb(12, 13, 15)', `编辑器显示了文件内容=${opened}；编辑器背景=${bg}（Forge Dark 的代码底色）`);
  });
  await check('文件管理/编辑后用 Ctrl+S 保存', async () => {
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n' + L2);
    const dirty = await until(() => dirtyDot.count(), 5000);
    await page.keyboard.press('Control+s');
    // 上传的文件末尾有一个换行（第 2 行是空行），在文末接着输入：第 3 行是新加的一行
    const saved = await until(async () => (await content()) === `${L1}\n\n${L2}`, 8000);
    return ok(dirty && saved && !(await dirtyDot.count()), `未保存标记出现=${!!dirty}；保存后接口读到的内容与编辑的一致=${!!saved}；未保存标记消失=${!(await dirtyDot.count())}`);
  });
  await check('文件管理/编辑后用“保存”按钮保存', async () => {
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n' + L3);
    const button = page.locator('[data-testid="file-editor"] button', { hasText: /^保存$/ }).first();
    await until(() => button.isVisible(), 5000);
    await button.click();
    const saved = await until(async () => (await content()) === `${L1}\n\n${L2}\n${L3}`, 8000);
    return ok(saved, `保存后接口读到的内容=${saved ? '三行都与编辑的一致' : '与编辑的不一致'}（探测文件 ${PROBE}，测试结束后由调用方删除）`);
  });
  await shot('files');
}

// ============================================================== 终端：在容器里真的执行一条命令
async function runEcho() {
  await page.locator('.xterm').first().click({ position: { x: 80, y: 40 } });
  await sleep(300);
  await page.keyboard.type('echo devforge-t06-$((6*7))');
  await page.keyboard.press('Enter');
  // 回显的命令行里有一次 devforge-t06-$((6*7))，真正的输出是单独一行 devforge-t06-42
  return until(async () => (await page.locator('.xterm-rows').first().innerText().catch(() => '')).includes('devforge-t06-42'), 15000);
}
async function opTerminal() {
  stepNow = 'terminal';
  await page.goto(BASE + '/terminal', { waitUntil: 'domcontentloaded' });
  await settle(1500);
  await check('终端与日志/日志区显示读取到的真实日志', async () => {
    const n = await page.locator('[data-testid="log-view"] > div').count();
    return ok(n > 0, `日志 ${n} 行；来源标签=${(await page.locator('.log-tab').allInnerTexts()).join(' / ')}`);
  });
  await check('终端与日志/在应用容器的终端里执行命令', async () => {
    await page.locator('.log-seg', { hasText: '终端' }).click();
    await page.waitForSelector('.xterm-rows', { timeout: 20000 });
    await sleep(2500);
    return ok(await runEcho(), '执行 echo devforge-t06-$((6*7))，输出 devforge-t06-42 出现在终端里');
  });
  await shot('terminal');
  await check('终端与日志/切到控制台后是另一个真实的终端', async () => {
    await page.locator('[data-testid="log-tab-control"]').click();
    await page.waitForSelector('.xterm-rows', { timeout: 20000 });
    await sleep(2500);
    const out = await runEcho();
    const t = await page.locator('.xterm-rows').first().innerText().catch(() => '');
    const times = (t.match(/devforge-t06-42/g) || []).length;
    return ok(out && times === 1, `控制台终端里执行同一条命令，输出出现=${!!out}；这是一条新的终端会话=${times === 1}（输出出现 ${times} 次，应用终端里的那次不会带过来）`);
  });
}

// ============================================================== 开发对话：真实的模型任务、流式输出、切换、取消、重连
async function opChat() {
  stepNow = 'chat';
  // 第一条消息发出后，服务端会把对话标题改成这条消息的前 30 个字（原有的做法），所以标记放在消息开头：
  // 自动生成的标题以 t06-ui- 开头，收尾时按这个前缀能找到它
  const STAMP = Date.now().toString(36);
  const MARK = 't06-ui-' + STAMP;
  const TITLE = 't06-ui-已改名-' + STAMP;
  const thread = page.locator('[data-testid="chat-thread"]');
  const streaming = page.locator('.msg-ai .streaming-body');
  const stopBtn = page.locator('button[title="中断任务"]');
  const streamLen = () => streaming.first().innerText().then((t) => t.length).catch(() => 0);
  const busy = () => stopBtn.count().then((n) => n > 0).catch(() => false);
  const dist = () => thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight).catch(() => 0);
  const gap = () => thread.evaluate((el) => el.scrollHeight - el.clientHeight).catch(() => 0);
  const composer = page.locator('textarea.composer-input');
  const send = () => page.locator('[data-testid="send-button"]').click();
  // 任务记录从新到旧排列。任务结束后记录写入可能略晚：等到最上面一条是这次发送之后新建的、并且已经结束的记录为止（最多 10 秒）
  const DONE = ['completed', 'error', 'cancelled'];
  let prevTask = '';                                            // 发送之前最上面那条记录的 ID
  const rowsOf = async () => (await data('/api/tasks?conversationId=' + convId)) || [];
  const notePrev = async () => { prevTask = ((await rowsOf())[0] || {}).id || ''; };
  const tasksOf = async () => until(async () => {
    const rows = await rowsOf();
    const top = rows[0];
    return top && top.id !== prevTask && DONE.includes(top.status) ? rows : null;
  }, 10000) || rowsOf();
  const ended = async () => { const top = (await rowsOf())[0] || {}; return !!top.id && top.id !== prevTask && DONE.includes(top.status); };
  const headTitle = () => page.locator('[data-testid="chat-title"]').innerText().catch(() => '');
  // 列表里的行按标题里的标记找（置顶的对话排在最前，不能按位置找）
  const titleOf = (t) => page.locator('[data-testid="conv-title"]', { hasText: t });
  const mine = () => page.locator('aside.conv-list .conv-row', { has: titleOf(STAMP) }).first();
  const other = () => page.locator('aside.conv-list .conv-row').filter({ hasNot: titleOf(STAMP) }).first();
  let convId = '';
  // 测试前已有的对话：这个测试只在新建的对话里发消息、改名、归档。当前对话只要是其中之一就立刻停下，不做任何操作
  const existingIds = new Set((((await data('/api/conversations/list?archived=all&limit=500')) || []).map((c) => c.id)));
  const activeId = () => page.evaluate(() => localStorage.getItem('activeConvId') || '');
  const onMine = async () => {
    const id = await activeId();
    if (id && id === convId && !existingIds.has(id)) return true;
    problems.push(`对话/停下了：当前对话（${id ? id.slice(0, 8) : '没有'}）不是这次新建的测试对话，没有在这一步做任何操作`);
    return false;
  };
  const sendGuarded = async () => { if (!(await onMine())) throw new Error('当前对话不是测试对话，这一部分停下'); await send(); };

  await page.goto(BASE + '/chat', { waitUntil: 'domcontentloaded' });
  await settle(1500);
  await check('对话/从界面新建对话，发出第一条消息：流式输出边到边显示，结束后显示完整回复', async () => {
    const before = await activeId();
    await page.locator('[data-testid="new-conversation"]').click();
    // “当前对话”要变成一个测试前不存在的对话（刚点完“新对话”时读到的可能还是上一个对话的 ID，所以要等它变）
    convId = (await until(async () => {
      const id = await activeId();
      return id && id !== before && !existingIds.has(id) ? id : null;
    }, 10000)) || '';
    ids.convId = convId;
    await notePrev();
    if (!convId) throw new Error('没有确认到新建的对话，没有发送任何消息');
    if (!(await onMine())) throw new Error('当前对话不是测试对话，没有发送任何消息');
    // 新建的对话还没有标题（显示为“新对话”）、也没有消息：两条都对得上才在这里发第一条消息
    const fresh = (await headTitle()) === '新对话' && !((await data('/api/conversations/' + convId + '/messages')) || []).length;
    if (!fresh) throw new Error('当前的对话不是空的新对话，没有发送任何消息');
    // 监视这次任务期间主线程上超过 200 毫秒的阻塞（输入是否跟手看这个）
    await page.evaluate(() => {
      window.__t06 = { max: 0, count: 0 };
      try {
        new PerformanceObserver((list) => { for (const e of list.getEntries()) { window.__t06.count++; window.__t06.max = Math.max(window.__t06.max, Math.round(e.duration)); } })
          .observe({ type: 'longtask', buffered: false });
      } catch { /* 这个浏览器不支持 longtask 时忽略 */ }
    });
    const t0 = Date.now();
    await composer.fill(MARK + '：这是 DevForge TASK-06 的界面验收。请只回复四个字：界面就绪，不要做任何别的事情。');
    await sendGuarded();
    let first = 0, changes = 0, last = -1;
    await until(async () => {
      if (await streaming.count()) {
        const n = await streamLen();
        // “正在思考”的空块一发出就出现，不算输出：有了文字才算
        if (n > 0) { if (!first) first = Date.now(); if (n !== last) { changes++; last = n; } }
      }
      return !(await busy()) && Date.now() - t0 > 3000;
    }, TASK_TIMEOUT);
    const text = await thread.innerText();
    const m = await page.evaluate(() => ({ max: window.__t06.max || 0, count: window.__t06.count || 0 }));
    const task = (await tasksOf())[0] || {};
    const title = await headTitle();
    return ok(convId && title.includes(STAMP) && /界面就绪/.test(text) && !(await busy()) && task.status === 'completed',
      `新对话已建立=${!!convId}；标题自动取自第一条消息=${title.includes(STAMP)}；任务状态=${task.status || '没有记录'}；界面显示的回复里有“界面就绪”=${/界面就绪/.test(text)}；流式输出刷新 ${changes} 次，首个输出约 ${first ? sec(first - t0) : '没有看到流式输出'}，总用时 ${sec(Date.now() - t0)}；期间主线程上超过 200 毫秒的阻塞 ${m.count} 次（最长 ${m.max} 毫秒）`);
  });
  if (!convId) return;

  // 真实模型的一篇长回答是整段到达的（输出解析按文本块广播，原有的做法），什么时候开始输出说不准：
  // 下面两项只要求“任务还在进行”，不等输出。“输出过程中往上翻看不会被拽回底部”用模拟的实时连接在真实浏览器里查
  // （deploy/tests/browser/shot.mjs 的 scroll 一步），这里不重复
  await check('对话/任务执行中切到别的对话，等任务结束后再切回来：显示完整的回复', async () => {
    await notePrev();
    await composer.fill('这是 DevForge TASK-06 的界面验收。请写一篇 600 字左右的短文，分 6 段介绍软件测试的意义，直接输出正文，不要调用任何工具，不要读写任何文件。最后单独一行只写四个字：测试完毕。');
    await sendGuarded();
    const sentAt = Date.now();
    const running = await until(() => busy(), 30000, 150);
    if (!running) return skip('发出后 30 秒内没有看到“任务执行中”的状态，这一项未执行');
    if (!(await other().count())) return skip('列表里没有别的对话，这一项未执行');
    await other().click();
    await sleep(800);
    const away = (await page.locator('aside.conv-list .conv-row.is-active').count() === 1) && !(await mine().evaluate((el) => el.classList.contains('is-active'))) && !(await busy());
    // 一直停在别的对话里，等这个任务结束
    const finished = await until(ended, TASK_TIMEOUT, 1000);
    const stayed = !(await mine().evaluate((el) => el.classList.contains('is-active')));
    await mine().click();
    await settle(1500);
    // 只看最后一条回复的正文（消息下方还有“执行日志”折叠条和操作按钮，不算正文）
    const reply = (await page.locator('.msg-ai .msg-body').last().innerText().catch(() => '')).trim();
    const msgs = (await data('/api/conversations/' + convId + '/messages')) || [];
    const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
    const stored = msgs.slice(lastUser + 1).map((m) => m.content || '').join('');
    const squeeze = (t) => t.replace(/[\s#>*`]/g, '');
    // 接口里保存的完整回复的最后 12 个字，在界面显示的正文里能找到 → 界面显示的是完整的回复（不是只显示了一部分）
    const tail = squeeze(stored).slice(-12);
    const whole = tail.length === 12 && squeeze(reply).includes(tail) && reply.length >= 300;
    const closed = /测试完毕\s*$/.test(reply);
    const top = (await rowsOf())[0] || {};
    return ok(away && stayed && !!finished && whole && top.status === 'completed' && !(await busy()),
      `切到别的对话后那里不显示这个进行中的任务=${away}；一直停在别的对话里直到任务结束=${!!finished}（发出后 ${sec(Date.now() - sentAt)}）；切回来后显示完整回复=${whole}（界面上的正文 ${reply.length} 字，接口里保存的回复 ${stored.length} 字，结尾对得上=${whole}；最后一行是要求的“测试完毕”=${closed}）；任务状态=${top.status || '没有记录'}`);
  });

  await check('对话/中断进行中的任务：输出停下，任务记录为已取消', async () => {
    await notePrev();
    await composer.fill('请写一篇不少于 8000 字的长文，介绍软件测试的历史、方法和意义，分成 60 个小节，每节一个小标题和两段正文。直接输出正文，不要调用任何工具，不要读写任何文件。');
    await sendGuarded();
    const sentAt = Date.now();
    const running = await until(() => busy(), 30000, 150);
    if (!running) return skip('发出后 30 秒内没有看到“任务执行中”的状态，这一项未执行');
    // 一有输出就中断，最多等 20 秒；一直没有输出也照样中断（任务确实在执行）。
    // 真实模型有时很快就写完整篇：点“停止”之前任务已经结束的话，这一项如实记为未执行
    await until(async () => (await streamLen()) > 60 || Date.now() - sentAt > 20000, 25000, 250);
    const outBefore = await streamLen();
    const clicked = await stopBtn.click({ timeout: 3000 }).then(() => true).catch(() => false);
    if (!clicked) return (await ended()) ? skip('还没来得及点“停止”任务就已经结束，这一项未执行') : ok(false, '找到了“停止”按钮，但点不上去');
    const stopped = await until(async () => !(await busy()), 40000, 200);
    // 任务记录写成“已取消”以后界面也刷新完了，从这时起页面内容不应该再变
    await tasksOf();
    await settle(1500);
    const text0 = (await thread.innerText()).length;
    await sleep(3000);
    const text1 = (await thread.innerText()).length;
    const top = ((await tasksOf())[0]) || {};
    return ok(stopped && Math.abs(text1 - text0) < 5 && top.status === 'cancelled',
      `发出后 ${sec(Date.now() - sentAt)} 点的“停止”，这时已经输出 ${outBefore} 字（${outBefore ? '输出过程中中断' : '模型还在思考、没有开始输出时中断'}）；停止按钮消失=${!!stopped}；之后页面内容没有继续增长=${Math.abs(text1 - text0) < 5}（${text0} → ${text1}）；任务记录的状态=${top.status || '没有记录'}`);
  });
  await shot('chat');

  await check('对话/任务进行中网络断开 5 秒再恢复：实时连接自动重连，任务结束后界面显示完整回复', async () => {
    await notePrev();
    await composer.fill('这是 DevForge TASK-06 的界面验收。请只回复四个字：重连正常，不要做任何别的事情。');
    await sendGuarded();
    await sleep(1500);
    await context.setOffline(true);
    await sleep(5000);
    await context.setOffline(false);
    const t0 = Date.now();
    let recovered = false;
    await until(async () => {
      if (await busy()) recovered = true;
      return !(await busy()) && /重连正常/.test(await thread.innerText().catch(() => '')) && Date.now() - t0 > 4000;
    }, TASK_TIMEOUT);
    const task = ((await tasksOf())[0] || {});
    return ok(/重连正常/.test(await thread.innerText()) && task.status === 'completed', `恢复联网后界面重新显示进行中的任务=${recovered}；最终回复里 有“重连正常”=${/重连正常/.test(await thread.innerText())}；任务状态=${task.status || '没有记录'}；用时 ${sec(Date.now() - t0)}`);
  });

  const rowsWith = (t) => page.locator('aside.conv-list .conv-row', { hasText: t });
  await check('对话/从界面改名', async () => {
    if (!(await onMine())) throw new Error('当前对话不是测试对话，没有改名');
    await page.locator('[data-testid="chat-more"]').click();
    expectDialog = { type: 'prompt', text: TITLE };
    await page.locator('[data-testid="chat-more-menu"] button', { hasText: '重命名' }).click();
    const renamed = await until(async () => (await headTitle()) === TITLE, 8000);
    const row = (await until(async () => {
      const r = ((await data('/api/conversations/list?archived=all&limit=200')) || []).find((c) => c.id === convId);
      return r && r.title === TITLE ? r : null;
    }, 6000)) || {};
    return ok(renamed && row.title === TITLE, `界面标题=${renamed ? '已改成新的测试标题' : '没有改名'}；列表里的标题一致=${row.title === TITLE}`);
  });
  await check('对话/列表里按标题搜索', async () => {
    const search = page.locator('aside.conv-list input[type="search"]');
    await search.fill(TITLE);
    const rows = await until(async () => {
      const all = await page.locator('aside.conv-list .conv-row').allInnerTexts();
      return all.length >= 1 && all.every((t) => t.includes(TITLE)) ? all : null;
    }, 10000);
    const hit = (rows || []).some((t) => t.includes(TITLE));
    const only = (rows || []).length === 1;
    await search.fill('');
    await sleep(800);
    return ok(hit && only, `搜索测试标题=${hit}，只命中这一条=${only}；清空后列表恢复 ${(await page.locator('aside.conv-list .conv-row').count())} 条`);
  });

  await check('对话/归档后从列表移走，在“已归档”里可以恢复', async () => {
    if (!(await onMine())) throw new Error('当前对话不是测试对话，没有归档');
    await page.locator('button[title="归档"]').click();
    const gone = await until(async () => !(await rowsWith(TITLE).count()), 10000);
    await page.locator('button[title="查看已归档的对话"]').click();
    const archived = await until(() => rowsWith(TITLE).first().isVisible(), 10000);
    const row = rowsWith(TITLE).first();
    await row.hover();
    await row.locator('.more-btn').click();
    await page.locator('[data-testid="conv-menu-dropdown"] button', { hasText: '取消归档' }).click();
    await until(async () => !(await rowsWith(TITLE).count()), 10000);
    await page.locator('button[title="返回对话列表"]').click();
    const back = await until(() => rowsWith(TITLE).first().isVisible(), 10000);
    const rowNow = ((await data('/api/conversations/list?archived=all&limit=200')) || []).find((c) => c.id === convId) || {};
    return ok(gone && archived && back && rowNow.archived === false, `归档后不在对话列表里=${!!gone}；在“已归档”里出现=${!!archived}；恢复后回到对话列表=${!!back}；接口里的归档标记=${rowNow.archived}`);
  });
  await check('对话/运行期间页面没有未捕获的异常', () => ok(!problems.length, problems.length ? problems.slice(0, 3).join(' | ') : '没有'));
}

// ============================================================== 项目：新建、改名、删除（不碰已有的应用）
async function opProject() {
  stepNow = 'project';
  const NAME = 't06-ui-验收项目';
  const NAME2 = 't06-ui-验收项目（已改名）';
  const list = async () => (await data('/api/app-projects')) || [];
  const pagesBefore = ((await data('/api/pages')) || []).map((p) => p.id + ':' + (p.app_project_id || '-')).sort();
  const idsBefore = (await list()).map((p) => p.id);
  if ((await list()).some((p) => p.name === NAME || p.name === NAME2)) return check('项目/没有残留的测试项目', () => ok(false, '上一次测试的项目还在，这一部分没有继续'));

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await settle(1200);
  await check('项目/从界面新建项目', async () => {
    await page.locator('[data-testid="new-project"]').first().click();
    await page.waitForSelector('[data-testid="project-form"]', { timeout: 8000 });
    await page.locator('[data-testid="project-name"]').fill(NAME);
    await page.locator('[data-testid="project-form"] textarea').fill('TASK-06 界面验收用的临时项目，测试结束后删除。');
    await page.locator('[data-testid="project-submit"]').click();
    const created = await until(async () => (await list()).find((p) => p.name === NAME), 10000);
    const shown = await until(() => page.locator('aside.project-side .side-item', { hasText: NAME }).first().isVisible(), 6000);
    return ok(created && shown, `接口里有了这个项目=${!!created}；左侧项目列表里出现=${!!shown}；项目数 ${idsBefore.length} → ${(await list()).length}`);
  });
  await check('项目/从界面改名', async () => {
    const proj = (await list()).find((p) => p.name === NAME);
    if (!proj) return ok(false, '没有找到刚新建的项目');
    await page.locator(`[data-testid="project-menu-${proj.id}"]`).first().click();
    await page.locator('[data-testid="project-menu-dropdown"] button', { hasText: '编辑项目' }).click();
    await page.waitForSelector('[data-testid="project-form"]', { timeout: 8000 });
    await page.locator('[data-testid="project-name"]').fill(NAME2);
    await page.locator('[data-testid="project-submit"]').click();
    const renamed = await until(async () => (await list()).some((p) => p.id === proj.id && p.name === NAME2), 10000);
    const shown = await until(() => page.locator('aside.project-side .side-item', { hasText: NAME2 }).first().isVisible(), 6000);
    return ok(renamed && shown, `接口里的名称已更新=${!!renamed}；界面显示新名称=${!!shown}`);
  });
  await check('项目/从界面删除项目：已有的应用和对话不受影响', async () => {
    const proj = (await list()).find((p) => p.name === NAME2);
    if (!proj) return ok(false, '没有找到测试项目');
    await page.locator(`[data-testid="project-menu-${proj.id}"]`).first().click();
    expectDialog = { type: 'confirm' };
    await page.locator('[data-testid="project-menu-dropdown"] button', { hasText: '删除项目' }).click();
    const gone = await until(async () => !(await list()).some((p) => p.id === proj.id), 10000);
    const pagesAfter = ((await data('/api/pages')) || []).map((p) => p.id + ':' + (p.app_project_id || '-')).sort();
    return ok(gone && JSON.stringify(pagesAfter) === JSON.stringify(pagesBefore) && expectDialog === null,
      `接口里已删除=${!!gone}；项目数回到 ${(await list()).length}；应用的归属没有变化=${JSON.stringify(pagesAfter) === JSON.stringify(pagesBefore)}（共 ${pagesAfter.length} 个应用）`);
  });
}

// ============================================================== 设置：模型配置与连接测试（真实调用一次）
async function opModel() {
  stepNow = 'model';
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await settle(800);
  await page.locator('nav button:has(i.ph-gear-six)').first().click();
  await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 8000 });
  await settle(900);
  const card = page.locator('[data-testid="settings-modal"] .model-profile-card').filter({ has: page.locator('span.chip', { hasText: /^默认$/ }) }).first();
  await check('设置/打开后是模型配置，默认配置的卡片显示脱敏后的信息', async () => {
    const n = await page.locator('[data-testid="settings-modal"] .model-profile-card').count();
    const t = await card.innerText().catch(() => '');
    const masked = /密钥\s*\*{2,}/.test(t);
    return ok(n > 0 && masked && !t.match(/密钥\s*[A-Za-z0-9_\-]{12,}/), `模型配置 ${n} 份；默认配置=${!!(await card.count())}；密钥只显示掩码=${masked}；分区=${(await page.locator('[data-testid="settings-modal"] nav button').allInnerTexts()).join('、')}`);
  });
  await check('设置/测试接口（真实调用一次）', async () => {
    const button = card.locator('button', { hasText: /^\s*测试接口\s*$/ });
    if (!(await button.count())) return skip('这个提供商不支持接口测试，这一项未执行');
    await button.click();
    const done = await until(async () => (await button.innerText()).trim() === '测试接口' && !/测试中/.test(await card.innerText()), 90000);
    const line = await card.locator('p', { hasText: '接口测试：' }).first().evaluate((el) => ({ ok: el.classList.contains('text-ok'), text: el.innerText.replace(/\s+/g, ' ') })).catch(() => ({ ok: false, text: '' }));
    return ok(done && line.ok, `接口返回了结果=${!!done}；界面显示：${line.text.slice(0, 120)}`);
  });
  await check('设置/测试 CLI（按真实任务的调用方式让 Claude Code 回复一次）', async () => {
    const button = card.locator('button', { hasText: /^\s*测试 CLI\s*$/ });
    if (!(await button.count()) || await button.isDisabled()) return skip('这份配置不能做 CLI 测试，这一项未执行');
    const t0 = Date.now();
    await button.click();
    const done = await until(async () => (await button.innerText()).trim() === '测试 CLI', 150000);
    const line = await card.locator('p', { hasText: 'CLI 测试：' }).first().evaluate((el) => ({ ok: el.classList.contains('text-ok'), text: el.innerText.replace(/\s+/g, ' ') })).catch(() => ({ ok: false, text: '' }));
    return ok(done && line.ok, `用时 ${sec(Date.now() - t0)}；界面显示：${line.text.slice(0, 120)}`);
  });
  await shot('settings');
  await page.locator('[data-testid="settings-close"]').click();
}

// ============================================================== 发布与版本：从界面发起一次真实发布
async function opPublish() {
  stepNow = 'publish';
  const status = async () => (await data('/api/publish/status')) || {};
  const before = await status();
  if (before.publishing === true) return check('发布/当前没有别的发布在进行', () => skip('已有一次发布在进行，这一部分未执行'));
  const prev = (before.latest || {}).id;
  await page.goto(BASE + '/release', { waitUntil: 'domcontentloaded' });
  await settle(2000);
  await check('发布/从界面发起发布：按钮显示进行中，结束后显示真实结果', async () => {
    const button = page.locator('[data-testid="publish-button"]');
    expectDialog = { type: 'confirm' };
    const t0 = Date.now();
    await button.click();
    const busySeen = await until(async () => /发布中|发起中/.test(await button.innerText()), 10000);
    const disabled = await button.isDisabled().catch(() => false);
    const latest = await until(async () => {
      const d = (await status()).latest;
      return d && d.id !== prev && d.final ? d : null;
    }, 540000, 1500);
    const first = await page.locator('[data-testid="publish-record"]').first().innerText().catch(() => '');
    // 这个接口的地址字段在应答的顶层（不在 data 里）
    const prodUrl = (await api('/api/config')).json?.appProdExternalUrl || '';
    let prodTitle = '', titleInfo = '';
    if (prodUrl) {
      const other = await context.newPage();
      const t1 = Date.now();
      const navs = [];
      other.on('framenavigated', (f) => { if (f === other.mainFrame()) navs.push(f.url()); });
      let gotoErr = '';
      await other.goto(prodUrl + '/', { waitUntil: 'domcontentloaded' }).catch((e) => { gotoErr = String(e && e.message ? e.message : e).split('\n')[0].slice(0, 120); });
      // 应用页面的标题由前端脚本启动后设置；页面还等着外部字体样式表时脚本不会执行（这台机器访问它很慢）。
      // 发布刚结束时打开的页面标题可能还会变：这里每 200 毫秒读一次，读到连续 1.5 秒不变为止（最多 30 秒），并记下变化过程
      const titles = [];
      let last = null, stableSince = Date.now();
      while (Date.now() - t1 < 30000) {
        const t = await other.title().catch(() => '(读取失败)');
        if (t !== last) { titles.push(t); last = t; stableSince = Date.now(); }
        else if (t && Date.now() - stableSince > 1500) break;
        await other.waitForTimeout(200);
      }
      prodTitle = last || '';
      titleInfo = `；发布后打开 PROD 首页：标题变化 ${titles.map((t) => JSON.stringify(t)).join(' → ')}（${((Date.now() - t1) / 1000).toFixed(1)} 秒内稳定下来${navs.length > 1 ? '，期间导航 ' + navs.length + ' 次' : ''}）${gotoErr ? '；打开页面出错：' + gotoErr : ''}`;
      await other.close();
    }
    return ok(!!prodUrl && expectDialog === null && latest && latest.status === 'success' && /发布成功/.test(first) && prodTitle === 'DevForge · PROD',
      `确认后按钮=${busySeen ? '显示“发布中”并不可重复点击' : '没有捕捉到进行中的状态'}（不可点击=${disabled}）；发布记录=${latest ? latest.status : '没有新的记录'}，用时 ${latest && latest.durationMs ? sec(latest.durationMs) : sec(Date.now() - t0)}；页面最上面一条记录=${first.replace(/\s+/g, ' ').slice(0, 60)}${titleInfo}`);
  });
  await shot('release');
}

// ============================================================== 可视化编辑：在应用页面里点选元素，交给真实模型修改
async function opVisual() {
  stepNow = 'visual';
  if (!VISUAL_PAGE) return check('可视化编辑/没有指定应用', () => skip('没有传入 --visual-page，这一部分未执行'));
  const REQUIREMENT = '把按钮文字改成「已被可视化编辑」，并把按钮的背景色改成蓝色。只改这个按钮相关的代码。';
  await page.goto(BASE + '/visual-edit?pageId=' + encodeURIComponent(VISUAL_PAGE), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="visual-edit-aside"]', { timeout: 15000 });
  const frame = page.frameLocator('iframe[title^="应用页面"]');
  const aside = page.locator('[data-testid="visual-edit-aside"]');
  await check('可视化编辑/应用的页面加载在编辑区，鼠标移上去会高亮，点一下选中元素', async () => {
    await frame.locator('#t05-btn').waitFor({ timeout: 30000 });
    await frame.locator('#t05-btn').hover();
    await sleep(400);
    const hover = await until(async () => /当前指向/.test(await aside.innerText()), 5000);
    await frame.locator('#t05-btn').click();
    await sleep(500);
    const info = await aside.innerText();
    return ok(hover && /选中的元素[\s\S]*<button>/.test(info), `鼠标移上去时显示当前指向的元素=${!!hover}；点选后右侧显示=${/标签\s*<button>/.test(info) ? '标签、CSS 选择器、文字' : info.replace(/\s+/g, ' ').slice(0, 100)}`);
  });
  await check('可视化编辑/提交修改：真实模型改了代码，左侧页面重新加载后看到结果', async () => {
    await page.locator('#visual-edit-requirement').fill(REQUIREMENT);
    const t0 = Date.now();
    await page.locator('#visual-edit-submit').click();
    const running = await until(async () => /任务执行中/.test(await aside.innerText()), 10000);
    const finished = await until(async () => /修改已完成|执行失败|任务已取消/.test(await aside.innerText()), TASK_TIMEOUT + 60000, 1000);
    const state = await aside.innerText();
    const text = await frame.locator('#t05-btn').innerText().catch(() => '');
    const bg = await frame.locator('#t05-btn').evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => '');
    const blue = /rgb\(\s*0,\s*0,\s*(1\d\d|2\d\d)|rgb\(\s*[1-6]?\d,\s*[1-9]?\d,\s*(1\d\d|2\d\d)|#0000|blue/i.test(bg);
    return ok(finished && /修改已完成/.test(state) && text.includes('已被可视化编辑'),
      `提交后显示“任务执行中”=${!!running}；结束状态=${(state.match(/修改已完成|执行失败|任务已取消/) || ['没有看到结束状态'])[0]}，用时 ${sec(Date.now() - t0)}；页面重新加载后按钮文字=${JSON.stringify(text)}；按钮背景=${bg}（蓝色=${blue}）`);
  });
  await shot('visual');
}

// ================================================================== 运行
const T0 = Date.now();
await check('登录/通过登录页进入控制台', async () => {
  await login();
  return ok(await page.locator('header.topbar').count(), (await page.title()) === 'DevForge' ? '登录后进入工作台，页面标题 DevForge' : '登录后进入工作台');
});
const OPS_ALL = { files: opFiles, terminal: opTerminal, chat: opChat, project: opProject, model: opModel, publish: opPublish, visual: opVisual };
const LABELS = { files: '文件管理', terminal: '终端与日志', chat: '开发对话', project: '项目', model: '设置', publish: '发布与版本', visual: '可视化编辑' };
for (const name of OPS) {
  if (!OPS_ALL[name]) { rows.push({ name: `未知的一部分：${name}`, result: 'FAIL', detail: '没有这部分' }); continue; }
  stepNow = name;
  try {
    await OPS_ALL[name]();
  } catch (e) {
    rows.push({ name: `${LABELS[name] || name}/这一部分没有跑完`, result: 'FAIL', detail: '异常 ' + String(e && e.message ? e.message : e).split('\n')[0].slice(0, 260) });
    console.log(`FAIL  ${rows[rows.length - 1].name}  ${rows[rows.length - 1].detail}`);
  }
}
{
  const expected = Object.entries(expectedFailures).map(([why, n]) => `${why} ${n} 个`).join('，');
  if (problems.length) rows.push({ name: '页面报错（测试期间）', result: 'FAIL', detail: [...new Set(problems)].slice(0, 8).join(' | ') + (expected ? `（另有预期中的失败请求：${expected}）` : '') });
  else rows.push({ name: '页面报错（测试期间）', result: 'PASS', detail: '没有未预期的报错' + (expected ? `；预期中的失败请求：${expected}` : '') });
}

const failed = rows.filter((r) => r.result === 'FAIL').length;
const skipped = rows.filter((r) => r.result === 'SKIP').length;
const summary = { base: BASE, ops: OPS, ids, pass: rows.filter((r) => r.result === 'PASS').length, fail: failed, skip: skipped, seconds: Math.round((Date.now() - T0) / 1000), rows, shots };
writeFileSync(`${OUT}/real-ops.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ pass: summary.pass, fail: failed, skip: skipped, seconds: summary.seconds }));
await browser.close();
process.exit(failed ? 1 : 0);
