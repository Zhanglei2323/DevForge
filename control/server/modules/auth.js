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

// ---- 请求来源校验（S9 收尾，TASK-06）----
// 登录 Cookie 是 SameSite=Lax：同一个站点下的其他来源（例如应用容器里的页面，只是端口或子域名不同）发来的请求
// 也会带上它，而浏览器既不拦截"简单请求"（表单、text/plain 的 POST），也不对 WebSocket 握手做跨域限制。
// 浏览器会在这类请求里带上 Sec-Fetch-Site / Origin，据此认出"不是控制台页面自己发出的请求"。
// 只对靠 Cookie 登录的写请求和 WebSocket 握手生效；靠 Bearer 令牌的接口调用、容器之间的内部调用不受影响。
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// 控制台对外的主机名（含端口）。放在反向代理后面时，浏览器地址栏里的是代理转发过来的那个主机名
function requestHost(headers) {
  const forwarded = String(headers['x-forwarded-host'] || '').split(',')[0].trim();
  return (forwarded || headers.host || '').toLowerCase();
}

/**
 * 请求是不是控制台页面自己发出的（只看请求头，不涉及登录态）。
 * HTTP 写请求与 WebSocket 升级请求共用这一处判断。
 *   - 带 Sec-Fetch-Site（现在的浏览器都会带）：只接受 same-origin；
 *   - 只带 Origin（较早的浏览器）：Origin 的主机名和端口必须与控制台自己的一致；
 *   - 两个头都没有（curl、脚本、容器之间的调用）：不在这里拦截，按原有的登录校验处理。
 */
export function isAllowedOrigin(headers) {
  const site = headers['sec-fetch-site'];
  if (typeof site === 'string' && site !== '') return site === 'same-origin' || site === 'none';
  const origin = headers.origin;
  if (typeof origin !== 'string' || origin === '') return true;
  let host;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const own = requestHost(headers);
  return !!own && host === own;
}

export function authMiddleware(req, res, next) {
  if (!isAuthEnabled()) return next();

  // Exempt paths
  // 注意：/api/shell/debug/*（调试机的注册、心跳、列表与中继脚本）不在此列，必须登录后才能访问 ——
  // 否则未登录的任何人都能把任意地址登记为"调试机"，再让控制容器主动去连接它。
  // /api/shell/config 只返回访问地址，桌面端与移动端壳的登录页在登录前就要读取它，保持公开。
  // /api/app-access/* 是应用容器用的内部接口（TASK-05 页面访问密码）：不要求控制台登录，但必须带内部令牌 ——
  // 令牌校验在 routes/page-access.routes.js 里做，没有令牌或令牌不对一律 401
  // /api/pages/active（应用入口首页的应用列表，TASK-11-CLOSE）：除了控制台登录，还认公网入口发给应用主机名的授权
  // （modules/dev-access.js 的 devforge_access）。登录校验在这里做不了，所以这个路径不在这里拦 ——
  // 凭据校验在 routes/pages.routes.js 的对应接口里做，没有凭据或凭据不对一律 401。只放开这一个路径，带斜杠、别的大小写都不放开
  if (req.path.startsWith('/api/auth/') || req.path === '/api/health' || req.path === '/api/heartbeat' || req.path === '/api/shell/config' || req.path === '/api/pages/active' || req.path.startsWith('/api/app-access/')) {
    return next();
  }

  // S9 收尾：靠 Cookie 登录的写请求必须来自控制台页面自己。
  // 否则同一个站点下的应用页面可以用不带请求体的 POST 触发取消任务、重启应用、发布等操作（浏览器会自动带上登录 Cookie）
  if (STATE_CHANGING_METHODS.has(req.method) && parseCookie(req.headers) && !isAllowedOrigin(req.headers)) {
    return res.status(403).json({ success: false, error: '请求来源不被允许：这个操作只能从控制台页面发起' });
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
