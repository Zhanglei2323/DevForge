#!/usr/bin/env node
/**
 * "版本与发布"界面的行为检查（TASK-05）—— 对构建出的前端在 jsdom 里实测
 *
 * 界面：设置 → 版本与发布（components/settings/GitVersionSection.vue）；发布状态来自 composables/usePublish.js。
 * 接口请求和 WebSocket 换成由脚本控制的替身，检查的是界面发出的请求和渲染出来的 DOM：
 *
 *   版本卡片   DEV 显示当前提交、说明和未提交改动数；PROD 的版本来自发布记录，取不到时明确写"无法可靠取得"和原因，
 *              不显示任何猜测出来的提交号
 *   提交历史   分页（上一页 / 下一页）；搜索在停止输入 300 毫秒后才发请求，并从第一页开始；没有匹配时有提示
 *   整体回退   两步确认：第一步说明"整体回退、影响全部应用、不支持单个项目、只改 DEV"，取消不发请求；
 *              第二步再次确认之后才提交，随后显示新提交号并刷新历史与版本；失败时显示原因
 *   发布       进行中显示真实状态并禁用按钮；收到服务端的最终结果后显示结果、停止轮询并关闭实时连接；
 *              已有发布在进行（409）时显示服务端给出的原因；"结果未确认"的记录可以重新检查；记录可以加载更多
 *   轮询       没有实时事件时按间隔读取状态，结束后停止；关闭设置面板后不再轮询、实时连接关闭
 *
 * 这不是浏览器测试：jsdom 不做布局，能证明的是"界面操作走通了、发出了什么请求、渲染出什么 DOM"，页面观感仍需人工确认。
 * 用法与 frontend_behavior_test.mjs 相同（见 markdown_xss_test.sh）。退出码 = 失败数。
 */
import { launch, flush, sleep, record, finish, type } from './frontend_harness.mjs';

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
/** 40 位的十六进制提交号：前 7 位就是序号，各不相同（short 与之相同），界面上能认出是哪一条 */
const hex = n => { const h = n.toString(16).padStart(7, '0'); return (h + h + h + h + h + h).slice(0, 40); };
const short = n => hex(n).slice(0, 7);
const STATUSES = ['building', 'success', 'degraded', 'failed', 'timeout', 'unknown'];
const LABEL = { building: '构建中', success: '发布成功', degraded: '构建失败，已回退到开发模式', failed: '启动失败', timeout: '结果未确认', unknown: '结果未确认' };

/** 一条发布记录：字段与服务端 modules/publish.js 的 shape() 一致 */
function pub(id, status, extra = {}) {
  const done = status !== 'building';
  return {
    id, status, statusLabel: LABEL[status], final: done,
    commit: hex(20), shortCommit: short(20), commitDate: '2026-12-18 13:42:10 +0000', commitMessage: 'feat: 登录页面 改动 20',
    dirtyCount: 0, dirtyLabel: '',
    startedAt: '2026-12-19T09:00:00.000Z', finishedAt: done ? '2026-12-19T09:01:05.000Z' : null, durationMs: done ? 65000 : null,
    reason: '', detail: '', trigger: 'console', ...extra
  };
}

/** 提交历史：最新的排在最前面（i = n - 1 是当前版本）；说明里带"登录"的每 5 条一条 */
function commits(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push({
      hash: short(i), commit: hex(i), shortCommit: short(i),
      date: `2026-12-${String(10 + (i % 9)).padStart(2, '0')} 13:42:10 +0000`, author: `作者${i % 3}`,
      message: `${i % 5 === 0 ? 'feat: 登录页面' : 'feat: 其他页面'} 改动 ${i}`, current: i === n - 1
    });
  }
  return out;
}

function makeWorld(overrides = {}) {
  return {
    commits: commits(25),
    versions: {
      dev: { commit: hex(24), shortCommit: short(24), date: '2026-12-15 13:42:10 +0000', message: 'feat: 其他页面 改动 24', author: '作者0', dirtyCount: 2, branch: 'main', source: '开发环境直接运行工作区代码，版本即当前提交' },
      prod: { reliable: false, reason: '升级后还没有完成过一次生产发布，无法可靠取得 PROD 正在运行的版本。发布一次后这里会显示它。' },
      prodRunning: true, latestPublish: null, publishing: false
    },
    status: { latest: null, publishing: false, prodRunning: true },
    records: [],
    conflict: pub('pub-9', 'building'),
    publishReply: { status: 200, body: { success: true, data: null } },
    recheckReply: { status: 200, body: { success: true, data: null } },
    checkoutReply: { status: 200, body: { success: true, data: { success: true, commitHash: 'abc1234', scope: 'repository', affects: 'all-apps', prodNeedsPublish: true } } },
    checkouts: [], publishPosts: [], rechecks: [],
    ...overrides
  };
}

/**
 * 启动一份构建产物（已登录），接口由 world 应答。返回 pg，另带 pg.seen：界面发出的请求（路径 + 查询参数 + 方法）。
 * harness 的 pg.calls 只保留路径，而搜索和分页要看查询参数，所以把界面的 fetch 再包一层记下来。
 */
async function open(world) {
  let lastUrl = '';
  const pg = await launch({ authenticated: true, reply: ctx => {
    const query = Object.fromEntries(new URLSearchParams(lastUrl.split('?')[1] || ''));
    const paging = () => ({ limit: parseInt(query.limit, 10) || 30, offset: parseInt(query.offset, 10) || 0 });
    if (ctx.path === '/api/git/versions') return json({ success: true, data: world.versions });
    if (ctx.path === '/api/git/commits') {
      const q = (query.q || '').toLowerCase();
      const all = world.commits.filter(c => !q || c.message.toLowerCase().includes(q));
      const { limit, offset } = paging();
      return json({ success: true, data: all.slice(offset, offset + limit), total: all.length, limit, offset, q: query.q || '' });
    }
    if (ctx.path === '/api/git/checkout' && ctx.method === 'POST') {
      world.checkouts.push(ctx.body);
      return json(world.checkoutReply.body, world.checkoutReply.status);
    }
    if (ctx.path === '/api/publish/status') return json({ success: true, data: world.status, statuses: STATUSES });
    if (ctx.path === '/api/publish/records') {
      const { limit, offset } = paging();
      return json({ success: true, data: world.records.slice(offset, offset + limit), total: world.records.length, limit, offset });
    }
    if (ctx.path === '/api/publish' && ctx.method === 'POST') {
      world.publishPosts.push(ctx.body);
      const reply = world.publishReply;
      // 服务端在重启容器之前就登记了记录：之后读到的状态就是它；409 时状态里是正在进行的那一次
      const data = reply.body && reply.body.data;
      if (reply.status === 200 && data) world.status = { latest: data, publishing: data.status === 'building', prodRunning: world.status.prodRunning };
      else if (reply.status === 409) world.status = { latest: world.conflict, publishing: true, prodRunning: world.status.prodRunning };
      return json(reply.body, reply.status);
    }
    if (ctx.path === '/api/publish/recheck' && ctx.method === 'POST') {
      world.rechecks.push(ctx.body);
      const reply = world.recheckReply;
      const data = reply.body && reply.body.data;
      if (reply.status === 200 && data) world.status = { latest: data, publishing: data.status === 'building', prodRunning: world.status.prodRunning };
      return json(reply.body, reply.status);
    }
    return undefined;
  } });
  const seen = [];
  const inner = pg.w.fetch;
  pg.w.fetch = (url, init) => {
    const full = String(url);
    lastUrl = full;
    seen.push({ path: full.split('?')[0], query: Object.fromEntries(new URLSearchParams(full.split('?')[1] || '')), method: (init && init.method) || 'GET' });
    return inner(url, init);
  };
  pg.seen = seen;
  return pg;
}

const count = (pg, path) => pg.seen.filter(s => s.path === path).length;

/** 打开 设置 → 版本与发布，返回这个面板的根元素（PC 布局下的那一份） */
async function openSection(pg) {
  const d = pg.w.document;
  const modal = () => {
    const h = [...d.querySelectorAll('h2')].find(x => x.textContent.trim() === '设置');
    return h ? h.parentElement.parentElement : null;
  };
  const gear = [...d.querySelectorAll('nav button')].find(b => b.querySelector('i.ph-gear-six'));
  if (!gear) return null;
  gear.click();
  await sleep(400);
  const navs = [...((modal() && modal().querySelectorAll('nav button')) || [])];
  const nav = navs.find(b => b.textContent.trim() === 'Git 版本管理') || navs.find(b => b.querySelector('i.ph-git-branch'));
  if (!nav) return null;
  nav.click();
  await sleep(700);
  const h = [...((modal() && modal().querySelectorAll('h3')) || [])].find(x => x.textContent.trim() === 'Git 版本管理');
  // 面板的根元素是标题所在的整个区块（标题外还有两层容器）
  return h ? h.closest('div.space-y-5') : null;
}

function closeSettings(pg) {
  const d = pg.w.document;
  const h = [...d.querySelectorAll('h2')].find(x => x.textContent.trim() === '设置');
  const x = h && [...h.parentElement.parentElement.querySelectorAll('button')].find(b => b.querySelector('i.ph-x'));
  if (x) x.click();
}

/** 服务端广播一条实时事件（投递给界面上所有的连接，只有发布状态的那一条会处理它） */
const broadcast = (pg, obj) => {
  const data = JSON.stringify(obj);
  for (const ws of pg.sockets) if (ws.onmessage) ws.onmessage({ data });
};

const note = (name, r, detail) => record(name, r.ok, detail);
const problems = pg => pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出';

/** 每一节单独隔离：某一节中途出错时记为失败，其余各节照常执行 */
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(label + '（这一节没有跑完）', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 260)); }
}

// ============================================================== 版本卡片
await section('版本卡片', async () => {
  const w = makeWorld();
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('版本/打开 Git 版本管理面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  note('版本/打开 Git 版本管理面板', { ok: count(pg, '/api/git/versions') >= 1 && count(pg, '/api/git/commits') >= 1 },
    `读取版本的请求 ${count(pg, '/api/git/versions')} 次、读取提交历史的请求 ${count(pg, '/api/git/commits')} 次`);

  const dev = root.querySelector('[data-testid="dev-version"]');
  const prod = root.querySelector('[data-testid="prod-version"]');
  const devText = dev ? dev.textContent : '';
  const prodText = prod ? prod.textContent : '';
  note('版本/DEV 显示当前提交、说明和未提交改动数', { ok: !!dev && devText.includes(short(24)) && devText.includes('改动 24') && devText.includes('工作区有 2 处未提交的改动') },
    `DEV 卡片文字=${JSON.stringify(devText.replace(/\s+/g, ' ').trim().slice(0, 120))}`);
  note('版本/PROD 取不到版本时写明原因、不显示猜测的提交号', { ok: !!prod && prodText.includes('无法可靠取得') && prodText.includes(w.versions.prod.reason) && !prodText.includes(short(24)) && !prod.querySelector('code') },
    `PROD 卡片文字=${JSON.stringify(prodText.replace(/\s+/g, ' ').trim().slice(0, 100))}；卡片里的提交号元素 ${prod ? prod.querySelectorAll('code').length : '?'} 个`);
  note('版本/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();

  // PROD 有发布记录：显示发布时构建的那个版本和它的来源
  const built = { reliable: true, commit: hex(20), shortCommit: short(20), date: '2026-12-14 13:42:10 +0000', message: 'feat: 登录页面 改动 20', dirtyCount: 0,
    publishedAt: '2026-12-19T07:00:00.000Z', publishStatus: 'success', source: '最近一次成功发布时构建的版本' };
  const base = makeWorld();
  const w2 = makeWorld({ versions: { ...base.versions, dev: { ...base.versions.dev, commit: hex(22), shortCommit: short(22), message: 'feat: 其他页面 改动 22' }, prod: built } });
  const pg2 = await open(w2);
  const root2 = await openSection(pg2);
  const card = root2 && root2.querySelector('[data-testid="prod-version"]');
  const text = card ? card.textContent : '';
  note('版本/PROD 有发布记录时显示发布构建的版本和来源', { ok: !!card && text.includes(short(20)) && text.includes('改动 20') && text.includes('最近一次成功发布时构建的版本') && !text.includes('无法可靠取得') },
    `PROD 卡片文字=${JSON.stringify(text.replace(/\s+/g, ' ').trim().slice(0, 120))}`);
  note('版本/DEV 与 PROD 版本不同时有说明', { ok: !!root2 && root2.textContent.includes('DEV 与 PROD 当前不是同一个版本') },
    root2 ? (root2.textContent.includes('DEV 与 PROD 当前不是同一个版本') ? '提示"发布后 PROD 才会更新到 DEV 现在的代码"' : '没有出现版本差异的说明') : '没有打开面板');
  note('版本/运行期间没有报错（PROD 有记录）', { ok: pg2.problems.length === 0 }, problems(pg2));
  pg2.close();
});

// ============================================================== 提交历史
await section('提交历史', async () => {
  const w = makeWorld();
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('提交历史/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  const rows = () => [...root.querySelectorAll('[data-testid="commit-row"]')];
  const pageText = () => { const el = root.querySelector('[data-testid="commits-page"]'); return el ? el.textContent.trim() : ''; };
  const lastCommitsQuery = () => { const s = pg.seen.filter(x => x.path === '/api/git/commits'); return s.length ? s[s.length - 1].query : {}; };

  const first = rows();
  const next = root.querySelector('[data-testid="commits-next"]'), prev = root.querySelector('[data-testid="commits-prev"]');
  const firstOk = first.length === 20 && first[0].textContent.includes('当前') && first[0].textContent.includes('作者0') && first[0].textContent.includes('改动 24')
    && root.textContent.includes('共 25 条') && pageText() === '第 1 / 2 页' && !!next && !next.disabled && !!prev && prev.disabled;
  next.click();
  await sleep(400); await flush(); await sleep(100);
  const second = rows();
  const q = lastCommitsQuery();
  note('提交历史/分页：第二页只取剩下的提交，页码与按钮状态随之变化', { ok: firstOk && second.length === 5 && second.every(r => !r.textContent.includes('当前')) && pageText() === '第 2 / 2 页' && next.disabled && !prev.disabled && q.offset === '20' && q.limit === '20' && !q.q },
    `第一页 ${first.length} 条（共 ${25} 条，页码"${pageText()}"）；点"下一页"后的请求 limit=${JSON.stringify(q.limit)} offset=${JSON.stringify(q.offset)}；第二页 ${second.length} 条`);
  prev.click();
  await sleep(400); await flush(); await sleep(100);

  type(pg, '[data-testid="commit-search"]', '登');
  await sleep(120);
  type(pg, '[data-testid="commit-search"]', '登录');
  const before = count(pg, '/api/git/commits');
  await sleep(150);                                   // 距最后一次输入 150 毫秒：还不到 300 毫秒
  const early = count(pg, '/api/git/commits') - before;
  await sleep(500); await flush(); await sleep(100);
  const searched = pg.seen.filter(s => s.path === '/api/git/commits' && s.query.q).map(s => s.query);
  const hit = rows();
  note('提交历史/搜索：停止输入 300 毫秒后才发请求，从第一页开始，只列出匹配的提交', { ok: early === 0 && searched.length === 1 && searched[0].q === '登录' && searched[0].offset === '0' && hit.length === 5 && hit.every(r => r.textContent.includes('登录页面')) && root.textContent.includes('匹配 5 条') },
    `输入过程中提前发出的请求数=${early}；带搜索词的请求=${JSON.stringify(searched)}；结果 ${hit.length} 条`);

  type(pg, '[data-testid="commit-search"]', '不存在的关键词');
  await sleep(600); await flush(); await sleep(100);
  note('提交历史/没有匹配的提交时有提示', { ok: rows().length === 0 && root.textContent.includes('没有匹配"不存在的关键词"的提交') },
    `结果 ${rows().length} 条；面板文字里${root.textContent.includes('没有匹配') ? '有' : '没有'}"没有匹配"的提示`);

  root.querySelector('[data-testid="commit-search-clear"]').click();
  await sleep(600); await flush(); await sleep(100);
  note('提交历史/清除搜索后恢复完整列表', { ok: rows().length === 20 && !('q' in lastCommitsQuery()) && pageText() === '第 1 / 2 页' },
    `结果 ${rows().length} 条；最后一次请求的查询参数=${JSON.stringify(lastCommitsQuery())}；页码"${pageText()}"`);
  note('提交历史/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

// ============================================================== 整体回退
await section('整体回退', async () => {
  const w = makeWorld();
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('整体回退/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  const d = pg.w.document;
  const dialog = () => d.querySelector('[data-testid="rollback-dialog"]');
  const message = () => { const el = root.querySelector('[data-testid="git-message"]'); return el ? el.textContent : ''; };
  const reads0 = { commits: count(pg, '/api/git/commits'), versions: count(pg, '/api/git/versions') };

  const button = root.querySelector('[data-testid="rollback-button"]');      // 列表里第一条不是当前版本的提交
  if (!button) return note('整体回退/历史提交上有回退入口', { ok: false }, '非当前版本的提交旁边没有"整体回退"按钮');
  const hash = button.dataset.hash;
  const commit = w.commits.find(c => c.hash === hash).commit;
  note('整体回退/历史提交上有回退入口，当前版本没有', { ok: !root.querySelector(`[data-testid="rollback-button"][data-hash="${w.commits[0].hash}"]`) && root.textContent.includes('不支持只回退单个项目') },
    `当前版本（${w.commits[0].hash}）旁边${root.querySelector(`[data-testid="rollback-button"][data-hash="${w.commits[0].hash}"]`) ? '有' : '没有'}回退按钮；面板上有"不支持只回退单个项目"的说明=${root.textContent.includes('不支持只回退单个项目')}`);

  // 第一步：说明影响范围
  button.click(); await flush(); await sleep(50);
  const s1 = dialog();
  const t1 = s1 ? s1.textContent : '';
  note('整体回退/第一步说明这是影响全部应用的整体回退', { ok: !!s1 && s1.dataset.step === '1' && t1.includes(hash) && t1.includes('整体回退') && t1.includes('会影响全部应用') && t1.includes('不支持只回退单个项目') && t1.includes('PROD') && w.checkouts.length === 0 },
    `确认框=${s1 ? '第 ' + s1.dataset.step + ' 步' : '没有出现'}；提交号 ${hash}=${t1.includes(hash)}；提到"整体回退"=${t1.includes('整体回退')}、"会影响全部应用"=${t1.includes('会影响全部应用')}、"不支持只回退单个项目"=${t1.includes('不支持只回退单个项目')}、PROD=${t1.includes('PROD')}；此时发出的回退请求=${w.checkouts.length} 个`);

  // 取消：不发请求
  s1.querySelector('[data-testid="rollback-cancel"]').click(); await flush(); await sleep(50);
  const cancelled = !dialog() && w.checkouts.length === 0;

  // 继续 → 第二步：仍然不发请求
  button.click(); await flush();
  dialog().querySelector('[data-testid="rollback-next"]').click(); await flush(); await sleep(50);
  const s2 = dialog();
  const t2 = s2 ? s2.textContent : '';
  const step2 = !!s2 && s2.dataset.step === '2' && t2.includes('再次确认') && t2.includes('全部应用') && t2.includes(hash) && w.checkouts.length === 0;
  note('整体回退/取消不发请求；第二步再次确认之前也不发请求', { ok: cancelled && step2 },
    `第一步点取消后确认框已关闭=${cancelled}；继续后确认框=${s2 ? '第 ' + s2.dataset.step + ' 步' : '没有出现'}，文字里有"再次确认"=${t2.includes('再次确认')}、"全部应用"=${t2.includes('全部应用')}；此时发出的回退请求=${w.checkouts.length} 个`);

  // 第二步确认之后才提交
  s2.querySelector('[data-testid="rollback-confirm"]').click();
  await sleep(500); await flush(); await sleep(150);
  let sent = null;
  try { sent = w.checkouts.length === 1 ? JSON.parse(w.checkouts[0]) : null; } catch { /* 请求体不是 JSON */ }
  const done = message();
  note('整体回退/第二次确认后才提交，并显示新提交号、刷新历史与版本', { ok: !!sent && sent.hash === commit && Object.keys(sent).length === 1 && !dialog() && done.includes(`已整体回退到 ${hash}`) && done.includes('abc1234') && done.includes('PROD') && count(pg, '/api/git/commits') > reads0.commits && count(pg, '/api/git/versions') > reads0.versions },
    `回退请求的请求体=${JSON.stringify(sent)}（应为该提交的完整提交号 ${commit}）；确认框已关闭=${!dialog()}；界面提示=${JSON.stringify(done.slice(0, 90))}；之后重新读取提交历史 ${count(pg, '/api/git/commits') - reads0.commits} 次、版本 ${count(pg, '/api/git/versions') - reads0.versions} 次`);

  // 失败：显示原因
  w.checkoutReply = { status: 500, body: { success: false, error: 'Git repository not initialized' } };
  button.click(); await flush();
  dialog().querySelector('[data-testid="rollback-next"]').click(); await flush();
  dialog().querySelector('[data-testid="rollback-confirm"]').click();
  await sleep(500); await flush(); await sleep(100);
  note('整体回退/失败时显示原因', { ok: w.checkouts.length === 2 && !dialog() && message().includes('回退失败') && message().includes('Git repository not initialized') },
    `一共发出 ${w.checkouts.length} 个回退请求；界面提示=${JSON.stringify(message().slice(0, 90))}`);
  note('整体回退/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

// ============================================================== 发布到生产环境
await section('发布到生产环境', async () => {
  const done1 = pub('pub-1', 'success');
  const broken = pub('pub-0', 'degraded', {
    reason: '[错误] 前端构建失败，退出码: 1',
    detail: '前端构建没有通过，生产容器已改用开发模式启动（Vite + 后端），对外只暴露后端端口，页面无法正常打开。请根据生产容器日志修复后重新发布。',
    dirtyCount: 3, dirtyLabel: '发布时工作区有 3 处未提交的改动', durationMs: 21000
  });
  const building = pub('pub-2', 'building', { dirtyCount: 3, dirtyLabel: '发布时工作区有 3 处未提交的改动' });
  const w = makeWorld({ records: [done1, broken], publishReply: { status: 200, body: { success: true, data: building } } });
  w.status = { latest: done1, publishing: false, prodRunning: true };
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('发布/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  const confirms = [];
  pg.w.confirm = (msg) => { confirms.push(String(msg)); return true; };
  const row = id => root.querySelector(`[data-testid="publish-record"][data-id="${id}"]`);
  const button = () => root.querySelector('[data-testid="publish-button"]');

  const initial = !button().disabled && button().textContent.includes('发布到生产环境')
    && !!row('pub-1') && row('pub-1').dataset.status === 'success' && row('pub-1').textContent.includes('耗时 1 分 05 秒')
    && !!row('pub-0') && row('pub-0').textContent.includes(LABEL.degraded) && row('pub-0').textContent.includes('[错误] 前端构建失败，退出码: 1')
    && row('pub-0').textContent.includes('发布时工作区有 3 处未提交的改动') && row('pub-0').textContent.includes('耗时 21 秒')
    && count(pg, '/api/publish/status') >= 1;
  note('发布/记录列表如实显示每次发布的状态、耗时、失败原因', { ok: initial },
    `记录 ${root.querySelectorAll('[data-testid="publish-record"]').length} 条；成功记录的文字=${JSON.stringify((row('pub-1') ? row('pub-1').textContent : '').replace(/\s+/g, ' ').trim().slice(0, 70))}；` +
    `构建失败记录的文字=${JSON.stringify((row('pub-0') ? row('pub-0').textContent : '').replace(/\s+/g, ' ').trim().slice(0, 110))}`);

  const sockets0 = pg.sockets.length;
  const versions0 = count(pg, '/api/git/versions');
  button().click();
  await sleep(600); await flush(); await sleep(100);
  const during = !!(button() && button().disabled && button().textContent.includes('发布中'))
    && !!row('pub-2') && row('pub-2').dataset.status === 'building' && row('pub-2').textContent.includes(LABEL.building)
    && pg.sockets.length > sockets0 && w.publishPosts.length === 1;
  note('发布/发起后显示真实的"构建中"并禁用按钮', { ok: during && confirms.length === 1 && confirms[0].includes('生产环境') },
    `确认提示=${confirms.length ? JSON.stringify(confirms[0].slice(0, 40)) + '…' : '没有出现'}；发布请求 ${w.publishPosts.length} 个；按钮=${button() ? JSON.stringify(button().textContent.trim()) + (button().disabled ? '（已禁用）' : '（可点）') : '不存在'}；` +
    `pub-2 的状态=${row('pub-2') ? row('pub-2').dataset.status : '没有显示'}；新建的实时连接 ${pg.sockets.length - sockets0} 条`);

  // 服务端广播最终结果
  const finished = pub('pub-2', 'success', { dirtyCount: 3, dirtyLabel: '发布时工作区有 3 处未提交的改动' });
  w.status = { latest: finished, publishing: false, prodRunning: true };
  w.records = [finished, done1, broken];
  broadcast(pg, { type: 'publish_updated', record: finished });
  await sleep(700); await flush(); await sleep(300);
  const after = !!(button() && !button().disabled) && !!row('pub-2') && row('pub-2').dataset.status === 'success' && row('pub-2').textContent.includes(LABEL.success)
    && count(pg, '/api/git/versions') > versions0;
  const settled = count(pg, '/api/publish/status');
  await sleep(4700);                                   // 超过一个轮询间隔
  note('发布/收到最终结果后显示结果，并停止轮询、关闭实时连接', { ok: after && count(pg, '/api/publish/status') === settled && pg.sockets.slice(sockets0).every(s => s.readyState === 3) },
    `pub-2 的状态=${row('pub-2') ? row('pub-2').dataset.status : '没有显示'}；按钮=${button() && button().disabled ? '仍禁用' : '恢复可点'}；结束后重新读取版本 ${count(pg, '/api/git/versions') - versions0} 次；` +
    `再等 4.7 秒期间额外的状态读取 ${count(pg, '/api/publish/status') - settled} 次；发布用的实时连接状态=${pg.sockets.slice(sockets0).map(s => s.readyState).join(',') || '无'}（3 = 已关闭）`);
  note('发布/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

await section('发布（已有发布在进行）', async () => {
  const done = pub('pub-1', 'success');
  const w = makeWorld({ records: [done], publishReply: { status: 409, body: { success: false, error: '已有一次发布正在进行，请等它结束' } } });
  w.status = { latest: done, publishing: false, prodRunning: true };
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('发布 409/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  pg.w.confirm = () => true;
  root.querySelector('[data-testid="publish-button"]').click();
  await sleep(600); await flush(); await sleep(100);
  const error = root.querySelector('[data-testid="publish-error"]');
  const button = root.querySelector('[data-testid="publish-button"]');
  note('发布 409/已有发布在进行时显示服务端给出的原因', { ok: !!error && error.textContent.includes('已有一次发布正在进行，请等它结束') && w.publishPosts.length === 1 && !!button && button.disabled && !!root.querySelector('[data-testid="publish-record"][data-id="pub-9"][data-status="building"]') },
    `发布请求 ${w.publishPosts.length} 个；界面提示=${error ? JSON.stringify(error.textContent.trim()) : '没有出现'}；按钮=${button && button.disabled ? '已禁用' : '仍可点'}；正在进行的那次发布（pub-9）${root.querySelector('[data-testid="publish-record"][data-id="pub-9"]') ? '已显示' : '没有显示'}`);
  note('发布 409/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

await section('发布（重新检查与加载更多）', async () => {
  const pending = pub('pub-3', 'timeout', {
    reason: '在 5 分钟内没有看到启动完成的标志',
    detail: '构建通常在一分钟左右完成。请查看生产容器日志确认实际情况，必要时重新发布。', durationMs: 300000
  });
  const older = Array.from({ length: 11 }, (_, i) => pub('old-' + i, 'success', { startedAt: `2026-12-18T0${i}:00:00.000Z` }));
  const fixed = pub('pub-3', 'success', { durationMs: 70000, finishedAt: '2026-12-19T09:30:00.000Z' });
  const w = makeWorld({ records: [pending, ...older], recheckReply: { status: 200, body: { success: true, data: fixed } } });
  w.status = { latest: pending, publishing: false, prodRunning: true };
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('发布记录/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  const rowsN = () => root.querySelectorAll('[data-testid="publish-record"]').length;
  const row3 = () => root.querySelector('[data-testid="publish-record"][data-id="pub-3"]');

  const shown = !!row3() && row3().dataset.status === 'timeout' && row3().textContent.includes(LABEL.timeout) && row3().textContent.includes('5 分钟内没有看到启动完成的标志')
    && row3().textContent.includes('构建通常在一分钟左右完成') && rowsN() === 10 && root.textContent.includes('12 条') && !!root.querySelector('[data-testid="records-more"]');
  root.querySelector('[data-testid="records-more"]').click();
  await sleep(400); await flush(); await sleep(100);
  const moreQuery = pg.seen.filter(s => s.path === '/api/publish/records').slice(-1)[0].query;
  note('发布记录/显示全部原因，并可加载更早的记录', { ok: shown && rowsN() === 12 && moreQuery.offset === '10' && !root.querySelector('[data-testid="records-more"]') },
    `最初显示 ${shown ? 10 : '?'} 条（共 ${12} 条）；点"加载更早的记录"后的请求 offset=${JSON.stringify(moreQuery.offset)}；之后 ${rowsN()} 条`);

  root.querySelector('[data-testid="publish-recheck"]').click();
  await sleep(600); await flush(); await sleep(100);
  note('发布记录/结果未确认的记录可以重新检查', { ok: w.rechecks.length === 1 && JSON.parse(w.rechecks[0]).id === 'pub-3' && !!row3() && row3().dataset.status === 'success' && row3().textContent.includes('耗时 1 分 10 秒') && !root.querySelector('[data-testid="publish-recheck"]') },
    `重新检查的请求=${JSON.stringify(w.rechecks)}；pub-3 之后的状态=${row3() ? row3().dataset.status : '没有显示'}；面板上剩余的"重新检查"按钮 ${root.querySelectorAll('[data-testid="publish-recheck"]').length} 个`);
  note('发布记录/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

// ============================================================== 轮询
await section('发布状态轮询', async () => {
  const building = pub('pub-5', 'building');
  const w = makeWorld({ records: [building] });
  w.status = { latest: building, publishing: true, prodRunning: true };      // 例如在另一个窗口里发起的发布
  const pg = await open(w);
  const root = await openSection(pg);
  if (!root) return note('轮询/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  const button = root.querySelector('[data-testid="publish-button"]');
  const state = () => { const el = root.querySelector('[data-testid="publish-record"][data-id="pub-5"]'); return el ? el.dataset.status : 'none'; };
  const opened = state() === 'building' && !!button && button.disabled;
  const c0 = count(pg, '/api/publish/status');
  await sleep(4500);                                   // 一个轮询间隔
  const polled = count(pg, '/api/publish/status') - c0;
  const finished = pub('pub-5', 'success', { durationMs: 80000 });
  w.status = { latest: finished, publishing: false, prodRunning: true };
  w.records = [finished];
  let final = false;
  for (let i = 0; i < 120 && !final; i++) { await sleep(50); final = state() === 'success'; }
  await sleep(300);
  const settled = count(pg, '/api/publish/status');
  await sleep(4700);
  note('轮询/没有实时事件时按间隔读取状态，结束后停止轮询', { ok: opened && polled >= 1 && final && count(pg, '/api/publish/status') === settled && !!button && !button.disabled },
    `打开时状态=${opened ? '构建中（按钮已禁用）' : state()}；4.5 秒内的状态读取 ${polled} 次；状态变为最终结果=${final}（此时按钮${button && button.disabled ? '仍禁用' : '恢复可点'}）；再等 4.7 秒期间额外的状态读取 ${count(pg, '/api/publish/status') - settled} 次`);
  note('轮询/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

await section('关闭设置后停止跟踪', async () => {
  const building = pub('pub-6', 'building');
  const w = makeWorld({ records: [building] });
  w.status = { latest: building, publishing: true, prodRunning: true };
  const pg = await open(w);
  // 首页（应用与项目）自己也会跟踪发布状态，用来显示发布结果：先离开它，这一节只看设置面板
  const chatLink = pg.w.document.querySelector('a[href="/chat"]');
  if (chatLink) { chatLink.click(); await sleep(600); }
  const sockets0 = pg.sockets.length;
  const root = await openSection(pg);
  if (!root) return note('离开/打开面板', { ok: false }, '设置弹窗里没有找到"Git 版本管理"');
  await sleep(300);
  const own = () => pg.sockets.slice(sockets0);
  const tracking = own().length >= 1;
  const c0 = count(pg, '/api/publish/status');
  closeSettings(pg);
  await sleep(200); await flush(); await sleep(100);
  const gone = !pg.w.document.querySelector('[data-testid="publish-button"]');
  await sleep(4700);
  note('离开/关闭设置面板后不再轮询、实时连接已关闭', { ok: tracking && gone && count(pg, '/api/publish/status') === c0 && own().every(s => s.readyState === 3) },
    `发布进行中建立的面板专用连接 ${own().length} 条；关闭设置后面板已卸载=${gone}；关闭后 4.7 秒内的状态读取 ${count(pg, '/api/publish/status') - c0} 次；这些连接的状态=${own().map(s => s.readyState).join(',') || '无'}（3 = 已关闭）`);
  note('离开/运行期间没有报错', { ok: pg.problems.length === 0 }, problems(pg));
  pg.close();
});

finish();
