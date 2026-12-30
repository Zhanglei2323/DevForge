import express from 'express';
import { httpStatusOf } from '../helpers/http-status.js';
import { ongoingMessage } from '../helpers/op-lock.js';
import { startPublish, recheckPublish, listPublishRecords, getVersionOverview, PUBLISH_STATUSES } from '../modules/publish.js';

/**
 * 生产环境发布与版本接口（TASK-05：版本与发布）。需要控制台登录。
 * 发布本身仍由原来的 POST /api/app-prod/restart 触发（那里已接入发布跟踪）；这里提供状态、历史、主动发布和重新检查。
 */
const router = express.Router();

router.get('/api/publish/status', async (req, res) => {
  try {
    const records = await listPublishRecords({ limit: 1, offset: 0 });
    const versions = await getVersionOverview();
    res.json({ success: true, data: { latest: records.data[0] || null, publishing: versions.publishing, prodRunning: versions.prodRunning }, statuses: PUBLISH_STATUSES });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/api/publish/records', async (req, res) => {
  try {
    res.json({ success: true, ...(await listPublishRecords({ limit: req.query.limit, offset: req.query.offset })) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/publish', async (req, res) => {
  try {
    // 版本回退、彻底删除应用正在改写代码仓库：发布要读代码仓库来构建，这时不能开始（TASK-12）。回退那一边同样会核对有没有发布在进行
    const ongoing = ongoingMessage();
    if (ongoing) return res.status(409).json({ success: false, error: `${ongoing}。发布没有开始` });
    res.json({ success: true, data: await startPublish({ trigger: 'api' }) });
  } catch (error) {
    res.status(httpStatusOf(error)).json({ success: false, error: error.message });
  }
});

// 对"未确认"的发布立刻重新判断一次
router.post('/api/publish/recheck', async (req, res) => {
  try {
    const record = await recheckPublish(typeof req.body?.id === 'string' ? req.body.id : undefined);
    if (!record) return res.status(404).json({ success: false, error: '没有发布记录' });
    res.json({ success: true, data: record });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
