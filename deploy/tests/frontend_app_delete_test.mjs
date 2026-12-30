#!/usr/bin/env node
/**
 * 删除应用对话框的测试（TASK-11-FINAL）—— 在 jsdom 里启动“构建出的前端”，接口请求换成由脚本控制的替身。
 *
 * 被测对象：control/frontend/src/components/AppDeleteModal.vue 与 CollectionView.vue 里的删除入口。
 * 这不是浏览器测试：能证明的是界面操作走通了、发出了什么请求、渲染出什么 DOM；页面观感另由真实浏览器截图确认。
 *
 *   Z1  菜单里的“删除应用”打开对话框；两种方式的说明如实；关掉对话框不发任何请求
 *   Z2  仅移除控制台登记：确认之后只调用原有的 DELETE /api/pages/:id，列表刷新，页头说明结果
 *   Z3  仅移除登记没有成功：留在对话框里说明原因，应用还在列表里，没有未处理的异常
 *   Z4  彻底删除：先读取影响范围并逐项显示；没有勾选“我已看清”时确认按钮不可用；这时不发任何删除请求
 *   Z5  确认彻底删除：带着影响范围里的 token 调用 purge；列表与项目刷新，页头说明删了什么、怎么回退
 *   Z6  现在不能彻底删除（原因列表）：说明原因，不能确认，可以改为仅移除登记
 *   Z7  影响范围没有读到：说明原因，可以重新读取
 *   Z8  代码在确认期间有了变化（409）：说明要重新查看，不能直接再提交
 *   Z9  彻底删除没有成功、已经恢复：说明原因和“已恢复”，应用还在
 *   Z10 自动恢复没有完成：醒目的警示与服务端给出的说明
 *   Z11 生产环境没有重新发布成功 / 没有在运行 / 提交里带上了别的改动：分别如实提示
 *   Z12 删除之后：已经不存在的项目不再作为筛选条件（顶栏回到“全部项目”）
 *   Z13 手机宽度下对话框可以操作
 *
 * 用法见 deploy/tests/markdown_xss_test.sh（第 11 个脚本）。
 */
import { launch, sleep, record, finish } from './frontend_harness.mjs';

const AT = '2026-12-28T12:00:00.000Z';
const P1 = 'page-1', P2 = 'page-2', PROJ = 'proj-1';
const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const pageRow = (id, title, route, extra = {}) => ({ id, title, route_path: route, description: '', status: 'active', created_at: AT, updated_at: AT, app_project_id: null, ...extra });

const PLAN = {
  ok: true, reasons: [], token: 'token-abc123', busy: false,
  page: { id: P1, title: '直播大厅', route_path: '/live' },
  repo: { clean: true, head: '041704c' },
  will: {
    frontendFiles: ['frontend/src/views/live/index.vue', 'frontend/src/views/live/api.js'],
    backendFiles: ['server/routes/live/index.js'],
    apis: ['GET /api/live/rooms', 'POST /api/live/rooms'],
    registrations: [{ file: 'frontend/src/router/index.js', what: '移除路由 /live' }, { file: 'server/index.js', what: '移除这组后端接口的 import 与 app.use 登记' }],
    icon: 'frontend/public/pwa-icons/page-1.png',
    total: 4,
    data: []                   // 业务数据文件（TASK-11-CLOSE）：默认这份影响范围里没有
  },
  keep: { shared: ['frontend/src/components/Shared.vue'], uncertain: [{ file: 'server/data/live.json', why: '这个应用的后端代码里按文件名引用了它，可能是它的业务数据；不自动删除' }] },
  limits: ['只删除能证明独占的文件。']
};
const PURGED = { commit: 'abc1234', removed: { frontend: 2, backend: 1, icon: true }, extraInCommit: [], publish: 'started', publishNote: '' };

/** 模拟的控制台数据与各接口的行为 */
const world = (extra = {}) => ({
  projects: [{ id: PROJ, name: '直播项目', description: '', app_count: 1, conversation_count: 0, apps: [{ id: P1 }] }],
  pages: [pageRow(P1, '直播大厅', '/live', { app_project_id: PROJ }), pageRow(P2, '待办事项', '/todo-list')],
  plan: PLAN,                    // GET removal-plan 的应答（{ status, body } 表示失败应答；'throw' 表示请求没有发出去）
  purge: PURGED,                 // POST purge 的应答
  unregister: null,              // DELETE /api/pages/:id 的失败方式
  plans: 0, purges: 0, unregisters: 0, listReads: 0, projectReads: 0,
  ...extra
});

function serve(w) {
  return (ctx) => {
    const q = ctx;
    if (q.path === '/api/pages' && ctx.method === 'GET') { w.listReads++; return json({ success: true, data: w.pages }); }
    if (q.path === '/api/app-projects') { w.projectReads++; return json({ success: true, data: w.projects }); }
    if (q.path === '/api/app/status') return json({ success: true, data: { frontend: { running: true } } });
    if (q.path === '/api/app-prod/status') return json({ success: true, data: { running: true } });
    if (q.path === `/api/pages/${P1}/removal-plan`) {
      w.plans++;
      if (w.plan === 'throw') return { netfail: true };
      if (w.plan && w.plan.status) return json(w.plan.body, w.plan.status);
      return json({ success: true, data: w.plan });
    }
    if (q.path === `/api/pages/${P1}/purge` && ctx.method === 'POST') {
      w.purges++;
      w.lastPurgeBody = ctx.body;
      if (w.purge === 'throw') return { netfail: true };
      if (w.purge && w.purge.status) return json(w.purge.body, w.purge.status);
      w.pages = w.pages.filter((p) => p.id !== P1);
      w.projects = w.projects.map((p) => ({ ...p, apps: p.apps.filter((a) => a.id !== P1), app_count: p.apps.filter((a) => a.id !== P1).length }));
      return json({ success: true, data: w.purge });
    }
    if (q.path === `/api/pages/${P1}` && ctx.method === 'DELETE') {
      w.unregisters++;
      if (w.unregister === 'throw') return { netfail: true };
      if (w.unregister && w.unregister.status) return json(w.unregister.body, w.unregister.status);
      w.pages = w.pages.filter((p) => p.id !== P1);
      w.projects = w.projects.map((p) => ({ ...p, apps: p.apps.filter((a) => a.id !== P1), app_count: p.apps.filter((a) => a.id !== P1).length }));
      return json({ success: true });
    }
    return undefined;            // 其余接口走替身的默认应答
  };
}

async function open(opts = {}) {
  const w = opts.world || world();
  const pg = await launch({ authenticated: true, ...opts, world: undefined, reply: serve(w) });
  pg.world = w;
  await sleep(700);
  return pg;
}
const note = (name, r, detail) => record(name, r.ok, detail !== undefined ? detail : r.detail);
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 300)); }
}
const doc = (pg) => pg.w.document;
const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const modal = (pg) => doc(pg).querySelector('[data-testid="app-delete-modal"]');
const inModal = (pg, sel) => modal(pg) && modal(pg).querySelector(sel);
const pageRows = (pg) => [...doc(pg).querySelectorAll('.app-row[data-page-id]')].map((e) => e.getAttribute('data-page-id')).sort();
const calls = (pg, path, method) => pg.calls.filter((c) => c.url === path && c.method === method);
const banner = (pg) => text(doc(pg).querySelector('[data-testid="delete-app-banner"]'));
const topProject = (pg) => text(doc(pg).querySelector('[data-testid="topbar-project"]'));
const listed = (pg) => [...doc(pg).querySelectorAll('[data-testid="page-menu-dropdown"] .menu-item')].map((b) => text(b));

/** 从应用菜单里的“删除应用”打开对话框 */
async function openDelete(pg, id = P1) {
  doc(pg).querySelector(`[data-testid="page-menu-${id}"]`)?.click(); await sleep(300);
  const item = [...doc(pg).querySelectorAll('[data-testid="page-menu-dropdown"] .menu-item')].find((b) => text(b) === '删除应用');
  if (item) item.click();
  await sleep(400);
  return !!modal(pg);
}
const choose = async (pg, mode) => { inModal(pg, `[data-testid="app-delete-mode-${mode}"] input`)?.click(); await sleep(200); };
const tap = async (pg, sel, wait = 600) => { const b = inModal(pg, sel); if (b) b.click(); await sleep(wait); return !!b; };
const disabled = (pg, sel) => !!inModal(pg, sel)?.disabled;

// ============================================================== Z1 打开对话框
await section('Z1 打开对话框', async () => {
  const w = world();
  const pg = await open({ world: w });
  const opened = await openDelete(pg);
  const m = modal(pg);
  note('Z1 菜单里的“删除应用”打开对话框', { ok: opened && text(m).includes('直播大厅') && text(m).includes('/live') },
    `对话框=${opened}；标题里有应用名称与路由=${m ? text(m.querySelector('.modal-head')) : ''}`);
  const body = text(m);
  note('Z1 两种方式的说明如实', { ok: text(inModal(pg, '[data-testid="app-delete-mode-unregister"]')).includes('代码、页面和接口都保留')
      && text(inModal(pg, '[data-testid="app-delete-mode-purge"]')).includes('独占的代码、接口和图标') && body.includes('不会删除历史对话')
      && !body.includes('应用代码会从代码卷里删除，无法恢复') },
    `仅移除登记=${text(inModal(pg, '[data-testid="app-delete-mode-unregister"]'))}；彻底删除=${text(inModal(pg, '[data-testid="app-delete-mode-purge"]'))}`);
  note('Z1 默认选中的是不动代码的方式', { ok: inModal(pg, '[data-testid="app-delete-mode-unregister"] input')?.checked === true && inModal(pg, '[data-testid="app-delete-mode-purge"] input')?.checked === false },
    `仅移除登记=${inModal(pg, '[data-testid="app-delete-mode-unregister"] input')?.checked}；彻底删除=${inModal(pg, '[data-testid="app-delete-mode-purge"] input')?.checked}`);
  const nextLabel = text(inModal(pg, '[data-testid="app-delete-next"]'));
  await choose(pg, 'purge');
  const purgeLabel = text(inModal(pg, '[data-testid="app-delete-next"]'));
  note('Z1 按钮写明下一步是什么：选彻底删除时是“查看影响范围”，不会直接删除', { ok: nextLabel === '继续' && purgeLabel === '查看影响范围' && w.purges === 0 }, `仅移除登记时="${nextLabel}"；彻底删除时="${purgeLabel}"；彻底删除请求=${w.purges}`);
  // 关掉对话框：三种方式都不发请求
  await tap(pg, '[data-testid="app-delete-close"]', 300);
  const closedByX = !modal(pg);
  await openDelete(pg); await tap(pg, '[data-testid="app-delete-cancel"]', 300);
  const closedByCancel = !modal(pg);
  await openDelete(pg); doc(pg).dispatchEvent(new pg.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(300);
  const closedByEsc = !modal(pg);
  note('Z1 关掉对话框不发送任何请求', { ok: closedByX && closedByCancel && closedByEsc && w.plans === 0 && w.purges === 0 && w.unregisters === 0 && same(pageRows(pg), [P1, P2]) },
    `关闭按钮=${closedByX}；取消=${closedByCancel}；Esc=${closedByEsc}；影响范围请求=${w.plans}；彻底删除请求=${w.purges}；移除登记请求=${w.unregisters}；列表=${JSON.stringify(pageRows(pg))}`);
  note('Z1 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
  await pg.close();
});
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ============================================================== Z2–Z3 仅移除登记
await section('Z2 仅移除控制台登记', async () => {
  const w = world();
  const pg = await open({ world: w });
  await openDelete(pg);
  await tap(pg, '[data-testid="app-delete-next"]');
  const explained = text(inModal(pg, '[data-testid="app-delete-unregister-note"]'));
  note('Z2 确认之前说明移除之后的情况', { ok: explained.includes('代码、页面和接口都还在') && explained.includes('不会自动登记回来') && w.unregisters === 0 }, `说明="${explained.slice(0, 120)}"；这时还没有发送请求=${w.unregisters === 0}`);
  const readsBefore = w.listReads;
  await tap(pg, '[data-testid="app-delete-confirm-unregister"]');
  const sent = calls(pg, `/api/pages/${P1}`, 'DELETE');
  note('Z2 确认之后只调用原有的移除登记接口', { ok: sent.length === 1 && w.plans === 0 && w.purges === 0 && w.unregisters === 1,
    detail: `移除登记请求=${sent.length}；影响范围请求=${w.plans}；彻底删除请求=${w.purges}` });
  const b = banner(pg);
  note('Z2 应用从列表里消失、列表重新读取、页头说明结果', { ok: !modal(pg) && same(pageRows(pg), [P2]) && w.listReads > readsBefore && b.includes('已移除「直播大厅」的登记') && b.includes('代码、页面和接口都还在') && b.includes('历史对话保留'),
    detail: `对话框已关闭=${!modal(pg)}；列表=${JSON.stringify(pageRows(pg))}；页头提示="${b}"` });
  await pg.close();
});

await section('Z3 仅移除登记没有成功', async () => {
  const w = world({ unregister: 'throw' });
  const pg = await open({ world: w });
  await openDelete(pg);
  await tap(pg, '[data-testid="app-delete-next"]');
  await tap(pg, '[data-testid="app-delete-confirm-unregister"]');
  const err = text(inModal(pg, '[data-testid="app-delete-error"]'));
  note('Z3 没有成功时留在对话框里说明原因，应用还在列表里', { ok: !!modal(pg) && err.includes('移除登记没有成功') && err.includes('连不上控制台') && same(pageRows(pg), [P1, P2]) && !doc(pg).querySelector('[data-testid="delete-app-banner"]'),
    detail: `对话框还在=${!!modal(pg)}；说明="${err}"；列表=${JSON.stringify(pageRows(pg))}` });
  note('Z3 没有留下未处理的异常', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  // 返回之后换一种方式
  await tap(pg, '[data-testid="app-delete-back"]', 300);
  note('Z3 可以返回重新选择', { ok: !!inModal(pg, '[data-testid="app-delete-mode-purge"]') && !inModal(pg, '[data-testid="app-delete-error"]') });
  await pg.close();
});

// ============================================================== Z4–Z5 彻底删除
async function goPlan(pg) {
  await openDelete(pg);
  await choose(pg, 'purge');
  await tap(pg, '[data-testid="app-delete-next"]');
  await sleep(300);
}

await section('Z4 彻底删除：先看影响范围', async () => {
  const w = world();
  const pg = await open({ world: w });
  await goPlan(pg);
  const m = modal(pg);
  const body = text(m);
  const shown = {
    count: text(inModal(pg, '[data-testid="app-delete-summary"]')),
    files: [...m.querySelectorAll('[data-testid="app-delete-files"] li')].map(text),
    apis: [...m.querySelectorAll('[data-testid="app-delete-apis"] li')].map(text),
    registrations: [...m.querySelectorAll('[data-testid="app-delete-registrations"] li')].map(text),
    keep: text(inModal(pg, '[data-testid="app-delete-keep"]'))
  };
  note('Z4 读取影响范围并显示文件数、文件、接口', { ok: w.plans === 1 && shown.count.includes('4') && shown.count.includes('前端 2 个') && shown.count.includes('后端 1 个') && shown.count.includes('图标 1 个')
      && same(shown.files, [...PLAN.will.frontendFiles, ...PLAN.will.backendFiles, PLAN.will.icon]) && same(shown.apis, PLAN.will.apis) },
    `请求=${w.plans}；摘要="${shown.count}"；文件=${shown.files.length} 个；接口=${shown.apis.length} 个`);
  note('Z4 显示将改写的登记、保留的内容与不自动删除的项', { ok: shown.registrations.length === 2 && shown.registrations[0].includes('frontend/src/router/index.js') && shown.registrations[0].includes('移除路由 /live')
      && shown.keep.includes('历史对话') && shown.keep.includes('共用的文件 1 个') && shown.keep.includes('server/data/live.json') && shown.keep.includes('不自动删除') && body.includes('发布与版本') && body.includes('回退') },
    `登记=${JSON.stringify(shown.registrations)}；保留="${shown.keep.slice(0, 160)}"`);
  const acked = inModal(pg, '[data-testid="app-delete-ack-input"]');
  const confirm = inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  note('Z4 没有勾选“我已看清”时确认按钮不可用，也不发删除请求', { ok: acked?.checked === false && confirm?.disabled === true && confirm?.textContent.includes('确认彻底删除（4 个文件）') && w.purges === 0 && w.unregisters === 0,
    detail: `勾选=${acked?.checked}；按钮不可用=${confirm?.disabled}；按钮文字="${text(confirm)}"；彻底删除请求=${w.purges}；移除登记请求=${w.unregisters}` });
  acked.click(); await sleep(200);
  note('Z4 勾选之后才可以确认', { ok: acked.checked === true && confirm.disabled === false && w.purges === 0, detail: `勾选=${acked.checked}；按钮不可用=${confirm.disabled}；请求=${w.purges}` });
  note('Z4 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  await pg.close();
});

await section('Z5 确认彻底删除', async () => {
  const w = world();
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  const readsBefore = w.listReads, projBefore = w.projectReads;
  await tap(pg, '[data-testid="app-delete-confirm-purge"]');
  const sent = calls(pg, `/api/pages/${P1}/purge`, 'POST');
  const body = sent[0] ? JSON.parse(sent[0].body || '{}') : null;
  note('Z5 带着影响范围里的 token 调用彻底删除', { ok: sent.length === 1 && body && body.token === PLAN.token && w.purges === 1 && w.unregisters === 0,
    detail: `彻底删除请求=${sent.length}；请求体=${JSON.stringify(body)}；移除登记请求=${w.unregisters}` });
  const b = banner(pg);
  note('Z5 应用从列表里消失、应用与项目列表重新读取', { ok: !modal(pg) && same(pageRows(pg), [P2]) && w.listReads > readsBefore && w.projectReads > projBefore,
    detail: `对话框已关闭=${!modal(pg)}；列表=${JSON.stringify(pageRows(pg))}；应用列表读取 ${readsBefore} → ${w.listReads}；项目列表读取 ${projBefore} → ${w.projectReads}` });
  note('Z5 页头说明删了什么、怎么回退', { ok: b.includes('已彻底删除「直播大厅」') && b.includes('删除了 3 个文件和它的图标') && b.includes('下线了 2 个接口') && b.includes('abc1234') && b.includes('回退') && b.includes('正在重新发布生产环境')
      && b.includes('1 项内容没有自动删除') && !!doc(pg).querySelector('[data-testid="delete-app-banner"] .notice.notice-ok'),
    detail: `页头提示="${b}"` });
  note('Z5 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  await pg.close();
});

// ============================================================== Z6–Z8 影响范围的各种情况
await section('Z6 现在不能彻底删除', async () => {
  const w = world({ plan: { ok: false, reasons: ['代码仓库里有 2 处未提交的改动（例如 a.vue、b.vue）。彻底删除会把它们一起提交，请先处理这些改动'], token: null, busy: false, will: null, keep: null } });
  const pg = await open({ world: w });
  await goPlan(pg);
  const reasons = text(inModal(pg, '[data-testid="app-delete-reasons"]'));
  const noConfirm = !inModal(pg, '[data-testid="app-delete-confirm-purge"]') && !inModal(pg, '[data-testid="app-delete-summary"]');
  note('Z6 说明不能删除的原因，没有确认按钮', { ok: w.plans === 1 && reasons.includes('现在不能彻底删除这个应用') && reasons.includes('未提交的改动') && reasons.includes('仍然可以“仅移除控制台登记”') && noConfirm && w.purges === 0,
    detail: `说明="${reasons.slice(0, 200)}"；没有确认按钮=${noConfirm}` });
  await tap(pg, '[data-testid="app-delete-use-unregister"]', 300);
  const switched = !!inModal(pg, '[data-testid="app-delete-confirm-unregister"]') && !!inModal(pg, '[data-testid="app-delete-unregister-note"]');
  note('Z6 可以改为仅移除登记', { ok: switched && w.unregisters === 0 }, `进入移除登记的确认=${switched}` );
  await pg.close();
});

await section('Z7 影响范围没有读到', async () => {
  const w = world({ plan: 'throw' });
  const pg = await open({ world: w });
  await goPlan(pg);
  const err = text(inModal(pg, '[data-testid="app-delete-reasons"]'));
  const blocked = disabled(pg, '[data-testid="app-delete-confirm-purge"]') || !inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  note('Z7 说明没有读到的原因，不能确认', { ok: w.plans === 1 && err.includes('影响范围没有读到') && err.includes('连不上控制台') && blocked && w.purges === 0, detail: `说明="${err}"；不能确认=${blocked}` });
  w.plan = PLAN;
  await tap(pg, '[data-testid="app-delete-retry-plan"]', 500);
  note('Z7 重新读取之后显示影响范围', { ok: w.plans === 2 && !!inModal(pg, '[data-testid="app-delete-summary"]') && !inModal(pg, '[data-testid="app-delete-reasons"]'), detail: `影响范围请求=${w.plans}` });
  await pg.close();
});

await section('Z8 确认期间代码有了变化', async () => {
  const failure = { status: 409, body: { success: false, error: '代码或登记在这期间有了变化，影响范围和刚才看到的不一样。请重新查看之后再确认', data: { rolledBack: null } } };
  const w = world({ purge: failure });
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  await tap(pg, '[data-testid="app-delete-confirm-purge"]');
  const err = text(inModal(pg, '[data-testid="app-delete-error"]'));
  const cannotResubmit = disabled(pg, '[data-testid="app-delete-confirm-purge"]') || !inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  note('Z8 说明要有变化、需要重新查看，不能直接再提交', { ok: w.purges === 1 && err.includes('有了变化') && err.includes('重新查看') && cannotResubmit && same(pageRows(pg), [P1, P2]),
    detail: `彻底删除请求=${w.purges}；说明="${err.slice(0, 120)}"；不能直接再提交=${cannotResubmit}；列表=${JSON.stringify(pageRows(pg))}` });
  // 返回再进来：重新读取影响范围
  await tap(pg, '[data-testid="app-delete-back"]', 300);
  await choose(pg, 'purge');
  await tap(pg, '[data-testid="app-delete-next"]', 900);
  const again = !!inModal(pg, '[data-testid="app-delete-summary"]') && inModal(pg, '[data-testid="app-delete-ack-input"]').checked === false;
  note('Z8 返回再进来会重新读取影响范围，勾选清空', { ok: w.plans === 2 && again, detail: `影响范围请求=${w.plans}；重新显示=${again}` });
  note('Z8 过程中没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
  await pg.close();
});

// ============================================================== Z9–Z10 彻底删除没有成功
for (const [label, purge, wantErr, wantRollback] of [
  ['Z9 没有成功、已经恢复', { status: 422, body: { success: false, error: '删除之后有 2 处引用指向了不存在的文件（a -> ./x.vue；b -> ./y.vue）', data: { rolledBack: true, rollbackNote: '', commit: null } } }, ['没有彻底删除这个应用', '引用指向了不存在的文件', '代码已经恢复成删除前的样子'], ''],
  ['Z10 自动恢复没有完成', { status: 422, body: { success: false, error: '代码没有提交成功：Permission denied', data: { rolledBack: false, rollbackNote: '这次删除已经提交（abc1234），之后又有新的提交，不能自动撤掉；文件已经恢复到工作区，请在“发布与版本”里回退到 041704c', commit: 'abc1234' } } }, ['没有彻底删除这个应用', 'Permission denied'], '这次删除已经提交（abc1234）']
]) {
  await section(label, async () => {
    const w = world({ purge });
    const pg = await open({ world: w });
    await goPlan(pg);
    inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
    await tap(pg, '[data-testid="app-delete-confirm-purge"]');
    const err = text(inModal(pg, '[data-testid="app-delete-error"]'));
    const rb = text(inModal(pg, '[data-testid="app-delete-rollback"]'));
    const tone = inModal(pg, '[data-testid="app-delete-error"]')?.className || '';
    const ok = w.purges === 1 && wantErr.every((t) => err.includes(t)) && rb.includes(wantRollback) && same(pageRows(pg), [P1, P2]) && !!modal(pg) && !doc(pg).querySelector('[data-testid="delete-app-banner"]')
      && (label.startsWith('Z10') ? tone.includes('notice-err') : tone.includes('notice-warn'));
    note(`${label}：对话框里说明原因与恢复情况，应用还在`, { ok, detail: `说明="${err.slice(0, 160)}"；恢复说明="${rb.slice(0, 140)}"；色调=${tone.match(/notice-[a-z]+/)?.[0]}；列表=${JSON.stringify(pageRows(pg))}` });
    note(`${label}：没有留下未处理的异常`, { ok: pg.problems.length === 0 }, pg.problems.length ? pg.problems.slice(0, 2).join(' | ') : '没有');
    await pg.close();
  });
}

await section('Z10b 服务端出现意外错误（500）', async () => {
  // 前端对 5xx 只显示状态码，不带服务端内部的报错信息；恢复情况仍然要说明
  const w = world({ purge: { status: 500, body: { success: false, error: 'TypeError: Cannot read properties of undefined', data: { rolledBack: true, rollbackNote: '', commit: null } } } });
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  await tap(pg, '[data-testid="app-delete-confirm-purge"]');
  const err = text(inModal(pg, '[data-testid="app-delete-error"]'));
  note('Z10b 只显示状态码，不带服务端内部报错；说明已经恢复', { ok: err.includes('没有彻底删除这个应用：服务器异常（HTTP 500）') && err.includes('代码已经恢复成删除前的样子') && !err.includes('TypeError') && same(pageRows(pg), [P1, P2]) },
    `说明="${err}"；列表=${JSON.stringify(pageRows(pg))}`);
  await pg.close();
});

// ============================================================== Z11 发布与提交的各种结果
for (const [name, purge, wants, tone] of [
  ['生产环境没有重新发布成功', { ...PURGED, publish: 'failed', publishNote: '已有一次发布正在进行，请等它结束' }, ['生产环境没有重新发布成功', '已有一次发布正在进行', '手动发布'], 'notice-warn'],
  ['生产环境没有在运行', { ...PURGED, publish: 'skipped', publishNote: '' }, ['生产环境没有在运行', '下次发布之后线上不再提供这个应用'], 'notice-ok'],
  ['提交里带上了别的改动', { ...PURGED, extraInCommit: ['temp-notes.md', 'frontend/src/x.vue'] }, ['2 个不是本次删除产生的改动', 'temp-notes.md', 'frontend/src/x.vue'], 'notice-warn'],
  ['没有拿不准归属的内容', { ...PURGED, removed: { frontend: 2, backend: 0, icon: false }, publish: 'started' }, ['删除了 2 个文件，已提交', undefined], 'notice-ok']
]) {
  await section(`Z11 ${name}`, async () => {
    const w = world({ purge, plan: name === '没有拿不准归属的内容' ? { ...PLAN, will: { ...PLAN.will, backendFiles: [], apis: [], icon: null, total: 2 }, keep: { shared: [], uncertain: [] } } : PLAN });
    const pg = await open({ world: w });
    await goPlan(pg);
    inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
    await tap(pg, '[data-testid="app-delete-confirm-purge"]');
    const b = banner(pg);
    const el = doc(pg).querySelector('[data-testid="delete-app-banner"] .notice');
    const ok = same(pageRows(pg), [P2]) && wants.filter(Boolean).every((t) => b.includes(t))
      && (name !== '没有拿不准归属的内容' || !b.includes('项内容没有自动删除')) && !!el && el.className.includes(tone);
    note(`Z11 ${name}`, { ok }, `页头提示="${b.slice(0, 300)}"；色调=${el?.className.match(/notice-[a-z]+/)?.[0]}`);
    await pg.close();
  });
}

// ============================================================== Z12–Z13
await section('Z12 删除之后不再按已经不存在的项目筛选', async () => {
  const w = world();
  const pg = await open({ world: w, storage: { 'devforge.currentProject': PROJ } });
  const before = topProject(pg);
  // 这个项目在别处已经被删了：删除完成之后界面重新读取项目列表时它不在了
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  w.projects = [];
  await tap(pg, '[data-testid="app-delete-confirm-purge"]', 900);
  const after = topProject(pg);
  note('Z12 当前项目已经不存在时自动回到“全部项目”', { ok: before.includes('直播项目') && after.includes('全部项目') && pg.w.localStorage.getItem('devforge.currentProject') === null && same(pageRows(pg), [P2]),
    detail: `删除前顶栏="${before}"；删除后顶栏="${after}"；浏览器里记住的当前项目=${JSON.stringify(pg.w.localStorage.getItem('devforge.currentProject'))}；列表=${JSON.stringify(pageRows(pg))}` });
  await pg.close();
});

await section('Z13 手机宽度', async () => {
  const w = world();
  const pg = await open({ world: w, viewport: { width: 390, height: 844 }, matchMedia: (q) => /max-width/.test(q) });
  const opened = await openDelete(pg);
  await choose(pg, 'purge');
  const next = await tap(pg, '[data-testid="app-delete-next"]', 900);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  const confirm = inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  const ok = opened && next && !!confirm && confirm.disabled === false && !!inModal(pg, '[data-testid="app-delete-back"]') && !!inModal(pg, '[data-testid="app-delete-close"]');
  note('Z13 手机宽度下对话框可以一路操作到确认', { ok }, `对话框=${opened}；进入影响范围=${next}；确认按钮可用=${confirm ? !confirm.disabled : '不存在'}；返回与关闭按钮=${!!inModal(pg, '[data-testid="app-delete-back"]') && !!inModal(pg, '[data-testid="app-delete-close"]')}` );
  await pg.close();
});

// ============================================================== Z14 业务数据（TASK-11-CLOSE）：默认不删，要删得单独勾选、再确认一次
const DATA = [
  { file: 'server/data/todos.json', sidecars: [], size: 2048, recoverable: true, tracked: 1 },
  { file: 'server/data/app.db', sidecars: ['server/data/app.db-wal', 'server/data/app.db-shm'], size: 1048576, recoverable: false, tracked: 0 }
];
const withData = (data) => ({ ...PLAN, will: { ...PLAN.will, data } });
const DATA_OK = { ok: false };
await section('Z14 业务数据：影响范围里单独列出，默认不勾选', async () => {
  const w = world({ plan: withData(DATA) });
  const pg = await open({ world: w });
  await goPlan(pg);
  const sectionEl = inModal(pg, '[data-testid="app-delete-data"]');
  const files = [...(sectionEl ? sectionEl.querySelectorAll('[data-testid="app-delete-data-files"] li') : [])].map(text);
  const input = inModal(pg, '[data-testid="app-delete-data-input"]');
  const shown = {
    summary: text(inModal(pg, '[data-testid="app-delete-summary"]')),
    title: sectionEl ? text(sectionEl.querySelector('h4')) : '',
    files,
    checked: input ? input.checked : null,
    warn: !!inModal(pg, '[data-testid="app-delete-data-warn"]')
  };
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  const confirm = inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  const label = text(confirm);
  DATA_OK.ok = !!sectionEl && shown.summary.includes('2 个业务数据文件') && shown.summary.includes('默认不删') && shown.title.includes('业务数据') && shown.title.includes('默认不删')
    && shown.files.length === 2 && shown.files[0].includes('server/data/todos.json') && shown.files[0].includes('2.0 KB')
    && shown.files[1].includes('server/data/app.db') && shown.files[1].includes('另有 2 个配套文件') && shown.files[1].includes('不在代码仓库里')
    && shown.files[1].includes('1.0 MB') && shown.checked === false && !shown.warn && !confirm.disabled && label.includes('（4 个文件）') && !label.includes('数据文件');
  note('Z14 业务数据：单独列出文件和大小，默认不勾选，不勾选时确认按钮和原来一样', DATA_OK, `摘要="${shown.summary}"；标题="${shown.title}"；文件=${JSON.stringify(shown.files)}；勾选=${shown.checked}；按钮="${label}"`);
  await pg.close();
});
await section('Z14 没有勾选业务数据：请求里不带删除数据的标记；完成后说明数据文件没有删', async () => {
  const w = world({ plan: withData(DATA), purge: { ...PURGED, removed: { ...PURGED.removed, data: [] }, keptData: ['server/data/todos.json', 'server/data/app.db'] } });
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  await tap(pg, '[data-testid="app-delete-confirm-purge"]', 900);
  const body = JSON.parse(w.lastPurgeBody || '{}');
  const b = banner(pg);
  note('Z14 没有勾选业务数据：请求里没有 deleteData，页头说明数据文件没有删', { ok: !('deleteData' in body) && body.token === PLAN.token && b.includes('业务数据文件没有删除') && b.includes('server/data/todos.json') && b.includes('server/data/app.db') && !b.includes('个业务数据文件，') },
    `请求体=${JSON.stringify(body)}；页头提示="${b.slice(0, 260)}"`);
  await pg.close();
});
await section('Z14 勾选业务数据：出现提醒，必须再确认一次才能点确认；请求里明确带上 deleteData: true', async () => {
  const w = world({ plan: withData(DATA), purge: { ...PURGED, removed: { ...PURGED.removed, data: ['server/data/todos.json', 'server/data/app.db', 'server/data/app.db-wal', 'server/data/app.db-shm'] }, keptData: [] } });
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click(); await sleep(200);
  inModal(pg, '[data-testid="app-delete-data-input"]').click(); await sleep(200);
  const warnEl = inModal(pg, '[data-testid="app-delete-data-warn"]');
  const warnText = text(warnEl);
  const ackLabel = text(inModal(pg, '[data-testid="app-delete-data-ack"]'));
  const confirm = inModal(pg, '[data-testid="app-delete-confirm-purge"]');
  const beforeTick = { warn: !!warnEl, disabled: confirm.disabled, label: text(confirm), ack: !!inModal(pg, '[data-testid="app-delete-data-ack-input"]') };
  await tap(pg, '[data-testid="app-delete-confirm-purge"]', 500);          // 没有再确认：按钮不可用，点了也不该发请求
  const sentTooEarly = w.purges;
  inModal(pg, '[data-testid="app-delete-data-ack-input"]').click(); await sleep(200);
  const afterTick = { disabled: confirm.disabled, label: text(confirm) };
  await tap(pg, '[data-testid="app-delete-confirm-purge"]', 900);
  const body = JSON.parse(w.lastPurgeBody || '{}');
  const b = banner(pg);
  const ok = beforeTick.warn && /其中 1 个文件不在代码仓库里/.test(warnText) && /找不回来/.test(warnText) && beforeTick.ack && /找不回来/.test(ackLabel)
    && beforeTick.disabled === true && beforeTick.label.includes('+ 4 个数据文件') && sentTooEarly === 0
    && afterTick.disabled === false && afterTick.label.includes('+ 4 个数据文件')
    && body.deleteData === true && body.token === PLAN.token && b.includes('和 4 个业务数据文件');
  note('Z14 勾选业务数据：必须再确认一次；请求里带 deleteData: true；完成后说明删了几个数据文件', { ok },
    `勾选后：提醒=${beforeTick.warn}，按钮不可用=${beforeTick.disabled}，按钮="${beforeTick.label}"；提醒文字="${warnText.slice(0, 120)}"；再确认文字="${ackLabel}"；没再确认时的请求数=${sentTooEarly}；再确认后：按钮不可用=${afterTick.disabled}；请求体=${JSON.stringify(body)}；页头提示="${b.slice(0, 200)}"`);
  await pg.close();
});
await section('Z14 提醒里的说法跟着实际情况变：都在代码仓库里 / 都不在', async () => {
  const run = async (data) => {
    const w = world({ plan: withData(data) });
    const pg = await open({ world: w });
    await goPlan(pg);
    inModal(pg, '[data-testid="app-delete-data-input"]').click(); await sleep(200);
    const out = { warn: text(inModal(pg, '[data-testid="app-delete-data-warn"]')), ack: text(inModal(pg, '[data-testid="app-delete-data-ack"]')), files: [...inModal(pg, '[data-testid="app-delete-data-files"]').querySelectorAll('li')].map(text) };
    await pg.close();
    return out;
  };
  const allTracked = await run([{ file: 'server/data/todos.json', sidecars: [], size: 89, recoverable: true, tracked: 1 }]);
  const noneTracked = await run([{ file: 'server/data/notes.json', sidecars: [], size: 300, recoverable: false, tracked: 0 }]);
  note('Z14 都在代码仓库里：说明可以随提交回退找回，列表里不写“不在代码仓库里”', { ok: /这些文件都在代码仓库里/.test(allTracked.warn) && /回退到之前的版本找回/.test(allTracked.warn) && /我确认连同这些业务数据一起删除/.test(allTracked.ack) && allTracked.files[0].includes('89 B') && !allTracked.files[0].includes('不在代码仓库里') }, `提醒="${allTracked.warn}"；确认文字="${allTracked.ack}"；文件="${allTracked.files[0]}"`);
  note('Z14 都不在代码仓库里：明说找不回来，列表里标出来', { ok: /这些文件不在代码仓库里/.test(noneTracked.warn) && /找不回来/.test(noneTracked.warn) && /我知道这些数据删除后找不回来/.test(noneTracked.ack) && noneTracked.files[0].includes('不在代码仓库里') }, `提醒="${noneTracked.warn}"；确认文字="${noneTracked.ack}"；文件="${noneTracked.files[0]}"`);
});
await section('Z14 勾选之后又取消勾选：请求里不再带 deleteData', async () => {
  const w = world({ plan: withData(DATA) });
  const pg = await open({ world: w });
  await goPlan(pg);
  inModal(pg, '[data-testid="app-delete-ack-input"]').click();
  inModal(pg, '[data-testid="app-delete-data-input"]').click(); await sleep(200);
  inModal(pg, '[data-testid="app-delete-data-ack-input"]').click(); await sleep(200);
  inModal(pg, '[data-testid="app-delete-data-input"]').click(); await sleep(200);
  const warnGone = !inModal(pg, '[data-testid="app-delete-data-warn"]');
  await tap(pg, '[data-testid="app-delete-confirm-purge"]', 900);
  const body = JSON.parse(w.lastPurgeBody || '{}');
  note('Z14 取消勾选业务数据之后：提醒消失，请求里不带 deleteData', { ok: warnGone && !('deleteData' in body) && body.token === PLAN.token }, `提醒消失=${warnGone}；请求体=${JSON.stringify(body)}`);
  await pg.close();
});
await section('Z14 影响范围里没有业务数据（或服务端的应答里没有这一项）时，不显示这一部分', async () => {
  const noField = { ...PLAN };
  delete noField.will.data;
  for (const [name, plan] of [['data 为空数组', withData([])], ['没有 data 这一项', noField]]) {
    const pg = await open({ world: world({ plan }) });
    await goPlan(pg);
    const gone = !inModal(pg, '[data-testid="app-delete-data"]') && !text(inModal(pg, '[data-testid="app-delete-summary"]')).includes('业务数据');
    const confirm = inModal(pg, '[data-testid="app-delete-confirm-purge"]');
    note(`Z14 ${name}：不显示业务数据部分`, { ok: gone && !!confirm && text(confirm).includes('（4 个文件）') });
    await pg.close();
  }
});

finish();
