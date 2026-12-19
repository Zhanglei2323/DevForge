import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * 平台页面访问密码 —— 应用端（TASK-05：DEV / PROD 独立访问）。
 *
 * 打开应用页面不再需要控制台密码。控制台可以给某个应用（页面路由）单独设置"访问密码"，这里负责执行：
 *   - 受保护的路由清单和密码校验都在控制端（密码不经过应用容器的磁盘，也不出现在应用代码里）；
 *     这里只是通过内部接口取清单、问"这个密码对不对"，内部接口带内部令牌（.env 的 INTERNAL_API_TOKEN）；
 *   - 校验通过后发一个签名 Cookie（HttpOnly；经 HTTPS 访问时带 Secure），之后直接放行；
 *   - PROD（后端直接返回页面）：没有有效凭证时不返回页面，而是返回一个输入访问密码的页面；
 *   - DEV（页面由 Vite 开发服务器返回）：由前端 App.vue 调用 /api/page-access/status 做同样的拦截。
 *   没有接入控制台时（例如导出的独立容器）：这个模块什么都不做。
 *
 * 它只拦"打开页面"，应用自己的接口不在拦截范围内 —— 那属于应用业务鉴权。
 */

const router = express.Router();

const CONTROL = (process.env.CONTROL_BACKEND_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.INTERNAL_API_TOKEN || '';
const CONNECTED = !!(CONTROL && TOKEN);        // 是否接入了控制台的页面访问密码
const COOKIE_NAME = 'self_app_access';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_MS = 10000;                      // 清单的定时刷新间隔
const SECRET_FILE = path.join(os.tmpdir(), '.devforge-page-access-secret');

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function normalizeRoute(value) {
  if (typeof value !== 'string' || !value) return '';
  let target = value.split(/[?#]/)[0];
  if (!target.startsWith('/')) target = `/${target}`;
  if (target.length > 512 || /[\x00-\x1f\x7f]/.test(target)) return '';
  if (target.length > 1) target = target.replace(/\/+$/, '') || '/';
  return target;
}

// ==================== 签名 Cookie ====================

// 签名密钥保存在容器的临时目录里（权限 0600）：node --watch 或发布重启后已放行的访问仍然有效
function signingSecret() {
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8');
  } catch {}
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  } catch {}
  return secret;
}

const sign = (payload) => crypto.createHmac('sha256', signingSecret()).update(payload).digest('base64url');

function parseCookie(header) {
  const match = String(header || '').match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]*)`));
  return match ? match[1] : '';
}

/** 已放行的路由 → 放行时的清单版本号。签名不对或已过期时返回空对象 */
function readGrants(req) {
  const raw = parseCookie(req.headers.cookie);
  if (!raw) return {};
  const [payload, signature] = raw.split('.');
  if (!payload || !signature) return {};
  try {
    const expected = sign(payload);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return {};
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data !== 'object' || !(data.exp > Date.now()) || !data.grants || typeof data.grants !== 'object') return {};
    return data.grants;
  } catch {
    return {};
  }
}

function writeGrants(res, req, grants) {
  const exp = Date.now() + MAX_AGE_MS;
  const payload = Buffer.from(JSON.stringify({ grants, exp })).toString('base64url');
  res.cookie(COOKIE_NAME, `${payload}.${sign(payload)}`, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: MAX_AGE_MS, path: '/'
  });
}

// ==================== 受保护的路由清单 ====================

let policy = null;            // { routes: { [route]: { version, locked } } }
let loadedAt = 0;
let loading = null;
let started = false;

async function refreshPolicy({ maxAgeMs = REFRESH_MS } = {}) {
  if (!CONNECTED) return policy;
  if (policy && Date.now() - loadedAt < maxAgeMs) return policy;
  if (loading) return loading;
  loading = (async () => {
    try {
      const response = await fetch(`${CONTROL}/api/app-access/policy`, {
        headers: { 'x-internal-token': TOKEN }, signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(`控制端返回 ${response.status}`);
      const data = await response.json();
      const routes = {};
      for (const [route, info] of Object.entries(data?.data?.routes || {})) {
        const key = normalizeRoute(route);
        if (key) routes[key] = { version: String(info?.version || '1'), locked: !!info?.locked };
      }
      policy = { routes };
      loadedAt = Date.now();
    } catch (error) {
      // 取不到清单时继续用上一次的；从未取到过则页面访问密码处于"不可用"状态（见下方 gate）
      console.warn('[PageAccess] 获取访问策略失败:', error.message);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

function startPolicySync() {
  if (started || !CONNECTED) return;
  started = true;
  setTimeout(() => { refreshPolicy({ maxAgeMs: 0 }).catch(() => {}); }, 1000);
  const timer = setInterval(() => { refreshPolicy({ maxAgeMs: 0 }).catch(() => {}); }, REFRESH_MS);
  timer.unref();
}

/** 访问路径对应的受保护路由（含子路径）；不受保护返回 null */
function protectedRouteFor(value) {
  if (!policy) return null;
  const key = normalizeRoute(value);
  if (!key) return null;
  if (policy.routes[key]) return key;
  return Object.keys(policy.routes).find((route) => key.startsWith(route === '/' ? '/' : `${route}/`)) || null;
}

const isAllowed = (req, route) => readGrants(req)[route] === policy.routes[route].version;

// ==================== 访问密码页面 ====================

function passwordPage({ route, title, message, unavailable, locked }) {
  const safeRoute = escapeHtml(route);
  const heading = unavailable ? '暂时无法打开' : '需要访问密码';
  const body = unavailable
    ? '<p class="hint">访问策略暂时不可用，请稍后重试。</p>'
    : (locked
      ? '<p class="hint">请先在 DevForge 控制台为这个应用设置访问密码，或关闭保护。</p>'
      : `<form method="post" action="/api/page-access/verify">
        <input type="hidden" name="route" value="${safeRoute}" />
        <label for="access-password">访问密码</label>
        <input id="access-password" name="password" type="password" autocomplete="current-password" autofocus required />
        <button type="submit">进入</button>
      </form>`);
  const notice = message ? `<p class="message" role="alert">${escapeHtml(message)}</p>` : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${heading} · DevForge</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #fafafa; color: #1a1a1a; font-family: 'Inter', system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif; padding: 20px; box-sizing: border-box; }
  main { width: 100%; max-width: 360px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .app { color: #777; font-size: 13px; margin: 0 0 20px; word-break: break-all; }
  label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; color: #555; }
  input[type=password] { width: 100%; padding: 10px 12px; font-size: 14px; border: 1.5px solid #ddd; border-radius: 8px; outline: none; box-sizing: border-box; }
  input[type=password]:focus { border-color: #333; }
  button { width: 100%; margin-top: 14px; padding: 11px; background: #1a1a1a; color: #fff; font-size: 14px; font-weight: 600; border: none; border-radius: 8px; cursor: pointer; }
  .message { color: #b91c1c; font-size: 13px; margin: 12px 0 0; padding: 8px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; }
  .hint { color: #777; font-size: 14px; }
</style>
</head>
<body>
<main>
  <h1>${heading}</h1>
  <p class="app">${escapeHtml(title || '应用页面')}</p>
  ${notice}
  ${body}
</main>
</body>
</html>`;
}

const isPageRequest = (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const target = req.path;
  if (target.startsWith('/api/')) return false;
  // 带扩展名的是静态资源（脚本、样式、图片等），不是页面路由
  const last = target.split('/').pop() || '';
  return !(/\.[A-Za-z0-9]{1,8}$/.test(last) && !last.endsWith('.html'));
};

// ==================== 接口 ====================

// 前端据此决定是否显示访问密码输入框
router.get('/api/page-access/status', async (req, res) => {
  const route = normalizeRoute(typeof req.query.route === 'string' ? req.query.route.slice(0, 512) : '/');
  res.set('Cache-Control', 'no-store');
  if (!CONNECTED) return res.json({ success: true, connected: false, protected: false, authenticated: false });
  await refreshPolicy({ maxAgeMs: 2000 });
  if (!policy) return res.json({ success: true, connected: true, available: false, protected: false, authenticated: false });
  const hit = protectedRouteFor(route);
  if (!hit) return res.json({ success: true, connected: true, available: true, protected: false, authenticated: false });
  res.json({ success: true, connected: true, available: true, protected: true, route: hit, locked: !!policy.routes[hit].locked, authenticated: isAllowed(req, hit) });
});

// 提交访问密码。页面表单（urlencoded）提交时：通过就带着凭证跳回页面；前端 fetch（JSON）提交时返回 JSON
router.post('/api/page-access/verify', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  const isForm = (req.headers['content-type'] || '').includes('application/x-www-form-urlencoded');
  const route = normalizeRoute(typeof req.body?.route === 'string' ? req.body.route.slice(0, 512) : '/');
  const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : '';
  const locked = !!(policy && route && policy.routes[protectedRouteFor(route)]?.locked);
  const deny = (status, message) => (isForm
    ? res.status(status).type('html').send(passwordPage({ route, message, locked }))
    : res.status(status).json({ success: false, error: message }));

  if (!CONNECTED || !policy || !route) return deny(503, '访问策略暂不可用，请稍后重试');
  const hit = protectedRouteFor(route);
  if (!hit) {
    // 不受保护的页面：不需要密码，直接回去
    if (isForm) return res.redirect(303, route || '/');
    return res.json({ success: true, protected: false });
  }
  if (!password) return deny(401, '请输入访问密码');

  let result;
  try {
    const response = await fetch(`${CONTROL}/api/app-access/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-token': TOKEN },
      body: JSON.stringify({ route: hit, password }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await response.json();
    result = data?.data || { ok: false, message: '校验服务没有返回结果' };
  } catch (error) {
    console.warn('[PageAccess] 校验访问密码失败:', error.message);
    return deny(503, '访问策略暂不可用，请稍后重试');
  }

  if (!result.ok) {
    if (policy.routes[hit].locked || result.reason === 'locked') {
      return deny(403, result.message || '这个应用升级前依靠控制台登录保护，请先在 DevForge 控制台设置访问密码或关闭保护。');
    }
    return deny(result.reason === 'rate_limited' ? 429 : 401, result.message || '访问密码不正确');
  }

  const grants = readGrants(req);
  grants[hit] = policy.routes[hit].version;
  writeGrants(res, req, grants);
  if (isForm) return res.redirect(303, hit);
  res.json({ success: true, protected: true, route: hit });
});

// 退出：清掉本应用发放的访问凭证
router.post('/api/page-access/logout', (req, res) => {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
  res.json({ success: true });
});

// ==================== 页面拦截（后端直接返回页面的部署，即 PROD） ====================

router.use(async (req, res, next) => {
  if (!CONNECTED || !isPageRequest(req)) return next();
  await refreshPolicy({ maxAgeMs: 2000 });
  // 从未取到受保护清单时无法判断哪些页面需要保护：先不返回任何页面，并说明原因
  if (!policy) return res.status(503).type('html').send(passwordPage({ route: req.path, unavailable: true }));
  const hit = protectedRouteFor(req.path);
  if (!hit || isAllowed(req, hit)) return next();
  res.status(policy.routes[hit].locked ? 403 : 401).type('html').send(passwordPage({ route: hit, locked: !!policy.routes[hit].locked }));
});

startPolicySync();

export default router;
