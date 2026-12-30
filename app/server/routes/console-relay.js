import express from 'express';
import { normalizeRoute } from './page-access.js';

/**
 * 控制台接口的转发 —— 应用端（TASK-11-CLOSE）。
 *
 * 应用外壳有两处要读控制台的数据：首页的应用列表（GET /api/pages/active）、页面心跳（POST /api/heartbeat）。
 * 开发环境里由 Vite 的代理把它们转给控制端；生产环境没有代理，原来是在浏览器里写死 http://<主机名>:3000
 * 直连控制端 —— 经反向代理、按域名访问时这个地址根本到不了（首页拿不到应用列表，心跳也发不出去）。
 * 现在前端在两种环境下都用相对地址，生产环境由这里转给控制端。
 *
 * 这里不做任何授权判断，也不附加内部令牌：只把浏览器自己带来的两样东西原样转过去 ——
 * 控制台的登录 Cookie、公网入口发给这个应用主机名的授权 Cookie（devforge_access），以及指明主机名的入口头。
 * 读不读得到，完全由控制端按它自己的规则决定。
 *
 * 另有一个小接口：页面的接口请求被入口拒绝（401）时，问一下“该回到哪里重新授权”。
 */

const router = express.Router();

const CONTROL = (process.env.CONTROL_BACKEND_URL || '').replace(/\/+$/, '');
const TIMEOUT_MS = 10000;
const MAX_BODY_BYTES = 16 * 1024;
// 只有这两个 Cookie 是控制端认的凭据，别的不转
const FORWARDED_COOKIES = ['devforge_access', 'self_session'];
// 控制台在握手时记在应用主机名上的“控制台自己的公开地址”（见控制端 modules/dev-access.js）
const CONSOLE_COOKIE = 'devforge_console';
const ORIGIN_PATTERN = /^https?:\/\/[a-z0-9.-]+(:[0-9]+)?$/i;

/** 从 Cookie 头里取出指定名字的值（没有时返回空串） */
function readCookie(header, name) {
  const match = String(header || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;\\s]*)`));
  return match ? match[1] : '';
}

/** 请求里属于控制端的那几个 Cookie，重新拼成 Cookie 头；没有就返回空串 */
function consoleCookies(header) {
  return FORWARDED_COOKIES.map((name) => (readCookie(header, name) ? `${name}=${readCookie(header, name)}` : '')).filter(Boolean).join('; ');
}

function isJson(text) {
  try { JSON.parse(text); return true; } catch { return false; }
}

async function relay(req, res) {
  if (!CONTROL) return res.status(404).json({ success: false, error: '没有接入控制台' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = { accept: 'application/json' };
    const cookies = consoleCookies(req.headers.cookie);
    if (cookies) headers.cookie = cookies;
    // 当前应用主机名的入口（公网入口的 Nginx 写入 X-Devforge-Entry）：控制端核对授权 Cookie 时要用
    const entry = String(req.headers['x-devforge-entry'] || '').slice(0, 200);
    if (entry) headers['x-devforge-entry'] = entry;
    let body;
    if (req.method !== 'GET') {
      body = JSON.stringify(req.body ?? {});
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) return res.status(413).json({ success: false, error: '请求体太大' });
      headers['content-type'] = 'application/json';
    }
    const upstream = await fetch(`${CONTROL}${req.path}`, { method: req.method, headers, body, signal: controller.signal });
    const type = String(upstream.headers.get('content-type') || '');
    const text = await upstream.text();
    // 这两个接口的应答都是 JSON；不是 JSON（例如入口返回了一个网页）时不说成成功，交给页面按“没读到”处理
    if (!/json/i.test(type) || !isJson(text)) return res.status(502).json({ success: false, error: '控制台返回了意料之外的内容' });
    res.set('Cache-Control', 'no-store');
    return res.status(upstream.status).type('application/json').send(text);
  } catch {
    return res.status(502).json({ success: false, error: '暂时连不上控制台' });
  } finally {
    clearTimeout(timer);
  }
}

router.get('/api/pages/active', relay);
router.post('/api/heartbeat', relay);

/**
 * 页面的接口请求被入口拒绝时，回到控制台的入口重新走一遍授权。地址来自握手时记下的控制台公开地址；
 * 没有记录（不是从控制台进来的，或者从没走过授权）时返回空串，页面改为提示用户回控制台重新打开。
 * 返回的只是地址，不带任何凭据；能不能通过，由控制台的入口按登录状态决定。
 */
router.get('/api/console/reauthorize', (req, res) => {
  res.set('Cache-Control', 'no-store');
  // 没有接入控制台（导出的独立容器）：没有可以回去的入口
  if (!CONTROL) return res.json({ success: true, url: '' });
  let origin = '';
  try { origin = decodeURIComponent(readCookie(req.headers.cookie, CONSOLE_COOKIE)); } catch { origin = ''; }
  const route = normalizeRoute(req.query.route) || '/';
  const entry = process.env.NODE_ENV === 'production' ? 'entry-prod' : 'entry-dev';
  // 回去的路径：站内路径，按段编码。以 // 开头的（写法上像另一个站点）或带反斜杠的，一律回到首页
  const back = !route.startsWith('//') && !route.includes('\\') ? route.split('/').map(encodeURIComponent).join('/') : '/';
  res.json({ success: true, url: ORIGIN_PATTERN.test(origin) ? `${origin}/__devforge/${entry}${back}` : '' });
});

export default router;
