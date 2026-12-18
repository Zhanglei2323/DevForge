import express from 'express';
import { exportPageToContainer, listExports, stopExport, startExport, deleteExport, getExportLogs, syncExport, retryExport } from '../modules/export.js';

const router = express.Router();

// 触发导出
router.post('/api/pages/:id/export', async (req, res) => {
  try {
    const { subdomain, dbType, supabaseUrl, supabaseKey, multiUserAuth } = req.body || {};
    const result = await exportPageToContainer(req.params.id, subdomain, {
      dbType: dbType || 'sqlite',
      supabaseUrl,
      supabaseKey,
      multiUserAuth: multiUserAuth ?? false
    });
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 列出所有导出
router.get('/api/exports', (req, res) => {
  try {
    // 导出记录里存有用户填写的外部数据库密钥：列表接口不返回明文，只告知是否已配置
    // （界面只展示导出容器的访问凭证 auth_username / auth_password）
    const data = listExports().map(({ supabase_key, ...row }) => ({ ...row, hasSupabaseKey: !!supabase_key }));
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 容器日志
router.get('/api/exports/:id/logs', (req, res) => {
  try {
    const logs = getExportLogs(req.params.id, parseInt(req.query.tail) || 100);
    res.json({ success: true, data: logs });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 启动容器
router.post('/api/exports/:id/start', (req, res) => {
  try {
    startExport(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 停止容器
router.post('/api/exports/:id/stop', (req, res) => {
  try {
    stopExport(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 继续导出（失败后重试，复用已有代码）
router.post('/api/exports/:id/retry', async (req, res) => {
  try {
    await retryExport(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 同步更新
router.post('/api/exports/:id/sync', async (req, res) => {
  try {
    await syncExport(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 删除容器+镜像+构建目录
router.delete('/api/exports/:id', async (req, res) => {
  try {
    await deleteExport(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
