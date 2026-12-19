import express from 'express';
import { sqliteDb } from '../modules/sqlite.js';
import { isSafeId } from '../helpers/safe-path.js';
import { broadcast, getProcessingList, getQueuedList } from '../modules/websocket.js';
import { isFinishing } from '../helpers/task-finishing.js';
import { getProfile } from '../modules/model-profiles.js';

/**
 * 会话管理（TASK-05）：分页列表、搜索、置顶、归档、关联项目、选定模型配置。
 *
 * 这些都只是会话的"整理信息"：不改 Session ID、不改消息内容、不影响任务执行，
 * 也不会因为置顶 / 归档而改变会话的更新时间（列表仍按最近活动排序）。
 *
 * 搜索在 SQLite 里完成，浏览器一次只拿一页：按标题或消息正文（不含原始执行输出）匹配，
 * 正文命中的会话附带一小段上下文。原有的 GET /api/conversations 保持不变。
 */
const router = express.Router();

const nowIso = () => new Date().toISOString();
const all = (sql, ...params) => sqliteDb.prepare(sql).all(...params);
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;
const MAX_QUERY = 100;

// LIKE 通配符按字面匹配
const escapeLike = (text) => text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
const toBool = (value) => value === true || value === 1 || value === '1' || value === 'true';

const baseSelect = `SELECT c.*, p.name AS project_name, mp.name AS model_profile_name, mp.enabled AS model_profile_enabled
  FROM conversations c
  LEFT JOIN app_projects p ON p.id = c.app_project_id
  LEFT JOIN model_profiles mp ON mp.id = c.model_profile_id`;

/** 会话此刻的任务状态，取自任务执行处的实时记录（刷新或重连后以这里和 WebSocket 的 connected 事件为准） */
function runningStates() {
  const processing = new Set(getProcessingList());
  const queued = new Set(getQueuedList());
  return (id) => {
    if (processing.has(id)) return isFinishing(id) ? 'finishing' : 'running';
    if (queued.has(id)) return 'queued';
    return null;
  };
}

const shapeRow = (row, stateOf) => {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
    session_id: row.session_id,
    app_project_id: row.app_project_id,
    project_name: row.project_name || null,
    model_profile_id: row.model_profile_id,
    model_profile_name: row.model_profile_name || null,
    model_profile_enabled: !!row.model_profile_enabled,
    pinned: !!row.pinned,
    archived: !!row.archived,
    running: stateOf(row.id),
    match: null,
    snippet: null
  };
};

const getRow = (id) => one(`${baseSelect} WHERE c.id = ?`, id);

/** 命中正文时取一小段上下文：从第一条命中的消息里找到关键词，前后各带一些文字 */
export function makeSnippet(content, query) {
  const text = String(content || '').replace(/\s+/g, ' ');
  if (!text) return '';
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  const start = Math.max(0, at - 50);
  const end = Math.min(text.length, (at < 0 ? 0 : at + query.length) + 110);
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

// ==================== 分页列表 / 搜索 ====================

router.get('/api/conversations/list', (req, res) => {
  try {
    const query = req.query || {};
    const limit = Math.max(1, Math.min(parseInt(query.limit, 10) || DEFAULT_LIMIT, MAX_LIMIT));
    const offset = Math.max(0, parseInt(query.offset, 10) || 0);
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, MAX_QUERY) : '';
    const projectId = typeof query.projectId === 'string' ? query.projectId : '';
    if (projectId && !isSafeId(projectId)) return res.status(400).json({ success: false, error: '非法的项目 ID' });
    // 归档筛选：默认只看未归档；archived=1 只看已归档；archived=all 全部
    const archivedMode = query.archived === '1' ? '1' : (query.archived === 'all' ? 'all' : '0');
    const pinnedOnly = toBool(query.pinned);
    const onlyRunning = toBool(query.running);

    const where = [];
    const params = [];
    if (archivedMode !== 'all') { where.push('c.archived = ?'); params.push(archivedMode === '1' ? 1 : 0); }
    if (pinnedOnly) where.push('c.pinned = 1');
    if (projectId) { where.push('c.app_project_id = ?'); params.push(projectId); }
    let like = null;
    if (q) {
      like = `%${escapeLike(q)}%`;
      // 只搜消息正文，不搜 raw_output（原始执行输出动辄几 MB，不属于用户可见的对话内容）
      where.push("(c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role <> 'system' AND m.content LIKE ? ESCAPE '\\'))");
      params.push(like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = one(`SELECT COUNT(*) AS n FROM conversations c ${whereSql}`, ...params).n;
    let rows = all(`${baseSelect} ${whereSql} ORDER BY c.pinned DESC, c.updated_at DESC, c.created_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const stateOf = runningStates();
    // 只看运行中的：任务状态在内存里，不在数据库里，所以先按状态过滤再分页
    if (onlyRunning) {
      const active = all(`${baseSelect} ${whereSql} ORDER BY c.pinned DESC, c.updated_at DESC, c.created_at DESC`, ...params).filter((row) => stateOf(row.id));
      rows = active.slice(offset, offset + limit);
      return res.json({ success: true, data: rows.map((row) => shapeRow(row, stateOf)), total: active.length, limit, offset });
    }

    const data = rows.map((row) => {
      const item = shapeRow(row, stateOf);
      if (q) {
        item.match = (row.title || '').toLowerCase().includes(q.toLowerCase()) ? 'title' : 'content';
        if (item.match === 'content') {
          const hit = one("SELECT content FROM messages WHERE conversation_id = ? AND role <> 'system' AND content LIKE ? ESCAPE '\\' ORDER BY created_at ASC LIMIT 1", row.id, like);
          item.snippet = makeSnippet(hit?.content, q);
        }
      }
      return item;
    });
    res.json({ success: true, data, total, limit, offset });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 整理信息（置顶 / 归档 / 项目 / 模型配置） ====================

router.patch('/api/conversations/:id/meta', (req, res) => {
  const id = req.params.id;
  if (!isSafeId(id)) return res.status(400).json({ success: false, error: '非法的对话 ID' });
  try {
    const current = one('SELECT * FROM conversations WHERE id = ?', id);
    if (!current) return res.status(404).json({ success: false, error: '对话不存在' });

    const body = req.body || {};
    const sets = [];
    const params = [];
    const has = (key) => body[key] !== undefined && body[key] !== null;

    // 传 null 表示取消；其他值必须是存在的记录
    const resolveRef = (value, table, label) => {
      if (value === null || value === '') return null;
      if (!isSafeId(value)) throw Object.assign(new Error(`非法的${label} ID`), { status: 400 });
      if (!one(`SELECT id FROM ${table} WHERE id = ?`, value)) throw Object.assign(new Error(`${label}不存在`), { status: 404 });
      return value;
    };

    if (has('pinned') || body.pinned === null) { sets.push('pinned = ?'); params.push(toBool(body.pinned) ? 1 : 0); }
    if (has('archived') || body.archived === null) { sets.push('archived = ?'); params.push(toBool(body.archived) ? 1 : 0); }
    if ('appProjectId' in body) { sets.push('app_project_id = ?'); params.push(resolveRef(body.appProjectId, 'app_projects', '项目')); }
    if ('modelProfileId' in body) {
      const profileId = resolveRef(body.modelProfileId, 'model_profiles', '模型配置');
      if (profileId) {
        const profile = getProfile(profileId);
        if (!profile.enabled) throw Object.assign(new Error(`模型配置「${profile.name}」已停用，请先启用或换一份配置`), { status: 400 });
      }
      sets.push('model_profile_id = ?'); params.push(profileId);
    }
    if (!sets.length) {
      const stateOf = runningStates();
      return res.json({ success: true, data: shapeRow(getRow(id), stateOf), changed: false });
    }

    run(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    const stateOf = runningStates();
    const row = shapeRow(getRow(id), stateOf);
    // 新的 WebSocket 消息类型：通知所有已连接的界面刷新这一条会话（只追加，不改既有类型）
    broadcast({ type: 'conversation_updated', conversation: row });
    res.json({ success: true, data: row, changed: true });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

export default router;
