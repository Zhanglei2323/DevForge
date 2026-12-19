import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { sqliteDb } from './sqlite.js';
import { getSetting, setSetting } from './settings-db.js';

/**
 * 平台页面访问密码（TASK-05：DEV / PROD 独立访问）。
 *
 * 三种鉴权各管各的：
 *   - 控制台鉴权：登录控制台（auth.js），管的是高权限能力（API、文件、Shell、模型密钥、Docker），没有变化；
 *   - 平台页面访问密码：这里。按应用（页面路由）设置的可选密码，用来挡住访客直接打开某个应用的页面；
 *   - 应用业务鉴权：应用自己的登录（多半是模型生成在页面里的），由应用代码负责，平台不介入。
 *
 * 打开 DEV / PROD 不再需要控制台密码；新应用默认没有页面访问密码。密码只在控制端保存与校验（scrypt 加盐哈希），
 * 应用容器通过内部接口问两件事：哪些路由受保护、某个密码对不对 —— 内部接口需要内部令牌，并且按路由限速。
 *
 * 页面访问密码只拦"打开页面"，不保护应用自己的接口；需要数据级防护时用应用业务鉴权。
 */

// 升级前所有应用都靠控制台登录挡住访客。升级后这类页面先锁住：在控制台设置独立密码、或明确关闭保护之前不放行
export const LEGACY_LOCK = '!legacy';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const MIN_LENGTH = 4;
const MAX_LENGTH = 128;

const nowIso = () => new Date().toISOString();
const one = (sql, ...params) => sqliteDb.prepare(sql).get(...params);
const run = (sql, ...params) => sqliteDb.prepare(sql).run(...params);

const httpError = (status, message) => Object.assign(new Error(message), { status });

// ==================== 哈希 ====================

export function hashAccessPassword(password) {
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT;
  const hash = scryptSync(String(password).normalize('NFC'), salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export function verifyAccessPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, N, r, p, saltB64, hashB64] = parts;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    if (!expected.length) return false;
    const actual = scryptSync(String(password).normalize('NFC'), salt, expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const validPassword = (password) => typeof password === 'string'
  && password.normalize('NFC').length >= MIN_LENGTH && password.normalize('NFC').length <= MAX_LENGTH
  && !/[\x00-\x1f\x7f]/.test(password);

// ==================== 受保护的路由 ====================

export function normalizeRoute(value) {
  if (typeof value !== 'string' || !value) return '';
  let path = value.split(/[?#]/)[0];
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 512 || /[\x00-\x1f\x7f]/.test(path)) return '';
  if (path.length > 1) path = path.replace(/\/+$/, '') || '/';
  return path;
}

let policyCache = { at: 0, routes: {} };
const invalidatePolicy = () => { policyCache = { at: 0, routes: {} }; };

/** 受保护的路由清单（带缓存）。每项含版本号：密码新增、修改、关闭时版本号变化，旧的放行凭证随之失效 */
export function getAccessPolicy() {
  if (Date.now() - policyCache.at < 2000) return policyCache;
  const routes = {};
  const rows = sqliteDb.prepare("SELECT id, route_path, access_password_hash, access_password_updated_at FROM interactive_pages WHERE access_password_hash IS NOT NULL AND access_password_hash <> ''").all();
  for (const row of rows) {
    const key = normalizeRoute(row.route_path);
    if (!key || routes[key]) continue;
    const locked = row.access_password_hash === LEGACY_LOCK;
    routes[key] = { id: row.id, locked, version: locked ? 'legacy' : String(row.access_password_updated_at || '1') };
  }
  policyCache = { at: Date.now(), routes };
  return policyCache;
}

/** 这个访问路径落在哪个受保护的路由上（含子路径）；不受保护则返回 null */
export function findProtectedRoute(path) {
  const key = normalizeRoute(path);
  if (!key) return null;
  const { routes } = getAccessPolicy();
  if (routes[key]) return key;
  return Object.keys(routes).find((route) => key.startsWith(route === '/' ? '/' : `${route}/`)) || null;
}

// ==================== 设置 / 关闭 ====================

export function setPageAccessPassword(pageId, password) {
  if (!validPassword(password)) throw httpError(400, `访问密码长度需在 ${MIN_LENGTH}–${MAX_LENGTH} 个字符之间，且不能包含换行等控制字符`);
  if (!one('SELECT id FROM interactive_pages WHERE id = ?', pageId)) throw httpError(404, '页面不存在');
  run('UPDATE interactive_pages SET access_password_hash = ?, access_password_updated_at = ? WHERE id = ?', hashAccessPassword(password), nowIso(), pageId);
  invalidatePolicy();
}

export function clearPageAccessPassword(pageId) {
  if (!one('SELECT id FROM interactive_pages WHERE id = ?', pageId)) throw httpError(404, '页面不存在');
  run('UPDATE interactive_pages SET access_password_hash = NULL, access_password_updated_at = NULL WHERE id = ?', pageId);
  invalidatePolicy();
}

// ==================== 校验（带限速） ====================

// 按路由限速：10 分钟内失败 10 次就暂停校验，到时间自动恢复
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 10;
const failures = new Map();   // route -> { count, firstAt }

function limitState(route) {
  const state = failures.get(route);
  if (!state || Date.now() - state.firstAt > WINDOW_MS) return { count: 0, blocked: false, retryAfterMs: 0 };
  return { count: state.count, blocked: state.count >= MAX_FAILURES, retryAfterMs: state.firstAt + WINDOW_MS - Date.now() };
}

/**
 * 校验某个访问路径的密码。返回 { ok, protected, reason, message, retryAfterSec }，不含任何哈希或密码。
 * 不受保护的路径直接通过；被锁住的旧应用（尚未在控制台处理）一律不通过。
 */
export function verifyRouteAccess(path, password) {
  const route = findProtectedRoute(path);
  if (!route) return { ok: true, protected: false, reason: '', message: '', retryAfterSec: 0 };
  const info = getAccessPolicy().routes[route];
  if (info.locked) {
    return { ok: false, protected: true, reason: 'locked', message: '这个应用升级前依靠控制台登录保护。请先在 DevForge 控制台为它设置访问密码，或明确关闭保护。', retryAfterSec: 0 };
  }
  const limit = limitState(route);
  if (limit.blocked) {
    return { ok: false, protected: true, reason: 'rate_limited', message: '尝试次数过多，请稍后再试', retryAfterSec: Math.max(1, Math.ceil(limit.retryAfterMs / 1000)) };
  }
  if (typeof password !== 'string' || !password) return { ok: false, protected: true, reason: 'empty', message: '请输入访问密码', retryAfterSec: 0 };

  const row = one('SELECT access_password_hash FROM interactive_pages WHERE id = ?', info.id);
  const ok = !!row && verifyAccessPassword(password, row.access_password_hash);
  if (ok) failures.delete(route);
  else {
    const state = failures.get(route);
    if (!state || Date.now() - state.firstAt > WINDOW_MS) failures.set(route, { count: 1, firstAt: Date.now() });
    else state.count += 1;
  }
  const after = limitState(route);
  return {
    ok, protected: true, reason: ok ? '' : 'wrong',
    message: ok ? '' : (after.blocked ? '尝试次数过多，请稍后再试' : '访问密码不正确'),
    retryAfterSec: after.blocked ? Math.max(1, Math.ceil(after.retryAfterMs / 1000)) : 0
  };
}

// ==================== 内部令牌 ====================

export function isInternalTokenConfigured() {
  return !!process.env.INTERNAL_API_TOKEN;
}

/** 应用容器调用内部接口时必须带内部令牌（两个容器共用的随机值，来自 .env）；没有配置令牌时一律拒绝 */
export function hasValidInternalToken(req) {
  const expected = process.env.INTERNAL_API_TOKEN;
  if (!expected) return false;
  const given = req.get('x-internal-token') || '';
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ==================== 升级时的一次性处理 ====================

/**
 * 只执行一次：升级前没有自己登录入口（没有记录过页面账号）的应用，原先完全依靠控制台登录保护。
 * 给它们打上"待处理"标记并锁住，直到用户在控制台设置独立访问密码、或明确关闭保护 —— 保护不会悄悄消失。
 * 已经有页面登录（模型生成、记录了账号密码）的应用不受影响，继续由应用自己的登录保护。
 */
export function migrateLegacyProtection() {
  if (getSetting('pageAccessMigrated')) return 0;
  setSetting('pageAccessMigrated', '1');
  const result = run(`UPDATE interactive_pages SET access_password_hash = ?, access_password_updated_at = ?
    WHERE access_password_hash IS NULL AND (auth_password IS NULL OR auth_password = '')`, LEGACY_LOCK, nowIso());
  invalidatePolicy();
  if (result.changes > 0) console.log(`[PageAccess] ${result.changes} 个升级前依靠控制台登录保护的应用已锁住，等待在控制台设置访问密码或关闭保护`);
  return result.changes;
}
