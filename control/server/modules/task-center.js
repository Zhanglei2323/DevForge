import { randomUUID } from 'crypto';
import { sqliteDb } from './sqlite.js';
import { broadcast, getProcessingList } from './websocket.js';
import { isFinishing } from '../helpers/task-finishing.js';
import { isConversationBusy, getAllConversationQueues } from './queue.js';
import { resolveModelRuntime } from './model-profiles.js';

/**
 * 任务中心（TASK-05）。
 *
 * 任务记录的状态只来自任务流程里真实发生的事件，不估算进度：
 *   排队中（任务已接收，等待执行）→ 执行中（模型开始运行）→ 正在收尾（模型执行完，登记页面 / 验证应用 / 提交版本）
 *   → 已完成 / 应用验证失败 / 执行失败 / 已取消
 *
 * 怎么拿到事件：对话页和画板的任务流程原本从 websocket.js、task-finishing.js 引入 broadcast / markProcessing /
 * markFinishing，现在改为从 helpers/task-events.js 引入同名函数 —— 原函数照常执行，只是顺带通知这里。
 * 任务流程本身（队列、中断、收尾）没有任何改动，也没有新建调度器；取消仍然走原来的取消接口。
 *
 * 记录写在数据库里，刷新页面或断线重连后从接口读取；运行中的状态另外与内存里的执行状态核对（见 sweep）。
 */
const nowIso = () => new Date().toISOString();
const all = (sql, ...params) => sqliteDb.prepare(sql).all(...params);
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

export const TASK_STATUSES = ['queued', 'running', 'finishing', 'completed', 'verify_failed', 'failed', 'cancelled'];
export const ACTIVE_STATUSES = ['queued', 'running', 'finishing'];
const ACTIVE_SQL = "('queued', 'running', 'finishing')";

const cleanText = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ==================== 记录的写入 ====================

function transition(id, patch) {
  const current = one('SELECT * FROM tasks WHERE id = ?', id);
  // 已结束的任务不再变化
  if (!current || !ACTIVE_STATUSES.includes(current.status)) return current;
  const sets = [];
  const params = [];
  for (const key of ['status', 'step', 'reason', 'started_at', 'finished_at', 'model_profile_id', 'model_name']) {
    if (patch[key] !== undefined) { sets.push(`${key} = ?`); params.push(patch[key]); }
  }
  if (!sets.length) return current;
  params.push(id);
  run(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`, ...params);
  const row = one('SELECT * FROM tasks WHERE id = ?', id);
  // 新的 WebSocket 消息类型（只追加）：任务中心界面据此实时刷新
  broadcast({ type: 'task_updated', task: shapeTask(row, getAllConversationQueues()) });
  return row;
}

const taskTitle = (text) => cleanText(text, 80) || '（无文字内容）';

/** 新建一条任务记录（状态：排队中）。requestId 与对话流程里的请求 ID 相同，事件靠它找到对应的任务 */
export function createTask({ requestId, conversationId, messageId = null, source = 'chat', title = '' }) {
  const now = nowIso();
  const base = typeof requestId === 'string' && requestId ? requestId : randomUUID();
  // 请求 ID 是时间戳，同一毫秒的两次请求会重复：重复时加一段随机后缀
  const id = one('SELECT id FROM tasks WHERE id = ?', base) ? `${base}-${randomUUID().slice(0, 8)}` : base;
  let modelProfileId = null;
  let modelName = null;
  try {
    const rt = resolveModelRuntime(conversationId);
    modelProfileId = rt.profileId;
    modelName = rt.model;
  } catch {}
  run(`INSERT INTO tasks (id, conversation_id, message_id, source, title, model_profile_id, model_name, status, queued_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    id, conversationId || null, messageId, source, taskTitle(title), modelProfileId, modelName, now, now);
  const row = one('SELECT * FROM tasks WHERE id = ?', id);
  broadcast({ type: 'task_updated', task: shapeTask(row, getAllConversationQueues()) });
  return row;
}

/** 这个会话尚未结束的任务：给了 requestId 时优先按 ID 找 */
export function findActiveTask(conversationId, requestId = null) {
  if (!conversationId) return null;
  if (requestId) {
    const exact = one(`SELECT * FROM tasks WHERE id = ? AND status IN ${ACTIVE_SQL}`, requestId);
    if (exact) return exact;
  }
  return one(`SELECT * FROM tasks WHERE conversation_id = ? AND status IN ${ACTIVE_SQL} ORDER BY created_at DESC, rowid DESC LIMIT 1`, conversationId);
}

/** 模型开始执行（任务流程调用 markProcessing 时） */
export function onProcessing(conversationId) {
  const task = findActiveTask(conversationId);
  if (!task) return;
  const patch = { started_at: task.started_at || nowIso() };
  if (task.status === 'queued') patch.status = 'running';
  // 任务真正开始时再确认一次模型（排队期间会话的模型配置可能改过）。
  // 这里只做记录：解析失败不影响任务本身，真正的原因由 CLI 调用处报给用户
  try {
    const rt = resolveModelRuntime(conversationId);
    patch.model_profile_id = rt.profileId;
    patch.model_name = rt.model;
  } catch {}
  transition(task.id, patch);
}

/** 模型执行完，进入收尾（任务流程调用 markFinishing 时） */
export function onFinishing(conversationId) {
  const task = findActiveTask(conversationId);
  if (task && task.status !== 'finishing') transition(task.id, { status: 'finishing', step: '收尾：登记页面、验证应用、提交版本' });
}

function finishTask(conversationId, requestId, status, reason) {
  const task = findActiveTask(conversationId, requestId);
  if (!task) return;
  transition(task.id, { status, reason: cleanText(reason, 300), started_at: task.started_at || null, finished_at: nowIso() });
}

/**
 * 任务流程广播的每一条实时消息都会经过这里（见 helpers/task-events.js），据此落任务状态：
 *   processing → 当前步骤；completed → 已完成 / 应用验证失败；error → 执行失败（带原因）；
 *   cancelled → 该会话所有未结束的任务都算取消（取消接口会一次清掉它的排队消息）
 */
export function observeBroadcast(message) {
  const { type, conversationId, requestId } = message || {};
  if (!conversationId || !type) return;
  if (type === 'processing') {
    const task = findActiveTask(conversationId, requestId);
    if (task) transition(task.id, { status: task.status === 'queued' ? 'running' : task.status, step: cleanText(message.message, 120), started_at: task.started_at || nowIso() });
  } else if (type === 'completed') {
    // 应用验证没有通过时，结束事件里带着原因：如实记在任务记录上
    const verifyFailed = /验证失败/.test(message.message || '');
    finishTask(conversationId, requestId, verifyFailed ? 'verify_failed' : 'completed', verifyFailed ? message.message : '');
  } else if (type === 'error') {
    finishTask(conversationId, requestId, 'failed', message.message);
  } else if (type === 'cancelled') {
    // 取消接口的 cancelled 事件不带原因；原因写在会话最近的一条系统提示里（"任务已被用户中断…"）
    const note = one("SELECT content FROM messages WHERE conversation_id = ? AND role = 'system' ORDER BY created_at DESC, rowid DESC LIMIT 1", conversationId);
    const reason = note && /中断/.test(note.content || '') ? cleanText(note.content, 300) : '用户取消';
    for (const task of all(`SELECT id FROM tasks WHERE conversation_id = ? AND status IN ${ACTIVE_SQL}`, conversationId)) {
      transition(task.id, { status: 'cancelled', reason, finished_at: nowIso() });
    }
  }
}

/** 排队中的消息被用户从队列里移除 */
export function cancelTaskForMessage(messageId, reason = '已从队列移除') {
  const task = one("SELECT * FROM tasks WHERE message_id = ? AND status = 'queued'", messageId);
  if (task) transition(task.id, { status: 'cancelled', reason, finished_at: nowIso() });
}

// ==================== 查询 ====================

const SELECT = `SELECT t.*, c.id AS conversation_exists, c.title AS conversation_title, c.app_project_id AS project_id, p.name AS project_name,
    mp.name AS model_profile_name
  FROM tasks t
  LEFT JOIN conversations c ON c.id = t.conversation_id
  LEFT JOIN app_projects p ON p.id = c.app_project_id
  LEFT JOIN model_profiles mp ON mp.id = t.model_profile_id`;

function shapeTask(row, queues) {
  if (!row) return null;
  // 还排在这个会话的等待队列里时，给出位置
  let queuePosition = null;
  if (row.status === 'queued' && row.message_id && queues[row.conversation_id]) {
    const index = queues[row.conversation_id].indexOf(row.message_id);
    if (index >= 0) queuePosition = index + 1;
  }
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    conversation_title: row.conversation_title || null,
    // 所属会话还在不在（不在的不提供"打开对话"）
    conversation_exists: !row.conversation_id || !!row.conversation_exists,
    message_id: row.message_id,
    source: row.source,
    title: row.title,
    model_profile_id: row.model_profile_id,
    model_profile_name: row.model_profile_name || null,
    model_name: row.model_name,
    status: row.status,
    step: row.step,
    reason: row.reason,
    project_id: row.project_id || null,
    project_name: row.project_name || null,
    queue_position: queuePosition,
    queued_at: row.queued_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    created_at: row.created_at
  };
}

/** 任务列表（分页）。status 取 all / active 或具体状态 */
export function listTasks({ status = 'all', projectId = '', conversationId = '', limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (status === 'active') where.push(`t.status IN ${ACTIVE_SQL}`);
  else if (status !== 'all' && TASK_STATUSES.includes(status)) { where.push('t.status = ?'); params.push(status); }
  if (projectId) { where.push('c.app_project_id = ?'); params.push(projectId); }
  if (conversationId) { where.push('t.conversation_id = ?'); params.push(conversationId); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = one(`SELECT COUNT(*) AS n FROM tasks t LEFT JOIN conversations c ON c.id = t.conversation_id ${whereSql}`, ...params).n;
  const rows = all(`${SELECT} ${whereSql} ORDER BY t.created_at DESC, t.rowid DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  const queues = getAllConversationQueues();
  return { data: rows.map((row) => shapeTask(row, queues)), total, limit, offset };
}

/** 单条任务 */
export function getTask(id) {
  if (typeof id !== 'string' || !id) return null;
  return shapeTask(one(`${SELECT} WHERE t.id = ?`, id), getAllConversationQueues());
}

/** 会话被删除时：它没结束的任务记录如实标成取消（并实时通知界面） */
export function cancelTasksForConversation(conversationId, reason = '会话已删除') {
  for (const task of all(`SELECT id FROM tasks WHERE conversation_id = ? AND status IN ${ACTIVE_SQL}`, conversationId)) {
    transition(task.id, { status: 'cancelled', reason, finished_at: nowIso() });
  }
}

/**
 * 会话删除成功之后：把它的任务记录一并删除。会话没了，这些记录就没有归属 —— 留在任务中心里只会是一条条
 * "（会话已删除）"、点了也打不开的条目。返回删除的条数。
 */
export function removeTasksForConversation(conversationId) {
  if (!conversationId) return 0;
  // 删除之前逐条发一次实时事件：任务中心界面收到后重新读取列表，这些条目随之消失
  const queues = getAllConversationQueues();
  for (const task of all('SELECT * FROM tasks WHERE conversation_id = ?', conversationId)) {
    broadcast({ type: 'task_updated', task: shapeTask(task, queues) });
  }
  return run('DELETE FROM tasks WHERE conversation_id = ?', conversationId).changes;
}

/**
 * 启动时清理所属会话已经不存在的任务记录（升级前留下的，或删除会话时没删掉的）。画板任务的会话 ID 是画板会话，
 * 不在 conversations 表里，不参与清理。返回删除的条数。
 */
export function removeOrphanTasks() {
  const result = run(`DELETE FROM tasks WHERE source <> 'canvas' AND conversation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = tasks.conversation_id)`);
  if (result.changes > 0) console.log(`[TaskCenter] 清理 ${result.changes} 条所属会话已不存在的任务记录`);
  return result.changes;
}

// ==================== 与实际执行状态核对 ====================

/** 服务启动时：上一轮运行里没等到结束事件的记录，如实标成"服务重启，任务中断" */
export function recoverStaleTasks() {
  const result = run(`UPDATE tasks SET status = 'failed', reason = ?, finished_at = ? WHERE status IN ${ACTIVE_SQL}`, '服务重启，任务中断', nowIso());
  if (result.changes > 0) console.log(`[TaskCenter] 标记 ${result.changes} 个因服务重启而中断的任务`);
}

/**
 * 定时核对：记录还在"排队 / 执行 / 收尾"，而这个会话实际上已经不在任何执行队列里 —— 多半是进程异常退出等情况
 * 漏掉了结束事件。如实标成失败并写明原因，不让任务永远停在"执行中"。
 */
export function sweepStaleTasks() {
  const processing = new Set(getProcessingList());
  for (const task of all(`SELECT * FROM tasks WHERE status IN ${ACTIVE_SQL}`)) {
    const conv = task.conversation_id;
    let stale = false;
    if (!conv) stale = true;
    else if (task.source === 'canvas') {
      // 画板任务不经过会话占用标记：等待全局队列的记录无法从外部判断，只核对已经开始执行的
      stale = task.status !== 'queued' && !processing.has(conv) && !isFinishing(conv);
    } else {
      stale = !isConversationBusy(conv);
    }
    if (stale) {
      transition(task.id, { status: 'failed', reason: '任务已不在执行队列中（服务可能重启过），未得到结束事件', finished_at: nowIso() });
    }
  }
}

export function startTaskCenter() {
  recoverStaleTasks();
  removeOrphanTasks();
  const timer = setInterval(() => {
    try { sweepStaleTasks(); } catch (e) { console.warn('[TaskCenter] 核对任务状态出错:', e.message); }
  }, 30000);
  timer.unref();
}
