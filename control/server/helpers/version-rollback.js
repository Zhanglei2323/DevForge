import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';

/**
 * 版本回退（TASK-12）：把应用代码仓库恢复成指定版本的完整状态。
 * 纯逻辑，不直接依赖数据库、任务队列这些模块（都由调用方注入），便于单测。正式环境的接线在 modules/version-rollback.js。
 *
 * 回退后要做到的：
 *   - 受版本管理的代码和文件结构，与目标版本完全一致：被修改的文件还原、被删除的文件找回来、
 *     目标版本之后才新增的受管文件移走；
 *   - 应用登记与代码对应：代码里已经没有这个应用了，控制台里的登记随之撤销（先记下来，回得来）；
 *     代码里有这个应用而控制台里没有登记，按当时的登记记录补回来；
 *   - 不碰的东西一律不碰：业务数据、上传文件、密钥与环境配置、没有被版本管理的文件（含被 .gitignore 忽略的）。
 *     它们有的在仓库里（随提交进来的数据文件），有的不在；回退既不还原它们，也不删除它们；
 *   - 回退之前先留好恢复点：未提交的改动先保存成提交；回退前的那个提交另记一个引用（refs/devforge-restore/…），
 *     当时的应用登记也记一份。中途任何一步失败，文件、提交、登记都回到回退之前的样子。
 *
 * 做法上不使用 git clean、git reset --hard：每一步只动计划里列出来的路径。
 *   1. git read-tree <目标版本>          暂存区变成目标版本的内容（工作区这时还没动）
 *   2. 受保护路径的暂存记录改回现在的样子  它们不参与这次回退，提交里也保持原样
 *   3. 删除计划里要移走的文件（逐个路径），顺手去掉因此变空的目录
 *      （计划按 git diff --no-renames 列出：之后挪过位置的文件，旧位置还原、新位置移走，各算一个路径）
 *   4. git checkout-index                把要还原的文件从暂存区写到工作区
 *      （先删后写：同一个位置上，一个版本是文件、另一个版本是目录时，两种顺序里只有这一种走得通）
 *   5. 核对：除了受保护的路径，工作区和暂存区都与目标版本一致
 *   6. 提交（Rollback to <版本>）
 *   7. 同步应用登记
 */

const HASH_RE = /^[0-9a-f]{6,40}$/;
// 目标版本与现在不一样、而且值得单独提醒的文件：依赖清单（回退代码不会自己重装依赖）、数据库结构相关的代码（业务数据不随代码回退）
const DEPENDENCY_RE = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|requirements\.txt|Pipfile(\.lock)?|pyproject\.toml|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|composer\.json|composer\.lock|pom\.xml|build\.gradle)$/;
const SCHEMA_RE = /(^|\/)migrations?\/|(^|\/)(schema|database|db|sqlite)[-_.a-z0-9]*\.(js|mjs|cjs|ts|py|sql|json)$/i;
const ROUTER_FILE = 'frontend/src/router/index.js';
const RESTORE_REF_PREFIX = 'refs/devforge-restore/';
const MAX_LISTED = 200;            // 影响范围里每个列表最多列出的路径数（总数另给）

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...(extra || {}) });

/**
 * 回退时不还原、不删除、也不写进这次提交的路径（相对代码仓库根目录）：
 * 业务数据、上传文件、密钥与环境配置、数据库文件。
 * 这些文件如果不在版本管理里，本来就不会被动到；在版本管理里的（例如应用后端写数据时被某次提交带了进去），靠这里保护。
 */
const PROTECTED_RULES = [
  { re: /(^|\/)\.env(\.[^/]+)?$/i, except: /(^|\/)\.env\.(example|sample|template)$/i, what: '环境配置' },
  { re: /\.(pem|key|p12|pfx|jks|keystore)$/i, what: '密钥文件' },
  { re: /(^|\/)(credentials?|secrets?)(\.[^/]+)?$/i, what: '凭据文件' },
  { re: /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i, what: '密钥文件' },
  { re: /^server\/data\//, what: '业务数据' },
  { re: /(^|\/)(uploads?|pwa-icons)\//i, what: '上传文件' },
  { re: /\.(db|sqlite|sqlite3)(-(wal|shm|journal))?$/i, what: '数据库文件' }
];

/** 这个路径受不受保护；受保护时返回说明，否则返回空串 */
export function protectionOf(relPath) {
  const p = String(relPath || '');
  for (const rule of PROTECTED_RULES) {
    if (!rule.re.test(p)) continue;
    if (rule.except && rule.except.test(p)) continue;
    return rule.what;
  }
  return '';
}

/**
 * 路由文件里登记的页面路由。
 * reliable 为 false 表示文件里有不是字面量的 path（变量、带插值的模板字符串），或者注释删不干净，没法据此判断“哪些应用还在”。
 * 这时调用方只做有把握的事：不撤销任何登记。
 */
export function extractRoutes(source) {
  const paths = new Set();
  if (typeof source !== 'string' || !source.trim()) return { paths, reliable: true };
  // 注释掉的旧路由不算数：先去掉块注释和整行的行注释
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  let reliable = true;
  const literal = /\bpath\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  let m;
  while ((m = literal.exec(code)) !== null) {
    const quote = m[1];
    const value = m[2];
    if (quote === '`' && /\$\{/.test(value)) { reliable = false; continue; }
    const text = value.replace(/\\(.)/g, '$1');
    if (text.startsWith('/')) paths.add(text);
  }
  // 不是字面量的 path：判断不了
  if (/\bpath\s*:\s*[^'"`\s]/.test(code)) reliable = false;
  if (/\bpath\s*:\s*$/.test(code)) reliable = false;       // path 换行之后再写值
  return { paths, reliable };
}

/**
 * git diff --name-status -z 输出的条目：{ status, path }，path 都按“这个路径要怎么处理”给出。
 * 普通条目占两个字段（状态、路径）。改名（R）和复制（C）占三个字段（状态、旧路径、新路径），按两个路径算：
 * 改名的旧路径在目标版本里、现在没有（要还原），新路径现在有、目标版本里没有（要移走）；复制的新路径要移走，旧路径两边都有。
 * 调用 git 时带了 --no-renames，正常不会出现 R / C；这里照常按三个字段解析，是防止那个参数以后被去掉时又漏掉新路径。
 */
export function parseNameStatus(raw) {
  const tokens = String(raw || '').split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length && tokens[i] !== '';) {
    const status = tokens[i][0];
    if (status === 'R' || status === 'C') {
      if (status === 'R') entries.push({ status: 'D', path: tokens[i + 1] });
      entries.push({ status: 'A', path: tokens[i + 2] });
      i += 3;
    } else {
      entries.push({ status, path: tokens[i + 1] });
      i += 2;
    }
  }
  return entries;
}

/** 把路由变成一个看得懂的标题：/t11-close-c → T11 close c */
function titleOfRoute(route) {
  const last = String(route).split('/').filter(Boolean).pop() || String(route);
  const words = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[-_]+/).filter(Boolean);
  const text = words.join(' ');
  return text ? text[0].toUpperCase() + text.slice(1) : String(route);
}

export function createRollbackEngine({ appDir, dataDir, db, store, activity, hooks = {} }) {
  if (!appDir || !dataDir || !db || !store) throw new Error('createRollbackEngine：参数不完整');
  const recordDir = path.join(dataDir, 'versioning', 'rollbacks');
  let running = false;
  /** 上一次没有做完的回退（控制服务在回退途中退出或重启）。进程启动后看一次 */
  let unfinished = null;
  function loadUnfinished() {
    if (unfinished) return unfinished;
    try {
      const items = fs.readdirSync(recordDir)
        .map((name) => { try { return JSON.parse(fs.readFileSync(path.join(recordDir, name), 'utf8')); } catch { return null; } })
        .filter((item) => item && (item.state === 'started' || item.state === 'prepared') && item.preCommit);
      if (items.length) unfinished = items.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')))[0];
    } catch {}
    return unfinished;
  }
  /** 上一次没有做完的那次回退，这一次正好回到了它的恢复点：代码和登记都回来了，那条记录标记为已恢复 */
  function resolveUnfinished(item, byId) {
    try {
      const file = path.join(recordDir, `${item.id}.json`);
      if (fs.existsSync(file)) {
        const body = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (body.state === 'started' || body.state === 'prepared') {
          body.state = 'interrupted-recovered';
          body.resolvedBy = byId;
          saveRecord(body);
        }
      }
    } catch {}
    unfinished = null;
  }
  /** 上一次没有做完的回退留给用户的提示；没有就是空串 */
  const recoveryHint = () => {
    const item = loadUnfinished();
    if (!item) return '';
    return `上一次回退（回到 ${String(item.target || '').slice(0, 7)}）没有做完，代码可能停在中间状态。在“发布与版本”里回退到提交 ${String(item.preCommit).slice(0, 7)}（回退之前自动保存的那个版本），代码和应用登记会恢复到那次回退之前的样子`;
  };
  /** 测试时用来在某一步注入失败、或者替换 git 的执行 */
  const step = async (name, info) => { if (hooks.beforeStep) await hooks.beforeStep(name, info || {}); };

  /** hooks.git：整个替换 git 的执行；hooks.onGit：只是观察（单测用它核对全程没有用过 git clean / reset --hard） */
  function git(args, { input } = {}) {
    if (hooks.git) return hooks.git(args, { input });
    if (hooks.onGit) { try { hooks.onGit(args); } catch {} }
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], {
        cwd: appDir, timeout: 120000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      }, (error, stdout, stderr) => {
        if (error) {
          const first = String(stderr || error.message).trim().split('\n')[0].slice(0, 300);
          reject(Object.assign(new Error(first || `git ${args[0]} 失败`), { exitCode: error.code }));
        } else resolve({ stdout, stderr });
      });
      if (input !== undefined) child.stdin.end(input);
    });
  }

  const out = async (args, options) => (await git(args, options)).stdout;
  const revParse = async (what) => (await out(['rev-parse', '--verify', '--quiet', what])).trim();

  /** <commit> 与工作区（或暂存区）之间有差别的受管文件：M 修改、D 工作区里没有、T 类型变了、A 目标版本里没有
   *  一律带 --no-renames。git 默认开着改名识别：目标版本里的旧文件和之后新增的、内容相近的文件（AI 先后做的两个页面、
   *  挪过位置的文件）会被配成一行“改名”，这样清单里就没有新文件，回退之后它留在磁盘上、不在版本管理里（TASK-12 验收时实际遇到过）。
   *  仓库配置里 diff.renames 的设置（含 copies）被这个参数盖掉；输出仍然按“改名 / 复制占三个字段”解析（见 parseNameStatus） */
  async function diffEntries(commit, { cached = false } = {}) {
    return parseNameStatus(await out(['diff', '--no-renames', '--name-status', '-z', '--no-color', ...(cached ? ['--cached'] : []), commit, '--']));
  }

  const listTree = async (commit) => new Set((await out(['ls-tree', '-r', '-z', '--name-only', commit])).split('\0').filter(Boolean));

  /**
   * 没有被版本管理（也没有被忽略）的文件里，目标版本也有、内容又不一样的那些。
   * 回退前的自动保存会把它们纳入版本管理，回退之后它们必须与目标版本一致：所以计划里要列出它们，回退时按目标版本还原
   * （原来的内容在恢复点里）。内容一样的不用动。
   */
  async function untrackedDiffs(target, targetPaths) {
    const others = (await out(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    const candidates = others.filter((relPath) => targetPaths.has(relPath) && !relPath.includes('\n'));
    if (!candidates.length) return [];
    const blobs = new Map();
    for (const line of (await out(['ls-tree', '-r', '-z', target])).split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      blobs.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[2]);
    }
    const hashes = (await out(['hash-object', '--stdin-paths'], { input: candidates.join('\n') + '\n' })).split('\n');
    return candidates.flatMap((relPath, i) => (hashes[i] && hashes[i] !== blobs.get(relPath) ? [{ status: 'M', path: relPath, untracked: true }] : []));
  }

  /** 这个路径现在是不是被忽略的（不在版本管理里）。判断不了时按“是”处理：宁可不还原，也不去覆盖磁盘上现成的文件 */
  async function isIgnored(relPath) {
    try { await git(['check-ignore', '-q', '--', relPath]); return true; }
    catch (error) { return error.exitCode !== 1; }
  }

  async function showFile(commit, relPath) {
    try { return (await out(['show', `${commit}:${relPath}`])); }
    catch { return null; }
  }

  /** 目标版本的源码里还找不找得到这个路由（不只在路由文件里）。找不到才算这个应用在目标版本里不存在 */
  async function routeAppearsIn(commit, route) {
    try { await git(['grep', '-l', '-F', '-e', route, commit, '--', 'frontend/src', 'server']); return true; }
    catch (error) { return error.exitCode !== 1; }
  }

  function safeJoin(relPath) {
    const abs = path.resolve(appDir, relPath);
    if (!abs.startsWith(path.resolve(appDir) + path.sep)) throw fail(422, `路径不在代码目录里：${relPath}`);
    return abs;
  }

  /** 去掉因此变空的目录（只去掉空目录；遇到不空的就停） */
  function pruneEmptyDirs(dir, removed) {
    const root = path.resolve(appDir);
    for (let d = dir; d.startsWith(root + path.sep) && d !== root; d = path.dirname(d)) {
      try { fs.rmdirSync(d); removed.push(d); } catch { break; }
    }
  }

  function saveRecord(record) {
    fs.mkdirSync(recordDir, { recursive: true, mode: 0o700 });
    const file = path.join(recordDir, `${record.id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // ==================== 影响范围 ====================

  async function buildPlan(hash) {
    if (!HASH_RE.test(String(hash || ''))) throw fail(400, '提交号格式不正确');
    let target;
    try { target = await revParse(`${hash}^{commit}`); }
    catch { throw fail(400, '找不到这个版本'); }
    if (!target) throw fail(400, '找不到这个版本');
    let head;
    try { head = await revParse('HEAD'); }
    catch { throw fail(409, '代码仓库还没有任何提交，没有可以回退的版本'); }

    const status = (await out(['status', '--porcelain', '--untracked-files=all'])).trim();
    const headPaths = await listTree(head);
    const targetPaths = await listTree(target);

    // ---- 文件 ----
    const restore = [], remove = [], protectedPaths = [], ignored = [];
    const listed = new Set();
    for (const entry of [...await diffEntries(target), ...await untrackedDiffs(target, targetPaths)]) {
      if (listed.has(entry.path)) continue;
      listed.add(entry.path);
      const protection = protectionOf(entry.path);
      if (protection) { protectedPaths.push({ path: entry.path, what: protection }); continue; }
      if (entry.status === 'A') { remove.push(entry.path); continue; }
      // 目标版本里有、现在不受版本管理的文件：如果它现在是被忽略的路径（例如后来加进了 .gitignore），不去动磁盘上那一份
      if (!headPaths.has(entry.path) && await isIgnored(entry.path)) { ignored.push(entry.path); continue; }
      restore.push(entry.path);
    }

    // ---- 应用登记 ----
    const routes = extractRoutes(await showFile(target, ROUTER_FILE));
    const rows = await db.listPages();
    const unregister = [], keptStale = [];
    for (const row of rows) {
      if (row.route_path === '/' || routes.paths.has(row.route_path)) continue;
      if (!routes.reliable || await routeAppearsIn(target, row.route_path)) continue;     // 判断不了、或代码里还找得到：登记不动
      const dependents = await db.dependentsOf(row.id);
      if (dependents !== 0) { keptStale.push({ id: row.id, title: row.title, route: row.route_path, dependents: dependents == null ? null : dependents }); continue; }
      unregister.push(row);
    }
    // 代码里有这个路由、控制台里却没有登记的应用：按当时的登记补回来。
    //   - 目标版本自己有记录：以它为准；记录里没有这个应用，说明当时就是“只移除了登记”，不补；
    //   - 目标版本没有记录（这个功能上线之前产生的版本）：用最近一份登记里有这个应用的记录；
    //   - 从来没有记录过：按路由推定一行（标题取自路由，状态为未激活），不凭空编造项目归属、访问密码这些信息。
    const restorePages = [];
    const own = store.read(target);
    for (const route of routes.paths) {
      if (route === '/' || rows.some((row) => row.route_path === route)) continue;
      let row = null;
      if (own) {
        row = own.pages.find((p) => p.route_path === route) || null;
        if (!row) continue;
      } else if (typeof store.newestWith === 'function') {
        row = store.newestWith(route)?.row || null;
      }
      restorePages.push(row
        ? { route, title: row.title, from: 'record', row }
        : { route, title: titleOfRoute(route), from: 'inferred', row: { id: crypto.randomUUID(), title: titleOfRoute(route), description: '', route_path: route, status: 'inactive', app_type: 'web' } });
    }

    // ---- 能不能回退 ----
    const reasons = [];
    const now = typeof activity === 'function' ? (activity() || {}) : {};
    const busy = !!now.tasks || !!now.publishing;
    if (now.tasks) reasons.push('有任务正在执行或排队，AI 可能正在改代码：等任务结束再回退');
    if (now.publishing) reasons.push('正在发布到生产环境：等发布结束再回退');
    const stale = loadUnfinished();
    // 上一次没做完的回退：回到它的恢复点就是把它做完，即使文件看起来已经一致也照常走一遍（登记要按记录核对）
    const resolving = !!(stale && stale.preCommit === target);
    if (!resolving && !status && !restore.length && !remove.length && !unregister.length && !restorePages.length) {
      reasons.push(target === head ? '当前代码已经与这个版本一致，不需要回退' : '受版本管理的代码已经与这个版本一致（只有不参与回退的文件不同），不需要回退');
    }
    const warnings = [];
    if (status) warnings.push(`工作区有 ${status.split('\n').length} 处未提交的改动：回退前会先自动保存成一个提交`);
    const dataDiffer = protectedPaths.filter((p) => p.what === '业务数据' || p.what === '数据库文件');
    if (dataDiffer.length) warnings.push(`${dataDiffer.length} 个业务数据或数据库文件在这个版本与现在不一样：回退不会改动它们现在的内容。如果这个版本之后代码改过数据格式，需要另外处理`);
    // 数据库结构是写在代码里的（建表 / 迁移脚本）：这部分代码会跟着回退，而业务数据库里的数据保持现状
    const schema = [...restore, ...remove].filter((relPath) => SCHEMA_RE.test(relPath)).sort();
    if (schema.length) warnings.push(`有 ${schema.length} 个与数据库结构有关的文件会跟着变化（${schema.slice(0, 3).join('、')}${schema.length > 3 ? ' 等' : ''}）：业务数据库里的数据不会回退。这个版本之后如果改过表结构，回退前先备份数据库，回退后确认应用还能正常读写`);
    const deps = [...restore, ...remove].filter((relPath) => DEPENDENCY_RE.test(relPath)).sort();
    if (deps.length) warnings.push(`依赖清单有变化（${deps.slice(0, 3).join('、')}${deps.length > 3 ? ' 等' : ''}）：预览容器重启时会重新安装依赖；生产环境要重新发布`);
    const pending = recoveryHint();
    if (pending) warnings.push(pending);
    const token = reasons.length ? null : crypto.createHash('sha256').update(JSON.stringify({
      target, head, status, restore: restore.slice().sort(), remove: remove.slice().sort(),
      protectedPaths: protectedPaths.map((p) => p.path).sort(), ignored: ignored.slice().sort(),
      unregister: unregister.map((r) => r.id).sort(), restorePages: restorePages.map((r) => `${r.from}:${r.route}`).sort()
    })).digest('hex').slice(0, 24);

    const internal = { target, head, status, headPaths, targetPaths, restore, remove, protectedPaths, ignored, unregister, restorePages, routes, token, resolving };
    const visible = {
      ok: reasons.length === 0, reasons, token, busy,
      target: target.slice(0, 7), head: head.slice(0, 7), dirtyCount: status ? status.split('\n').length : 0, warnings,
      will: {
        restore: restore.slice(0, MAX_LISTED).sort(), restoreCount: restore.length,
        remove: remove.slice(0, MAX_LISTED).sort(), removeCount: remove.length,
        unregister: unregister.map((r) => ({ id: r.id, title: r.title, route: r.route_path })),
        restorePages: restorePages.map((r) => ({ route: r.route, title: r.title, from: r.from }))
      },
      keep: {
        protected: protectedPaths.slice(0, MAX_LISTED).sort((a, b) => a.path.localeCompare(b.path)), protectedCount: protectedPaths.length,
        ignored: ignored.slice(0, MAX_LISTED).sort(), ignoredCount: ignored.length,
        keptStale
      },
      restorePoint: { refPrefix: RESTORE_REF_PREFIX, note: '回退前的提交会另记一个恢复点引用；当时的应用登记也会记一份。之后在提交历史里回退到它，代码和登记就都回来了' },
      scope: 'repository', affects: 'all-apps', prodNeedsPublish: true
    };
    return { visible, internal };
  }

  // ==================== 执行 ====================

  const stamp = () => (hooks.now ? hooks.now() : new Date()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

  async function apply(plan) {
    const p = plan.internal;
    const id = crypto.randomUUID();
    const resolving = p.resolving;
    const record = {
      id, time: (hooks.now ? hooks.now() : new Date()).toISOString(), state: 'started',
      target: p.target, headBefore: p.head, preCommit: null, restoreRef: null, commit: null,
      restore: p.restore, remove: p.remove, protected: p.protectedPaths.map((x) => x.path), ignored: p.ignored,
      registrations: { removed: [], restored: [] }
    };
    const log = (extra) => { Object.assign(record, extra); saveRecord(record); };
    log({});

    try {
      const originalHead = await revParse('HEAD');
      if (!originalHead) throw fail(409, '代码仓库还没有任何提交');
      record.originalHead = originalHead;
      // 0) 暂存区现在的样子记下来（回退之前已经暂存的改动：任务被中断、AI 自己执行过 git add、提交没有成功，都会留下）。
      //    回退没有做成、要撤掉自动保存时，只移动分支指针，暂存区按这一份恢复；记不下来时退回只重置暂存区的做法（见 recover）
      try { record.indexTree = (await out(['write-tree'])).trim(); } catch { record.indexTree = ''; }
      // 1) 未提交的改动先保存成提交（恢复点的一部分）。回退没有做成时，这次自动保存也会被撤掉（见 recover）
      let pre = originalHead;
      if (p.status) {
        record.autosave = 'attempted';
        await step('autosave');
        await git(['add', '-A']);
        await git(['commit', '-q', '-m', 'Auto-save before rollback']);
        pre = await revParse('HEAD');
        record.autosave = 'done';
      }
      // 2) 恢复点：回退前的提交另记一个引用，应用登记记一份（回得来）
      let ref = `${RESTORE_REF_PREFIX}${stamp()}`;
      for (let n = 2; ; n++) { try { await git(['show-ref', '--verify', '--quiet', ref]); ref = `${RESTORE_REF_PREFIX}${stamp()}-${n}`; } catch { break; } }
      await git(['update-ref', ref, pre]);
      const pagesBefore = await db.listPages();
      // 恢复点的登记记录 = 现在控制台里的登记（整行，回退之后要按它补回来），再加上这个提交原有的记录里有、而现在没有的登记
      // （例如上一次没做完的回退弄丢的：留着才找得回来）。记录原有的来历不变
      const have = new Set(pagesBefore.map((row) => row.id));
      const earlier = (store.read(pre)?.pages || []).filter((row) => row && row.id && !have.has(row.id));
      store.refresh(pre, [...pagesBefore, ...earlier], { trigger: 'before-rollback' });
      log({ state: 'prepared', preCommit: pre, restoreRef: ref });

      await runFiles(p, pre, record);
      await runRegistrations(p, record);
      await step('done');
      if (resolving) resolveUnfinished(loadUnfinished(), id);
      // 这次回退产生的版本：记下回退之后的应用登记（它是之后回退、补回登记的依据）
      store.refresh(record.commit || pre, await db.listPages(), { trigger: 'rollback' });
      log({ state: 'done' });
      return {
        success: true,
        commitHash: (record.commit || pre).slice(0, 7),
        restorePoint: { ref, commit: pre.slice(0, 7) },
        files: { restored: p.restore.length, removed: p.remove.length, kept: p.protectedPaths.length + p.ignored.length },
        registrations: { unregistered: record.registrations.removed.length, restored: record.registrations.restored.length },
        scope: 'repository', affects: 'all-apps', prodNeedsPublish: true
      };
    } catch (error) {
      const recovered = await recover(record, p);
      log({ state: recovered.ok ? 'failed-recovered' : 'failed', error: error.message, recovery: recovered.note });
      throw fail(error.status || 500, error.message, { rolledBack: recovered.ok, rollbackNote: recovered.note });
    }
  }

  /** 步骤 3–6：文件与提交。record.commit 记下这次回退的提交号 */
  async function runFiles(p, pre, record) {
    const root = path.resolve(appDir);
    const prePaths = await listTree(pre);
    // 3) 暂存区变成目标版本的内容（工作区还没动）
    await step('read-tree');
    await git(['read-tree', p.target]);
    // 4) 不参与回退的路径：暂存记录保持回退之前的样子（回退之前的提交里有它，就取那一份；没有，就不纳入版本管理）
    for (const relPath of [...p.protectedPaths.map((x) => x.path), ...p.ignored]) {
      // 路径按字面量匹配（文件名里的 * ? [ 不当成通配符）
      if (prePaths.has(relPath)) await git(['restore', '--staged', `--source=${pre}`, '--', `:(literal)${relPath}`]);
      else await git(['rm', '--cached', '-q', '--', `:(literal)${relPath}`]);
    }
    await step('index-fixed');
    // 5) 移走目标版本之后才新增的受管文件（先删后写，见文件开头的步骤说明）。去掉因此变空的目录，只去掉空目录
    await step('remove');
    const removed = [];
    for (const relPath of p.remove) {
      const abs = safeJoin(relPath);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (!st.isFile() && !st.isSymbolicLink()) throw fail(422, `要移走的不是普通文件：${relPath}`);
      fs.unlinkSync(abs);
      pruneEmptyDirs(path.dirname(abs), removed);
    }
    // 6) 把要还原的文件写到工作区。原来就有的文件保持属主不变；还原之前不存在的文件（连同为此新建的目录），
    //    跟着离它最近的那个已有目录的属主 —— AI 用哪个账号在这里建过东西，还原出来的文件它就还能接着改
    const owners = new Map();            // 还原之前就有的路径 → 属主
    const ownersOfNew = new Map();       // 还原之前没有的路径 → { uid, gid, below }：属主，以及从哪一层目录开始是新建的
    const dirOwners = new Map();
    for (const relPath of p.restore) {
      const abs = path.resolve(root, relPath);
      try { const st = fs.lstatSync(abs); owners.set(relPath, { uid: st.uid, gid: st.gid }); continue; } catch {}
      for (let d = path.dirname(abs); d.startsWith(root + path.sep); d = path.dirname(d)) {
        if (!dirOwners.has(d)) { try { const st = fs.statSync(d); dirOwners.set(d, { uid: st.uid, gid: st.gid }); } catch { dirOwners.set(d, null); } }
        const owner = dirOwners.get(d);
        if (owner) { ownersOfNew.set(relPath, { uid: owner.uid, gid: owner.gid, below: d }); break; }
      }
    }
    await step('checkout-index');
    if (p.restore.length) await git(['checkout-index', '-f', '-z', '--stdin'], { input: p.restore.join('\0') + '\0' });
    for (const relPath of p.restore) {
      const abs = path.resolve(root, relPath);
      const target = owners.get(relPath) || ownersOfNew.get(relPath);
      if (!target) continue;
      try { fs.chownSync(abs, target.uid, target.gid); } catch { /* 不是文件属主时改不了：保持原样 */ }
      // 这次新建出来的目录（离那个已有目录更近的各层）也改成同一个属主
      for (let d = path.dirname(abs); target.below && d !== target.below && d.startsWith(root + path.sep); d = path.dirname(d)) {
        try { fs.chownSync(d, target.uid, target.gid); } catch { break; }
      }
    }
    // 7) 核对：除了不参与回退的路径，工作区和暂存区都与目标版本一致
    const skipped = new Set([...p.protectedPaths.map((x) => x.path), ...p.ignored]);
    const left = [...await diffEntries(p.target), ...await diffEntries(p.target, { cached: true })].filter((e) => !skipped.has(e.path));
    if (left.length) throw fail(500, `回退之后仍有 ${left.length} 个文件与目标版本不一致（${left.slice(0, 3).map((e) => `${e.path}（${e.status}）`).join('、')}）`);
    await step('commit');
    const staged = (await out(['diff', '--cached', '--name-only'])).trim();
    if (staged) {
      await git(['commit', '-q', '-m', `Rollback to ${p.target.slice(0, 7)}`]);
      record.commit = await revParse('HEAD');
    } else {
      record.commit = pre;                 // 受版本管理的代码本来就一致，只是登记要同步
    }
  }

  /** 步骤 7：应用登记。撤销的登记都在 record 里，补回来的登记也记下 ID */
  async function runRegistrations(p, record) {
    await step('registrations');
    for (const row of p.unregister) {
      await db.removePage(row.id);
      record.registrations.removed.push(row);
    }
    for (const item of p.restorePages) {
      const row = await db.prepareRow(item.row);
      await db.insertPage(row);
      record.registrations.restored.push(row.id);
    }
  }

  /** 把这次对应用登记的改动撤掉。每一条都要核对：有一条没成，就不能说“已经恢复到回退之前” */
  async function undoRegistrations(registrations) {
    const failed = [];
    for (const id of registrations.restored) {
      try { await db.removePage(id); } catch { failed.push(`补回的登记 ${id} 没有去掉`); }
    }
    for (const row of registrations.removed) {
      try { await db.insertPage(await db.prepareRow(row)); } catch { failed.push(`撤销的登记「${row.title || row.route_path || row.id}」没有放回去`); }
    }
    if (failed.length) throw new Error(failed.join('；'));
  }

  /** 回退没做成：文件、提交、登记都回到回退之前（恢复点 = preCommit） */
  async function recover(record, p) {
    const notes = [];
    let ok = true, codeOk = true;
    const pre = record.preCommit;
    if (!pre) {
      // 还没留恢复点就失败了：这时最多只可能动过“自动保存”那一步，没有别的改动。
      // 已经提交的，撤掉提交（只移动分支指针）；自动保存的 git add 可能改过暂存区，暂存区按回退之前记下的那一份恢复。
      // 都不动工作区的文件。暂存区的样子没有记下来时，退回只重置暂存区的做法
      if (record.autosave) {
        try {
          const head = await revParse('HEAD');
          if (head && record.originalHead && head !== record.originalHead) await git(['reset', '-q', record.indexTree ? '--soft' : '--mixed', record.originalHead]);
          else if (!record.indexTree) await git(['reset', '-q']);
          if (record.indexTree) await git(['read-tree', record.indexTree]);
        } catch (error) {
          return { ok: false, note: '撤销自动保存时出错：' + error.message };
        }
      }
      return { ok: true, note: '' };
    }
    try { await undoRegistrations(record.registrations); }
    catch (error) {
      ok = false;
      // 被撤销的登记整行都记在这次回退的记录文件里（data/versioning/rollbacks/），可以据此手工恢复
      notes.push(`应用登记没有完全恢复：${error.message}。被撤销的登记保存在 ${path.join(dataDir, 'versioning', 'rollbacks', record.id + '.json')}`);
    }
    try {
      const head = await revParse('HEAD');
      if (record.commit && record.commit !== pre && head === record.commit) await git(['reset', '-q', '--soft', pre]);
      else if (record.commit && record.commit !== pre && head !== pre) { ok = false; codeOk = false; notes.push(`这次回退的提交（${record.commit.slice(0, 7)}）之后已经有了新的提交，不能自动撤掉；文件已经恢复到工作区，请到“发布与版本”里回退到 ${pre.slice(0, 7)}`); }
    } catch (error) { ok = false; codeOk = false; notes.push('撤销这次回退的提交失败：' + error.message); }
    // 文件：暂存区回到回退之前。受影响的路径里，回退之前就有的按回退之前的内容重写、没有的删掉（先删后写，与回退时的顺序相反）。
    // “回退之前”以恢复点那个提交为准：自动保存可能把原来没提交的文件也收了进去
    const affected = [...record.restore, ...record.remove];
    try {
      const prePaths = await listTree(pre);
      await git(['read-tree', pre]);
      // 现在磁盘上已有的那些文件：属主记下来，重写之后改回去（写出文件的是控制服务，不一定是文件原来的属主）
      const owners = new Map();
      for (const relPath of affected) { try { const st = fs.lstatSync(safeJoin(relPath)); owners.set(relPath, { uid: st.uid, gid: st.gid }); } catch {} }
      for (const relPath of affected.filter((x) => !prePaths.has(x))) {
        try { fs.unlinkSync(safeJoin(relPath)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        try { pruneEmptyDirs(path.dirname(safeJoin(relPath)), []); } catch {}
      }
      const back = affected.filter((relPath) => prePaths.has(relPath));
      if (back.length) await git(['checkout-index', '-f', '-z', '--stdin'], { input: back.join('\0') + '\0' });
      for (const [relPath, owner] of owners) { try { fs.chownSync(safeJoin(relPath), owner.uid, owner.gid); } catch { /* 改不了就保持原样 */ } }
    } catch (error) { ok = false; codeOk = false; notes.push('恢复文件时出错：' + error.message); }
    try {
      await git(['diff', '--quiet', pre]);
      await git(['diff', '--cached', '--quiet', pre]);
    } catch (error) { ok = false; codeOk = false; notes.push('恢复之后与回退之前不完全一样：' + error.message); }
    // 撤掉自动保存的提交，原来没提交的改动回到“没提交”的样子。只移动分支指针，不动工作区的文件；
    // 暂存区按回退之前记下的那一份恢复（回退之前已经暂存的改动还是暂存的状态），记不下来时退回只重置暂存区的做法。
    // 只在其他一切都恢复好了的时候做：登记没放回去时这个提交留着（见下）
    if (ok && record.autosave === 'done') {
      try {
        if ((await revParse('HEAD')) === pre) {
          if (record.indexTree) {
            await git(['reset', '-q', '--soft', record.originalHead]);
            await git(['read-tree', record.indexTree]);
          } else {
            await git(['reset', '-q', '--mixed', record.originalHead]);
          }
          const status = (await out(['status', '--porcelain', '--untracked-files=all'])).trim();
          if (status !== p.status) throw new Error('未提交的改动都在，但与回退之前记录的状态不完全一样');
        }
      } catch (error) {
        ok = false;
        codeOk = false;
        notes.push('撤销自动保存的提交失败：' + error.message);
      }
    }
    // 代码这边恢复好了、只是登记没放回去：回退前的改动留在自动保存的提交里（就是恢复点），不撤掉它。
    // 这个提交的版本记录里有回退前的整份应用登记，之后在“发布与版本”里回退到它，登记就按记录补回来
    if (codeOk && !ok && record.autosave === 'done') {
      notes.push(`代码已经恢复到回退之前的样子；回退前没提交的改动保存在提交 ${pre.slice(0, 7)} 里（恢复点），没有丢。之后可以在“发布与版本”里回退到这个提交，应用登记会按当时的记录补回来`);
    }
    if (ok && record.restoreRef) { try { await git(['update-ref', '-d', record.restoreRef]); } catch {} }
    return { ok, note: notes.join('；') };
  }

  return {
    appDir,
    /** 回退之前的影响范围（给界面展示；用户确认后把 token 带回来） */
    async buildPlan(hash) { return (await buildPlan(hash)).visible; },
    /** 影响范围 + 内部细节（正式环境执行与单测用） */
    async plan(hash) { return buildPlan(hash); },
    /** 执行回退。token 必须是用户刚看到的影响范围里带的那个 */
    async execute(hash, token) {
      if (running) throw fail(409, '另一个回退操作正在进行，请稍后再试');
      running = true;
      try {
        if (typeof token !== 'string' || !token) throw fail(400, '缺少确认信息：请先查看影响范围，再确认回退');
        const plan = await buildPlan(hash);
        if (!plan.visible.ok) throw fail(409, '现在不能回退：' + plan.visible.reasons.join('；'), { reasons: plan.visible.reasons });
        if (plan.visible.token !== token) throw fail(409, '代码或应用登记在这期间有了变化，影响范围和刚才看到的不一样。请重新查看之后再确认');
        return await apply(plan);
      } finally { running = false; }
    },
    isRunning: () => running,
    recoveryHint
  };
}
