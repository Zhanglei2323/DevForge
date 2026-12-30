#!/usr/bin/env node
/**
 * 用真实的 Claude Code CLI 验证“OpenAI 兼容接口”的协议转换网关 —— 不调用模型，不产生费用。
 *
 * 在 control 镜像的一次性容器里运行（openai_compat_cli_test.sh 负责启动容器），容器不联网：
 *
 *   真实 CLI（claude 用户） → 记录用的中继 → 协议转换网关（被测代码） → 假的 OpenAI 兼容服务
 *
 * 假的上游按场景返回脚本写好的流式应答（文字、工具调用、思考过程、各种报错）。
 * 能证明的是：CLI 发出的真实请求经转换后上游收到的内容是对的；转换回来的应答 CLI 能正常使用（包括执行工具、把结果带进下一轮）；
 * 上游报错时 CLI 多快结束、拿到的原因是否准确、密钥是否不出现在任何输出里。
 * 不能证明的是：真实模型的代码能力，以及某一家真实服务的行为 —— 那要另外用真实接口验证。
 *
 * 这里的断言来自真实 CLI 2.1.350 的实测表现（2026-12-30，本脚本第一次运行时记录）：
 *   - 一次任务里 CLI 还会发别的请求（后台调用），所以“CLI → 网关”的请求数不少于轮数；
 *   - result 里的用量是整个任务各轮的合计；
 *   - 第二轮的请求以 tool_result 结尾，后面没有再带一条 user 消息；
 *   - 上游 401 时 CLI 会反复重启会话、不会自己结束，所以网关把这类错误按 400 回给 CLI（见网关里的 statusForCli）；
 *   - 429 / 5xx 时 CLI 按退避重试（每个这样的场景要等到超时，所以只在 HARNESS_ERRORS=1 时运行）。
 *
 * 用法（见 openai_compat_cli_test.sh）。退出码 = 失败数。过程文件写在 $HARNESS_OUT（容器里的 /work/out）。
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = process.env.HARNESS_OUT || '/work/out';
const SERVER = process.env.SS_SERVER_ROOT || '/server';
const UPSTREAM_PORT = 18443;
const GATEWAY_PORT = 18444;
const RELAY_PORT = 18445;
const KEY = 'harness-key-not-real-0001';
const CLI_TIMEOUT_MS = Number(process.env.HARNESS_CLI_TIMEOUT_MS) || 120000;
const uid = 1001;
const gid = 1001;
const home = '/home/claude';

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(40)} ${detail}`);
};
const note = (name, detail) => console.log(`NOTE  ${name.padEnd(40)} ${detail}`);

fs.mkdirSync(OUT, { recursive: true });
const readBody = (req) => new Promise((resolve) => {
  let text = '';
  req.on('data', (chunk) => { text += chunk; });
  req.on('end', () => resolve(text));
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ==================== 假的 OpenAI 兼容服务 ====================

/** 上游直接报错的场景：状态码、是否带 retry-after、报错原文（可以把密钥拼进去，用来检查会不会被带出去） */
const ERRORS = {
  ERR401: { status: 401, message: (key) => `Incorrect API key provided: ${key}. Visit https://example.invalid to fix.` },
  ERR400: { status: 400, message: () => 'Invalid request: messages[0] is malformed' },
  ERR403: { status: 403, message: () => 'Forbidden: key does not have access to this model' },
  ERR404: { status: 404, message: () => 'The model `fake-model` does not exist or you do not have access to it.' },
  ERR429: { status: 429, message: () => 'Rate limit reached for requests', retryAfter: 2 },
  ERR500: { status: 500, message: () => 'The server had an error while processing your request.' },
  ERR503: { status: 503, message: () => 'Overloaded', retryAfter: 2 }
};

let scenario = 'PLAIN';
const upstreamSeen = {};
const upstream = http.createServer(async (req, res) => {
  const raw = await readBody(req);
  const body = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
  const n = (upstreamSeen[scenario] = (upstreamSeen[scenario] || 0) + 1);
  fs.writeFileSync(path.join(OUT, `${scenario}-upstream-req-${n}.json`), JSON.stringify({ url: req.url, hasAuthorization: !!req.headers.authorization, body }, null, 1));
  if (ERRORS[scenario]) {
    res.writeHead(ERRORS[scenario].status, { 'content-type': 'application/json', ...(ERRORS[scenario].retryAfter ? { 'retry-after': String(ERRORS[scenario].retryAfter) } : {}) });
    res.end(JSON.stringify({ error: { message: ERRORS[scenario].message(KEY), type: 'invalid_request_error' } }));
    return;
  }
  const sse = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const text = (value, finish = null) => ({ choices: [{ index: 0, delta: { content: value }, finish_reason: finish }] });
  const call = (arguments_) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: arguments_ } }] }, finish_reason: null }] });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (scenario === 'TOOL' && n === 1) {
    // 思考过程 → 一句文字 → 一个工具调用（参数分两段发）
    sse({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'The user wants a command run. ' }, finish_reason: null }] });
    sse({ choices: [{ index: 0, delta: { reasoning_content: 'I will use Bash.' }, finish_reason: null }] });
    await sleep(1200);                      // 比网关的心跳间隔长：验证心跳事件 CLI 能接受
    sse(text('Let me check.'));
    sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_harness_1', type: 'function', function: { name: 'Bash', arguments: '' } }] }, finish_reason: null }] });
    sse(call('{"command":"echo '));
    sse(call('devforge-gateway-ok","description":"Print a marker"}'));
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    sse({ choices: [], usage: { prompt_tokens: 4321, completion_tokens: 57 } });
    return res.end('data: [DONE]\n\n');
  }
  const answer = scenario === 'TOOL' ? 'The command printed: devforge-gateway-ok' : 'OK';
  for (const piece of answer.match(/.{1,6}/g) || []) sse(text(piece));
  sse(text('', 'stop'));
  sse({ choices: [], usage: { prompt_tokens: 5100, completion_tokens: 9 } });
  res.end('data: [DONE]\n\n');
});

// ==================== 记录用的中继（CLI → 网关） ====================

let relayCount = 0;
const relayPaths = [];
const relay = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const n = ++relayCount;
    relayPaths.push(`${req.method} ${req.url}`);
    let parsed = null;
    try { parsed = JSON.parse(raw.toString('utf8')); } catch {}
    // 请求头只记“有没有”，不记值
    fs.writeFileSync(path.join(OUT, `${scenario}-cli-req-${n}.json`), JSON.stringify({
      method: req.method, url: req.url,
      headers: { hasApiKey: !!req.headers['x-api-key'], hasAuthorization: !!req.headers.authorization, anthropicVersion: req.headers['anthropic-version'] || '' },
      body: parsed
    }, null, 1));
    const forward = http.request({ host: '127.0.0.1', port: GATEWAY_PORT, method: req.method, path: req.url, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    forward.on('error', (error) => { res.writeHead(502); res.end(String(error.message)); });
    forward.end(raw);
  });
});

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', resolve);
});

// ==================== 跑一次 CLI ====================

const runDir = '/work/run';
const settingsPath = '/work/harness-settings.json';
const lastJson = (text) => {
  for (const line of String(text || '').split('\n').reverse()) {
    try { const value = JSON.parse(line); if (value && typeof value === 'object') return value; } catch {}
  }
  return null;
};
const eventsOf = (stdout) => stdout.split('\n').filter((line) => line.trim().startsWith('{')).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);
const textOf = (message) => (message?.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('');

function writeSettings(profileId, apiKey) {
  // 与 model-profiles.js 的 taskEnvFor() 给“OpenAI 兼容接口”写出的环境变量一致
  const env = {
    ANTHROPIC_API_KEY: apiKey, ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${RELAY_PORT}/openai/${profileId}`, ANTHROPIC_MODEL: 'fake-model'
  };
  for (const key of ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) env[key] = 'fake-model';
  for (const key of ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) env[key] = '';
  fs.writeFileSync(settingsPath, JSON.stringify({ env }, null, 1), { mode: 0o600 });
  fs.chownSync(settingsPath, uid, gid);
}

/** 与 model-test.js 相同的调用方式（同一个 CLI、同一个非 root 用户、同样用 --settings 传入配置），另外带上 --verbose 以便观察 */
function runCli(prompt, timeoutMs = CLI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const args = ['--model', 'fake-model', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '-p', prompt, '--settings', settingsPath];
    const started = Date.now();
    const child = spawn('/usr/bin/claude', args, {
      cwd: runDir, uid, gid, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, HOME: home, USER: 'claude', LANG: 'C.UTF-8',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1'
      }
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stdout, stderr, elapsedMs: Date.now() - started });
    });
  });
}

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(OUT, name), 'utf8'));
/** 请求体里有没有这些字段（按结构找，不看文字内容：系统提示和工具描述里本来就会出现这些词） */
function structuralHits(value, names, at = '') {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => [
    ...(names.includes(key) ? [`${at}/${key}`] : []),
    ...structuralHits(item, names, `${at}/${key}`)
  ]);
}
/** CLI 发来的请求长什么样（只看结构，不看内容） */
function inspectCliRequest(body) {
  return {
    keys: Object.keys(body).sort(),
    stream: body.stream,
    max_tokens: body.max_tokens,
    systemIsArray: Array.isArray(body.system),
    systemBlocks: Array.isArray(body.system) ? body.system.length : 0,
    toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
    firstToolSchemaType: body.tools?.[0]?.input_schema?.type,
    messages: Array.isArray(body.messages) ? body.messages.length : 0,
    roles: (body.messages || []).map((message) => message.role)
  };
}

// ==================== 场景 ====================

function saveRun(name, run) {
  fs.writeFileSync(path.join(OUT, `${name}-cli-stdout.jsonl`), run.stdout);
  fs.writeFileSync(path.join(OUT, `${name}-cli-stderr.log`), run.stderr);
}

async function scenarioTool() {
  scenario = 'TOOL';
  const before = relayCount;
  writeSettings('harness', KEY);
  const run = await runCli('Run the command and tell me what it printed.');
  saveRun('TOOL', run);
  const events = eventsOf(run.stdout);
  const result = events.find((event) => event.type === 'result');
  const assistant = events.filter((event) => event.type === 'assistant');
  const user = events.filter((event) => event.type === 'user');
  const toolUses = assistant.flatMap((event) => (event.message?.content || []).filter((block) => block.type === 'tool_use'));
  const toolResults = user.flatMap((event) => (event.message?.content || []).filter((block) => block.type === 'tool_result'));
  const finalText = textOf(assistant.at(-1)?.message);
  const roles = (m) => m.role + (m.tool_calls ? `(${m.tool_calls.length} calls)` : m.tool_call_id ? `(${m.tool_call_id})` : '');

  record('CLI 正常结束', run.code === 0 && !!result && result.is_error === false, `退出码 ${run.code}，is_error=${result?.is_error}，用时 ${(run.elapsedMs / 1000).toFixed(1)} 秒${run.timedOut ? '（超时）' : ''}`);
  record('CLI 收到工具调用并执行', toolUses.length === 1 && toolUses[0].name === 'Bash' && toolUses[0].input?.command === 'echo devforge-gateway-ok',
    `tool_use：${JSON.stringify(toolUses.map((b) => [b.name, b.input?.command]))}`);
  record('工具结果带进了下一轮', toolResults.length === 1 && JSON.stringify(toolResults[0].content).includes('devforge-gateway-ok'),
    `tool_result：${JSON.stringify(toolResults.map((b) => String(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).slice(0, 70)))}`);
  record('最终回复的文字与上游一致', finalText === 'The command printed: devforge-gateway-ok', JSON.stringify(finalText));
  // result 里的用量是各轮的合计：两轮上游给的是 4321 + 5100 与 57 + 9 —— 说明 CLI 用的是上游报的数，不是网关开头的估算值
  record('用量来自上游（两轮合计）', result?.usage?.input_tokens === 9421 && result?.usage?.output_tokens === 66 && result?.usage?.cache_read_input_tokens === 0,
    `input ${result?.usage?.input_tokens}（应为 9421），output ${result?.usage?.output_tokens}（应为 66）`);
  const paths = relayPaths.slice(before);
  const mainCalls = paths.filter((item) => /\/v1\/messages(\?|$)/.test(item));
  const others = paths.filter((item) => !/\/v1\/messages(\?|$)/.test(item));
  record('两轮各发一次上游请求', upstreamSeen.TOOL === 2 && mainCalls.length >= 2 && mainCalls.length <= 4, `上游 ${upstreamSeen.TOOL} 次，CLI → 网关 ${paths.length} 次（任务之外 CLI 还有自己的后台调用）${others.length ? `；其他路径：${others.join('，')}` : ''}`);

  const second = readJson('TOOL-upstream-req-2.json').body;
  record('第二轮请求：system 在最前，工具调用与结果成对', second.messages?.[0]?.role === 'system'
    && second.messages.some((m) => m.role === 'assistant' && m.tool_calls?.some((c) => c.id === 'call_harness_1' && c.function.name === 'Bash'))
    && second.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_harness_1')
    && second.messages.at(-1)?.role === 'tool', JSON.stringify(second.messages?.map(roles)));
  const hits = structuralHits(second, ['cache_control', 'thinking', 'redacted_thinking', 'reasoning', 'reasoning_content', 'signature']);
  record('上游没有收到思考块与缓存标记', hits.length === 0, hits.length ? hits.slice(0, 5).join('，') : '按结构检查：没有这些字段');
  const args = second.messages.find((m) => m.role === 'assistant')?.tool_calls?.[0]?.function?.arguments;
  record('上游收到的工具参数是完整的 JSON', args === JSON.stringify({ command: 'echo devforge-gateway-ok', description: 'Print a marker' }), args);

  const first = readJson('TOOL-cli-req-1.json');
  const shape = inspectCliRequest(first.body);
  fs.writeFileSync(path.join(OUT, 'cli-request-shape.json'), JSON.stringify(shape, null, 1));
  record('CLI 的请求符合预期形态', shape.stream === true && shape.systemIsArray && shape.firstToolSchemaType === 'object' && shape.roles?.[0] === 'user' && shape.toolCount > 5 && first.headers.hasApiKey && !first.headers.hasAuthorization,
    `字段：${shape.keys.join(', ')}；system ${shape.systemBlocks} 块；工具 ${shape.toolCount} 个；消息角色 ${JSON.stringify(shape.roles)}`);
  note('CLI 请求里 OpenAI 协议没有的字段', 'thinking / context_management / output_config / metadata 转换时不转发（见 cli-request-shape.json）');
}

async function scenarioPlain() {
  scenario = 'PLAIN';
  const before = relayCount;
  writeSettings('harness', KEY);
  const run = await runCli('Reply with exactly: OK');
  const result = lastJson(run.stdout);
  record('纯文字回复（与“测试 CLI”相同的调用方式）', run.code === 0 && result?.is_error === false && String(result?.result || '').trim() === 'OK',
    `退出码 ${run.code}，回复 ${JSON.stringify(String(result?.result || '').slice(0, 40))}`);
  note('CLI 这次调用过的路径', relayPaths.slice(before).join('，'));
}

async function scenarioKeyless() {
  scenario = 'PLAIN';
  writeSettings('harness-keyless', 'devforge-openai-compat-local');
  const run = await runCli('Reply with exactly: OK');
  const result = lastJson(run.stdout);
  record('没有填密钥的配置（占位值交给 CLI）', run.code === 0 && result?.is_error === false && String(result?.result || '').trim() === 'OK', `退出码 ${run.code}，回复 ${JSON.stringify(String(result?.result || '').slice(0, 40))}`);
}

/** 上游直接报错。fast：CLI 应当很快结束；text：原因里应当出现的文字 */
async function scenarioError(name, { fast, text }) {
  scenario = name;
  const before = relayCount;
  writeSettings('harness', KEY);
  const run = await runCli('Reply with exactly: OK', fast ? CLI_TIMEOUT_MS : 45000);
  saveRun(name, run);
  const result = lastJson(run.stdout);
  const attempts = relayCount - before;
  const message = String(result?.result || '');
  const status = ERRORS[name].status;
  const label = `上游 ${status}`;
  if (fast) {
    record(`${label}：CLI 很快报错结束`, run.code !== 0 && result?.is_error === true && !run.timedOut && run.elapsedMs < 20000, `退出码 ${run.code}，is_error=${result?.is_error}，用时 ${(run.elapsedMs / 1000).toFixed(1)} 秒`);
    // 网关回给 CLI 的是 400（见 statusForCli），原因文字里保留上游的状态码和原话
    record(`${label}：原因里带着上游的状态码和报错`, message.includes('API Error: 400') && message.includes(`HTTP ${status}`) && text.test(message), JSON.stringify(message.slice(0, 170)));
    // CLI 对 400 的常规处理：同一个会话里把主请求换个写法再试一两次，外加一次自己的后台调用，然后立即报错退出。
    // 不会像收到 401 那样不断新开会话（实测 60 秒内 7 次、不会自己结束）
    const sessions = new Set(eventsOf(run.stdout).filter((event) => event.type === 'system').map((event) => event.session_id));
    record(`${label}：同一个会话里很快结束，没有反复重启`, sessions.size <= 1 && attempts <= 6, `会话 ${sessions.size} 个，CLI → 网关 ${attempts} 次请求`);
  } else {
    record(`${label}：CLI 在重试`, run.timedOut && attempts >= 2, `${(run.elapsedMs / 1000).toFixed(0)} 秒内 CLI → 网关 ${attempts} 次请求（超时后被结束，属于预期）`);
  }
  record(`${label}：密钥不在输出里`, !(run.stdout + run.stderr).includes(KEY), 'stdout / stderr 里都没有');
}

async function main() {
  let gw;
  try {
    await listen(upstream, UPSTREAM_PORT);
    await listen(relay, RELAY_PORT);
    gw = await import(pathToFileURL(path.join(SERVER, 'modules/openai-compat-gateway.js')).href);
    const base = `http://127.0.0.1:${UPSTREAM_PORT}/v1`;
    await gw.startOpenAICompatGateway({
      getProfile: (id) => ({ id, provider: 'openai', baseUrl: base, apiKey: id === 'harness-keyless' ? '' : KEY, proxyKey: '', model: 'fake-model' }),
      ports: [GATEWAY_PORT], pingMs: 400
    });
    fs.mkdirSync(runDir, { recursive: true });
    fs.chmodSync(runDir, 0o777);

    const only = process.env.HARNESS_ONLY ? process.env.HARNESS_ONLY.split(',') : null;
    const want = (name) => !only || only.includes(name);
    if (want('TOOL')) await scenarioTool();
    if (want('PLAIN')) { await scenarioPlain(); await scenarioKeyless(); }
    if (want('ERRORS')) {
      // HARNESS_ERRORS=1：加上会重试的几种（每种都要等到超时）
      const slow = process.env.HARNESS_ERRORS === '1';
      await scenarioError('ERR401', { fast: true, text: /Incorrect API key/ });
      await scenarioError('ERR400', { fast: true, text: /malformed/ });
      await scenarioError('ERR403', { fast: true, text: /Forbidden/ });
      await scenarioError('ERR404', { fast: true, text: /does not exist/ });
      if (slow) {
        await scenarioError('ERR429', { fast: false, text: /Rate limit/ });
        await scenarioError('ERR500', { fast: false, text: /server had an error/ });
        await scenarioError('ERR503', { fast: false, text: /Overloaded/ });
      }
    }
  } catch (error) {
    record('测试脚本自己出错了', false, String(error?.stack || error).split('\n').slice(0, 6).join(' | ').slice(0, 600));
  } finally {
    relay.closeAllConnections?.();
    upstream.closeAllConnections?.();
    relay.close();
    upstream.close();
    if (gw) await gw.stopOpenAICompatGateway();
    try { fs.rmSync(runDir, { recursive: true, force: true }); fs.rmSync(settingsPath, { force: true }); } catch {}
    // 过程文件是 root 写的（挂载进来的是宿主机的目录）：把属主改回启动容器的用户，免得宿主机上留下删不掉的文件
    const outUid = Number(process.env.HARNESS_OUT_UID);
    try {
      if (Number.isInteger(outUid) && outUid > 0) {
        fs.chownSync(OUT, outUid, Number(process.env.HARNESS_OUT_GID));
        for (const name of fs.readdirSync(OUT)) fs.chownSync(path.join(OUT, name), outUid, Number(process.env.HARNESS_OUT_GID));
      }
    } catch {}
  }
  const fails = results.filter((item) => !item.ok).length;
  fs.writeFileSync(path.join(OUT, 'cli-harness-summary.json'), JSON.stringify({ results, fails }, null, 1));
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
}

main();
