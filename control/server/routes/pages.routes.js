import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getSupabase } from '../modules/supabase.js';
import { refreshHeadVersion } from '../modules/versioning.js';
import { getAllPages, getActivePages, registerHeartbeat } from '../modules/heartbeat.js';
import { isSafeId, resolveInside } from '../helpers/safe-path.js';
import { withoutPageSecret } from '../helpers/redact.js';
import { hasValidSession } from '../modules/auth.js';
import { checkAccess, entryOf } from '../modules/dev-access.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PWA_ICONS_DIR = path.resolve(__dirname, '../../../app/frontend/public/pwa-icons');
// 图标允许的扩展名（位图图片）。扩展名取自上传的文件名，不限定的话可以把任意内容的文件写进图标目录
const PWA_ICON_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico'];

// 确保 pwa-icons 目录存在
fs.mkdirSync(PWA_ICONS_DIR, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('只允许上传图片文件'));
  }
});

const router = express.Router();

// ==================== 页面 API ====================

// 页面的访问口令不通过接口返回明文（口令仍在数据库里，导出模块在服务端内部照常使用）
router.get('/api/pages', async (req, res) => {
  try {
    const data = await getAllPages();
    res.json({ success: true, data: (data || []).map(withoutPageSecret) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 这个接口认两种凭据（TASK-11-CLOSE）：
//   - 控制台登录（Cookie 或 Bearer）：控制台页面、本机经端口直接访问的应用入口都是这样；
//   - 公网入口发给应用主机名的授权（devforge_access）：按域名访问时，应用入口（开发环境首页、生产环境首页）
//     带不上控制台的登录 Cookie，请求由应用那边原样转过来，带的是这个授权和 X-Devforge-Entry 指明的主机名。
// authMiddleware 对这个路径不做登录校验，所以凭据校验必须在这里做 —— 没有凭据或凭据不对一律 401
function canReadActivePages(req) {
  if (hasValidSession(req.headers)) return true;
  const entry = entryOf(req.headers);
  return !!entry && checkAccess(req.headers.cookie, entry);
}

router.get('/api/pages/active', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!canReadActivePages(req)) return res.status(401).json({ success: false, error: '未登录' });
  try {
    const data = await getActivePages();
    res.json({ success: true, data: (data || []).map(withoutPageSecret) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/api/pages/:id', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { error } = await supabase.from('interactive_pages').delete().eq('id', req.params.id);
    if (error) throw error;
    // 只是移除了登记、代码没有变：让最新版本的记录反映现在的登记（回退到这个版本时不会把这条登记补回来）
    await refreshHeadVersion({ trigger: 'unregister' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== PWA 配置 API ====================

router.get('/api/pages/:id/pwa', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from('interactive_pages')
      .select('id, pwa_name, pwa_icon, pwa_theme_color')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.put('/api/pages/:id/pwa', async (req, res) => {
  try {
    const { pwa_name, pwa_theme_color } = req.body;
    const supabase = getSupabase();
    const { error } = await supabase
      .from('interactive_pages')
      .update({ pwa_name, pwa_theme_color, updated_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/pages/:id/pwa-icon', upload.single('icon'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: '未上传文件' });

    // 页面 ID 会被拼进图标文件路径，必须是已存在的页面的 ID
    const pageId = req.params.id;
    if (!isSafeId(pageId)) return res.status(400).json({ success: false, error: '非法的页面 ID' });

    // 没有扩展名时按 png 处理（与原行为一致）；扩展名限定为位图图片
    const ext = path.extname(req.file.originalname).toLowerCase() || '.png';
    if (!PWA_ICON_EXTS.includes(ext)) {
      return res.status(400).json({ success: false, error: '图标只支持 png / jpg / jpeg / webp / gif / ico 格式' });
    }

    const supabase = getSupabase();
    const { data: page } = await supabase
      .from('interactive_pages')
      .select('id')
      .eq('id', pageId)
      .single();
    if (!page) return res.status(404).json({ success: false, error: '页面不存在' });

    const filename = `${pageId}${ext}`;
    // 图标只能写进图标目录
    const filepath = resolveInside(PWA_ICONS_DIR, filename);
    if (!filepath) return res.status(400).json({ success: false, error: '非法的文件路径' });

    fs.writeFileSync(filepath, req.file.buffer);

    const iconPath = `/pwa-icons/${filename}`;
    const { error } = await supabase
      .from('interactive_pages')
      .update({ pwa_icon: iconPath, updated_at: new Date().toISOString() })
      .eq('id', pageId);
    if (error) throw error;

    res.json({ success: true, data: { pwa_icon: iconPath } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/api/pages/:id/pwa-icon', async (req, res) => {
  try {
    const supabase = getSupabase();
    const { data } = await supabase
      .from('interactive_pages')
      .select('pwa_icon')
      .eq('id', req.params.id)
      .single();

    if (data?.pwa_icon) {
      const filepath = path.join(PWA_ICONS_DIR, path.basename(data.pwa_icon));
      if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
    }

    const { error } = await supabase
      .from('interactive_pages')
      .update({ pwa_icon: null, updated_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 心跳 API（应用项目调用） ====================

router.post('/api/heartbeat', async (req, res) => {
  const { routePath } = req.body;
  if (!routePath) return res.status(400).json({ success: false, error: 'routePath 必填' });

  try {
    await registerHeartbeat(routePath);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
