import crypto from 'crypto';

const sessions = new Map();
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOKIE_NAME = 'self_session';

function getAuthCredentials() {
  const isProd = process.env.NODE_ENV === 'production';
  const prefix = isProd ? 'PROD' : 'DEV';
  const username = process.env[`${prefix}_AUTH_USERNAME`] || process.env.AUTH_USERNAME;
  const password = process.env[`${prefix}_AUTH_PASSWORD`] || process.env.AUTH_PASSWORD;
  return { username, password };
}

export function isAuthEnabled() {
  const { username, password } = getAuthCredentials();
  return !!(username && password);
}

export function createSession(username, password) {
  if (!isAuthEnabled()) return { success: false, error: '鉴权未启用' };
  const creds = getAuthCredentials();
  if (username !== creds.username || password !== creds.password) {
    return { success: false, error: '用户名或密码错误' };
  }

  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { expiresAt: Date.now() + SESSION_MAX_AGE });
  return { success: true, token };
}

export function validateSession(token) {
  if (!token) return false;
  const session = sessions.get(token);
  if (!session) return false;
  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return false;
  }
  return true;
}

export function destroySession(token) {
  sessions.delete(token);
}

export function parseCookie(headers) {
  const header = headers.cookie || '';
  const match = header.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`));
  return match ? match[1] : null;
}

/**
 * 请求是否带有有效的登录态（Cookie 或 Authorization: Bearer）。
 * HTTP 请求与 WebSocket 升级请求共用这一处判断。
 */
export function hasValidSession(headers) {
  const token = parseCookie(headers)
    || (headers.authorization?.startsWith('Bearer ') ? headers.authorization.slice(7) : null);
  return validateSession(token);
}

export function authMiddleware(req, res, next) {
  if (!isAuthEnabled()) return next();

  // Exempt paths
  // 注意：/api/shell/debug/*（调试机的注册、心跳、列表与中继脚本）不在此列，必须登录后才能访问 ——
  // 否则未登录的任何人都能把任意地址登记为"调试机"，再让控制容器主动去连接它。
  // /api/shell/config 只返回访问地址，桌面端与移动端壳的登录页在登录前就要读取它，保持公开。
  // /api/app-access/* 是应用容器用的内部接口（TASK-05 页面访问密码）：不要求控制台登录，但必须带内部令牌 ——
  // 令牌校验在 routes/page-access.routes.js 里做，没有令牌或令牌不对一律 401
  if (req.path.startsWith('/api/auth/') || req.path === '/api/health' || req.path === '/api/heartbeat' || req.path === '/api/shell/config' || req.path.startsWith('/api/app-access/')) {
    return next();
  }

  // 支持 cookie 或 Authorization header
  if (hasValidSession(req.headers)) return next();

  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ success: false, error: '未登录' });
  }

  // Non-API requests (SPA pages): pass through, frontend handles login gate
  next();
}

export { COOKIE_NAME, SESSION_MAX_AGE };
