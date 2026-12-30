import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { analyzeOwnership, danglingRefs, checkSyntax, findRouteEntry, OWNERSHIP_LIMITS } from '../helpers/app-ownership.js';
import { httpStatusOf } from '../helpers/http-status.js';
import { getSupabase } from './supabase.js';
import { commitChanges } from './git.js';
import { recordVersion } from './versioning.js';
import { tryAcquire } from '../helpers/op-lock.js';
import { requestQueue, getAllConversationQueues } from './queue.js';
import { startPublish } from './publish.js';
import { getAppProdStatus } from './process.js';

/**
 * 删除应用（TASK-11-FINAL）。控制台里登记的应用只是代码仓库里的一条路由，所以删除分两种：
 *
 *   仅移除登记   DELETE /api/pages/:id（原有接口，行为不变）——只删控制台里这一条记录，代码、页面、接口都还在。
 *   彻底删除     POST  /api/pages/:id/purge { token } —— 在移除登记之外，再删除这个应用独占的代码，让它不再提供线上服务。
 *
 * 彻底删除的步骤：
 *   1. 重新分析一遍并核对 token（用户看到并确认的影响范围必须和此刻的一模一样）；
 *   2. 登记文件改写后的全文先做语法检查，通过了才开始动文件；
 *   3. 改写路由登记与后端接口登记，删除独占的文件，去掉因此变空的目录；
 *   4. 校验：全仓库不能出现新的“指向不存在文件的引用”；
 *   5. 提交到代码仓库（之后可以在“发布与版本”里整体回退）；
 *   6. 删除控制台里的登记记录；
 *   7. 生产环境在运行的话，重新发布一次，让线上不再提供这个应用。
 * 第 3–6 步任何一步失败，都把文件恢复成删除前的样子；已经提交的，把这次提交撤掉。
 * 历史对话一律不动。哪些文件算“独占”见 helpers/app-ownership.js。
 *
 * 业务数据（TASK-11-CLOSE）：影响范围里单独列出能确认只属于这个应用的数据文件，默认不删。
 * 请求里明确带 deleteData: true 时才随彻底删除一起删；数据文件和代码文件一样先读进内存备份，失败时一起恢复。
 * 在代码仓库里有记录的数据文件，删除会随这次提交一起进仓库（可以在“发布与版本”里回退找回）；
 * 不在仓库里的（被 .gitignore 忽略的）删掉就找不回来，影响范围里会如实写明。
 */

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../app');     // 与 modules/git.js 相同：代码卷挂在 /app/app
const SRC_DIR = path.join(APP_DIR, 'frontend/src'), SERVER_DIR = path.join(APP_DIR, 'server'), ICON_DIR = path.join(APP_DIR, 'frontend/public/pwa-icons');
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

/** 生产环境的状态与发布。隔离环境里没有 docker，测试时会把这两个函数换成替身（见 deploy/tests/app_purge_test.mjs） */
export const removalHooks = {
  prodStatus: () => getAppProdStatus(),
  publish: () => startPublish({ trigger: 'console' })
};

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...(extra || {}) });

// Git：参数按数组传，不经过外壳
function git(args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', ...args], { cwd: APP_DIR, timeout: 30000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().split('\n')[0].slice(0, 300)));
      else resolve(stdout);
    });
  });
}

async function repoState() {
  try {
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    // 未提交的文件逐个列出（默认写法只给出目录名，例如“?? public/pwa-icons/”）
    const dirty = (await git(['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).map((line) => line.slice(3).trim());
    return { available: true, head, clean: dirty.length === 0, dirty };
  } catch (error) {
    return { available: false, head: null, clean: false, dirty: [], error: error.message };
  }
}

/** 这些文件里哪些在代码仓库里有记录（随彻底删除一起删掉之后，还能从“发布与版本”回退找回的只有这些） */
async function trackedPaths(paths) {
  if (!paths.length) return new Set();
  try { return new Set((await git(['ls-files', '-z', '--', ...paths])).split('\0').filter(Boolean)); }
  catch { return new Set(); }
}

/** 有任务正在执行或排队：这时 AI 可能正在改代码，不能动代码仓库 */
export function isTaskRunning() {
  return (requestQueue.pending || 0) > 0 || (requestQueue.size || 0) > 0 || Object.keys(getAllConversationQueues()).length > 0;
}

async function loadPage(id) {
  const { data, error } = await getSupabase().from('interactive_pages').select('*').eq('id', id).single();
  if (error || !data) throw fail(404, '应用不存在');
  return data;
}

// 这个应用自己的 PWA 图标（文件名以应用 ID 开头）
function iconFileOf(page) {
  const m = /^\/pwa-icons\/([A-Za-z0-9_-]+\.[A-Za-z0-9]{1,5})$/.exec(typeof page.pwa_icon === 'string' ? page.pwa_icon : '');
  return m && m[1].startsWith(page.id) ? path.join(ICON_DIR, m[1]) : null;
}

async function planInternal(pageId) {
  const page = await loadPage(pageId);
  const repo = await repoState();
  const busy = isTaskRunning();
  let analysis;
  try { analysis = analyzeOwnership({ appDir: APP_DIR, routePath: page.route_path, iconFile: iconFileOf(page) }); }
  catch (error) { analysis = { ok: false, reasons: ['分析代码时出错：' + error.message], keep: null }; }
  const rel = analysis._rel || ((f) => path.relative(APP_DIR, f));
  const reasons = [...(analysis.reasons || [])];
  const files = analysis.ok ? [...analysis.frontend.owned, ...(analysis.backend ? analysis.backend.owned : []), ...(analysis.icon ? [analysis.icon] : [])] : [];
  // 未提交的改动里，这个应用自己将被删除的文件不算（例如刚上传、还没有提交的图标）
  const going = new Set(files);
  const dirty = repo.dirty.filter((p) => !going.has(path.join(APP_DIR, p)));
  if (!repo.available) reasons.push(`代码仓库不可用（${repo.error || '还没有初始化'}），删除之后无法回退`);
  else if (dirty.length) reasons.push(`代码仓库里有 ${dirty.length} 处未提交的改动（例如 ${dirty.slice(0, 3).map((x) => x.replace(/\/$/, '').split('/').pop() || x).join('、')}）。彻底删除会把它们一起提交，请先处理这些改动`);
  if (busy) reasons.push('有任务正在执行或排队，AI 可能正在改代码：等任务结束再删除');
  // 登记文件本身要先是对的：它自己就有语法错误时，改写之后对不对无从判断
  for (const e of analysis.edits || []) {
    const checked = checkSyntax(e.file, fs.readFileSync(e.file, 'utf8'));
    if (!checked.ok) reasons.push(`${rel(e.file)} 本身有语法错误（${checked.error}），请先修复再删除`);
  }
  const ready = analysis.ok && reasons.length === 0;
  // 业务数据（TASK-11-CLOSE）：能确认只属于这个应用的数据文件。默认不删；用户勾选之后才随彻底删除一起删
  const data = analysis.ok ? (analysis.data || []) : [];
  const dataPaths = data.flatMap((d) => [d.file, ...d.sidecars]).map(rel);
  const tracked = await trackedPaths(dataPaths);
  const token = ready ? crypto.createHash('sha256').update(JSON.stringify({
    id: page.id, route: page.route_path, head: repo.head, files: files.map(rel).sort(), icon: analysis.icon ? rel(analysis.icon) : null,
    edits: analysis.edits.map((e) => crypto.createHash('sha256').update(e.source).digest('hex')),
    data: [...dataPaths].sort()
  })).digest('hex').slice(0, 24) : null;
  const visible = {
    ok: ready, reasons, token, busy,
    page: { id: page.id, title: page.title, route_path: page.route_path },
    repo: { clean: repo.available && repo.clean, head: repo.head ? repo.head.slice(0, 7) : null },
    will: analysis.ok ? {
      frontendFiles: analysis.frontend.owned.map(rel),
      backendFiles: analysis.backend ? analysis.backend.owned.map(rel) : [],
      apis: analysis.backend ? analysis.backend.apis : [],
      registrations: analysis.edits.map((e) => ({ file: rel(e.file), what: e.file === analysis.route.file ? `移除路由 ${page.route_path}` : '移除这组后端接口的 import 与 app.use 登记' })),
      icon: analysis.icon ? rel(analysis.icon) : null,
      total: files.length,
      // 业务数据文件：file 是主文件；sidecars 是它的配套文件（SQLite 的预写日志等）；recoverable = 都在代码仓库里，删了还能回退找回
      data: data.map((d) => {
        const all = [d.file, ...d.sidecars].map(rel);
        return { file: rel(d.file), sidecars: d.sidecars.map(rel), size: d.size, recoverable: all.every((p) => tracked.has(p)), tracked: all.filter((p) => tracked.has(p)).length };
      })
    } : null,
    keep: analysis.keep ? { shared: analysis.keep.shared.map(rel), uncertain: analysis.keep.uncertain } : null,
    limits: OWNERSHIP_LIMITS
  };
  return { visible, page, analysis, repo, files, rel, data };
}

/** 彻底删除之前的影响范围（给界面展示；用户确认后把 token 带回来） */
export async function buildRemovalPlan(pageId) {
  return (await planInternal(pageId)).visible;
}

/** 原地写入：文件还是原来的那个（属主、权限不变） */
function writeInPlace(file, content, st) {
  fs.writeFileSync(file, content, 'utf8');
  try { fs.chmodSync(file, st.mode & 0o7777); fs.chownSync(file, st.uid, st.gid); } catch {}
}

// 把文件恢复成删除前的样子；已经提交的，把这次提交撤掉
async function rollback(state) {
  const notes = [];
  let ok = true;
  let head = null;
  try {
    let subject = '';
    try { head = (await git(['rev-parse', 'HEAD'])).trim(); subject = (await git(['log', '-1', '--format=%s'])).trim(); } catch {}
    // 没来得及记下提交号时（提交之后的那一步出了错）：HEAD 上是这次删除的提交，就认它
    const mine = state.committed || (/^chore: 删除应用「/.test(subject) && head !== state.headBefore ? head : null);
    const undoCommit = !!mine && head === mine;
    if (mine && !undoCommit) {
      ok = false;
      notes.push(`这次删除已经提交（${mine.slice(0, 7)}），之后又有新的提交，不能自动撤掉；文件已经恢复到工作区，请在“发布与版本”里回退到 ${state.headBefore.slice(0, 7)}`);
    }
    if (undoCommit) await git(['reset', '-q', '--soft', state.headBefore]);
    for (const dir of [...state.dirs].reverse()) { try { fs.mkdirSync(dir, { recursive: true }); } catch {} }
    for (const b of state.backups) {
      fs.mkdirSync(path.dirname(b.file), { recursive: true });
      fs.writeFileSync(b.file, b.data, { mode: b.mode & 0o7777 });
      try { fs.chownSync(b.file, b.uid, b.gid); } catch {}
    }
    if (!mine || undoCommit) {
      await git(['reset', '-q']);                                   // 暂存区回到 HEAD
      const status = (await git(['status', '--porcelain'])).trim();
      if (status) { ok = false; notes.push('恢复之后工作区和删除前不完全一样：' + status.split('\n').slice(0, 3).join('；')); }
    }
  } catch (error) {
    ok = false;
    notes.push('恢复时出错：' + error.message);
  }
  return { ok, note: notes.join('；') };
}

// 这些失败的原因是专门写给用户看的（不是服务端内部的报错），所以用 422：前端对 5xx 只显示状态码
const refuse = (message) => fail(422, message);

/**
 * 删除之前的核对与备份（备份只在内存里，失败时原样恢复）。
 * 核对过程中文件发生了变化（例如应用正在改写它），lstat / readFileSync 会直接抛错：这里统一成写给用户看的原因 ——
 * 这时还没有改动任何东西（KNOWN-ISSUES 第 79 项）。
 */
function collectBackups({ files, dataFiles, analysis, rel }) {
  // 逐个核对：代码文件都在代码目录里，数据文件在 server/ 目录里；都是普通文件（不是链接、不在别的目录）
  const allowed = [SRC_DIR + path.sep, SERVER_DIR + path.sep, ICON_DIR + path.sep];
  for (const f of files) {
    const st = fs.lstatSync(f);
    if (st.isSymbolicLink() || !st.isFile() || !allowed.some((d) => f.startsWith(d))) throw refuse(`有文件不在预期的目录里，或者不是普通文件（${rel(f)}）：没有删除任何东西`);
  }
  for (const f of dataFiles) {
    const st = fs.lstatSync(f);
    if (st.isSymbolicLink() || !st.isFile() || !f.startsWith(SERVER_DIR + path.sep)) throw refuse(`业务数据文件不在预期的目录里，或者不是普通文件（${rel(f)}）：没有删除任何东西`);
  }
  // 登记文件改写之后先做语法检查
  for (const e of analysis.edits) {
    const checked = checkSyntax(e.file, e.source);
    if (!checked.ok) throw refuse(`改写 ${rel(e.file)} 之后语法不正确（${checked.error}）：没有删除任何东西`);
  }
  const danglingBefore = danglingRefs(APP_DIR);

  // 备份（只在内存里）：失败时原样恢复
  const backups = [];
  let bytes = 0;
  for (const f of files.concat(dataFiles, analysis.edits.map((e) => e.file))) {
    const st = fs.statSync(f);
    bytes += st.size;
    if (bytes > MAX_BACKUP_BYTES) throw refuse('要删除的文件太大，没有删除任何东西');
    backups.push({ file: f, data: fs.readFileSync(f), mode: st.mode, uid: st.uid, gid: st.gid });
  }
  return { backups, danglingBefore };
}

// dataFiles 由调用方算好传进来：collectBackups 要逐个核对并备份这些数据文件，漏传会让每一次彻底删除都在这里报错
// （已知问题第 102 项）。回归测试：deploy/tests/app_purge_test.mjs
function prepareBackups(plan, dataFiles) {
  try {
    return collectBackups({ ...plan, dataFiles });
  } catch (error) {
    if (error && error.status) throw error;          // refuse() 给出的原因本来就是写给用户看的
    throw refuse(`检查要删除的文件时出错（${(error && (error.code || error.message)) || '未知原因'}）：没有删除任何东西`);
  }
}

async function apply(plan, deleteData) {
  const { page, analysis, repo, files, rel } = plan;
  // 用户勾选了“同时删除业务数据”时，要一起删除的数据文件（主文件和它的配套文件）；没有勾选时为空
  const dataFiles = deleteData ? plan.data.flatMap((d) => [d.file, ...d.sidecars]) : [];
  const { backups, danglingBefore } = prepareBackups(plan, dataFiles);
  const state = { backups, dirs: [], headBefore: repo.head, committed: null };
  let extraInCommit = [];
  try {
    // 1) 改写登记
    for (const e of analysis.edits) writeInPlace(e.file, e.source, fs.statSync(e.file));
    // 2) 删除文件，再去掉因此变空的目录（只去掉空目录）
    const dirs = new Set();
    for (const f of files) {
      fs.unlinkSync(f);
      // 从文件所在目录往上记到代码目录为止（代码目录本身保留）
      for (let d = path.dirname(f); d.startsWith(APP_DIR + path.sep) && d !== SRC_DIR && d !== SERVER_DIR && d !== ICON_DIR; d = path.dirname(d)) dirs.add(d);
    }
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d); state.dirs.push(d); } catch {} }
    // 业务数据：只删列出来的文件本身，所在的目录留着（里面可能还有运行时写的别的文件）
    for (const f of dataFiles) fs.unlinkSync(f);
    // 3) 校验
    const extra = [...danglingRefs(APP_DIR)].filter((x) => !danglingBefore.has(x));
    if (extra.length) throw refuse(`删除之后有 ${extra.length} 处引用指向了不存在的文件（${extra.slice(0, 3).join('；')}）`);
    const router = analysis.edits.find((e) => e.file === analysis.route.file);
    if (findRouteEntry(fs.readFileSync(router.file, 'utf8'), page.route_path).found) throw refuse('路由登记没有去掉');
    // 4) 提交
    // 只提交计划内的路径（KNOWN-ISSUES 第 78 项）：从生成计划到提交之间，运行中的应用写进仓库目录的文件不会被一并提交
    const planned = files.concat(dataFiles, analysis.edits.map((e) => e.file)).map(rel);
    const committed = await commitChanges(`chore: 删除应用「${page.title}」（${page.route_path}）及其独占代码`, { paths: planned });
    if (!committed.committed) throw refuse('代码没有提交成功：' + String(committed.error || '未知原因').split('\n')[0].slice(0, 200));
    state.committed = (await git(['rev-parse', 'HEAD'])).trim();
    const expected = new Set(files.concat(dataFiles, analysis.edits.map((e) => e.file)).map(rel));
    extraInCommit = (await git(['show', '--name-status', '--format=', 'HEAD'])).split('\n').filter(Boolean).map((line) => line.split('\t').pop()).filter((p) => !expected.has(p));
    // 5) 删除登记
    try {
      const { error } = await getSupabase().from('interactive_pages').delete().eq('id', page.id);
      if (error) throw new Error(error.message);
    } catch (error) { throw refuse('控制台里的登记没有删除成功：' + error.message); }
    // 这个版本的记录：登记已经删除之后的状态（之后回退到这个版本时，登记以它为准）
    recordVersion(state.committed, { appProjectId: page.app_project_id || null, trigger: 'app-removal' });
    // 6) 生产环境在运行的话重新发布，让线上不再提供这个应用
    let publish = 'skipped', publishNote = '';
    try {
      const prod = await removalHooks.prodStatus();
      if (prod && prod.running) { await removalHooks.publish(); publish = 'started'; }
    } catch (error2) { publish = 'failed'; publishNote = error2.message; }
    return {
      commit: state.committed.slice(0, 7),
      removed: { frontend: analysis.frontend.owned.length, backend: analysis.backend ? analysis.backend.owned.length : 0, icon: !!analysis.icon, data: dataFiles.map(rel) },
      // 没有勾选删除业务数据时：这些数据文件原样留在原来的位置
      keptData: deleteData ? [] : plan.data.map((d) => rel(d.file)),
      extraInCommit, publish, publishNote
    };
  } catch (error) {
    const restored = await rollback(state);
    throw fail(httpStatusOf(error), error.message, { rolledBack: restored.ok, rollbackNote: restored.note, commit: state.committed ? state.committed.slice(0, 7) : null, extraInCommit });
  }
}

/**
 * 彻底删除一个应用及其独占的代码。token 必须是用户刚看到的影响范围里带的那个。
 * options.deleteData 为 true 时，连同影响范围里列出的、能确认只属于这个应用的业务数据文件一起删除（默认不删）。
 */
export async function purgeApp(pageId, token, { deleteData = false } = {}) {
  // 与版本回退互斥（helpers/op-lock.js）：两边都带失败恢复，同时进行会互相破坏
  const lock = tryAcquire('purge');
  if (!lock.ok) throw fail(409, lock.heldBy === 'purge' ? '另一个删除操作正在进行，请稍后再试' : lock.message);
  try {
    if (typeof token !== 'string' || !token) throw fail(400, '缺少确认信息：请先查看影响范围，再确认删除');
    const plan = await planInternal(pageId);
    if (!plan.visible.ok) throw fail(409, '现在不能彻底删除这个应用：' + plan.visible.reasons.join('；'), { reasons: plan.visible.reasons });
    if (plan.visible.token !== token) throw fail(409, '代码或登记在这期间有了变化，影响范围和刚才看到的不一样。请重新查看之后再确认');
    return await apply(plan, deleteData === true);
  } finally {
    lock.release();
  }
}
