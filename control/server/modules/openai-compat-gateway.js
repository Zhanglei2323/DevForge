import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import {
  OPENAI_OFFICIAL_BASE_URL, toOpenAIRequest, createTranslator, estimateTokens, anthropicError, planRetry, applyQuirks, mergeQuirks,
  chatCompletionsUrl, takeSseData
} from '../helpers/openai-compat.js';

/**
 * “OpenAI 兼容接口”的协议转换网关（TASK-12 期间用户追加的服务提供方）。
 *
 * Claude Code CLI 只会说 Anthropic Messages 协议。选用“OpenAI 兼容接口”的模型配置时，任务配置里的接口地址指向这里：
 *   http://127.0.0.1:<端口>/openai/<配置 ID>
 * CLI 把请求发给网关，网关把它转换成 OpenAI Chat Completions 发给配置里填的上游，再把应答转换回去。
 * 协议转换本身在 helpers/openai-compat.js（纯函数）；这个文件负责监听、校验、转发，以及“这家服务的写法”的记住与套用。
 *
 * 边界：
 *   - 只监听容器内部的 127.0.0.1，不发布端口：控制台外面、应用容器都连不上；
 *   - 上游地址只取自已保存的模型配置，请求里带不了地址：不是任意地址的中转；
 *   - 请求里的密钥必须与这份配置保存的密钥一致（配置没有填密钥时不校验，转发时也不带 Authorization）；
 *   - 不记录请求内容；写进日志的只有状态码和抹掉密钥之后的上游报错原文。
 */

const HOST = '127.0.0.1';
// 选在临时端口范围（32768 起）以下：不会和对外连接随机用到的本机端口撞上。前一个被占用时依次试后面的，都占用时用系统分配的端口
const PORT_CANDIDATES = [24731, 24732, 24733];
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const PING_INTERVAL_MS = 20000;
const PATH_RE = /^\/openai\/([A-Za-z0-9-]{1,64})\/(v1\/messages(?:\/count_tokens)?)$/;
const PROFILE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const QUIRK_LIMIT = 200;

export class UpstreamError extends Error {
  constructor(status, detail, { retryAfter = null } = {}) {
    super(`上游接口返回 ${status}`);
    this.name = 'UpstreamError';
    this.status = status;
    this.detail = String(detail || '').slice(0, 2000);
    this.retryAfter = retryAfter;            // 上游要求等多久再重试（秒）；没有说就是 null
  }
}

/** 上游的 retry-after（秒）。只认 0–3600 的整数，别的写法当没说 */
function retryAfterOf(response) {
  const raw = response.headers.get('retry-after');
  if (raw === null || !/^\d{1,4}$/.test(raw.trim())) return null;
  const seconds = Number(raw);
  return seconds <= 3600 ? seconds : null;
}

const secretsOf = (profile) => [profile?.apiKey, profile?.proxyKey].filter(Boolean);

/** 抹掉密钥、合并空白、限制长度：之后才会出现在应答和日志里 */
export function scrubDetail(text, secrets = []) {
  let out = typeof text === 'string' ? text : '';
  for (const secret of secrets) if (secret && secret.length > 3) out = out.split(secret).join('****');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-****').replace(/\s+/g, ' ').trim().slice(0, 400);
}

// ==================== 这家服务的写法 ====================

const quirks = new Map();
const quirkKey = (profile) => `${profile.id}|${String(profile.baseUrl || '').trim().replace(/\/+$/, '')}|${profile.model}`;
export function learnedQuirks(profile) { return quirks.get(quirkKey(profile)) || {}; }
function rememberQuirks(profile, learned) {
  const key = quirkKey(profile);
  if (quirks.size >= QUIRK_LIMIT && !quirks.has(key)) quirks.delete(quirks.keys().next().value);
  quirks.set(key, mergeQuirks(quirks.get(key), learned));
}

/** 接口地址最后一级已经像是版本号（/v1、/v4、/compatible-mode/v1）时，不再试着补 /v1 */
const canAppendV1 = (base) => !/(^|\/)v\d+[a-z0-9]*$/i.test(base);

/**
 * 向上游发一次 Chat Completions 请求，成功时返回 { response, sent }。
 * 上游因为“写法”拒绝（见 helpers/openai-compat.js 的 planRetry）时，调整后重试，最多再试三次
 * （例如连续遇到“不认 max_tokens”“上限是 8192”“不接受 stream_options”三种情况）；
 * 调整的办法记下来，这份配置之后的请求直接按调整后的写法发。
 */
export async function callOpenAICompatible(profile, payload, { signal, timeoutMs = 0 } = {}) {
  const base = String(profile.baseUrl || '').trim().replace(/\/+$/, '') || OPENAI_OFFICIAL_BASE_URL;
  const key = String(profile.apiKey || '');
  const learned = quirks.get(quirkKey(profile));
  let current = applyQuirks(payload, learned);
  let pathMode = (learned && learned.path) || 'base';
  let hasNonText = !!(learned && learned.noNonText) ? false : !!payloadHasNonText(payload);
  for (let attempt = 0; ; attempt++) {
    const headers = { 'content-type': 'application/json', accept: payload.stream === false ? 'application/json' : 'text/event-stream' };
    if (key) headers.authorization = `Bearer ${key}`;
    const options = { method: 'POST', headers, body: JSON.stringify(current), redirect: 'manual' };
    // 跟着跳转会把 Authorization 带到另一个地址去：不跟，把跳转当成错误报出来
    options.signal = signal && timeoutMs > 0 ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal || (timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined);
    const response = await fetch(chatCompletionsUrl(base, pathMode), options);
    if (response.ok) return { response, sent: current };
    const text = await response.text().catch(() => '');
    const plan = attempt < 3 ? planRetry({ status: response.status, text, body: current, hasNonText, pathMode, canAppendV1: canAppendV1(base) }) : null;
    if (!plan) throw new UpstreamError(response.status, text, { retryAfter: retryAfterOf(response) });
    if (plan.body) current = plan.body;
    if (plan.path) pathMode = plan.path;
    hasNonText = false;
    rememberQuirks(profile, plan.learn);
  }
}

/** 请求里有没有图片或文档分段（被上游拒绝时要换成文字说明） */
function payloadHasNonText(payload) {
  for (const message of payload.messages || []) {
    if (!Array.isArray(message.content)) continue;
    if (message.content.some((part) => part && (part.type === 'image_url' || part.type === 'file'))) return true;
  }
  return false;
}

// ==================== 报错原因 ====================

/** 上游的应答正文里最有信息量的一句话 */
function upstreamMessage(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    const candidates = [data?.error?.message, data?.error, data?.message, data?.msg, data?.detail, data?.error?.code];
    const hit = candidates.find((item) => typeof item === 'string' && item.trim());
    if (hit) return hit;
    if (data && typeof data === 'object') return raw;
  } catch {}
  return raw.replace(/<[^>]+>/g, ' ').slice(0, 400);
}

/** 给用户看的失败原因（已抹掉密钥） */
export function describeUpstreamFailure(status, detail, secrets = []) {
  const message = scrubDetail(upstreamMessage(detail), secrets);
  if (status >= 300 && status < 400) return `接口地址发生了跳转（HTTP ${status}）：请把接口地址改成跳转之后的最终地址`;
  if (status === 401 || status === 403) return `上游鉴权失败（HTTP ${status}）：请检查这份配置的 API Key${message ? `。${message}` : ''}`;
  if (status === 404) return /model|模型/i.test(message)
    ? `模型不存在或当前不可用（HTTP 404）：${message}`
    : `上游没有这个接口（HTTP 404）：请检查接口地址，一般要填写到 /v1 这一级，例如 https://api.openai.com/v1${message ? `。${message}` : ''}`;
  if (status === 429) return `上游限流或额度不足（HTTP 429）${message ? `：${message}` : ''}`;
  if (status >= 500) return `上游服务出错（HTTP ${status}）${message ? `：${message}` : ''}`;
  return `上游拒绝了这次请求（HTTP ${status}）${message ? `：${message}` : ''}`;
}

const NETWORK_TEXT = [
  [/ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA|ERR_INVALID_URL/, '域名无法解析：请检查接口地址'],
  [/ECONNREFUSED/, '连接被拒绝：接口地址或端口不对，或者服务没有启动'],
  [/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|TimeoutError/, '连接上游超时'],
  [/ERR_TLS|ERR_SSL|CERT/, '证书校验失败'],
  [/EHOSTUNREACH|ENETUNREACH|ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET/, '网络不通：连接中途断开']
];

/** 连不上上游时的原因（fetch 抛出的错误，错误码可能在 cause 上） */
export function describeNetworkFailure(error) {
  let code = '';
  for (let cur = error, depth = 0; cur && depth < 5 && !code; cur = cur.cause, depth++) if (typeof cur.code === 'string') code = cur.code;
  const text = String(error?.cause?.message || error?.message || '').slice(0, 200);
  if (/bad port|invalid url/i.test(text)) return '接口地址格式不对';
  if (code === 'ABORT_ERR' || error?.name === 'TimeoutError' || error?.name === 'AbortError') return '等待上游应答超时';
  const hit = NETWORK_TEXT.find(([re]) => re.test(code) || re.test(error?.name || '') || re.test(text));
  return hit ? hit[1] : `连接上游失败${text ? `：${scrubDetail(text)}` : ''}`;
}

// ==================== HTTP ====================

const digest = (text) => createHash('sha256').update(String(text || '')).digest();
const secretEquals = (given, expected) => {
  try { return timingSafeEqual(digest(given), digest(expected)); } catch { return false; }
};

function incomingSecret(headers) {
  const apiKey = headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey) return apiKey;
  const auth = headers.authorization;
  const match = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  return match ? match[1].trim() : '';
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('请求体过大'), { tooLarge: true }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
    });
    req.on('error', reject);
  });
}

const sendJson = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const sendError = (res, payload, headers) => sendJson(res, payload.status, payload.body, headers);

/**
 * 上游的错误回给 CLI 时用什么状态码。
 * 真实 CLI（2.1.350，用假上游实测）的表现：
 *   - 401：反复重启整个会话（60 秒内 7 次），不会自己结束；
 *   - 404：很快结束，但显示的是 CLI 自己的提示“所选的模型有问题”，真实原因被盖住；
 *   - 429 / 5xx：按退避重试（这正是想要的）；其余直接结束并带出原因。
 * 鉴权失败、地址跳转、接口或模型不存在都不是重试能解决的，所以统一按 400（invalid_request_error）回给 CLI：
 * 立刻结束，显示这里写的原因，原因里保留上游的状态码。限流、过载、服务端错误保持原状态码，CLI 会重试。
 */
const statusForCli = (status) => ([401, 403, 404, 422].includes(status) || (status >= 300 && status < 400) ? 400 : status);

/** 写一段数据到 CLI；对端读得慢时等它读完再继续 */
function writeChunk(res, text) {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded || res.writableFinished) return resolve();
    res.once('close', resolve);
    if (res.write(text)) res.off('close', resolve), resolve();
    else res.once('drain', () => { res.off('close', resolve); resolve(); });
  });
}

/** 状态码是 200、正文却是错误（有的中转这么写）：从正文里取状态码，取不到按 502 算 */
const statusOfEmbeddedError = (error) => {
  const code = Number(error?.status || error?.code);
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502;
};

/** 读上游的应答，逐段交给转换器，产出要发给 CLI 的事件 */
async function* upstreamEvents(response, translator) {
  if (!response.body) return;
  const type = String(response.headers.get('content-type') || '').toLowerCase();
  if (type.includes('text/event-stream')) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const taken = takeSseData(buffer);
        buffer = taken.rest;
        for (const line of taken.data) {
          if (line === '[DONE]') return;
          let chunk;
          try { chunk = JSON.parse(line); } catch { continue; }
          if (chunk && !Array.isArray(chunk.choices) && chunk.error) throw new UpstreamError(statusOfEmbeddedError(chunk.error), line);
          yield translator.push(chunk);
        }
      }
    } finally {
      // cancel() 返回的是 Promise：流已经出错时它会拒绝，必须接住，否则成为未处理的拒绝
      reader.cancel().catch(() => {});
    }
    return;
  }
  const text = await response.text();
  if (!text.trim()) return;
  // 上游不支持流式：要么直接给了一整条 JSON 应答，要么给了一段纯文字
  if (type.includes('json') || text.trim().startsWith('{')) {
    let whole;
    try { whole = JSON.parse(text); } catch { return; }
    if (!Array.isArray(whole?.choices) && whole?.error) throw new UpstreamError(statusOfEmbeddedError(whole.error), text);
    yield translator.push({ choices: Array.isArray(whole?.choices) ? whole.choices : [], usage: whole?.usage });
    return;
  }
  yield translator.push({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
}

async function handle(req, res, g) {
  let profile = null;
  let controller = null;
  // 出错时按所处的阶段给出原因：routing 找配置与校验 → request 读 CLI 的请求 → upstream 等上游应答 → stream 转发上游的数据
  let phase = 'routing';
  res.on('close', () => { if (!res.writableEnded) controller?.abort(); });
  try {
    const match = PATH_RE.exec(new URL(req.url, 'http://gateway').pathname);
    if (!match) return sendError(res, anthropicError(404, '接口不存在', 'not_found_error'));
    if (req.method !== 'POST') return sendError(res, anthropicError(405, '只接受 POST 请求', 'invalid_request_error'));

    profile = g.getProfile ? await g.getProfile(match[1]) : null;
    if (!profile || profile.provider !== 'openai') return sendError(res, anthropicError(404, '找不到这份模型配置（可能已经被删除）', 'not_found_error'));
    if (profile.apiKey && !secretEquals(incomingSecret(req.headers), profile.apiKey)) {
      return sendError(res, anthropicError(401, '密钥与这份模型配置不一致', 'authentication_error'));
    }
    g.stats.requests++;
    phase = 'request';
    const raw = await readJson(req);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.messages)) {
      return sendError(res, anthropicError(400, '请求内容不是有效的 Anthropic Messages 请求', 'invalid_request_error'));
    }
    const model = String(profile.model || '').trim();
    const converted = toOpenAIRequest(raw, { model: model || String(raw.model || '') });
    // CLI 会先问一次输入有多少 token：给一个估算值（上游协议里没有对应的接口）
    if (match[2].endsWith('/count_tokens')) {
      return sendJson(res, 200, { input_tokens: estimateTokens({ messages: converted.body.messages, tools: converted.body.tools }) });
    }
    if (!model) return sendError(res, anthropicError(400, '这份模型配置没有填写模型名称', 'invalid_request_error'));

    controller = new AbortController();
    phase = 'upstream';
    const { response } = await callOpenAICompatible(profile, converted.body, { signal: controller.signal });
    phase = 'stream';
    const translator = createTranslator({ model, inputTokens: estimateTokens({ messages: converted.body.messages, tools: converted.body.tools }) });
    const stream = raw.stream === true;
    // 应答头等到真正有东西可写时才发：上游用普通 JSON 应答且正文是错误时，还能回一个准确的状态码
    let opened = false;
    const open = async () => {
      if (opened) return;
      opened = true;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      await writeChunk(res, translator.start() + translator.ping());
    };
    let pingTimer = null;
    g.stats.inFlight++;
    try {
      const eventStream = String(response.headers.get('content-type') || '').toLowerCase().includes('text/event-stream');
      if (stream && eventStream) {
        await open();
        // 上游长时间不出字（推理模型会这样）时定时发心跳：连接两端都不会因为空闲被断开
        pingTimer = setInterval(() => {
          if (res.destroyed || res.writableEnded) return;
          try { res.write(translator.ping()); } catch {}
        }, g.pingMs);
      }
      for await (const events of upstreamEvents(response, translator)) {
        if (events.length && stream) {
          await open();
          await writeChunk(res, events.join(''));
        }
      }
      const tail = translator.finish();
      if (stream) {
        await open();
        await writeChunk(res, tail.join(''));
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(translator.message()));
      }
    } finally {
      // 上游的数据流由 upstreamEvents 读取和取消（它的 finally 里会 cancel）；这里只收尾自己这边
      if (pingTimer) clearInterval(pingTimer);
      g.stats.inFlight--;
    }
  } catch (error) {
    // 这里的每一条分支都必须自己把应答收尾：处理器里再抛出未处理的异常会让整个控制服务退出
    if (res.destroyed || res.writableEnded || res.writableFinished) return;      // CLI 这边已经断开
    if (error?.name === 'AbortError') return;                                    // CLI 断开导致的取消
    g.stats.errors++;
    let payload;
    const extraHeaders = {};
    if (error instanceof UpstreamError) {
      const message = describeUpstreamFailure(error.status, error.detail, secretsOf(profile));
      console.error(`[OpenAICompat] 上游请求失败：${message}`);
      const status = statusForCli(error.status);
      payload = anthropicError(status, message);
      // 限流时把上游要求的等待时间带给 CLI（按秒计）
      if (payload.status === 429 && error.retryAfter !== null) extraHeaders['retry-after'] = String(error.retryAfter);
    } else if (error?.tooLarge) {
      payload = anthropicError(413, '请求体过大', 'request_too_large');
    } else if (phase === 'routing') {
      console.error(`[OpenAICompat] 读取模型配置失败：${error?.message || error}`);
      payload = anthropicError(500, '读取模型配置失败', 'api_error');
    } else if (phase === 'request') {
      payload = anthropicError(400, '请求没有读完整，或不是合法的 JSON', 'invalid_request_error');
    } else {
      const message = describeNetworkFailure(error);
      console.error(`[OpenAICompat] ${message}${error instanceof TypeError || error instanceof Error ? `（${error.cause?.code || error.code || error.name}）` : ''}`);
      payload = anthropicError(502, message, 'api_error');
    }
    if (res.headersSent) {
      // 应答头已经发出去了：只能用事件的形式把错误报给 CLI
      try { res.write(`event: error\ndata: ${JSON.stringify(payload.body)}\n\n`); res.end(); } catch {}
      return;
    }
    try { sendError(res, payload, extraHeaders); } catch {}
  }
}

// ==================== 启动 ====================

let gateway = null;

const listenOn = (server, host, port) => new Promise((resolve, reject) => {
  const onError = (error) => { server.off('listening', onListening); reject(error); };
  const onListening = () => { server.off('error', onError); resolve(); };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, host);
});

/**
 * 启动网关。可以重复调用（已经在运行时直接返回）。返回的 Promise 在开始监听（或确认失败）之后结束。
 * getProfile：按 ID 取模型配置（含密钥明文），由 model-profiles.js 提供 —— 这个模块不反过来依赖它。
 */
export function startOpenAICompatGateway({ getProfile, ports = PORT_CANDIDATES, host = HOST, pingMs = PING_INTERVAL_MS } = {}) {
  if (gateway && gateway.ready) return gateway.ready;
  const g = {
    server: http.createServer((req, res) => {
      handle(req, res, g).catch((error) => {
        console.error(`[OpenAICompat] 处理请求时出现未预期的错误：${error?.message || error}`);
        try { if (!res.headersSent) sendError(res, anthropicError(500, '协议转换网关内部错误', 'api_error')); else res.end(); } catch {}
      });
    }),
    baseUrl: `http://${host}:${ports[0]}`,
    host, listening: false, lastError: '', ready: null, pingMs,
    getProfile: typeof getProfile === 'function' ? getProfile : null,
    stats: { requests: 0, inFlight: 0, errors: 0 }
  };
  g.server.keepAliveTimeout = 65000;
  gateway = g;
  g.ready = (async () => {
    for (const port of ports) {
      try {
        await listenOn(g.server, host, port);
        g.listening = true;
        // 取实际监听的端口（端口为 0 时由系统分配）
        g.baseUrl = `http://${host}:${g.server.address().port}`;
        return g;
      } catch (error) {
        if (error?.code !== 'EADDRINUSE' && error?.code !== 'EACCES') {
          g.lastError = error?.message || String(error);
          console.error(`[OpenAICompat] 协议转换网关启动失败（“OpenAI 兼容接口”的模型配置暂不可用，其余模型配置不受影响）：${g.lastError}`);
          return g;
        }
      }
    }
    try {
      await listenOn(g.server, host, 0);
      g.listening = true;
      g.baseUrl = `http://${host}:${g.server.address().port}`;
      console.warn(`[OpenAICompat] 预设端口都被占用，协议转换网关改用系统分配的端口 ${g.server.address().port}`);
    } catch (error) {
      g.lastError = error?.message || String(error);
      console.error(`[OpenAICompat] 协议转换网关启动失败（“OpenAI 兼容接口”的模型配置暂不可用，其余模型配置不受影响）：${g.lastError}`);
    }
    return g;
  })();
  return g.ready;
}

/** 网关的根地址。还没启动时给出默认端口的地址（正常情况下服务启动时就已启动网关） */
export function openAICompatGatewayBaseUrl() {
  return gateway ? gateway.baseUrl : `http://${HOST}:${PORT_CANDIDATES[0]}`;
}

/** 写进任务配置的接口地址：CLI 把 Anthropic 请求发到这里 */
export function openAICompatGatewayUrl(profileId) {
  const id = String(profileId || '');
  if (!PROFILE_ID_RE.test(id)) throw new Error('模型配置的 ID 不合法，无法生成协议转换地址');
  return `${openAICompatGatewayBaseUrl()}/openai/${id}`;
}

/** 给界面和诊断看的运行状态（不含任何密钥） */
export function openAICompatGatewayInfo() {
  const port = gateway && gateway.listening ? Number(gateway.server.address().port) : null;
  return { listening: !!(gateway && gateway.listening), loopbackOnly: true, port, lastError: gateway ? gateway.lastError : '', stats: gateway ? { ...gateway.stats } : { requests: 0, inFlight: 0, errors: 0 } };
}

/** 停止网关（测试收尾用） */
export async function stopOpenAICompatGateway() {
  const g = gateway;
  gateway = null;
  if (!g) return;
  await new Promise((resolve) => { g.server.close(() => resolve()); g.server.closeAllConnections?.(); });
}
