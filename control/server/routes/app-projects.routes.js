import express from 'express';
import { randomUUID } from 'crypto';
import { sqliteDb } from '../modules/sqlite.js';
import { isSafeId } from '../helpers/safe-path.js';

/**
 * 项目（TASK-05）：一组应用端 + 相关会话的逻辑归属，例如"爱迪声 KTV"下有用户端、管理后台、收银端。
 *
 * 它只是组织关系，不对应独立的容器、代码仓库或权限边界：
 *   - 一个项目包含多个应用（interactive_pages.app_project_id），一个应用最多属于一个项目；
 *   - 会话可以归属于项目（conversations.app_project_id），也可以不属于任何项目（自由会话）；
 *   - 删除项目只解除这些归属关系，不删除应用、会话和任何代码；
 *   - 与画板的 projects 表（/api/projects）无关，分类也不会被自动转换成项目。
 *
 * 应用记录里带有访问口令等敏感字段，这里一律按显式列清单读取，不返回任何口令。
 */
const router = express.Router();

const nowIso = () => new Date().toISOString();
const all = (sql, ...params) => sqliteDb.prepare(sql).all(...params);
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

const PAGE_COLS = `p.id, p.title, p.description, p.route_path, p.status, p.app_type, p.app_project_id, p.conversation_id,
  p.created_at, p.updated_at, p.last_heartbeat,
  (p.auth_password IS NOT NULL AND p.auth_password <> '') AS has_auth_password,
  (p.access_password_hash IS NOT NULL AND p.access_password_hash <> '') AS has_access_password`;

const PROJECT_COUNTS = `
  (SELECT COUNT(*) FROM interactive_pages p WHERE p.app_project_id = pr.id) AS app_count,
  (SELECT COUNT(*) FROM conversations c WHERE c.app_project_id = pr.id) AS conversation_count`;

const listProjectRows = () => all(`SELECT pr.*, ${PROJECT_COUNTS} FROM app_projects pr ORDER BY pr.updated_at DESC, pr.created_at DESC`);

function attachApps(projects) {
  const apps = all(`SELECT ${PAGE_COLS}, c.title AS conversation_title
    FROM interactive_pages p LEFT JOIN conversations c ON c.id = p.conversation_id
    WHERE p.app_project_id IS NOT NULL ORDER BY p.created_at DESC`);
  const byProject = new Map();
  for (const app of apps) {
    if (!byProject.has(app.app_project_id)) byProject.set(app.app_project_id, []);
    byProject.get(app.app_project_id).push(app);
  }
  return projects.map((project) => ({ ...project, apps: byProject.get(project.id) || [] }));
}

const getProjectRow = (id) => one(`SELECT pr.*, ${PROJECT_COUNTS} FROM app_projects pr WHERE pr.id = ?`, id);

const badRequest = (res, message) => res.status(400).json({ success: false, error: message });
const notFound = (res) => res.status(404).json({ success: false, error: '项目不存在' });

function readNameAndDescription(body, current = null) {
  const name = typeof body.name === 'string' ? body.name.trim() : (current?.name || '');
  if (!name) throw Object.assign(new Error('请填写项目名称'), { status: 400 });
  if (name.length > 60) throw Object.assign(new Error('项目名称最多 60 个字'), { status: 400 });
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) : (current?.description || '');
  return { name, description };
}

// ==================== 项目 API ====================

router.get('/api/app-projects', (req, res) => {
  try {
    res.json({ success: true, data: attachApps(listProjectRows()) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app-projects', (req, res) => {
  try {
    const { name, description } = readNameAndDescription(req.body || {});
    const id = randomUUID();
    const now = nowIso();
    run('INSERT INTO app_projects (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, name, description, now, now);
    res.json({ success: true, data: attachApps([getProjectRow(id)])[0] });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

router.get('/api/app-projects/:id', (req, res) => {
  if (!isSafeId(req.params.id)) return badRequest(res, '非法的项目 ID');
  try {
    const project = getProjectRow(req.params.id);
    if (!project) return notFound(res);
    res.json({ success: true, data: attachApps([project])[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.patch('/api/app-projects/:id', (req, res) => {
  if (!isSafeId(req.params.id)) return badRequest(res, '非法的项目 ID');
  try {
    const current = getProjectRow(req.params.id);
    if (!current) return notFound(res);
    const { name, description } = readNameAndDescription(req.body || {}, current);
    run('UPDATE app_projects SET name = ?, description = ?, updated_at = ? WHERE id = ?', name, description, nowIso(), req.params.id);
    res.json({ success: true, data: attachApps([getProjectRow(req.params.id)])[0] });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

// 删除项目：只解除应用和会话的归属（外键 ON DELETE SET NULL，这里再显式写一遍，不依赖外键设置），不删除任何应用、会话或代码
router.delete('/api/app-projects/:id', (req, res) => {
  if (!isSafeId(req.params.id)) return badRequest(res, '非法的项目 ID');
  const id = req.params.id;
  try {
    const current = one('SELECT id FROM app_projects WHERE id = ?', id);
    if (!current) return notFound(res);
    sqliteDb.transaction(() => {
      run('UPDATE interactive_pages SET app_project_id = NULL WHERE app_project_id = ?', id);
      run('UPDATE conversations SET app_project_id = NULL WHERE app_project_id = ?', id);
      run('DELETE FROM app_projects WHERE id = ?', id);
    })();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 项目与应用 ====================

// 把已有应用加入项目（一个应用最多属于一个项目，加入新项目即离开原项目）
router.post('/api/app-projects/:id/apps', (req, res) => {
  const id = req.params.id;
  const pageId = req.body?.pageId;
  if (!isSafeId(id)) return badRequest(res, '非法的项目 ID');
  if (!isSafeId(pageId)) return badRequest(res, '非法的应用 ID');
  try {
    if (!one('SELECT id FROM app_projects WHERE id = ?', id)) return notFound(res);
    if (!one('SELECT id FROM interactive_pages WHERE id = ?', pageId)) {
      return res.status(404).json({ success: false, error: '应用不存在' });
    }
    // 归属关系的变化不动应用的更新时间（它表示应用内容的变化）
    run('UPDATE interactive_pages SET app_project_id = ? WHERE id = ?', id, pageId);
    run('UPDATE app_projects SET updated_at = ? WHERE id = ?', nowIso(), id);
    res.json({ success: true, data: attachApps([getProjectRow(id)])[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 把应用移出项目（之后作为独立应用显示）
router.delete('/api/app-projects/:id/apps/:pageId', (req, res) => {
  const { id, pageId } = req.params;
  if (!isSafeId(id) || !isSafeId(pageId)) return badRequest(res, '非法的 ID');
  try {
    if (!one('SELECT id FROM app_projects WHERE id = ?', id)) return notFound(res);
    run('UPDATE interactive_pages SET app_project_id = NULL WHERE id = ? AND app_project_id = ?', pageId, id);
    run('UPDATE app_projects SET updated_at = ? WHERE id = ?', nowIso(), id);
    res.json({ success: true, data: attachApps([getProjectRow(id)])[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
