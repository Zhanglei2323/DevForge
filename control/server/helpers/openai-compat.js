import { randomUUID } from 'node:crypto';

/**
 * Anthropic Messages ⇄ OpenAI Chat Completions 的协议转换。
 * 纯函数：不依赖项目里的其他模块，也不访问网络，便于单测。真正监听端口、转发请求的是 modules/openai-compat-gateway.js。
 *
 * 背景：Claude Code CLI 只会说 Anthropic Messages 协议（镜像里的 2.1.350 只有 Anthropic / Bedrock / Vertex / Foundry 几种后端，
 * 二进制里没有 chat/completions）。要让它使用只提供 /v1/chat/completions 的服务，需要在中间做一次转换。
 *
 * 请求方向（CLI → 上游）：
 *   - system（字符串或分块数组）→ 第一条 system 消息；
 *   - 文字、图片、文档 → OpenAI 的 content 字符串或分段数组；
 *   - tool_use → assistant 的 tool_calls；tool_result → tool 消息；
 *   - 相邻的同角色消息合并；每个工具调用都有对应的结果、每个结果都对得上某个工具调用（OpenAI 对这两点有硬性校验，
 *     对不上时整条请求 400）；
 *   - 思考块（thinking）不转发：OpenAI 协议里没有对应的写法，带上反而可能被拒。
 * 响应方向（上游 → CLI）：把 OpenAI 的流式分段翻译成 Anthropic 的事件序列；流式与非流式两种应答共用同一套累积逻辑。
 *   上游的思考过程（reasoning_content）不转发：平台只读 CLI 输出里的文字，展示了也看不到。
 */

export const OPENAI_OFFICIAL_BASE_URL = 'https://api.openai.com/v1';

const NO_OUTPUT = '(no output)';
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// ==================== 请求：Anthropic → OpenAI ====================

function imagePart(block, stats) {
  const source = isObject(block.source) ? block.source : {};
  if (source.type === 'base64' && typeof source.data === 'string' && source.data) {
    stats.nontext = true;
    return { type: 'image_url', image_url: { url: `data:${source.media_type || 'image/png'};base64,${source.data}` } };
  }
  if (source.type === 'url' && typeof source.url === 'string' && /^https?:\/\//i.test(source.url)) {
    stats.nontext = true;
    return { type: 'image_url', image_url: { url: source.url } };
  }
  return { type: 'text', text: '[image omitted: unsupported source type]' };
}

function documentPart(block) {
  const source = isObject(block.source) ? block.source : {};
  if (source.type === 'base64' && typeof source.data === 'string' && source.data) {
    const name = (typeof block.name === 'string' && block.name) || (typeof block.title === 'string' && block.title) || 'document';
    return { type: 'file', file: { filename: /\.[A-Za-z0-9]+$/.test(name) ? name : `${name}.pdf`, file_data: `data:${source.media_type || 'application/pdf'};base64,${source.data}` } };
  }
  return { type: 'text', text: '[document omitted: only base64 documents can be forwarded]' };
}

/** 一条 user 消息里除 tool_result 以外的内容：只有文字时返回字符串，带图片或文档时返回分段数组；没有内容时返回 '' */
function userContent(blocks, stats) {
  const parts = [];
  let text = '';
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (typeof block === 'string') { text += block; continue; }
    if (!isObject(block)) continue;
    if (block.type === 'text') { if (typeof block.text === 'string') text += block.text; }
    else if (block.type === 'image') parts.push(imagePart(block, stats));
    else if (block.type === 'document') parts.push(documentPart(block, stats));
    // tool_result 在别处处理；其余类型（搜索结果、服务端工具等）没有对应的 OpenAI 写法，不转发
  }
  if (!parts.length) return text;
  const out = [];
  if (text) out.push({ type: 'text', text });
  return out.concat(parts);
}

/** tool_result 的内容 → tool 消息的 content */
function toolContent(content, stats) {
  if (typeof content === 'string') return content || NO_OUTPUT;
  if (Array.isArray(content)) {
    const value = userContent(content, stats);
    return value === '' ? NO_OUTPUT : value;
  }
  if (content === undefined || content === null) return NO_OUTPUT;
  try { return JSON.stringify(content) || NO_OUTPUT; } catch { return NO_OUTPUT; }
}

const stringifyArgs = (input) => {
  if (input === undefined || input === null) return '{}';
  try { return JSON.stringify(input) || '{}'; } catch { return '{}'; }
};

function assistantMessage(message) {
  const source = Array.isArray(message.content) ? message.content : [message.content];
  let text = '';
  const parts = [];
  const toolCalls = [];
  for (const block of source) {
    if (typeof block === 'string') { text += block; continue; }
    if (!isObject(block)) continue;
    if (block.type === 'text') { if (typeof block.text === 'string') text += block.text; }
    else if (block.type === 'image') { const part = imagePart(block, { nontext: false }); if (part.type === 'image_url') parts.push(part); else text += part.text; }
    else if (block.type === 'tool_use') {
      toolCalls.push({
        id: (typeof block.id === 'string' && block.id) || `call_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
        type: 'function',
        function: { name: String(block.name || 'tool'), arguments: stringifyArgs(block.input) }
      });
    }
    // thinking / redacted_thinking 等不转发
  }
  if (!text && !parts.length && !toolCalls.length) return null;
  const content = parts.length ? (text ? [{ type: 'text', text }, ...parts] : parts) : (text || null);
  return toolCalls.length ? { role: 'assistant', content, tool_calls: toolCalls } : { role: 'assistant', content };
}

const contentParts = (value) => {
  if (value === null || value === undefined || value === '') return [];
  return typeof value === 'string' ? [{ type: 'text', text: value }] : value;
};

function concatContent(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  const parts = [...contentParts(a), ...contentParts(b)];
  return parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts;
}

const isEmptyMessage = (message) => {
  if (message.role === 'tool') return false;
  const content = message.content;
  return (content === '' || content === null || content === undefined || (Array.isArray(content) && content.length === 0)) && !(message.tool_calls && message.tool_calls.length);
};

/** 追加一条消息：相邻的同角色消息合并成一条（部分服务不接受连续的同角色消息）；空消息不带 */
function appendMessage(list, message) {
  if (isEmptyMessage(message)) return;
  const last = list[list.length - 1];
  if (last && last.role === message.role && message.role !== 'tool') {
    last.content = concatContent(last.content, message.content);
    if (message.tool_calls) (last.tool_calls || (last.tool_calls = [])).push(...message.tool_calls);
    return;
  }
  list.push(message);
}

/**
 * OpenAI 要求：tool 消息必须紧跟在带有同一个 tool_call_id 的 assistant 消息之后，且每个 tool_call 都要有结果。
 * Anthropic 的历史在它自己的规则下是自洽的，但转换过程中（或者历史被裁剪之后）可能出现对不上的情况，这里兜底：
 *   - 工具结果被夹在两条 user 消息之间时，挪到这条 user 消息前面；
 *   - 找不到对应工具调用的结果（含重复的结果）去掉；
 *   - 没有结果的工具调用补一条占位结果。
 */
function repairToolPairs(list) {
  const kept = [];
  const unanswered = new Set();
  for (const message of list) {
    if (message.role === 'assistant' && message.tool_calls) for (const call of message.tool_calls) unanswered.add(call.id);
    if (message.role === 'tool') {
      if (!unanswered.has(message.tool_call_id)) continue;
      unanswered.delete(message.tool_call_id);
      // 上一条是 user 消息（同一轮里排在工具结果后面的文字）：这条结果要排到它前面去
      let at = kept.length;
      while (at > 0 && kept[at - 1].role === 'user') at--;
      kept.splice(at, 0, message);
      continue;
    }
    kept.push(message);
  }
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const message = kept[i];
    out.push(message);
    if (message.role !== 'assistant' || !message.tool_calls) continue;
    // 紧跟其后的 tool 消息按工具调用的顺序重新排一遍；没有结果的调用在对应的位置补一条占位结果
    const results = new Map();
    let j = i + 1;
    for (; j < kept.length && kept[j].role === 'tool'; j++) if (!results.has(kept[j].tool_call_id)) results.set(kept[j].tool_call_id, kept[j]);
    for (const call of message.tool_calls) {
      out.push(results.get(call.id) || { role: 'tool', tool_call_id: call.id, content: '(no tool result was provided)' });
    }
    i = j - 1;
  }
  return out;
}

const TOOL_CHOICE = { auto: 'auto', none: 'none', any: 'required' };
function toolChoiceOf(choice) {
  if (typeof choice === 'string') return TOOL_CHOICE[choice];
  if (!isObject(choice)) return undefined;
  if (choice.type === 'tool' && typeof choice.name === 'string') return { type: 'function', function: { name: choice.name } };
  return TOOL_CHOICE[choice.type];
}

function toolsOf(tools) {
  const out = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!isObject(tool) || typeof tool.name !== 'string' || !tool.name) continue;
    const schema = isObject(tool.input_schema) ? tool.input_schema : { type: 'object', properties: {} };
    out.push({ type: 'function', function: { name: tool.name, description: typeof tool.description === 'string' ? tool.description : '', parameters: schema } });
  }
  return out;
}

function systemText(system) {
  if (typeof system === 'string') return system;
  if (!Array.isArray(system)) return '';
  return system.filter((block) => isObject(block) && block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('');
}

/** 接口地址与 /chat/completions 拼起来。pathMode 为 'v1' 时在中间补上 /v1（接口地址少写一级时的第二次尝试） */
export function chatCompletionsUrl(baseUrl, pathMode = 'base') {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return `${base}${pathMode === 'v1' ? '/v1' : ''}/chat/completions`;
}

/**
 * Anthropic Messages 请求 → OpenAI Chat Completions 请求体。
 * model 取模型配置里填的名称（CLI 请求里的模型名只是别名，一律指向它）。
 */
export function toOpenAIRequest(source, { model }) {
  const input = isObject(source) ? source : {};
  const stats = { nontext: false };
  const messages = [];
  const system = systemText(input.system);
  if (system) messages.push({ role: 'system', content: system });

  const list = [];
  for (const message of Array.isArray(input.messages) ? input.messages : []) {
    if (!isObject(message)) continue;
    if (message.role === 'assistant') {
      const converted = assistantMessage(message);
      if (converted) appendMessage(list, converted);
      continue;
    }
    const blocks = Array.isArray(message.content) ? message.content : [message.content];
    for (const block of blocks) {
      if (isObject(block) && block.type === 'tool_result') {
        list.push({ role: 'tool', tool_call_id: typeof block.tool_use_id === 'string' ? block.tool_use_id : '', content: toolContent(block.content, stats) });
      }
    }
    appendMessage(list, { role: 'user', content: userContent(blocks, stats) });
  }

  let repaired = repairToolPairs(list);
  if (!repaired.length) repaired = [{ role: 'user', content: '(empty conversation)' }];
  messages.push(...repaired);

  const body = { model, messages, stream: true, stream_options: { include_usage: true } };
  if (Number.isFinite(input.max_tokens) && input.max_tokens > 0) body.max_tokens = Math.floor(input.max_tokens);
  const tools = toolsOf(input.tools);
  if (tools.length) {
    body.tools = tools;
    const choice = toolChoiceOf(input.tool_choice);
    if (choice !== undefined) body.tool_choice = choice;
  }
  if (typeof input.temperature === 'number') body.temperature = input.temperature;
  if (typeof input.top_p === 'number') body.top_p = input.top_p;
  if (Array.isArray(input.stop_sequences) && input.stop_sequences.length) body.stop = input.stop_sequences.slice(0, 4);
  return { body, hasNonText: stats.nontext };
}

/** 模型不接受 system 角色的消息时：把系统提示并到第一条 user 消息前面（没有 user 消息就把 system 那条改成 user） */
function foldSystem(messages) {
  if (!Array.isArray(messages) || messages[0]?.role !== 'system') return messages;
  const system = messages[0].content;
  const rest = messages.slice(1);
  const index = rest.findIndex((message) => message.role === 'user');
  if (index === -1) return [{ ...messages[0], role: 'user' }, ...rest];
  const user = rest[index];
  return [...rest.slice(0, index), { ...user, content: concatContent(`${typeof system === 'string' ? system : JSON.stringify(system)}\n\n`, user.content) }, ...rest.slice(index + 1)];
}

/** 把图片、文档换成一句说明（模型不接受这类输入时的退路） */
export function stripNonText(body) {
  const convert = (content) => {
    if (!Array.isArray(content)) return content;
    return content.map((part) => {
      if (part.type === 'image_url') return { type: 'text', text: '[image omitted: the model does not accept image input]' };
      if (part.type === 'file') return { type: 'text', text: '[document omitted: the model does not accept document input]' };
      return part;
    });
  };
  return { ...body, messages: body.messages.map((message) => (Array.isArray(message.content) ? { ...message, content: convert(message.content) } : message)) };
}

/** 粗略估算 token 数：CJK 文字约 1 个字 1 个 token，其余约 3.6 个字符 1 个 token。只在上游没有给出用量、或还没开始应答时使用 */
export function estimateTokens(value) {
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value) || ''; } catch { text = ''; }
  let wide = 0;
  let narrow = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // CJK 部首与符号、假名、统一表意文字（0x2E80–0x9FFF）、谚文音节、全角形符号按“一字约一个 token”算；半角片假名（0xFF61–0xFF9F）除外
    if (code >= 0x2e80 && code <= 0x9fff || code >= 0xac00 && code <= 0xd7af || code >= 0xf900 && code <= 0xfaff || code >= 0xff00 && code <= 0xff60) wide++;
    else narrow++;
  }
  return Math.ceil(wide * 1.1 + narrow / 3.6) + 8;
}

// ==================== 出错之后怎么调整请求 ====================

/** 可以去掉重试的参数：不同服务的支持程度不一样，被明确拒绝后这次请求里不再带 */
const DROPPABLE = ['stream_options', 'temperature', 'top_p', 'stop', 'tool_choice'];
const REJECTED = /unsupported|not supported|unknown|unrecogni[sz]ed|unexpected|extra|not permitted|not allowed|invalid|does not support|does not accept|out of range|exceed|at most|less than or equal|no more than|between|must be|should be|不支持|未知|超过|非法|无效|超出|范围/;
const mentions = (text, key) => new RegExp(`(^|[^a-z_])${key}([^a-z_]|$)`).test(text);

/** 报错文字里不小于 64、且小于刚才发送值的最大整数：多半就是上限（“between 1 and 8192”“must be <= 16384”） */
function capFrom(text, sent) {
  const numbers = (text.match(/\d{3,7}/g) || []).map(Number).filter((n) => n >= 64 && n < sent);
  return numbers.length ? Math.max(...numbers) : 0;
}

/**
 * 上游拒绝请求（400 / 422 / 404）时，判断是不是“写法不合这家服务的口味”，是的话给出调整后的请求，重试一次。
 * 各家 OpenAI 兼容服务的差异不小，常见的情况：
 *   - 接口地址少写了 /v1（404）；
 *   - 新一些的 OpenAI 模型只认 max_completion_tokens，不认 max_tokens；
 *   - 输出上限比请求里的小（例如 8192 对 32000）；
 *   - 不接受 stream_options、temperature 这类可选参数；
 *   - 模型不接受图片或文档输入。
 * 都不是就返回 null，把上游的原话报给用户。
 */
export function planRetry({ status, text, body, hasNonText = false, pathMode = 'base', canAppendV1 = true }) {
  const raw = String(text || '').slice(0, 4000);
  const lower = raw.toLowerCase();
  // 报错里已经说明是模型的问题时不去猜地址：换了路径再试一次，拿回来的多半是泛泛的“页面不存在”，反而把真实原因盖住
  if (status === 404 && pathMode === 'base' && canAppendV1 && !/model|模型/i.test(lower)) return { path: 'v1', learn: { path: 'v1' } };
  if (status !== 400 && status !== 422) return null;
  if (!REJECTED.test(lower)) return null;

  const next = { ...body };
  const learn = {};
  const limitKey = next.max_tokens !== undefined ? 'max_tokens' : next.max_completion_tokens !== undefined ? 'max_completion_tokens' : '';
  if (limitKey && (mentions(lower, 'max_tokens') || mentions(lower, 'max_completion_tokens'))) {
    if (limitKey === 'max_tokens' && lower.includes('max_completion_tokens')) {
      next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
      learn.maxTokensParam = 'max_completion_tokens';
    } else {
      const cap = capFrom(lower, next[limitKey]);
      if (cap) {
        next[limitKey] = cap;
        learn.maxTokensCap = cap;
      }
    }
  }
  for (const key of DROPPABLE) {
    if (next[key] !== undefined && mentions(lower, key)) {
      delete next[key];
      (learn.drop || (learn.drop = [])).push(key);
    }
  }
  if (!Object.keys(learn).length && hasNonText && /image|file|document|base64|multimodal|vision|media/.test(lower)) {
    learn.noNonText = true;
    return { body: stripNonText(next), learn };
  }
  // 模型不接受 system 角色的消息
  if (!Object.keys(learn).length && Array.isArray(next.messages) && next.messages[0]?.role === 'system' && mentions(lower, 'system')) {
    learn.noSystem = true;
    return { body: { ...next, messages: foldSystem(next.messages) }, learn };
  }
  return Object.keys(learn).length ? { body: next, learn } : null;
}

/** 把之前学到的这家服务的写法用到请求上 */
export function applyQuirks(body, quirks) {
  let next = body;
  if (!quirks) return next;
  if (quirks.maxTokensParam && next.max_tokens !== undefined) {
    next = { ...next, [quirks.maxTokensParam]: next.max_tokens };
    delete next.max_tokens;
  }
  const limitKey = quirks.maxTokensParam || 'max_tokens';
  const limit = next[limitKey];
  if (Number.isFinite(limit) && quirks.maxTokensCap && limit > quirks.maxTokensCap) next = { ...next, [limitKey]: quirks.maxTokensCap };
  if (quirks.drop && quirks.drop.some((key) => next[key] !== undefined)) {
    next = { ...next };
    for (const key of quirks.drop) delete next[key];
  }
  if (quirks.noNonText) next = stripNonText(next);
  if (quirks.noSystem && Array.isArray(next.messages) && next.messages[0]?.role === 'system') next = { ...next, messages: foldSystem(next.messages) };
  return next;
}

export function mergeQuirks(quirks, learned) {
  const next = { ...(quirks || {}) };
  for (const [key, value] of Object.entries(learned || {})) {
    if (key === 'drop') next.drop = [...new Set([...(next.drop || []), ...value])];
    else next[key] = value;
  }
  return next;
}

// ==================== 应答：OpenAI → Anthropic ====================

const sse = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'))}\n\n`;

/** 从缓冲区里取出完整的 data 行（一行一个事件）；没读完的半行留在缓冲区 */
export function takeSseData(buffer) {
  const data = [];
  let start = 0;
  for (;;) {
    const end = buffer.indexOf('\n', start);
    if (end === -1) break;
    const line = buffer.slice(start, end).replace(/\r$/, '');
    start = end + 1;
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload) data.push(payload);
  }
  return { data, rest: buffer.slice(start) };
}

/** 工具调用的参数尽量还原成对象；上游给的 JSON 不完整时退回空对象 */
function parseArgs(text) {
  if (typeof text !== 'string' || !text.trim()) return {};
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : { value };
  } catch { return {}; }
}

/**
 * 把 OpenAI 的应答分段喂进来，产出 Anthropic 的事件。
 *   start()   message_start
 *   push()    每收到一段上游数据调用一次：流式分段，或者一整条非流式应答（包成 { choices: [{ message, finish_reason }], usage }）
 *   finish()  收尾：关掉还没关的内容块，给出 stop_reason、用量，message_stop
 *   message() finish() 之后调用：同一段内容拼成一条完整的 Anthropic 消息（CLI 用非流式方式请求时用）
 *
 * 内容块的安排：文字块同时最多一个；文字之后开始出现工具调用时，文字块先关掉，之后再到的那部分文字留到最后再输出；
 * 多个工具调用按首次出现的顺序各占一个块，上游把几个工具调用的参数交替发过来时也各归各的块，不会被拆成两段。
 */
export function createTranslator({ model, inputTokens = 0 }) {
  const id = `msg_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const blocks = [];
  const toolBlocks = [];
  const toolByIndex = new Map();
  const usage = { input: Number.isFinite(inputTokens) && inputTokens > 0 ? Math.floor(inputTokens) : 0, output: 0, outputKnown: false };
  let nextIndex = 0;
  let finishReason = '';
  let textBlock = null;
  let toolOpened = false;
  let lateText = '';
  let stopReason = 'end_turn';

  const openBlock = (out, block) => {
    block.index = nextIndex++;
    block.open = true;
    blocks.push(block);
    const shape = block.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: block.id, name: block.name, input: {} };
    out.push(sse('content_block_start', { type: 'content_block_start', index: block.index, content_block: shape }));
  };
  const closeBlock = (out, block) => {
    if (!block || !block.open) return;
    block.open = false;
    out.push(sse('content_block_stop', { type: 'content_block_stop', index: block.index }));
  };
  const openTool = (out, block) => {
    closeBlock(out, textBlock);
    textBlock = null;
    toolOpened = true;
    openBlock(out, block);
    if (block.args) {
      out.push(sse('content_block_delta', { type: 'content_block_delta', index: block.index, delta: { type: 'input_json_delta', partial_json: block.args } }));
    }
  };
  const addText = (out, text) => {
    if (!text) return;
    if (toolOpened) { lateText += text; return; }
    if (!textBlock) {
      textBlock = { type: 'text', text: '' };
      openBlock(out, textBlock);
    }
    textBlock.text += text;
    out.push(sse('content_block_delta', { type: 'content_block_delta', index: textBlock.index, delta: { type: 'text_delta', text } }));
  };
  const addTool = (out, call) => {
    if (!isObject(call)) return;
    const indexed = Number.isInteger(call.index);
    const fn = isObject(call.function) ? call.function : {};
    const callId = typeof call.id === 'string' && call.id ? call.id : '';
    let block = indexed ? toolByIndex.get(call.index) : undefined;
    // 不带序号的分段（各家写法不完全一样）：带 id 的按 id 归并；只有参数的接到最近一个工具调用上
    if (!block && callId) block = toolBlocks.find((item) => item.id === callId);
    if (!block && !indexed && !callId && !fn.name && toolBlocks.length) block = toolBlocks[toolBlocks.length - 1];
    if (!block) {
      block = { type: 'tool_use', id: callId, name: '', args: '', open: false };
      toolBlocks.push(block);
      if (indexed) toolByIndex.set(call.index, block);
    }
    if (callId && !block.id) block.id = callId;
    if (typeof fn.name === 'string' && fn.name && !block.name) block.name = fn.name;
    const args = typeof fn.arguments === 'string' ? fn.arguments : '';
    if (block.open) {
      if (args) {
        block.args += args;
        out.push(sse('content_block_delta', { type: 'content_block_delta', index: block.index, delta: { type: 'input_json_delta', partial_json: args } }));
      }
      return;
    }
    block.args += args;
    // id 和 name 都到齐再开块：有的服务把它们分在两段里发
    if (block.id && block.name) openTool(out, block);
  };

  const usageShape = () => ({ input_tokens: usage.input, output_tokens: usage.output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });

  return {
    start() {
      return sse('message_start', {
        type: 'message_start',
        message: { id, type: 'message', role: 'assistant', model: model || '', content: [], stop_reason: null, stop_sequence: null, usage: { ...usageShape(), output_tokens: 0, service_tier: 'standard' } }
      });
    },
    /** 随手带上的心跳事件（真实接口在 message_start 之后也会发） */
    ping() { return sse('ping', { type: 'ping' }); },
    push(chunk) {
      const out = [];
      if (!isObject(chunk)) return out;
      if (isObject(chunk.usage)) {
        const input = Number(chunk.usage.prompt_tokens);
        const output = Number(chunk.usage.completion_tokens);
        if (Number.isFinite(input) && input >= 0) usage.input = input;
        if (Number.isFinite(output) && output >= 0) {
          usage.output = output;
          usage.outputKnown = true;
        }
      }
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
      if (!isObject(choice)) return out;
      if (choice.finish_reason) finishReason = String(choice.finish_reason);
      const delta = isObject(choice.delta) ? choice.delta : isObject(choice.message) ? choice.message : {};
      if (typeof delta.content === 'string') addText(out, delta.content);
      else if (Array.isArray(delta.content)) {
        for (const part of delta.content) {
          if (isObject(part) && typeof part.text === 'string') addText(out, part.text);
          else if (isObject(part) && typeof part.refusal === 'string') addText(out, part.refusal);
        }
      }
      if (Array.isArray(delta.tool_calls)) for (const call of delta.tool_calls) addTool(out, call);
      return out;
    },
    finish() {
      const out = [];
      closeBlock(out, textBlock);
      textBlock = null;
      for (const block of toolBlocks) {
        if (!block.id) block.id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        if (!block.name) block.name = 'tool';
        if (!block.open) openTool(out, block);
      }
      for (const block of toolBlocks) closeBlock(out, block);
      if (lateText) {
        const block = { type: 'text', text: lateText };
        lateText = '';
        openBlock(out, block);
        out.push(sse('content_block_delta', { type: 'content_block_delta', index: block.index, delta: { type: 'text_delta', text: block.text } }));
        closeBlock(out, block);
      }
      // 一个内容块都没有（上游返回了空应答）：给一个空的文字块。CLI 遇到“只有 message_start、没有任何内容块”的应答会改用非流式重发
      if (!blocks.length) {
        const block = { type: 'text', text: '' };
        openBlock(out, block);
        closeBlock(out, block);
      }
      if (finishReason === 'length') stopReason = 'max_tokens';
      else if (finishReason === 'content_filter') stopReason = 'refusal';
      else stopReason = toolBlocks.length ? 'tool_use' : 'end_turn';
      // 上游没有给出用量时按输出的文字粗略估一个；一个字都没有时记 1
      if (!usage.outputKnown) {
        const emitted = blocks.map((b) => b.text || b.args || '').join('');
        usage.output = emitted ? estimateTokens(emitted) : 1;
      }
      usage.input = usage.input || Math.max(1, estimateTokens(blocks.map((b) => b.text || '').join('')));
      out.push(sse('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: usageShape() }));
      out.push(sse('message_stop', { type: 'message_stop' }));
      return out;
    },
    message() {
      return {
        id, type: 'message', role: 'assistant', model: model || '',
        content: blocks.map((block) => (block.type === 'text' ? { type: 'text', text: block.text } : { type: 'tool_use', id: block.id, name: block.name, input: parseArgs(block.args) })),
        stop_reason: stopReason, stop_sequence: null, usage: usageShape()
      };
    }
  };
}

// ==================== 错误 ====================

const ERROR_TYPES = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 408: 'timeout_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' };

/** 按 Anthropic 的格式应答错误。CLI 按 error.type 决定要不要重试：鉴权、请求格式这类错误直接报出来，过载、限流、服务端错误会重试 */
export function anthropicError(status, message, type) {
  const code = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
  const kind = type || (code === 503 ? 'overloaded_error' : ERROR_TYPES[code] || 'api_error');
  return { status: code, body: { type: 'error', error: { type: kind, message: String(message || '请求失败').slice(0, 600) } } };
}
