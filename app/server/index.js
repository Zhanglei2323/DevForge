import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { authMiddleware, createSession, destroySession, isAuthEnabled, validateSession, COOKIE_NAME, SESSION_MAX_AGE } from './auth.js';
import pageAccessRoutes from './routes/page-access.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const PORT = process.env.PORT || 3001;

// 经过反向代理（Nginx 等）访问时，req.secure / req.ip 取自转发头：HTTPS 部署下登录 Cookie 才会带上 Secure 属性。
// 默认只信任本机和内网地址发来的转发头；可用环境变量 TRUST_PROXY 调整（TASK-05）
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');

app.use(cors());
app.use(express.json());
app.use(authMiddleware);

// ==================== 鉴权 API ====================

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ success: false, error: '用户名和密码必填' });
  }
  const token = createSession(username, password);
  if (!token) {
    return res.status(401).json({ success: false, error: '用户名或密码错误' });
  }
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    maxAge: SESSION_MAX_AGE,
    sameSite: 'lax',
    secure: req.secure
  });
  res.json({ success: true });
});

app.post('/api/auth/logout', (req, res) => {
  const header = req.headers.cookie || '';
  const match = header.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`));
  const token = match ? match[1] : null;
  if (token) destroySession(token);
  res.clearCookie(COOKIE_NAME);
  res.json({ success: true });
});

app.get('/api/auth/check', (req, res) => {
  if (!isAuthEnabled()) {
    return res.json({ success: true, authEnabled: false });
  }
  const header = req.headers.cookie || '';
  const match = header.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`));
  const token = match ? match[1] : null;
  res.json({ success: true, authEnabled: true, authenticated: validateSession(token) });
});

// 健康检查
app.get('/api/app/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 控制台接口的转发：首页的应用列表、页面心跳，在非开发环境里由这里转给控制端（TASK-11-CLOSE）
import consoleRelayRoutes from './routes/console-relay.js';
app.use(consoleRelayRoutes);

// ==================== 应用路由 ====================
// 每个功能模块放在 routes/ 目录下的独立文件中
// Claude Code 在下方通过 import + app.use() 引入路由文件
// --- APP ROUTES START ---
import pwaRoutes from './routes/pwa.js';
app.use(pwaRoutes);
// --- APP ROUTES END ---

// 平台页面访问密码（TASK-05）：受保护的路由在没有有效凭证时不返回页面，而是返回输入访问密码的页面。
// 必须排在下方的静态文件服务之前；应用自己的接口（/api/…）不受影响
app.use(pageAccessRoutes);

// ==================== 生产模式：静态文件服务 ====================
if (process.env.NODE_ENV === 'production') {
  const distPath = path.join(__dirname, '../frontend/dist');
  const indexPath = path.join(distPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    app.use(express.static(distPath));
    // SPA 回退：非 API 路由返回 index.html
    app.get('*', (req, res) => {
      res.sendFile(indexPath);
    });
    console.log('[App Server] 生产模式：静态文件服务已启用');
  } else {
    console.warn('[App Server] 生产模式：dist 目录不存在，跳过静态文件服务');
  }
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[App Server] http://localhost:${PORT}`);
});
