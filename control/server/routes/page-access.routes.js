import express from 'express';
import {
  setPageAccessPassword, clearPageAccessPassword, verifyRouteAccess, getAccessPolicy,
  hasValidInternalToken, isInternalTokenConfigured
} from '../modules/page-access.js';
import { isSafeId } from '../helpers/safe-path.js';
import devAccessRoutes from './dev-access.routes.js';

/**
 * 平台页面访问密码接口（TASK-05）。
 *
 * 两组接口，鉴权方式不同：
 *   /api/pages/:id/access-password、/api/page-access/config —— 控制台用，需要登录（authMiddleware）；
 *   /api/app-access/policy、/api/app-access/verify       —— 应用容器用，不带控制台登录，必须带内部令牌。
 *     这两个路径在 auth.js 里免登录，令牌校验在这里做：没有令牌或令牌不对一律 401。
 *   接口的返回里只有"是否受保护 / 密码对不对"，没有密码，也没有哈希。
 */
const router = express.Router();

// ==================== 控制台：设置 / 关闭访问密码 ====================

router.put('/api/pages/:id/access-password', (req, res) => {
  if (!isSafeId(req.params.id)) return res.status(400).json({ success: false, error: '非法的页面 ID' });
  try {
    setPageAccessPassword(req.params.id, req.body?.password);
    res.json({ success: true });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

// 关闭保护是用户的明确操作：之后这个应用的页面任何人都能直接打开
router.delete('/api/pages/:id/access-password', (req, res) => {
  if (!isSafeId(req.params.id)) return res.status(400).json({ success: false, error: '非法的页面 ID' });
  try {
    clearPageAccessPassword(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

// 界面用：功能是否生效、哪些应用还在等待处理
router.get('/api/page-access/config', (req, res) => {
  try {
    const routes = getAccessPolicy().routes;
    const locked = Object.entries(routes).filter(([, info]) => info.locked).map(([route, info]) => ({ id: info.id, route }));
    res.json({ success: true, data: { internalTokenConfigured: isInternalTokenConfigured(), lockedPages: locked } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 应用容器：内部接口（内部令牌） ====================

router.get('/api/app-access/policy', (req, res) => {
  if (!hasValidInternalToken(req)) return res.status(401).json({ success: false, error: '内部令牌无效' });
  // 只返回哪些路由受保护及版本号，用于让旧的放行凭证失效；不返回页面 ID、哈希或任何密钥
  const routes = Object.fromEntries(Object.entries(getAccessPolicy().routes).map(([route, info]) => [route, { version: info.version, locked: info.locked }]));
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: { routes } });
});

router.post('/api/app-access/verify', (req, res) => {
  if (!hasValidInternalToken(req)) return res.status(401).json({ success: false, error: '内部令牌无效' });
  try {
    const body = req.body || {};
    if (typeof body.route !== 'string' || typeof body.password !== 'string') {
      return res.status(400).json({ success: false, error: '参数不完整' });
    }
    const result = verifyRouteAccess(body.route.slice(0, 512), body.password.slice(0, 256));
    res.set('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : (result.reason === 'rate_limited' ? 429 : 401)).json({ success: result.ok, data: result });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 公网域名下的应用访问授权（TASK-08）：入口跳转、一次性令牌换 Cookie、auth_request 核对。挂在这里而不是改 index.js
router.use(devAccessRoutes);

export default router;
