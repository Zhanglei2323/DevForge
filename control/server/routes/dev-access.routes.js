import express from 'express';
import { COOKIE_NAME, CONSOLE_COOKIE, TOKEN_QUERY, issueToken, consumeTokenInfo, checkAccess, cookieOptions, consoleCookieOptions, safeNextPath, searchWithoutToken, entryOf, consoleOriginOf } from '../modules/dev-access.js';
import { parseCookie, validateSession } from '../modules/auth.js';

/**
 * 公网域名下的应用访问授权 —— 接口（TASK-08）。流程与边界见 modules/dev-access.js。
 *
 * 这些路径都由公网入口的 Nginx（deploy/nginx/self-system-public.conf）按固定规则代理，不供控制台页面直接调用：
 *   /__devforge/entry-dev/<原路径>、/__devforge/entry-prod/<原路径>
 *                                在控制台自己的主机名上：已登录就签发一次性令牌并跳到应用主机名，未登录跳到控制台首页。
 *                                Nginx 按入口路径用 X-Devforge-Entry 告诉这里回到哪个应用主机名（客户端自己带的同名头会被 Nginx 覆盖）
 *   /__devforge/auth/<原路径>    在应用主机名上：用掉令牌，发只属于这个主机名的 Cookie，跳回原路径
 *   /__devforge/check            在应用主机名上：Nginx 的 auth_request 用它核对 Cookie（204 / 401）
 * 它们不是 /api/ 接口，所以 authMiddleware 不要求控制台登录 —— 登录判断在入口处单独做。
 */

const router = express.Router();
const EXPIRED_PAGE = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>授权已失效 · DevForge</title><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;'
  + 'font-family:system-ui,sans-serif;color:#1a1a1a;background:#fafafa;padding:20px;box-sizing:border-box">'
  + '<p>这个授权链接已经使用过或已失效。请回到 <a href="/">DevForge 控制台</a> 重新打开应用。</p></body></html>';
const PING_QUERY = 'devforge_ping';
const PING_IMAGE = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';

// 当前应用主机名的入口（由 Nginx 写入 X-Devforge-Entry；格式不对或没有时返回空串）
function readEntry(req) {
  return entryOf(req.headers);
}

function parseUrl(req) {
  try {
    return new URL(req.originalUrl, 'http://local');
  } catch {
    return null;
  }
}

router.use(['/__devforge/entry-dev', '/__devforge/entry-prod'], (req, res) => {
  const entry = readEntry(req);
  const url = parseUrl(req);
  if (!entry || !url) {
    return res.status(404).type('text/plain').send('没有配置应用入口');
  }
  res.set('Cache-Control', 'no-store');
  const consoleToken = parseCookie(req.headers);
  const token = validateSession(consoleToken) ? issueToken(consoleToken, Date.now(), consoleOriginOf(req.headers)) : '';
  if (!token) return res.redirect(302, '/');          // 未登录：回控制台首页（登录页）
  const nextPath = safeNextPath(req.path);
  // 令牌放在查询串最前面，原来的参数原样跟在后面
  const rest = searchWithoutToken(url.search);
  res.redirect(302, `${entry}/__devforge/auth${nextPath}?${TOKEN_QUERY}=${token}${rest ? `&${rest.slice(1)}` : ''}`);
});

router.use('/__devforge/auth', (req, res) => {
  const url = parseUrl(req);
  // 探测（TASK-11-CLOSE）：控制台页面打开应用之前，先确认“这个应用主机名上的 /__devforge/auth 接到了控制台”，才把链接改成走入口
  // （只有公网入口模板会这样代理）。这里不需要令牌、不发任何 Cookie，只回答一张 1×1 的图片
  if (url && req.path === '/' && new URLSearchParams(url.search.slice(1)).get(PING_QUERY) === '1') {
    return res.status(200).type('image/svg+xml').set('Cache-Control', 'no-store').send(PING_IMAGE);
  }
  const token = url ? (new URLSearchParams(url.search.slice(1)).get(TOKEN_QUERY) || '') : '';
  // 换发出来的授权只属于当前这个应用主机名（Nginx 用 X-Devforge-Entry 指明）
  const issued = consumeTokenInfo(token, entryOf(req.headers));
  if (!url || !issued) return res.status(401).type('html').send(EXPIRED_PAGE);
  res.cookie(COOKIE_NAME, issued.session, cookieOptions());
  // 顺带把控制台自己的公开地址记在这个主机名上：应用页面在授权失效时用它回去重新授权（TASK-11-CLOSE）。只是地址，不是凭据
  if (issued.consoleOrigin) res.cookie(CONSOLE_COOKIE, issued.consoleOrigin, consoleCookieOptions());
  res.set('Cache-Control', 'no-store');
  res.redirect(302, `${safeNextPath(req.path)}${searchWithoutToken(url.search)}`);
});

router.get('/__devforge/check', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!checkAccess(req.headers.cookie, readEntry(req))) return res.status(401).end();
  res.status(204).end();
});

export default router;
