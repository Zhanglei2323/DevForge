import express from 'express';
import { buildRemovalPlan, purgeApp } from '../modules/app-removal.js';
import { httpStatusOf } from '../helpers/http-status.js';
import { isSafeId } from '../helpers/safe-path.js';

/**
 * 彻底删除应用的接口（TASK-11-FINAL）。需要控制台登录。
 *
 *   GET  /api/pages/:id/removal-plan   影响范围：会删除哪些文件与接口、哪些内容保留、现在能不能删
 *   POST /api/pages/:id/purge          执行；请求体 { token } 必须是刚才那份影响范围里带的 token。
 *                                      业务数据默认不删；请求体里明确带 deleteData: true 时才连同影响范围里列出的业务数据一起删
 *
 * “仅移除控制台登记”仍走原有的 DELETE /api/pages/:id（routes/pages.routes.js），行为不变。
 */
const router = express.Router();

router.get('/api/pages/:id/removal-plan', async (req, res) => {
  try {
    if (!isSafeId(req.params.id)) return res.status(400).json({ success: false, error: '非法的应用 ID' });
    res.json({ success: true, data: await buildRemovalPlan(req.params.id) });
  } catch (error) {
    res.status(httpStatusOf(error)).json({ success: false, error: error.message });
  }
});

router.post('/api/pages/:id/purge', async (req, res) => {
  try {
    if (!isSafeId(req.params.id)) return res.status(400).json({ success: false, error: '非法的应用 ID' });
    res.json({ success: true, data: await purgeApp(req.params.id, req.body?.token, { deleteData: req.body?.deleteData === true }) });
  } catch (error) {
    res.status(httpStatusOf(error)).json({
      success: false,
      error: error.message,
      data: { reasons: error.reasons, rolledBack: error.rolledBack, rollbackNote: error.rollbackNote, commit: error.commit, extraInCommit: error.extraInCommit }
    });
  }
});

export default router;
