import crypto from 'node:crypto';
import { validateSession } from './auth.js';

/**
 * 公网域名下的应用访问授权（TASK-08）。
 *
 * 控制台登录 Cookie（self_session）只属于控制台自己的主机名，不发给应用。用户在公网域名下打开
 * 受保护的应用入口（开发环境整站、生产环境里后端接口没有鉴权的应用）时，由 Nginx 引导经过一次跳转：
 *
 *   应用域名（未授权）→ 控制台 /__devforge/entry/<原路径>
 *                      → 已登录：签发一个一次性令牌，跳到 应用域名/__devforge/auth/<原路径>?devforge_token=…
 *                      → 未登录：跳到控制台首页（登录页）
 *   应用域名 /__devforge/auth/…：令牌有效 → 发一个只属于这个应用主机名的 Cookie，跳回原路径
 *   之后应用域名的每个请求：Nginx 用 auth_request 调 /__devforge/check 核对这个 Cookie
 *
 * 所以应用主机名上拿到的是一个独立的 HttpOnly Cookie（devforge_access），不是控制台的登录 Cookie。
 * 它的有效期不超过签发它的那次控制台登录：控制台退出登录、登录过期或控制服务重启之后，它随之失效，
 * 用户会再走一遍上面的跳转（已登录时感觉不到）。
 *
 * 这里只新增接口，并且只读取已有的登录判断（validateSession）；auth.js、WebSocket 协议都没有改动。
 */

export const COOKIE_NAME = 'devforge_access';
// 握手时顺带记在应用主机名上的“控制台自己的公开地址”（TASK-11-CLOSE）：应用页面在入口授权失效、需要回去重新授权时用。
// 只是地址，不是凭据；读不到它时应用页面只是不能自动跳转，改为提示用户回控制台重新打开
export const CONSOLE_COOKIE = 'devforge_console';
const CONSOLE_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;   // 应用主机名上的授权最长 12 小时
const TOKEN_MAX_AGE_MS = 60 * 1000;                // 一次性令牌 60 秒内必须使用
const TOKEN_QUERY = 'devforge_token';
const MAX_NEXT_LENGTH = 600;
const ORIGIN_PATTERN = /^https?:\/\/[a-z0-9.-]+(:[0-9]+)?$/;

// 应用主机名上的授权：token → { expiresAt, consoleToken, entry }
const sessions = new Map();
// 一次性令牌：token → { expiresAt, consoleToken, consoleOrigin }
const tokens = new Map();

/**
 * 当前应用主机名的入口（由 Nginx 用 X-Devforge-Entry 传入：https://主机名，可带端口）。
 * 格式不对或没有时返回空串 —— 公网入口只在 HTTPS 上，所以这里只认 https
 */
export function entryOf(headers) {
  const entry = String(headers['x-devforge-entry'] || '').replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/.test(entry) ? entry : '';
}

/**
 * 控制台自己的公开地址（协议 + 主机名），取自握手入口请求：经公网入口访问时是 Nginx 写死的
 * X-Forwarded-Host / X-Forwarded-Proto，本机经端口直接访问时就是请求里的 Host。格式不对时返回空串。
 * 能走到这一步的请求都带着有效的控制台登录，所以这个地址只会被记在签发令牌的那位用户自己的浏览器里
 */
export function consoleOriginOf(headers) {
  const host = String(headers['x-forwarded-host'] || headers.host || '').split(',')[0].trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:[0-9]+)?$/.test(host)) return '';
  const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

function prune(map, now) {
  for (const [key, value] of map) if (value.expiresAt <= now) map.delete(key);
}

/** 从 Cookie 头里取出指定名字的值 */
function readCookie(header, name) {
  const match = String(header || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;\\s]*)`));
  return match ? match[1] : '';
}

/**
 * 原路径（应用主机名上要回到的位置）：必须是以单个 / 开头的站内路径，不带空白、反斜杠和控制字符。
 * 不合规时返回 '/'。查询串由调用方用 URLSearchParams 处理，不在这里拼接。
 */
export function safeNextPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.length > MAX_NEXT_LENGTH || /[\s\\\x00-\x1f\x7f]/.test(value)) return '/';
  return value;
}

/**
 * 给已登录的控制台会话签发一个一次性令牌。
 * consoleToken 必须是仍然有效的控制台登录令牌；授权之后会一直回查它是否还有效。
 */
export function issueToken(consoleToken, now = Date.now(), consoleOrigin = '') {
  if (!validateSession(consoleToken)) return '';
  prune(tokens, now);
  prune(sessions, now);
  const token = crypto.randomBytes(32).toString('base64url');
  tokens.set(token, { expiresAt: now + TOKEN_MAX_AGE_MS, consoleToken, consoleOrigin: ORIGIN_PATTERN.test(consoleOrigin) ? consoleOrigin : '' });
  return token;
}

/**
 * 用掉一个一次性令牌，返回 { session, consoleOrigin }；令牌不存在、过期或对应的控制台登录已失效时返回 null。
 * entry 是这个授权对应的应用入口（https://主机名，由 Nginx 用 X-Devforge-Entry 传入）：授权只对这一个主机名有效，
 * 在别的应用主机名上出示同一个 Cookie 不算数。consoleOrigin 是签发这个令牌时控制台的公开地址（没有时为空串）。
 */
export function consumeTokenInfo(token, entry, now = Date.now()) {
  const issued = token ? tokens.get(token) : null;
  if (token) tokens.delete(token);            // 无论成败都只能用一次
  if (!issued || issued.expiresAt <= now || !validateSession(issued.consoleToken) || !entry) return null;
  const session = crypto.randomBytes(32).toString('base64url');
  sessions.set(session, { expiresAt: now + SESSION_MAX_AGE_MS, consoleToken: issued.consoleToken, entry });
  return { session, consoleOrigin: issued.consoleOrigin || '' };
}

/** 同上，只返回应用授权令牌（用不掉时返回空串） */
export function consumeToken(token, entry, now = Date.now()) {
  return (consumeTokenInfo(token, entry, now) || {}).session || '';
}

/** 应用主机名上的授权是否仍然有效（cookieHeader 是请求里的 Cookie 头，entry 是当前应用主机名的入口） */
export function checkAccess(cookieHeader, entry, now = Date.now()) {
  const token = readCookie(cookieHeader, COOKIE_NAME);
  const session = token ? sessions.get(token) : null;
  // 不存在、已过期，或签发它的那次控制台登录已经失效（退出登录、过期、控制服务重启）→ 授权一并失效
  const alive = () => !!session && session.expiresAt > now && validateSession(session.consoleToken);
  const valid = alive() && !!entry && session.entry === entry;
  if (session && !alive()) sessions.delete(token);
  return valid;
}

/** 记“控制台公开地址”的 Cookie：只是地址、不含凭据，留得比授权久一些（授权失效之后页面还要靠它回去重新授权） */
export function consoleCookieOptions(now = Date.now()) {
  return { httpOnly: true, sameSite: 'lax', maxAge: CONSOLE_COOKIE_MAX_AGE_MS, path: '/' };
}

/** 签发应用授权 Cookie 用的参数。控制端不判断 HTTPS，Secure 由公网入口的 Nginx 补上（proxy_cookie_flags） */
export function cookieOptions(now = Date.now()) {
  return { httpOnly: true, sameSite: 'lax', maxAge: SESSION_MAX_AGE_MS, path: '/' };
}

/** 查询串里去掉一次性令牌之后的部分（带开头的 ?，没有则为空串） */
export function searchWithoutToken(search) {
  const params = new URLSearchParams(typeof search === 'string' && search.startsWith('?') ? search.slice(1) : '');
  params.delete(TOKEN_QUERY);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export { TOKEN_QUERY };
