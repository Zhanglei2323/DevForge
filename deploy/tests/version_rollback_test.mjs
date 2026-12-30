import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 版本管理修复（TASK-12 第二节）的纯 node 单测。
 *
 *   control/server/helpers/version-rollback.js   回退引擎：在临时 git 仓库 + 内存里的“应用登记”上跑
 *   control/server/helpers/version-store.js      版本记录的存取
 *   control/server/helpers/op-lock.js            回退与“彻底删除应用”的互斥
 *   control/server/modules/git.js                工作区指纹（判断任务有没有真的改动代码）、提交信息安全、只提交指定路径
 *
 * 运行环境是一次性的容器：不联网、不挂载数据卷、不调用模型；代码仓库是测试里现建的临时仓库。
 * 用法见 markdown_xss_test.sh 的第 17 个脚本。
 */

const SERVER = process.env.SS_SERVER_ROOT || '/server';
const load = (rel, base = SERVER) => import(pathToFileURL(path.join(base, rel)).href);
const { createRollbackEngine, protectionOf, extractRoutes, parseNameStatus } = await load('helpers/version-rollback.js');
const { createVersionStore } = await load('helpers/version-store.js');
const lock = await load('helpers/op-lock.js');

// modules/git.js 按“自己所在位置往上三级 /app”找代码仓库：把它（和它用到的那一个辅助文件）复制到同样的布局里，仓库用临时目录
const SANDBOX = '/tmp/ss-versioning';
fs.rmSync(SANDBOX, { recursive: true, force: true });
fs.mkdirSync(path.join(SANDBOX, 'control/server/modules'), { recursive: true });
fs.mkdirSync(path.join(SANDBOX, 'control/server/helpers'), { recursive: true });
fs.copyFileSync(path.join(SERVER, 'modules/git.js'), path.join(SANDBOX, 'control/server/modules/git.js'));
fs.copyFileSync(path.join(SERVER, 'helpers/version-rollback.js'), path.join(SANDBOX, 'control/server/helpers/version-rollback.js'));     // git.js 用到它里面的 protectionOf
const gitModule = await load('control/server/modules/git.js', SANDBOX);
const REPO = path.join(SANDBOX, 'app');
const DATA = path.join(SANDBOX, 'data');
const RECORD_DIR = path.join(DATA, 'versioning', 'rollbacks');

// ==================== 小工具 ====================

const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (repo, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(REPO, rel));
const rm = (rel) => fs.rmSync(path.join(REPO, rel), { force: true });
const rmd = (rel) => fs.rmSync(path.join(REPO, rel), { recursive: true, force: true });     // 连同目录一起（文件变成目录、又要变回去的场合）
const commitAll = (message) => { git(REPO, 'add', '-A'); git(REPO, 'commit', '-q', '-m', message); return git(REPO, 'rev-parse', 'HEAD'); };

const ROUTER_HEAD = "import HomePage from '../views/HomePage.vue';\n\nexport default [\n  { path: '/', name: 'home', component: HomePage },\n";
const routeLine = (r) => `  { path: '${r}', name: '${r.slice(1)}', component: () => import('../views/${r.slice(1, 2).toUpperCase()}Page.vue') },\n`;

/** 建一个有三个版本的代码仓库：C1 是要回退到的版本，C2 是之后又改过一轮（改、删、增都有） */
function buildRepo() {
  fs.rmSync(REPO, { recursive: true, force: true });
  write(REPO, '.gitignore', 'node_modules/\ndist/\nuploads/\n');
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + routeLine('/b') + '];\n');
  write(REPO, 'frontend/src/views/HomePage.vue', '<template>home</template>\n');
  write(REPO, 'frontend/src/views/APage.vue', 'A v1\n');
  write(REPO, 'frontend/src/views/BPage.vue', 'B v1\n');
  write(REPO, 'server/index.js', '// server v1\n');
  write(REPO, 'shared/utils.js', 'export const version = 1;\n');
  write(REPO, '.env', 'MODEL_KEY=original\n');
  git(REPO, 'init', '-q', '-b', 'master');
  git(REPO, 'config', 'user.name', 'Test');
  git(REPO, 'config', 'user.email', 'test@example.invalid');
  commitAll('initial');

  // C1：目标版本
  write(REPO, 'frontend/src/views/APage.vue', 'A v2\n');
  write(REPO, 'frontend/src/components/Extra.vue', 'extra v2\n');
  write(REPO, 'server/api/x.js', 'export const x = 2;\n');
  const c1 = commitAll('feat: target version');

  // C2：之后又改了一轮；另外把一份业务数据和一个环境配置文件提交进了仓库
  write(REPO, 'frontend/src/views/APage.vue', 'A v3\n');
  rm('frontend/src/views/BPage.vue');
  rm('frontend/src/components/Extra.vue');
  write(REPO, 'server/index.js', '// server v3\n');
  write(REPO, 'server/api/y.js', 'export const y = 3;\n');
  write(REPO, 'frontend/src/extra/Only.vue', 'only v3\n');
  write(REPO, 'server/data/records.json', '{"rows": 1}\n');
  write(REPO, '.env', 'MODEL_KEY=rotated\n');
  const c2 = commitAll('feat: later version');
  // 工作区里：业务数据又被应用写过、有一个被忽略的上传文件、一个没被忽略的未跟踪文件、一处没提交的代码改动
  write(REPO, 'server/data/records.json', '{"rows": 42}\n');
  write(REPO, 'uploads/photo.bin', 'binary-ish');
  write(REPO, 'notes.txt', 'scratch\n');
  write(REPO, 'shared/utils.js', 'export const version = 99;\n');
  return { c1, c2 };
}

/** 内存里的“应用登记”：与引擎约定的一致（listPages / dependentsOf / prepareRow / removePage / insertPage） */
function fakeDb(rows = {}) {
  const pages = Object.values(rows).map((row) => ({ ...row }));
  return {
    pages,
    deps: {},
    fail: { insert: 0, remove: 0 },          // 接下来这几次调用会失败
    async listPages() { return pages.map((row) => ({ ...row })); },
    async dependentsOf(id) { return this.deps[id] || 0; },
    async prepareRow(row) { return { ...row }; },
    async removePage(id) { if (this.fail.remove > 0) { this.fail.remove--; throw new Error('数据库忙（模拟）'); } const at = pages.findIndex((p) => p.id === id); if (at >= 0) pages.splice(at, 1); },
    async insertPage(row) { if (this.fail.insert > 0) { this.fail.insert--; throw new Error('数据库忙（模拟）'); } pages.push({ ...row }); },
    ids() { return pages.map((p) => p.id).sort(); }
  };
}

function setup(rows, { tasks = false, publishing = false, keepData = false } = {}) {
  if (!keepData) fs.rmSync(DATA, { recursive: true, force: true });           // 每个用例从空的数据目录开始
  const db = fakeDb(rows);
  const store = createVersionStore({ dir: path.join(DATA, 'versioning', 'versions') });
  const calls = [];
  const failAt = { step: '' };
  const engine = createRollbackEngine({
    appDir: REPO, dataDir: DATA, db, store, activity: () => ({ tasks, publishing }),
    hooks: {
      onGit(args) { calls.push(args.join(' ')); },
      async beforeStep(name) { if (failAt.step && name === failAt.step) { failAt.step = ''; throw new Error(`注入的失败：${name}`); } }
    }
  });
  return { db, store, engine, calls, failAt };
}
const records = () => (fs.existsSync(RECORD_DIR)
  ? fs.readdirSync(RECORD_DIR).map((f) => JSON.parse(fs.readFileSync(path.join(RECORD_DIR, f), 'utf8')))
  : []);
const row = (id, route, extra = {}) => ({ id, title: id.toUpperCase(), description: '', route_path: route, status: 'active', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...extra });
const idsOf = (list) => list.map((p) => p.id);

after(() => { fs.rmSync(SANDBOX, { recursive: true, force: true }); });

// ==================== 回退引擎 ====================

test('回退：被修改和被删除的文件还原、之后新增的受管文件移除；业务数据、被忽略和未跟踪的文件不动', async () => {
  const { c1 } = buildRepo();
  const { engine, calls } = setup({ a: row('a', '/a'), b: row('b', '/b') });     // 登记与代码对得上：这个用例只看文件
  const plan = await engine.plan(c1);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  // 没提交的改动：shared/utils.js、被应用写过的业务数据、未跟踪的 notes.txt
  assert.equal(plan.visible.dirtyCount, 3);
  // 还原：APage.vue（被改）、BPage.vue 与 Extra.vue（被删）、server/index.js 与 shared/utils.js（被改）；移除：y.js 与 Only.vue（之后新增）
  assert.equal(plan.visible.will.restoreCount, 5);
  assert.equal(plan.visible.will.removeCount, 2);
  assert.deepEqual(plan.visible.keep.protected.map((p) => [p.path, p.what]), [['.env', '环境配置'], ['server/data/records.json', '业务数据']]);
  assert.equal(plan.visible.affects, 'all-apps');

  const result = await engine.execute(c1, plan.visible.token);
  assert.equal(result.success, true);
  assert.equal(read('frontend/src/views/APage.vue'), 'A v2\n');
  assert.equal(read('frontend/src/views/BPage.vue'), 'B v1\n');
  assert.equal(read('frontend/src/components/Extra.vue'), 'extra v2\n');
  assert.equal(read('server/api/x.js'), 'export const x = 2;\n');
  assert.equal(read('server/index.js'), '// server v1\n');
  assert.equal(exists('server/api/y.js'), false);
  assert.equal(exists('frontend/src/extra'), false);                           // 变空的目录一并去掉；还有文件的目录留着
  assert.equal(exists('frontend/src/components'), true);
  // 不动的东西
  assert.equal(read('.env'), 'MODEL_KEY=rotated\n');
  assert.equal(read('server/data/records.json'), '{"rows": 42}\n');
  assert.equal(read('uploads/photo.bin'), 'binary-ish');
  assert.equal(read('notes.txt'), 'scratch\n');
  // 没提交的改动先保存进了恢复点，回退之后按目标版本算
  assert.equal(read('shared/utils.js'), 'export const version = 1;\n');

  // 提交历史：恢复点（自动保存）→ 回退的提交；受版本管理的文件与目标版本完全一致，只有受保护的两个文件不同
  const log = git(REPO, 'log', '--format=%s', '-3').split('\n');
  assert.deepEqual(log, [`Rollback to ${c1.slice(0, 7)}`, 'Auto-save before rollback', 'feat: later version']);
  assert.equal(git(REPO, 'status', '--porcelain'), '?? notes.txt');             // 未跟踪的文件还在，也没有被纳入版本管理
  assert.deepEqual(git(REPO, 'diff', '--name-status', c1, 'HEAD').split('\n').sort(), ['A\tserver/data/records.json', 'M\t.env']);
  const ref = git(REPO, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/devforge-restore/');
  assert.match(ref, new RegExp('^refs/devforge-restore/\\S+ [0-9a-f]{40}$'));
  const restorePoint = ref.split(' ')[1];
  assert.equal(git(REPO, 'log', '-1', '--format=%s', restorePoint), 'Auto-save before rollback');
  assert.equal(git(REPO, 'show', `${restorePoint}:shared/utils.js`), 'export const version = 99;');    // 没提交的改动在恢复点里
  assert.deepEqual(result.restorePoint, { ref: ref.split(' ')[0], commit: restorePoint.slice(0, 7) });
  assert.deepEqual(result.files, { restored: 5, removed: 2, kept: 2 });
  assert.deepEqual(result.registrations, { unregistered: 0, restored: 0 });
  // 全程没有用过 git clean、git reset --hard
  assert.equal(calls.some((c) => /\bclean\b/.test(c) || /reset\s+--hard/.test(c)), false, calls.filter((c) => /clean|--hard/.test(c)).join('\n'));
  assert.equal(records().at(-1).state, 'done');
});

test('回退：之后被改名 / 移动的文件，旧位置还原、新位置移走，磁盘上不留脱离版本管理的文件', async () => {
  // git diff 默认开着“改名识别”：目标版本里的旧文件和现在的新文件内容相近（一模一样，或一半以上相同）时，git 把它们配成一行 R<相似度>。
  // 只按这一行处理，就只还原了旧文件，新文件留在磁盘上、不在版本管理里（TASK-12 验收时实际遇到：AI 先后做的两个页面内容相近）
  fs.rmSync(REPO, { recursive: true, force: true });
  const page = '<template>\n  <main class="page">\n    <h1>Old</h1>\n    <p>正文</p>\n  </main>\n</template>\n';
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + '];\n');
  write(REPO, 'frontend/src/views/HomePage.vue', 'home\n');
  write(REPO, 'frontend/src/views/APage.vue', 'A\n');
  write(REPO, 'frontend/src/views/old/index.vue', page);
  write(REPO, 'server/api/x.js', 'export const x = 1;\n');
  git(REPO, 'init', '-q', '-b', 'master');
  git(REPO, 'config', 'user.name', 'Test');
  git(REPO, 'config', 'user.email', 'test@example.invalid');
  const c1 = commitAll('feat: target version');
  // 之后：一个页面原样挪了位置（一模一样的改名）；接口文件改名时又多了一行（内容大半相同）
  rm('frontend/src/views/old/index.vue');
  write(REPO, 'frontend/src/views/moved/index.vue', page);
  rm('server/api/x.js');
  write(REPO, 'server/api/y.js', 'export const x = 1;\nexport const y = 2;\n');
  const c2 = commitAll('feat: moved and renamed');
  // 前提：这一组差异在 git 看来确实都是“改名”，否则这个用例验证不到那一行
  const paired = git(REPO, 'diff', '--name-status', c1, c2, '--').split('\n').filter((line) => /^R/.test(line));
  assert.equal(paired.length, 2, paired.join('\n'));

  const { engine } = setup({ a: row('a', '/a') });
  const plan = await engine.plan(c1);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  // 旧位置的两个文件要还原，新位置的两个文件要移走：四个路径，不是两行
  assert.equal(plan.visible.will.restoreCount, 2);
  assert.equal(plan.visible.will.removeCount, 2);
  assert.deepEqual(plan.visible.will.remove, ['frontend/src/views/moved/index.vue', 'server/api/y.js']);
  const result = await engine.execute(c1, plan.visible.token);
  assert.equal(result.success, true);
  assert.deepEqual(result.files, { restored: 2, removed: 2, kept: 0 });
  assert.equal(read('frontend/src/views/old/index.vue'), page);
  assert.equal(read('server/api/x.js'), 'export const x = 1;\n');
  assert.equal(exists('frontend/src/views/moved'), false);                   // 变空的目录一并去掉
  assert.equal(exists('server/api/y.js'), false);
  // 回退之前没有脱离版本管理的文件，回退之后也不能多出来；回退产生的提交与目标版本完全一样
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(git(REPO, 'diff', '--name-status', c1, 'HEAD', '--'), '');
  assert.equal(git(REPO, 'ls-files', '--others', '--exclude-standard'), '');
  // 仓库配置里打开了改名识别（甚至识别成复制）也一样
  git(REPO, 'config', 'diff.renames', 'copies');
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('git diff --name-status 的解析：普通条目一个路径；改名、复制各算两个路径，不漏掉新路径', () => {
  assert.deepEqual(parseNameStatus('M\0a.js\0D\0b.js\0A\0c.js\0T\0d.js\0'), [
    { status: 'M', path: 'a.js' }, { status: 'D', path: 'b.js' }, { status: 'A', path: 'c.js' }, { status: 'T', path: 'd.js' }]);
  // 改名：旧路径在目标版本里、现在没有（要还原）；新路径现在有、目标版本里没有（要移走）
  assert.deepEqual(parseNameStatus('R100\0old/new.js\0src/new.js\0'), [{ status: 'D', path: 'old/new.js' }, { status: 'A', path: 'src/new.js' }]);
  // 复制：旧路径两边都有，不用动；新路径要移走
  assert.deepEqual(parseNameStatus('C073\0a.js\0b.js\0M\0a.js\0'), [{ status: 'A', path: 'b.js' }, { status: 'M', path: 'a.js' }]);
  assert.deepEqual(parseNameStatus(''), []);
});

test('回退：应用登记跟着代码走 —— 代码里没有的撤销、有依赖的保留、缺的按版本记录补回；回退到恢复点时登记也回来', async () => {
  const { c1 } = buildRepo();
  // 之后再做一个应用 ghost（有路由），并给这个版本记一份登记记录
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + routeLine('/b') + routeLine('/ghost') + '];\n');
  write(REPO, 'frontend/src/views/GhostPage.vue', 'ghost\n');
  const c3 = commitAll('feat: ghost app');
  const a = row('a', '/a', { app_project_id: 'proj-1' });
  const b = row('b', '/b');
  const ghost = row('ghost', '/ghost', { title: '旧应用' });
  const kept = row('kept', '/kept', { title: '保留的应用' });
  // 现在的登记：a、ghost（代码里已经没有了？—— 还在，见下）、kept（任何版本里都没有它的代码，但有智创会话依赖）
  const state = setup({ a, ghost, kept });
  state.store.write(c3, [a, b, ghost], { trigger: 'task' });
  state.db.deps.kept = 2;

  // 回退到没有 ghost 的版本：ghost 的登记撤销；kept 因为有依赖而保留；b 在那个版本的记录里，按记录补回
  const plan = await state.engine.plan(c1);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.unregister.map((x) => [x.id, x.route]), [['ghost', '/ghost']]);
  assert.deepEqual(plan.visible.will.restorePages.map((x) => [x.route, x.from, x.title]), [['/b', 'record', 'B']]);
  assert.deepEqual(plan.visible.keep.keptStale.map((x) => [x.id, x.dependents]), [['kept', 2]]);
  const result = await state.engine.execute(c1, plan.visible.token);
  assert.deepEqual(state.db.ids(), ['a', 'b', 'kept']);
  assert.equal(state.db.pages.find((p) => p.id === 'b').title, 'B');            // 补回来的是当时那一行
  assert.deepEqual(result.registrations, { unregistered: 1, restored: 1 });
  const head = await gitModule.getHeadCommit();
  assert.deepEqual(idsOf(state.store.read(head).pages).sort(), ['a', 'b', 'kept']);   // 回退产生的版本：记录是新的登记状态
  const before = records().at(-1).preCommit;
  assert.deepEqual(idsOf(state.store.read(before).pages).sort(), ['a', 'b', 'ghost', 'kept']);   // 恢复点：回退前的登记都在（原来记录里的 b 也留着）

  // 再回退到恢复点：ghost 的代码回来了，登记按恢复点的记录补回（还是当时那一行）
  const back = await state.engine.plan(before);
  assert.equal(back.visible.ok, true, JSON.stringify(back.visible.reasons));
  assert.deepEqual(back.visible.will.restorePages.map((x) => [x.route, x.from, x.title]), [['/ghost', 'record', '旧应用']]);
  await state.engine.execute(before, back.visible.token);
  assert.deepEqual(state.db.ids(), ['a', 'b', 'ghost', 'kept']);
  assert.equal(state.db.pages.find((p) => p.id === 'ghost').title, '旧应用');
  assert.equal(exists('frontend/src/views/GhostPage.vue'), true);

  // 目标版本有记录、而记录里没有这个应用：说明当时就是“只移除了登记”，不补
  const other = setup({ a });
  other.store.write(c1, [a], { trigger: 'task' });
  const noRestore = await other.engine.plan(c1);
  assert.equal(noRestore.visible.ok, true, JSON.stringify(noRestore.visible.reasons));
  assert.deepEqual(noRestore.visible.will.restorePages, []);
});

test('回退：没有版本记录的旧版本按路由推定补回登记；路由写法判断不了时不撤销任何登记', async () => {
  const { c1 } = buildRepo();
  // 目标版本没有记录：代码里有 /a、/b，登记里只有一个不相干的 → 按路由各推定一行
  let state = setup({ ghost: row('ghost', '/ghost') });
  let plan = await state.engine.plan(c1);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.restorePages.map((x) => [x.route, x.from]), [['/a', 'inferred'], ['/b', 'inferred']]);
  await state.engine.execute(c1, plan.visible.token);
  assert.deepEqual(state.db.pages.map((p) => p.route_path).sort(), ['/a', '/b']);
  const inferred = state.db.pages.find((p) => p.route_path === '/a');
  assert.equal(inferred.status, 'inactive');
  assert.match(inferred.id, /^[0-9a-f-]{36}$/);
  assert.equal(typeof inferred.title, 'string');
  assert.equal('app_project_id' in inferred, false);                                   // 不凭空编造项目归属

  // 路由文件里有不是字面量的 path：判断不了哪些应用还在，登记一律不撤销；能确定的路由照旧补回，代码照样回退
  write(REPO, 'frontend/src/router/index.js', `${ROUTER_HEAD}  { path: routeFor('a'), name: 'a', component: HomePage },\n  { path: '/b', name: 'b', component: HomePage },\n];\n`);
  const dyn = commitAll('dynamic routes');
  state = setup({ ghost: row('ghost', '/ghost') });
  plan = await state.engine.plan(dyn);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.unregister, []);
  assert.deepEqual(plan.visible.will.restorePages.map((x) => [x.route, x.from]), [['/b', 'inferred']]);
  await state.engine.execute(dyn, plan.visible.token);
  assert.deepEqual(state.db.pages.map((p) => p.route_path).sort(), ['/b', '/ghost']);
  assert.equal(read('frontend/src/router/index.js').includes("path: routeFor('a')"), true);

  // 路由提取本身：注释掉的不算；变量、带插值的模板字符串判为不可靠
  assert.deepEqual([...extractRoutes("const r = [{ path: '/x', name: 'x' }, /* { path: '/old', name: 'old' } */ { path: y, name: 'y' }]").paths], ['/x']);
  assert.equal(extractRoutes("const r = [{ path: y, name: 'y' }]").reliable, false);
  assert.equal(extractRoutes("const r = [{ path: `/p/${id}`, name: 'p' }]").reliable, false);
  assert.equal(extractRoutes("const r = [{ path: '/x', name: 'x' }]").reliable, true);
  // 其他应用的代码里还引用着这个路由时（例如跳转链接），不认为它已经不存在；哪里都找不到了才撤销登记
  const { c1: base } = buildRepo();
  write(REPO, 'frontend/src/views/APage.vue', "<template><router-link to='/b'>B</router-link></template>\n");
  commitAll('link to b');
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + '];\n');
  const noRoute = commitAll('remove b route');
  state = setup({ b: row('b', '/b') });
  plan = await state.engine.plan(noRoute);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.unregister, []);                          // APage.vue 里还有 '/b'
  write(REPO, 'frontend/src/views/APage.vue', 'A v5\n');
  const gone = commitAll('drop link');
  plan = await state.engine.plan(gone);
  assert.deepEqual(plan.visible.will.unregister.map((x) => x.id), ['b']);      // 哪里都找不到 '/b' 了
  void base;
});

test('回退：任务在执行、发布在进行、与目标版本一致、token 不符时拒绝，代码不被动到', async () => {
  const { c1 } = buildRepo();
  const headBefore = git(REPO, 'rev-parse', 'HEAD');
  let state = setup({}, { tasks: true });
  let plan = await state.engine.plan(c1);
  assert.equal(plan.visible.ok, false);
  assert.equal(plan.visible.token, null);
  assert.equal(plan.visible.busy, true);
  assert.deepEqual(plan.visible.reasons, ['有任务正在执行或排队，AI 可能正在改代码：等任务结束再回退']);
  await assert.rejects(state.engine.execute(c1, 'anything'), /现在不能回退/);

  state = setup({}, { publishing: true });
  plan = await state.engine.plan(c1);
  assert.deepEqual(plan.visible.reasons, ['正在发布到生产环境：等发布结束再回退']);
  state = setup({}, { tasks: true, publishing: true });
  plan = await state.engine.plan(c1);
  assert.equal(plan.visible.reasons.length, 2);

  state = setup({});
  plan = await state.engine.plan(c1);
  await assert.rejects(state.engine.execute(c1), /缺少确认信息/);
  await assert.rejects(state.engine.execute(c1, 'not-the-token'), /有了变化/);
  await assert.rejects(state.engine.execute('abcdef0', plan.visible.token), /找不到这个版本/);
  await assert.rejects(state.engine.execute('HEAD; rm -rf /', plan.visible.token), /提交号格式不正确/);

  // 把工作区提交干净之后，HEAD 就是目标版本：如实说明“已经一致”，不让 git 报原始错误
  const head = commitAll('wip');
  state = setup({ a: row('a', '/a'), b: row('b', '/b') });                    // 登记与代码对得上，没有任何要做的
  const same = await state.engine.plan(head);
  assert.equal(same.visible.ok, false);
  assert.ok(same.visible.reasons.some((r) => /已经与这个版本一致/.test(r)), JSON.stringify(same.visible.reasons));
  await assert.rejects(state.engine.execute(head, 'x'), /已经与这个版本一致/);
  assert.equal(git(REPO, 'rev-parse', 'HEAD'), head);
  assert.equal(read('frontend/src/views/APage.vue'), 'A v3\n');
  assert.equal(records().length, 0);                                            // 被拒绝的请求没有留下任何记录
  void headBefore;
});

test('回退：中途任何一步失败，文件、提交、登记都回到回退之前', async () => {
  const FILES = ['frontend/src/views/APage.vue', 'server/index.js', 'shared/utils.js', 'server/data/records.json', '.env'];
  const FLAGS = ['frontend/src/views/BPage.vue', 'frontend/src/components/Extra.vue', 'server/api/y.js', 'frontend/src/extra/Only.vue', 'frontend/src/extra', 'notes.txt', 'uploads/photo.bin'];
  const snapshot = () => FILES.map((f) => read(f)).join('|') + '#' + FLAGS.map((f) => (exists(f) ? '1' : '0')).join('');
  // 工作区里原本就有没提交的改动：恢复之后它们要回到“没提交”的样子，自动保存的那次提交不能留在历史里
  for (const step of ['autosave', 'read-tree', 'index-fixed', 'checkout-index', 'remove', 'commit', 'registrations', 'done']) {
    const { c1 } = buildRepo();
    const state = setup({ a: row('a', '/a'), ghost: row('ghost', '/ghost') });
    const headBefore = git(REPO, 'rev-parse', 'HEAD');
    const statusBefore = git(REPO, 'status', '--porcelain', '--untracked-files=all');
    const treeBefore = git(REPO, 'rev-parse', 'HEAD^{tree}');
    const filesBefore = snapshot();
    const plan = await state.engine.plan(c1);
    assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
    state.failAt.step = step;
    await assert.rejects(state.engine.execute(c1, plan.visible.token), (error) => {
      assert.equal(error.rolledBack, true, `${step}：${error.rollbackNote}`);
      return true;
    }, `在 ${step} 这一步应当失败`);
    assert.equal(git(REPO, 'rev-parse', 'HEAD'), headBefore, step);
    assert.equal(git(REPO, 'rev-parse', 'HEAD^{tree}'), treeBefore, step);
    assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), statusBefore, step);
    assert.equal(snapshot(), filesBefore, `${step}：恢复之后与回退之前不完全一样`);
    assert.deepEqual(state.db.ids(), ['a', 'ghost'], step);
    assert.equal(records().at(-1).state, 'failed-recovered', step);
    assert.equal(git(REPO, 'for-each-ref', 'refs/devforge-restore/'), '', `${step}：恢复点引用应当去掉`);
    assert.equal(state.engine.isRunning(), false, step);
  }
  // 登记改到一半失败（撤销了一行之后，补回时数据库出错）：已经撤销的登记要放回去
  const { c1 } = buildRepo();
  const state = setup({ ghost: row('ghost', '/ghost') });
  let plan = await state.engine.plan(c1);
  const headBefore = git(REPO, 'rev-parse', 'HEAD');
  const statusBefore = git(REPO, 'status', '--porcelain', '--untracked-files=all');
  const filesBefore = snapshot();
  state.db.fail.insert = 1;                                                    // 只失败这一次：撤销了一行之后，补回时出错
  await assert.rejects(state.engine.execute(c1, plan.visible.token), (error) => {
    assert.equal(error.rolledBack, true, error.rollbackNote);
    return true;
  }, '补回登记时数据库出错应当失败');
  assert.deepEqual(state.db.ids(), ['ghost']);
  assert.equal(git(REPO, 'rev-parse', 'HEAD'), headBefore);                    // 自动保存的提交也撤掉了
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), statusBefore);
  assert.equal(git(REPO, 'for-each-ref', 'refs/devforge-restore/'), '');

  // 数据库一直写不进去（恢复的时候也放不回去）：不能说“已经恢复”，要如实说明哪些登记没有放回去、记录在哪里。
  // 代码这边照常恢复到回退之前的内容；回退前没提交的改动留在自动保存的提交里（就是恢复点），不撤掉它
  plan = await state.engine.plan(c1);
  state.db.fail.insert = 99;
  await assert.rejects(state.engine.execute(c1, plan.visible.token), (error) => {
    assert.equal(error.rolledBack, false);
    assert.match(error.rollbackNote, /登记「GHOST」没有放回去/);
    assert.match(error.rollbackNote, /versioning\/rollbacks/);
    assert.match(error.rollbackNote, /代码已经恢复到回退之前/);
    return true;
  }, '数据库一直出错时应当报告没有完全恢复');
  state.db.fail.insert = 0;
  assert.deepEqual(state.db.ids(), []);                                       // 这一行确实丢了，只能按记录文件手工恢复
  const saved = git(REPO, 'rev-parse', 'HEAD');
  assert.equal(git(REPO, 'log', '-1', '--format=%s'), 'Auto-save before rollback');
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), '');   // 原来没提交的改动都在这个提交里
  assert.equal(snapshot(), filesBefore);
  assert.equal(git(REPO, 'for-each-ref', '--format=%(objectname)', 'refs/devforge-restore/'), saved);   // 恢复点引用保留
  const last = records().find((r) => r.state === 'failed');                 // 记录文件按随机 ID 命名，不能取目录里的最后一个
  assert.ok(last, '应当有一份“失败”的记录');
  assert.deepEqual(idsOf(last.registrations.removed), ['ghost']);               // 被撤销的登记整行都在记录里
  // 恢复点的版本记录里有回退前的整份应用登记
  const versionRecord = JSON.parse(fs.readFileSync(path.join(DATA, 'versioning', 'versions', `${saved}.json`), 'utf8'));
  assert.deepEqual(idsOf(versionRecord.pages), ['ghost']);
});

test('回退失败、登记没放回去之后：回退到恢复点的提交，登记按当时的记录补回来', async () => {
  const { c1 } = buildRepo();
  // 之后两个版本：先去掉 /b 这个应用，又把它加回来
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + '];\n');
  const noB = commitAll('feat: drop b');
  write(REPO, 'frontend/src/router/index.js', ROUTER_HEAD + routeLine('/a') + routeLine('/b') + '];\n');
  write(REPO, 'frontend/src/views/BPage.vue', 'B v4\n');
  commitAll('feat: b is back');
  write(REPO, 'shared/utils.js', 'export const version = 98;\n');                 // 工作区里还有没提交的改动
  const state = setup({ a: row('a', '/a'), b: row('b', '/b', { title: '看板', app_project_id: 'proj-1' }) });
  state.failAt.step = 'done';                                                  // 登记已经撤销之后才出错，而这时数据库写不进去、放不回去
  state.db.fail.insert = 99;
  await assert.rejects(state.engine.execute(noB, (await state.engine.plan(noB)).visible.token), (error) => {
    assert.equal(error.rolledBack, false);
    return true;
  });
  state.db.fail.insert = 0;
  assert.deepEqual(state.db.ids(), ['a']);                                    // /b 的登记丢了
  const saved = git(REPO, 'rev-parse', 'HEAD');
  assert.equal(git(REPO, 'log', '-1', '--format=%s'), 'Auto-save before rollback');

  // 数据库恢复之后：回退到恢复点的提交，代码不用动，登记按当时的记录补回来（整行，不只是路由）
  const plan = await state.engine.plan(saved);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.equal(plan.visible.will.restoreCount + plan.visible.will.removeCount, 0);
  assert.deepEqual(plan.visible.will.restorePages, [{ route: '/b', title: '看板', from: 'record' }]);
  const result = await state.engine.execute(saved, plan.visible.token);
  assert.deepEqual(result.registrations, { unregistered: 0, restored: 1 });
  assert.deepEqual(state.db.ids(), ['a', 'b']);
  assert.equal(state.db.pages.find((p) => p.id === 'b').app_project_id, 'proj-1');
  assert.equal(git(REPO, 'rev-parse', 'HEAD'), saved);                         // 代码没有变化，不产生新的提交
  assert.equal(read('frontend/src/router/index.js'), ROUTER_HEAD + routeLine('/a') + routeLine('/b') + '];\n');
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(read('shared/utils.js'), 'export const version = 98;\n');     // 没提交的改动在恢复点的提交里，没有丢
  assert.equal(state.store.read(saved).meta.trigger, 'before-rollback');       // 恢复点那份记录的来历不变，登记是最新的
  assert.deepEqual(idsOf(state.store.read(saved).pages), ['a', 'b']);
});

test('回退：同一个位置上，一个版本是文件、另一个版本是目录', async () => {
  const { c1 } = buildRepo();
  // C3：两个原本是文件的位置变成目录
  rmd('server/api/x.js');
  write(REPO, 'server/api/x.js/extra.js', 'x extra\n');
  rmd('server/api/y.js');
  write(REPO, 'server/api/y.js/handler.js', 'y handler\n');
  const dirs = commitAll('feat: files become dirs');
  // C4：又变回文件
  rmd('server/api/x.js');
  rmd('server/api/y.js');
  write(REPO, 'server/api/x.js', 'x file again\n');
  write(REPO, 'server/api/y.js', 'y file again\n');
  commitAll('feat: dirs become files');
  const state = setup({ a: row('a', '/a'), b: row('b', '/b') });

  // 现在是文件、目标版本是目录：先移走文件，再写出目录里的文件
  let plan = await state.engine.plan(dirs);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.restore, ['server/api/x.js/extra.js', 'server/api/y.js/handler.js']);
  assert.deepEqual(plan.visible.will.remove, ['server/api/x.js', 'server/api/y.js']);
  await state.engine.execute(dirs, plan.visible.token);
  assert.equal(exists('server/api/x.js/extra.js'), true);
  assert.equal(read('server/api/x.js/extra.js'), 'x extra\n');
  assert.equal(read('server/api/y.js/handler.js'), 'y handler\n');

  // 现在是目录、目标版本是文件（或者没有）：先移走目录里的文件（目录随之为空、一并去掉），再写出文件
  plan = await state.engine.plan(c1);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  await state.engine.execute(c1, plan.visible.token);
  assert.equal(read('server/api/x.js'), 'export const x = 2;\n');
  assert.equal(exists('server/api/x.js/extra.js'), false);
  assert.equal(exists('server/api/y.js'), false);
  assert.equal(git(REPO, 'status', '--porcelain'), '');                     // 这个用例开始时把工作区整个提交了，没有未提交的改动
});

test('回退：重新写出来的文件跟着所在目录的属主（AI 用哪个账号建的目录，文件就还是那个账号的）', async () => {
  if (typeof process.getuid === 'function' && process.getuid() !== 0) return;     // 不是 root 时改不了属主：这个用例不适用
  buildRepo();
  const dir = path.join(REPO, 'frontend/src/views/owned');
  const uid = (file) => { const st = fs.statSync(file); return `${st.uid}:${st.gid}`; };
  write(REPO, 'frontend/src/views/owned/Thing.vue', 'thing\n');
  write(REPO, 'frontend/src/views/owned/Other.vue', 'other\n');
  write(REPO, 'frontend/src/views/owned/sub/Deep.vue', 'deep\n');
  const target = commitAll('feat: owned dir');                                   // 目标版本里有这些文件；从这以后工作区是干净的
  fs.chownSync(dir, 1234, 1234);                                                 // 这个目录是另一个账号建的（例如运行 CLI 的账号）
  rm('frontend/src/views/owned/Thing.vue');
  rmd('frontend/src/views/owned/sub');
  commitAll('feat: owned files removed');
  const state = setup({ a: row('a', '/a'), b: row('b', '/b') });
  const plan = await state.engine.plan(target);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.deepEqual(plan.visible.will.restore, ['frontend/src/views/owned/Thing.vue', 'frontend/src/views/owned/sub/Deep.vue']);
  await state.engine.execute(target, plan.visible.token);
  // 还原先前没有的文件：属主跟着离它最近的已有目录（owned）；为此新建的目录（sub）也是；更上层的目录不被改动
  assert.equal(uid(path.join(dir, 'Thing.vue')), '1234:1234');
  assert.equal(uid(path.join(dir, 'sub')), '1234:1234');
  assert.equal(uid(path.join(dir, 'sub', 'Deep.vue')), '1234:1234');
  assert.equal(uid(path.join(REPO, 'frontend/src/views')), '0:0');
  assert.equal(read('frontend/src/views/owned/Thing.vue'), 'thing\n');
  // 之后 Other.vue 又被改过（文件属于那个账号）：回退做到一半失败、恢复回来到回退之前时，内容和属主都不变
  write(REPO, 'frontend/src/views/owned/Other.vue', 'other v2\n');
  commitAll('feat: other changed');
  fs.chownSync(path.join(dir, 'Other.vue'), 1234, 1234);
  const state2 = setup({ a: row('a', '/a'), b: row('b', '/b') });
  const plan2 = await state2.engine.plan(target);
  assert.ok(plan2.visible.will.restore.includes('frontend/src/views/owned/Other.vue'));
  state2.failAt.step = 'commit';                                                  // 文件已经写成目标版本的内容之后才出错
  await assert.rejects(state2.engine.execute(target, plan2.visible.token), (error) => {
    assert.equal(error.rolledBack, true, error.rollbackNote);
    return true;
  });
  assert.equal(read('frontend/src/views/owned/Other.vue'), 'other v2\n');
  assert.equal(uid(path.join(dir, 'Other.vue')), '1234:1234');
  assert.equal(uid(path.join(dir, 'Thing.vue')), '1234:1234');                        // 这个用例里没有被改动过的文件保持原样
  fs.chownSync(dir, 0, 0);                                                       // 收尾：容器删掉之前不留下别的属主写的目录
});

test('回退没做成：原来没有提交的文件也回到“没有提交”的样子（以恢复点的提交为准）', async () => {
  const { c1 } = buildRepo();
  // 这个文件在目标版本里有，之后的提交删掉了它，现在磁盘上又有一份没提交的
  write(REPO, 'frontend/src/components/Extra.vue', 'extra untracked\n');
  const state = setup({ a: row('a', '/a'), b: row('b', '/b') });
  const plan = await state.engine.plan(c1);
  assert.ok(plan.visible.will.restore.includes('frontend/src/components/Extra.vue'));
  state.failAt.step = 'commit';                                                // 文件已经写成目标版本的内容之后才出错
  await assert.rejects(state.engine.execute(c1, plan.visible.token), (error) => {
    assert.equal(error.rolledBack, true, error.rollbackNote);
    return true;
  });
  assert.equal(read('frontend/src/components/Extra.vue'), 'extra untracked\n');
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), 'M server/data/records.json\n M shared/utils.js\n?? frontend/src/components/Extra.vue\n?? notes.txt');
});

test('回退没做成：回退之前已经放进暂存区的改动（暂存的修改、新增、改名），恢复之后还是暂存的状态', async () => {
  // 任务被中断、AI 自己执行过 git add、提交没有成功，都会在暂存区里留下改动。这时回退又中途中途失败：
  // 工作区的文件、HEAD 和暂存区都要回到回退之前的样子 —— 只移动分支指针，暂存区按回退之前记下的那一份恢复，工作区的文件不动
  const FILES = ['shared/utils.js', 'frontend/src/New.vue', 'frontend/src/views/Home.vue', 'frontend/src/views/HomePage.vue', 'notes.txt', 'server/data/records.json'];
  const snapshot = () => FILES.map((f) => (exists(f) ? read(f) : '<没有>')).join('|');
  for (const step of ['autosave', 'read-tree', 'remove', 'checkout-index', 'commit', 'registrations', 'done']) {
    const { c1 } = buildRepo();
    write(REPO, 'frontend/src/New.vue', '<template>new</template>\n');
    git(REPO, 'add', 'shared/utils.js', 'frontend/src/New.vue');                                 // 已暂存的修改、已暂存的新文件
    git(REPO, 'mv', 'frontend/src/views/HomePage.vue', 'frontend/src/views/Home.vue');          // 已暂存的改名
    const state = setup({ a: row('a', '/a'), b: row('b', '/b') });
    const headBefore = git(REPO, 'rev-parse', 'HEAD');
    const indexBefore = git(REPO, 'write-tree');
    const statusBefore = git(REPO, 'status', '--porcelain', '--untracked-files=all');
    const filesBefore = snapshot();
    assert.match(statusBefore, /R  frontend\/src\/views\/HomePage\.vue -> frontend\/src\/views\/Home\.vue/);     // 前提：暂存区里确实有一次改名
    const plan = await state.engine.plan(c1);
    assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
    state.failAt.step = step;
    await assert.rejects(state.engine.execute(c1, plan.visible.token), (error) => {
      assert.equal(error.rolledBack, true, `${step}：${error.rollbackNote}`);
      return true;
    }, `在 ${step} 这一步应当失败`);
    assert.equal(git(REPO, 'rev-parse', 'HEAD'), headBefore, step);
    assert.equal(git(REPO, 'write-tree'), indexBefore, `${step}：暂存区应当回到回退之前的样子`);
    assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), statusBefore, step);
    assert.equal(snapshot(), filesBefore, `${step}：恢复之后与回退之前不完全一样`);
    assert.deepEqual(state.db.ids(), ['a', 'b'], step);
    assert.equal(records().at(-1).state, 'failed-recovered', step);
    assert.equal(git(REPO, 'for-each-ref', 'refs/devforge-restore/'), '', `${step}：恢复点引用应当去掉`);
  }

  // 自动保存已经提交、恢复点还没有留下来的时候就失败（这里让“记下恢复点引用”的那一步出错）：
  // 提交撤掉，暂存区和工作区都还是回退之前的样子
  const { c1 } = buildRepo();
  write(REPO, 'frontend/src/New.vue', '<template>new</template>\n');
  git(REPO, 'add', 'shared/utils.js', 'frontend/src/New.vue');
  git(REPO, 'mv', 'frontend/src/views/HomePage.vue', 'frontend/src/views/Home.vue');
  fs.rmSync(DATA, { recursive: true, force: true });
  const db = fakeDb({ a: row('a', '/a'), b: row('b', '/b') });
  const store = createVersionStore({ dir: path.join(DATA, 'versioning', 'versions') });
  const realGit = (args, options = {}) => new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.quotePath=false', ...args], { cwd: REPO }, (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })));
    if (options.input !== undefined) child.stdin.end(options.input);
  });
  const engine = createRollbackEngine({
    appDir: REPO, dataDir: DATA, db, store,
    hooks: { git: async (args, options) => { if (args[0] === 'update-ref') throw new Error('注入的失败：update-ref'); return realGit(args, options); } }
  });
  const headBefore = git(REPO, 'rev-parse', 'HEAD');
  const indexBefore = git(REPO, 'write-tree');
  const statusBefore = git(REPO, 'status', '--porcelain', '--untracked-files=all');
  const filesBefore = snapshot();
  await assert.rejects(engine.execute(c1, (await engine.plan(c1)).visible.token), (error) => {
    assert.equal(error.rolledBack, true, error.rollbackNote);
    return true;
  }, '记下恢复点引用时出错应当失败');
  assert.equal(git(REPO, 'log', '-1', '--format=%s'), 'feat: later version');      // 自动保存的提交撤掉了
  assert.equal(git(REPO, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(git(REPO, 'write-tree'), indexBefore, '暂存区应当回到回退之前的样子');
  assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=all'), statusBefore);
  assert.equal(snapshot(), filesBefore);
  assert.equal(records().at(-1).state, 'failed-recovered');
  assert.equal(git(REPO, 'for-each-ref', 'refs/devforge-restore/'), '');
});

test('影响范围里的提醒：依赖清单、数据库结构相关的文件有变化时单独提示', async () => {
  const { c1 } = buildRepo();
  write(REPO, 'server/package.json', '{"name":"server","version":"1"}\n');
  write(REPO, 'server/db.js', '// schema v1\n');
  write(REPO, 'server/migrations/001_init.sql', '-- init\n');
  commitAll('chore: base');
  write(REPO, 'server/package.json', '{"name":"server","version":"2"}\n');
  write(REPO, 'server/db.js', '// schema v2\n');
  write(REPO, 'server/migrations/002_add_table.sql', '-- add table\n');
  commitAll('feat: change deps and schema');
  const state = setup({ a: row('a', '/a'), b: row('b', '/b') });
  const plan = await state.engine.plan(c1);
  const text = plan.visible.warnings.join('\n');
  assert.match(text, /依赖清单有变化（server\/package\.json）/);
  assert.match(text, /与数据库结构有关的文件会跟着变化（server\/db\.js、server\/migrations\/001_init\.sql、server\/migrations\/002_add_table\.sql）/);
  assert.match(text, /业务数据库里的数据不会回退/);
});

test('回退做到一半时服务退出：之后的影响范围里提示回到恢复点，回去之后提示消失', async () => {
  const { c1 } = buildRepo();
  const a = row('a', '/a'), b = row('b', '/b');
  const saved = commitAll('wip');                                              // 相当于“回退之前自动保存的提交”
  // 做到一半的那次回退已经把 b 的登记撤销了，没来得及放回去
  const state = setup({ a });
  state.store.record(saved, [a, b], { trigger: 'task' });
  // 模拟“做到一半时服务退出”：回退记录停在 prepared
  fs.mkdirSync(RECORD_DIR, { recursive: true });
  const crashed = path.join(RECORD_DIR, 'crashed.json');
  fs.writeFileSync(crashed, JSON.stringify({ id: 'crashed', time: '2026-01-02T00:00:00.000Z', state: 'prepared', target: c1, preCommit: saved, restoreRef: 'refs/devforge-restore/x' }));
  assert.match(state.engine.recoveryHint(), new RegExp(`没有做完[\\s\\S]*提交 ${saved.slice(0, 7)}`));
  let plan = await state.engine.plan(c1);
  assert.ok(plan.visible.warnings.some((w) => /没有做完/.test(w)), JSON.stringify(plan.visible.warnings));   // 看别的版本时也提示
  plan = await state.engine.plan(saved);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.ok(plan.visible.warnings.some((w) => /没有做完/.test(w)));
  assert.deepEqual(plan.visible.will.restorePages.map((x) => [x.route, x.from]), [['/b', 'record']]);
  const result = await state.engine.execute(saved, plan.visible.token);
  assert.deepEqual(result.registrations, { unregistered: 0, restored: 1 });
  assert.deepEqual(state.db.ids(), ['a', 'b']);
  assert.equal(state.engine.recoveryHint(), '');
  assert.equal(JSON.parse(fs.readFileSync(crashed, 'utf8')).state, 'interrupted-recovered');
  // 恢复点那份记录没有被覆盖：登记还是当时的那两行
  assert.deepEqual(idsOf(state.store.read(saved).pages), ['a', 'b']);
  assert.equal(state.store.read(saved).meta.trigger, 'task');

  // 代码和登记都已经与恢复点一致、只差把那次回退记成“做完”：不能以“已经一致”为由拒绝
  const again = setup({ a, b }, { keepData: true });
  const crashed2 = path.join(RECORD_DIR, 'crashed2.json');
  fs.writeFileSync(crashed2, JSON.stringify({ id: 'crashed2', time: '2026-01-03T00:00:00.000Z', state: 'prepared', target: c1, preCommit: saved, restoreRef: 'refs/devforge-restore/y' }));
  plan = await again.engine.plan(saved);
  assert.equal(plan.visible.ok, true, JSON.stringify(plan.visible.reasons));
  assert.equal(plan.visible.will.restorePages.length, 0);
  await again.engine.execute(saved, plan.visible.token);
  assert.equal(again.engine.recoveryHint(), '');
  assert.equal(JSON.parse(fs.readFileSync(crashed2, 'utf8')).state, 'interrupted-recovered');
  assert.equal(git(REPO, 'rev-parse', 'HEAD'), saved);                         // 没有产生新的提交
});

test('受保护路径的判断', () => {

  assert.equal(protectionOf('.env'), '环境配置');
  assert.equal(protectionOf('config/.env.production'), '环境配置');
  assert.equal(protectionOf('.env.example'), '');
  assert.equal(protectionOf('certs/server.key'), '密钥文件');
  assert.equal(protectionOf('server/data/records.json'), '业务数据');
  assert.equal(protectionOf('frontend/public/uploads/a.png'), '上传文件');
  assert.equal(protectionOf('data/app.db-wal'), '数据库文件');
  assert.equal(protectionOf('config/credentials.json'), '凭据文件');
  assert.equal(protectionOf('frontend/public/pwa-icons/app.png'), '上传文件');
  for (const p of ['frontend/src/views/APage.vue', 'server/index.js', 'frontend/src/router/index.js', 'README.md', 'server/data.md', 'server/database.md']) assert.equal(protectionOf(p), '', p);
});

// ==================== 版本记录 ====================

test('版本记录：已有记录不覆盖、按提交列表找最近的一份、文件权限 0600、只留数据库的列', () => {
  const dir = path.join(SANDBOX, 'store-test');
  const store = createVersionStore({ dir });
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  assert.equal(store.read(a), null);
  assert.equal(store.record('abc', [], {}), false);
  assert.equal(store.record(a, [row('a', '/a', { secret: 'x' })], { conversationId: 'c1', appProjectId: 'p1', trigger: 'task' }), true);
  assert.equal(store.record(a, [], {}), false);                                // 不覆盖
  assert.equal(store.record(b, [row('b', '/b')], { trigger: 'task' }), true);
  assert.equal(store.lookup([b, a]).commit, b);
  assert.deepEqual(idsOf(store.lookup([b]).pages), ['b']);
  assert.equal(store.lookup([]), null);
  assert.deepEqual(store.read(a).meta, { conversationId: 'c1', appProjectId: 'p1', trigger: 'task' });
  assert.equal('secret' in store.read(a).pages[0], false);
  assert.equal((fs.statSync(store.fileOf(a)).mode & 0o777), 0o600);
  assert.equal(store.write(a, [], { trigger: 'registration' }), true);        // write 才覆盖
  assert.deepEqual(store.read(a).pages, []);
  assert.equal(store.read(a).meta.trigger, 'registration');
  // refresh：登记变了而代码没变。已有的记录只更新登记，来历和记录时间保持不变；没有记录时新建
  const c = 'c'.repeat(40);
  assert.equal(store.record(c, [row('a', '/a')], { conversationId: 'c9', appProjectId: 'p9', trigger: 'task' }), true);
  const first = store.read(c);
  assert.equal(store.refresh('abc', [], {}), false);
  assert.equal(store.refresh(c, [row('a', '/a', { title: '改名之后' })], { trigger: 'unregister' }), true);
  const refreshed = store.read(c);
  assert.equal(refreshed.time, first.time);
  assert.equal(refreshed.meta.conversationId, 'c9');
  assert.equal(refreshed.meta.appProjectId, 'p9');
  assert.equal(refreshed.meta.trigger, 'task');
  assert.equal(refreshed.meta.updatedBy, 'unregister');
  assert.equal(refreshed.pages[0].title, '改名之后');
  const d = 'd'.repeat(40);
  assert.equal(store.refresh(d, [row('b', '/b')], { trigger: 'before-rollback' }), true);   // 没有记录：新建
  assert.deepEqual([idsOf(store.read(d).pages), store.read(d).meta.trigger], [['b'], 'before-rollback']);
  assert.equal(store.refresh(null, [], {}), false);
});


// ==================== 互斥 ====================

test('互斥：回退与“彻底删除应用”同一时间只能有一个；释放后可以再申请', () => {
  assert.equal(lock.currentOperation(), '');
  const purge = lock.tryAcquire('purge');
  assert.equal(purge.ok, true);
  const rollback = lock.tryAcquire('rollback');
  assert.equal(rollback.ok, false);
  assert.equal(rollback.heldBy, 'purge');
  assert.match(rollback.message, /彻底删除应用/);
  assert.equal(lock.tryAcquire('purge').ok, false);
  assert.equal(lock.currentOperation(), 'purge');
  purge.release();
  purge.release();                                                              // 重复释放没有副作用
  assert.equal(lock.currentOperation(), '');
  const again = lock.tryAcquire('rollback');
  assert.equal(again.ok, true);
  assert.match(lock.tryAcquire('purge').message, /版本回退/);
  again.release();
  assert.equal(lock.currentOperation(), '');
});

// ==================== modules/git.js：工作区指纹与提交 ====================

test('工作区指纹：改动受版本管理的文件、新增未跟踪文件都会变；只动被忽略的文件、业务数据、环境配置不变', async () => {
  buildRepo();
  const first = await gitModule.workingTreeSignature();
  assert.equal(typeof first, 'string');
  assert.equal(await gitModule.workingTreeSignature(), first);                 // 什么都没变：两次一样
  write(REPO, 'node_modules/pkg/index.js', 'ignored');
  write(REPO, 'uploads/another.bin', 'ignored too');
  assert.equal(await gitModule.workingTreeSignature(), first);                 // 被忽略的文件不算
  // 应用运行时自己写的文件：受版本管理的数据文件（server/data/records.json）、环境配置、新出现的数据文件、数据库文件
  write(REPO, 'server/data/records.json', '{"rows": 43}');
  write(REPO, '.env', 'MODEL_KEY=rotated-again');
  write(REPO, 'server/data/notes.json', '{"n": 1}');
  write(REPO, 'server/data/app.db', 'sqlite-bytes');
  write(REPO, 'server/credentials.json', '{}');
  assert.equal(await gitModule.workingTreeSignature(), first);                 // 都不算代码改动
  write(REPO, 'shared/utils.js', 'export const version = 100;\n');           // 同一个文件又改了：内容不同，指纹不同
  const second = await gitModule.workingTreeSignature();
  assert.notEqual(second, first);
  write(REPO, 'frontend/src/New.vue', '<template />');
  const third = await gitModule.workingTreeSignature();
  assert.notEqual(third, second);
  write(REPO, 'frontend/src/New.vue', '<template>changed</template>');        // 未跟踪文件内容变了（大小变了）
  assert.notEqual(await gitModule.workingTreeSignature(), third);
  rm('frontend/src/New.vue');
  write(REPO, 'shared/utils.js', 'export const version = 99;\n');
  assert.equal(await gitModule.workingTreeSignature(), first);                 // 改回原样：指纹也回到原样
  // 删除受版本管理的文件、把它加进暂存区：都算
  rm('frontend/src/views/APage.vue');
  const removed = await gitModule.workingTreeSignature();
  assert.notEqual(removed, first);
  git(REPO, 'add', '-A');
  const added = await gitModule.workingTreeSignature();
  assert.notEqual(added, first);                                             // 加进暂存区之后仍然是一次改动
  // 暂存区里是一次改名（旧文件已经不在，新文件加进了暂存区）：git 会把它报成一行“改名”，指纹仍要取得到（取不到会退回“登记了页面才算有改动”的判断方式）
  git(REPO, 'mv', 'frontend/src/views/HomePage.vue', 'frontend/src/views/Renamed.vue');
  const staged = await gitModule.workingTreeSignature();
  assert.equal(typeof staged, 'string');
  assert.notEqual(staged, added);
  git(REPO, 'mv', 'frontend/src/views/Renamed.vue', 'frontend/src/views/HomePage.vue');
  assert.equal(await gitModule.workingTreeSignature(), added);                // 改名撤掉：指纹回到原样
  assert.equal(await gitModule.getHeadCommit(), git(REPO, 'rev-parse', 'HEAD'));
});

test('提交：需求里的反引号、$() 只是普通字符；返回完整提交号；只提交指定路径', async () => {
  buildRepo();
  const marker = '/tmp/ss-versioning/injected';
  const tricky = '做一个页面，名字叫 `touch ${MARKER}`，价格是 $(touch ${MARKER}) 美元，还有 "引号" 和 \\反斜杠'.replaceAll('${MARKER}', marker);
  const all = await gitModule.commitChanges(tricky);
  assert.equal(all.committed, true);
  assert.match(all.commitId, /^[0-9a-f]{40}$/);
  assert.equal(all.commitHash, all.commitId.slice(0, 7));
  assert.equal(fs.existsSync(marker), false, '提交信息里的命令不应该被执行');
  assert.equal(git(REPO, 'log', '-1', '--format=%s'), tricky);                 // 原样保存
  assert.equal(git(REPO, 'status', '--porcelain'), '');                        // 全部改动都进了这个提交

  // 只提交指定路径：别的文件（包括已经暂存的）留在工作区；文件名里有空格、中文、方括号也没问题；
  // 列进来但既不存在、仓库里也没有的路径被忽略
  write(REPO, 'frontend/src/views/APage.vue', 'A v4\n');
  write(REPO, 'server/index.js', '// server v4\n');
  write(REPO, 'frontend/src/views/中文 文件[1].vue', '中文\n');
  git(REPO, 'add', 'frontend/src/views/中文 文件[1].vue');
  const only = await gitModule.commitChanges('chore: only a page', { paths: ['frontend/src/views/APage.vue', 'frontend/src/views/中文 文件[1].vue', 'frontend/src/never-existed.vue'] });
  assert.equal(only.committed, true, only.error);
  assert.deepEqual(git(REPO, 'show', '--name-status', '--format=', 'HEAD').split('\n'), ['M\tfrontend/src/views/APage.vue', 'A\tfrontend/src/views/中文 文件[1].vue']);
  assert.equal(read('server/index.js'), '// server v4\n');
  assert.equal(git(REPO, 'status', '--porcelain'), 'M server/index.js');                     // 没有提交的那个文件还在工作区里
  // 指定的路径里没有改动：不产生提交，HEAD 不动
  const none = await gitModule.commitChanges('chore: nothing here', { paths: ['frontend/src/views/HomePage.vue'] });
  assert.equal(none.committed, false);
  assert.equal(await gitModule.getHeadCommit(), only.commitId);
  // 没有改动时不提交
  git(REPO, 'checkout', '--', 'server/index.js');
  assert.equal((await gitModule.commitChanges('chore: no changes')).committed, false);
});
