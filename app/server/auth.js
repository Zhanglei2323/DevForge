import crypto from 'crypto';

const sessions = new Map();
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOKIE_NAME = 'self_app_session';

// 应用自己的可选账号（TASK-05 起名为 APP_AUTH_USERNAME / APP_AUTH_PASSWORD，默认不设置 = 不需要登录）。
// 不再读取控制台的 AUTH_USERNAME / AUTH_PASSWORD：打开 DEV / PROD 页面不需要控制台密码。
// 控制台可以按应用单独设置"页面访问密码"，由 routes/page-access.js 负责
function getAuthCredentials() {
  const isProd = process.env.NODE_ENV === 'production';
  const prefix = isProd ? 'PROD' : 'DEV';
  const username = process.env[`${prefix}_APP_AUTH_USERNAME`] || process.env.APP_AUTH_USERNAME;
  const password = process.env[`${prefix}_APP_AUTH_PASSWORD`] || process.env.APP_AUTH_PASSWORD;
  return { username, password };
}

export function isAuthEnabled() {
  const { username, password } = getAuthCredentials();
  return !!(username && password);
}

export function createSession(username, password) {
  if (!isAuthEnabled()) return null;
  const creds = getAuthCredentials();
  if (username !== creds.username || password !== creds.password) return null;

  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { expiresAt: Date.now() + SESSION_MAX_AGE });
  return token;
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

function parseCookie(headers) {
  const header = headers.cookie || '';
  const match = header.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`));
  return match ? match[1] : null;
}

export function authMiddleware(req, res, next) {
  if (!isAuthEnabled()) return next();

  if (req.path.startsWith('/api/auth/') || req.path === '/api/app/health') {
    return next();
  }

  const token = parseCookie(req.headers);
  if (validateSession(token)) return next();

  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ success: false, error: '未登录' });
  }

  next();
}

export { COOKIE_NAME, SESSION_MAX_AGE };
