import express from 'express';
import { startAppProject, stopAppProject, restartAppProject, getAppStatus, getAppLogs, getControlLogs, startAppProd, stopAppProd, restartAppProd, getAppProdStatus, getAppProdLogs } from '../modules/process.js';
import { broadcast } from '../modules/websocket.js';
import { startPublish } from '../modules/publish.js';
import { ongoingMessage } from '../helpers/op-lock.js';

const router = express.Router();

// ==================== 应用项目管理 API ====================

router.get('/api/app/status', async (req, res) => {
  try {
    res.json({ success: true, data: await getAppStatus() });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app/start', async (req, res) => {
  try {
    broadcast({ type: 'status', message: '正在启动应用项目...' });
    const result = await startAppProject();
    broadcast({ type: 'status', message: '应用项目已启动', appStatus: 'running' });
    res.json(result);
  } catch (error) {
    broadcast({ type: 'error', message: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app/stop', async (req, res) => {
  try {
    const result = await stopAppProject();
    broadcast({ type: 'status', message: '应用项目已停止', appStatus: 'stopped' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app/restart', async (req, res) => {
  try {
    broadcast({ type: 'status', message: '正在重启应用项目...' });
    const result = await restartAppProject();
    broadcast({ type: 'status', message: '应用项目已重启', appStatus: 'running' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/api/app/logs', async (req, res) => {
  try {
    const tail = Math.min(parseInt(req.query.tail) || 200, 500);
    const logs = await getAppLogs(tail);
    res.json({ success: true, data: logs });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/api/control/logs', async (req, res) => {
  try {
    const tail = Math.min(parseInt(req.query.tail) || 200, 500);
    const logs = await getControlLogs(tail);
    res.json({ success: true, data: logs });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 生产容器管理 API ====================

router.get('/api/app-prod/status', async (req, res) => {
  try {
    res.json({ success: true, data: await getAppProdStatus() });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app-prod/start', async (req, res) => {
  try {
    broadcast({ type: 'status', message: '正在启动生产容器...' });
    const result = await startAppProd();
    broadcast({ type: 'status', message: '生产容器已启动', appProdStatus: 'running' });
    res.json(result);
  } catch (error) {
    broadcast({ type: 'error', message: error.message });
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/app-prod/stop', async (req, res) => {
  try {
    const result = await stopAppProd();
    broadcast({ type: 'status', message: '生产容器已停止', appProdStatus: 'stopped' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 发布到生产环境。TASK-05 起：这次发布会登记一条记录并在后台跟踪真实的构建 / 启动结果（modules/publish.js），
// 接口本身仍然在容器重启后立刻返回，响应里多一个 publishId，界面用它查询 /api/publish/status 得到真实结果
router.post('/api/app-prod/restart', async (req, res) => {
  try {
    // 版本回退、彻底删除应用正在改写代码仓库：发布要读代码仓库来构建，这时不能开始（TASK-12，与 POST /api/publish 相同）
    const ongoing = ongoingMessage();
    if (ongoing) return res.status(409).json({ success: false, error: `${ongoing}。发布没有开始` });
    broadcast({ type: 'status', message: '正在重启生产容器（重新构建）...' });
    let result;
    try {
      const record = await startPublish({ trigger: 'console' });
      result = { success: true, ...(record ? { publishId: record.id, publishStatus: record.status } : {}) };
    } catch (publishError) {
      // 已有发布在进行：如实告诉调用方，不重复重启
      if (publishError.status === 409) return res.status(409).json({ success: false, error: publishError.message });
      // 重启生产容器失败：与原来一样按失败处理（发布记录里已标成"启动失败"）
      throw publishError;
    }
    broadcast({ type: 'status', message: '生产容器已重启，正在构建前端...', appProdStatus: 'running' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/api/app-prod/logs', async (req, res) => {
  try {
    const tail = Math.min(parseInt(req.query.tail) || 200, 500);
    const logs = await getAppProdLogs(tail);
    res.json({ success: true, data: logs });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
