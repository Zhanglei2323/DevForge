import { randomUUID } from 'crypto';
import net from 'net';
import { sqliteDb } from './sqlite.js';
import { broadcast } from './websocket.js';
import { restartAppProd, getAppProdLogs, getAppProdStatus } from './process.js';
import { getHeadInfo, getCommitInfo } from './git-history.js';

/**
 * 生产环境发布跟踪（TASK-05：版本与发布）。
 *
 * "发布" = 重启生产容器：入口脚本重新构建前端、再启动后端。原来的发布接口在容器重启后就立刻返回"已重启"，
 * 但那一刻构建还没有开始，构建失败也会回落到开发模式继续启动 —— 界面上看到的"成功"并不是真实结果。
 *
 * 这里不另建发布流程：仍然调用原来的 restartAppProd()，只是多了一步"盯着结果"：
 * 每隔几秒读一次生产容器的日志，按入口脚本自己打出的标志判断 ——
 *   构建中 → 发布成功（看到"应用服务已启动"且后端端口可以连通）
 *         → 构建失败，已回退到开发模式（看到"[错误] 前端构建失败"）
 *         → 启动失败（容器没有在运行）/ 结果未确认（超时没看到标志）
 * 记录写入数据库；控制服务重启后，对没等到结果的记录补做一次判断，判断不了就如实标成"未确认"。
 * 同时记下发布时的代码版本，这就是 PROD 所运行版本的可靠来源；DEV 直接运行工作区代码，版本即 HEAD。
 */
const nowIso = () => new Date().toISOString();
const all = (sql, ...params) => sqliteDb.prepare(sql).all(...params);
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

export const PUBLISH_STATUSES = ['building', 'success', 'degraded', 'failed', 'timeout', 'unknown'];
export const PUBLISH_LABELS = {
  building: '构建中',
  success: '发布成功',
  degraded: '构建失败，已回退到开发模式',
  failed: '启动失败',
  timeout: '结果未确认',
  unknown: '结果未确认'
};
const FINAL_STATUSES = ['success', 'degraded', 'failed', 'timeout', 'unknown'];
const PROD_CONTAINER = process.env.APP_PROD_CONTAINER_NAME || 'digital-avatar-app-prod';
const WATCH_INTERVAL_MS = 4000;
const WATCH_TIMEOUT_MS = 5 * 60 * 1000;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const cleanText = (text, max = 500) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

let activeWatch = null;   // { id, startedMs, timer }
const commitCache = new Map();

async function commitDetails(commit) {
  if (!commit) return null;
  if (!commitCache.has(commit)) {
    const info = await getCommitInfo(commit).catch(() => null);
    commitCache.set(commit, info || { commit, shortCommit: commit.slice(0, 7), date: '', author: '', message: '' });
    if (commitCache.size > 500) commitCache.delete(commitCache.keys().next().value);
  }
  return commitCache.get(commit);
}

const shape = async (row) => {
  if (!row) return null;
  const info = await commitDetails(row.commit_hash);
  return {
    id: row.id,
    status: row.status,
    statusLabel: PUBLISH_LABELS[row.status] || row.status,
    final: FINAL_STATUSES.includes(row.status),
    commit: row.commit_hash || null,
    shortCommit: info?.shortCommit || (row.commit_hash ? row.commit_hash.slice(0, 7) : ''),
    commitDate: info?.date || '',
    commitMessage: info?.message || row.subject || '',
    dirtyCount: row.dirty_count,
    dirtyLabel: row.dirty_count > 0 ? `发布时工作区有 ${row.dirty_count} 处未提交的改动` : '',
    startedAt: row.started_at,
    finishedAt: row.finished_at || null,
    durationMs: row.finished_at ? Math.max(0, Date.parse(row.finished_at) - Date.parse(row.started_at)) : null,
    reason: row.reason || '',
    detail: row.detail || '',
    trigger: row.trigger
  };
};

const getRecord = (id) => one('SELECT * FROM publish_records WHERE id = ?', id);
const latestRecordRow = () => one('SELECT * FROM publish_records ORDER BY started_at DESC, rowid DESC LIMIT 1');

async function emit(id) {
  const record = await shape(getRecord(id));
  if (record) broadcast({ type: 'publish_updated', record });
  return record;
}

function finish(id, status, { reason = '', detail = '' } = {}) {
  run('UPDATE publish_records SET status = ?, reason = ?, detail = ?, finished_at = ? WHERE id = ?', status, cleanText(reason), cleanText(detail, 1000), nowIso(), id);
  if (activeWatch && activeWatch.id === id) {
    clearTimeout(activeWatch.timer);
    activeWatch = null;
  }
  console.log(`[Publish] ${id.slice(0, 8)} ${status}${reason ? `：${cleanText(reason, 200)}` : ''}`);
  return emit(id);
}

// 后端端口能不能连通（从控制容器经内部网络探测），用来确认生产后端真的起来了
function probePort(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

/**
 * 根据生产容器这一次启动以来的日志判断结果。返回 null 表示还判断不了（继续等）。
 * 只认入口脚本自己打出的标志，不推测进度。
 */
async function evaluate(record) {
  const status = await getAppProdStatus().catch(() => ({ running: false }));
  if (!status.running) {
    return { status: 'failed', reason: '生产容器没有在运行', detail: '容器可能启动后退出。请查看生产容器日志。' };
  }
  // getAppProdLogs 返回的是生产容器"最后一次重启之后"的日志（process.js 按入口脚本的启动横幅截取），
  // 也就是这一次发布启动过程中的输出；构建输出通常只有几十到几百行，取末尾 600 行足够
  const logs = await getAppProdLogs(600).catch(() => '');
  const failure = logs.match(/\[错误\] 前端构建失败[^\n]*/);
  if (failure) {
    return {
      status: 'degraded',
      reason: failure[0],
      detail: '前端构建没有通过，生产容器已改用开发模式启动（Vite + 后端），对外只暴露后端端口，页面无法正常打开。请根据生产容器日志修复后重新发布。'
    };
  }
  if (/应用服务已启动！（生产模式）/.test(logs)) {
    if (await probePort(PROD_CONTAINER, 3001)) return { status: 'success', reason: '', detail: '' };
  }
  return null;
}

function schedule(id) {
  const record = getRecord(id);
  if (!record) return;
  const startedMs = Date.parse(record.started_at);
  const tick = async () => {
    const current = getRecord(id);
    // 记录已被别的途径结束（例如服务重启后的补判），不再跟踪
    if (!current || current.status !== 'building') { activeWatch = null; return; }
    try {
      const verdict = Date.now() - startedMs > WATCH_TIMEOUT_MS
        ? { status: 'timeout', reason: `在 ${Math.round(WATCH_TIMEOUT_MS / 60000)} 分钟内没有看到启动完成的标志`, detail: '构建通常在一分钟左右完成。请查看生产容器日志确认实际情况，必要时重新发布。' }
        : await evaluate(current);
      if (verdict) { await finish(id, verdict.status, verdict); return; }
    } catch (error) {
      console.warn('[Publish] 读取生产容器状态失败，稍后重试:', error.message);
    }
    if (activeWatch && activeWatch.id === id) activeWatch.timer = setTimeout(tick, WATCH_INTERVAL_MS);
  };
  activeWatch = { id, startedMs, timer: setTimeout(tick, WATCH_INTERVAL_MS) };
}

/** 是否有一次发布正在进行：发布期间会读取代码仓库，回退和“彻底删除应用”在这期间不能动它（TASK-12） */
export function isPublishing() {
  return !!activeWatch;
}

/** 发起到生产环境的发布：登记一条记录，调用原有的重启，然后在后台跟踪结果 */
export async function startPublish({ trigger = 'console' } = {}) {
  if (activeWatch) throw httpError(409, '已有一次发布正在进行，请等它结束');
  const head = await getHeadInfo().catch(() => null);
  let id = null;
  try {
    id = randomUUID();
    run(`INSERT INTO publish_records (id, status, commit_hash, subject, dirty_count, started_at, trigger) VALUES (?, 'building', ?, ?, ?, ?, ?)`,
      id, head?.commit || null, head?.message || null, head?.dirty_count ?? null, nowIso(), trigger === 'api' ? 'api' : 'console');
    await emit(id);
  } catch (error) {
    // 记录写不进去（例如结构扩展失败）：不耽误发布本身，只是这一次没有跟踪
    console.error('[Publish] 发布跟踪不可用（不影响发布本身）:', error.message);
    id = null;
  }
  try {
    await restartAppProd();
  } catch (error) {
    if (id) await finish(id, 'failed', { reason: error.message, detail: '生产容器未能重启，生产环境保持重启前的状态。' });
    throw error;
  }
  if (id) schedule(id);
  return id ? shape(getRecord(id)) : null;
}

/** 对一条"未确认"的记录立刻重新判断一次（界面上的"重新检查"） */
export async function recheckPublish(id) {
  const record = typeof id === 'string' && id ? getRecord(id) : latestRecordRow();
  if (!record) return null;
  if (record.status === 'building' && !(activeWatch && activeWatch.id === record.id)) {
    const verdict = await evaluate(record).catch(() => null);
    if (verdict) return finish(record.id, verdict.status, verdict);
    return shape(record);
  }
  if (record.status === 'timeout' || record.status === 'unknown') {
    const verdict = await evaluate(record).catch(() => null);
    if (verdict) return finish(record.id, verdict.status, verdict);
  }
  return shape(record);
}

/** 服务启动时：上一轮没等到结果的记录，补判一次；判断不了就如实标成"未确认" */
export async function recoverPublishRecords() {
  const pending = all("SELECT * FROM publish_records WHERE status = 'building' ORDER BY started_at ASC");
  for (const record of pending) {
    const verdict = await evaluate(record).catch(() => null);
    if (verdict) await finish(record.id, verdict.status, verdict);
    else await finish(record.id, 'unknown', { reason: '控制服务重启，没能确认这次发布的结果', detail: '请查看生产容器的日志，或重新发布。' });
  }
  if (pending.length) console.log(`[Publish] 已补判 ${pending.length} 条未完成的发布记录`);
}

export async function listPublishRecords({ limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 100));
  const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
  const total = one('SELECT COUNT(*) AS n FROM publish_records').n;
  const rows = all('SELECT * FROM publish_records ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?', safeLimit, safeOffset);
  const data = [];
  for (const row of rows) data.push(await shape(row));
  return { data, total, limit: safeLimit, offset: safeOffset };
}

/**
 * DEV 与 PROD 各自运行的版本。
 * DEV 直接运行工作区代码 → 版本就是 HEAD（另注明未提交的改动数量）。
 * PROD 在每次发布时重新构建 → 版本取"最近一次完成构建的发布记录"里的提交；没有这样的记录时不猜测，明确说取不到。
 */
export async function getVersionOverview() {
  let dev = null;
  try {
    const head = await getHeadInfo();
    dev = head ? {
      commit: head.commit, shortCommit: head.shortCommit, date: head.date, message: head.message, author: head.author,
      dirtyCount: head.dirtyCount, branch: head.branch, source: '开发环境直接运行工作区代码，版本即当前提交'
    } : null;
  } catch {}
  const built = one("SELECT * FROM publish_records WHERE status IN ('success', 'degraded') ORDER BY started_at DESC, rowid DESC LIMIT 1");
  let prod = { reliable: false, reason: '升级后还没有完成过一次生产发布，无法可靠取得 PROD 正在运行的版本。发布一次后这里会显示它。' };
  if (built) {
    const info = await commitDetails(built.commit_hash);
    prod = {
      reliable: true,
      commit: built.commit_hash || null,
      shortCommit: info?.shortCommit || '',
      date: info?.date || '',
      message: info?.message || built.subject || '',
      dirtyCount: built.dirty_count,
      publishedAt: built.finished_at || built.started_at,
      publishStatus: built.status,
      source: built.status === 'degraded' ? '最近一次发布构建失败，生产容器以开发模式运行这份代码' : '最近一次成功发布时构建的版本'
    };
  }
  const latest = await shape(latestRecordRow());
  const prodStatus = await getAppProdStatus().catch(() => null);
  return { dev, prod, prodRunning: prodStatus ? !!prodStatus.running : null, latestPublish: latest, publishing: !!activeWatch };
}
