import express from 'express';
import { getStyles, getStyle, createStyle, updateStyle, deleteStyle } from '../modules/ui-styles.js';

const router = express.Router();

// 列出所有风格
router.get('/api/ui-styles', async (req, res) => {
  try {
    const data = await getStyles();
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 获取单个风格（含 HTML）
router.get('/api/ui-styles/:name', async (req, res) => {
  try {
    const data = await getStyle(req.params.name);
    if (!data) return res.status(404).json({ success: false, error: '风格不存在' });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// HTML 预览（直接返回 HTML，用于 iframe srcdoc）
router.get('/api/ui-styles/:name/preview', async (req, res) => {
  try {
    const data = await getStyle(req.params.name);
    if (!data || !data.html) return res.status(404).send('Not found');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(data.html);
  } catch (error) {
    res.status(500).send('Error');
  }
});

// 手动创建风格
router.post('/api/ui-styles', async (req, res) => {
  try {
    const { name, description, html } = req.body;
    if (!name || !html) return res.status(400).json({ success: false, error: 'name 和 html 必填' });
    const data = await createStyle(name, description || '', html);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 更新风格
router.put('/api/ui-styles/:name', async (req, res) => {
  try {
    const { description, html } = req.body;
    const data = await updateStyle(req.params.name, description, html);
    res.json({ success: true, data });
  } catch (error) {
    // 名称越界时 error.status 为 400，其余情况沿用 500
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

// 删除风格
router.delete('/api/ui-styles/:name', async (req, res) => {
  try {
    await deleteStyle(req.params.name);
    res.json({ success: true });
  } catch (error) {
    // 名称越界时 error.status 为 400，其余情况沿用 500
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

export default router;
