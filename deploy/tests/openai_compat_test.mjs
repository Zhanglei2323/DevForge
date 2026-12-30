import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * “OpenAI 兼容接口”的协议转换：纯 node 单测（TASK-12 期间追加的服务提供方）。
 *
 *   control/server/helpers/openai-compat.js               Anthropic Messages ⇄ OpenAI Chat Completions 的转换；出错后怎么调整请求
 *   control/server/modules/openai-compat-gateway.js       协议转换网关：用真实的爱回环 HTTP 跑一遍（鉴权、路径、流式 / 非流式、
 *                                                        上游出错、密钥不外泄、客户端中断、上游中途断线）
 *
 * 运行环境是一次性的容器：不联网、不挂载数据卷；上游是测试里起的一个假服务，不会调用模型。
 * 用法见 markdown_xss_test.sh 的第 15 个脚本，或者：
 *   docker run --rm --network none -v deploy/tests:/tests:ro -v control/server:/server:ro --entrypoint node <镜像> --test /tests/openai_compat_test.mjs
 */

const ROOT = process.env.SS_SERVER_ROOT || '/server';
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const compat = await load('helpers/openai-compat.js');
const gw = await load('modules/openai-compat-gateway.js');

// ==================== 小工具 ====================

const readBody = (req) => new Promise((resolve) => {
  let text = '';
  req.on('data', (chunk) => { text += chunk; });
  req.on('end', () => resolve(text));
});

async function startUpstream(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); })
  };
}

const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
const textEvent = (text, finish = null) => ({ choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] });
const usageEvent = (input, output) => ({ choices: [], usage: { prompt_tokens: input, completion_tokens: output } });

/** 把网关发出的 SSE 文本解析成事件列表 */
function parseSse(text) {
  return text.split('\n\n').filter((block) => block.trim()).map((block) => {
    const line = (prefix) => block.split('\n').find((item) => item.startsWith(prefix))?.slice(prefix.length);
    const event = line('event: ');
    const data = line('data: ');
    return event ? { event, data: data === undefined ? null : JSON.parse(data) } : { event: 'data', data: JSON.parse(data) };
  });
}

/** 网关的流式应答里，模型输出的文字（各段拼起来） */
const textOf = async (res) => parseSse(await res.text())
  .filter((e) => e.event === 'content_block_delta' && e.data.delta.type === 'text_delta').map((e) => e.data.delta.text).join('');

const profile = (over = {}) => ({ id: 'prof-openai-1', name: '测试', provider: 'openai', baseUrl: '', apiKey: 'secret-key-abcd1234', proxyKey: '', model: 'test-model', ...over });

const ANTHROPIC = {
  model: 'alias', max_tokens: 32000, stream: true, temperature: 1,
  system: [{ type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Extra' }],
  tools: [{ name: 'Bash', description: 'Run a command', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }, cache_control: { type: 'ephemeral' } }],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'say hi' }] }]
};

const collect = (translator, chunks) => chunks.flatMap((chunk) => translator.push(chunk));

after(async () => { await gw.stopOpenAICompatGateway(); });

// ==================== 请求方向 ====================

test('请求：system、消息、工具转成 OpenAI 写法，缓存标记不带过去', () => {
  const { body, hasNonText } = compat.toOpenAIRequest(ANTHROPIC, { model: 'gpt-x' });
  assert.equal(body.model, 'gpt-x');
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.max_tokens, 32000);
  assert.equal(body.temperature, 1);
  assert.equal(hasNonText, false);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'You are Claude Code.Extra' },
    { role: 'user', content: 'say hi' }
  ]);
  assert.deepEqual(body.tools, [{ type: 'function', function: { name: 'Bash', description: 'Run a command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } }]);
  assert.equal('tool_choice' in body, false);
});

test('请求：相邻的同角色消息合并；思考块、空的 assistant 消息不转发', () => {
  const input = {
    messages: [
      { role: 'user', content: 'first' },
      { role: 'user', content: [{ type: 'text', text: 'second' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 'sig' }, { type: 'text', text: 'answer' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'more' }] },
      { role: 'user', content: 'thanks' }
    ]
  };
  const { body } = compat.toOpenAIRequest(input, { model: 'm' });
  assert.deepEqual(body.messages, [
    { role: 'user', content: 'firstsecond' },
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'thanks' }
  ]);
  assert.equal('tools' in body, false);
  assert.equal('system' in body.messages[0], false);
});

test('请求：工具调用与结果一一对应；图片和文档转成 OpenAI 的分段', () => {
  const input = {
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } }] },
      { role: 'assistant', content: [{ type: 'text', text: 'running' }, { type: 'tool_use', id: 'toolu_01', name: 'Read', input: { file_path: '/a.pdf' } }] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_01', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'PDFDATA' }, title: 'a' }] },
        { type: 'tool_result', tool_use_id: 'toolu_02', content: 'orphan' },
        { type: 'text', text: 'and then?' }
      ] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'duplicate' }] }
    ]
  };
  const { body, hasNonText } = compat.toOpenAIRequest(input, { model: 'm' });
  assert.equal(hasNonText, true);
  const [first, assistant, tool, last] = body.messages;
  assert.deepEqual(first, { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAAA' } }] });
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, 'running');
  assert.deepEqual(assistant.tool_calls, [{ id: 'toolu_01', type: 'function', function: { name: 'Read', arguments: '{"file_path":"/a.pdf"}' } }]);
  // 孤儿结果与重复结果都去掉；文档留在工具结果里；排在结果后面的文字挪到最后一条 user 消息
  assert.deepEqual(tool, { role: 'tool', tool_call_id: 'toolu_01', content: [{ type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,PDFDATA' } }] });
  assert.deepEqual(last, { role: 'user', content: 'and then?' });
  assert.equal(body.messages.length, 4);
});

test('请求：没有结果的工具调用补一条占位结果，结果缺失的 tool 消息不会单独出现', () => {
  const input = { messages: [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'T1', input: { x: 1 } }, { type: 'tool_use', id: 'b', name: 'T2', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok', is_error: true }] },
    { role: 'user', content: 'next' }
  ] };
  const { body } = compat.toOpenAIRequest(input, { model: 'm' });
  assert.deepEqual(body.messages.slice(1), [
    { role: 'assistant', content: null, tool_calls: [
      { id: 'a', type: 'function', function: { name: 'T1', arguments: '{"x":1}' } },
      { id: 'b', type: 'function', function: { name: 'T2', arguments: '{}' } }
    ] },
    // 结果按工具调用的顺序排；缺的那一个在原位补占位结果
    { role: 'tool', tool_call_id: 'a', content: '(no tool result was provided)' },
    { role: 'tool', tool_call_id: 'b', content: 'ok' },
    { role: 'user', content: 'next' }
  ]);
  // 空结果的文字不会被丢成空串
  const empty = compat.toOpenAIRequest({ messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'T', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '' }] }] }, { model: 'm' });
  assert.equal(empty.body.messages[1].content, '(no output)');
});

test('请求：tool_choice、stop、没有内容时的兜底', () => {
  const base = { messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'T', input_schema: { type: 'object', properties: {} } }] };
  assert.equal(compat.toOpenAIRequest({ ...base, tool_choice: { type: 'auto' } }, { model: 'm' }).body.tool_choice, 'auto');
  assert.equal(compat.toOpenAIRequest({ ...base, tool_choice: { type: 'any' } }, { model: 'm' }).body.tool_choice, 'required');
  assert.equal(compat.toOpenAIRequest({ ...base, tool_choice: { type: 'none' } }, { model: 'm' }).body.tool_choice, 'none');
  assert.deepEqual(compat.toOpenAIRequest({ ...base, tool_choice: { type: 'tool', name: 'T' } }, { model: 'm' }).body.tool_choice, { type: 'function', function: { name: 'T' } });
  assert.deepEqual(compat.toOpenAIRequest({ messages: [], stop_sequences: ['END'], top_p: 0.9 }, { model: 'm' }).body, {
    model: 'm', messages: [{ role: 'user', content: '(empty conversation)' }], stream: true, stream_options: { include_usage: true }, top_p: 0.9, stop: ['END']
  });
  // 只有一串空工具、或者只有思考块的历史：不带 tools，也不会一条消息都不剩
  const onlyThinking = compat.toOpenAIRequest({ messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }] }], tools: [] }, { model: 'm' });
  assert.equal(onlyThinking.body.messages.length, 1);
  assert.equal('tools' in onlyThinking.body, false);
});

// ==================== 应答方向 ====================

test('应答：文字流式应答的事件序列', () => {
  const t = compat.createTranslator({ model: 'gpt-x', inputTokens: 30 });
  const events = parseSse(t.start() + collect(t, [textEvent('Hel'), textEvent('lo'), textEvent('!', 'stop'), usageEvent(31, 3)]).join('') + t.finish().join(''));
  assert.deepEqual(events.map((e) => e.event), [
    'message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'
  ]);
  assert.equal(events[0].data.message.role, 'assistant');
  assert.equal(events[0].data.message.model, 'gpt-x');
  assert.deepEqual(events[0].data.message.usage, { input_tokens: 30, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: 'standard' });
  assert.deepEqual(events[1].data, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  assert.deepEqual(events[2].data.delta, { type: 'text_delta', text: 'Hel' });
  // 用量以上游最后给出的为准（message_start 里是估算值）
  assert.deepEqual(events[6].data, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { input_tokens: 31, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
  assert.deepEqual(t.message().content, [{ type: 'text', text: 'Hello!' }]);
});

test('应答：文字之后的工具调用各占一个块，几个工具调用的参数交替到达也不会串', () => {
  const t = compat.createTranslator({ model: 'm', inputTokens: 10 });
  const call = (index, args, extra = {}) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args }, ...extra }] }, finish_reason: null }] });
  const events = parseSse(collect(t, [
    textEvent('Let me run'),
    call(0, '', { id: 'call_a', type: 'function', function: { name: 'Bash', arguments: '' } }),
    { choices: [{ index: 0, delta: { reasoning_content: 'ignored' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'Bash', arguments: '{"command":"ec' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'Read', arguments: '{"file_' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'ho hi"}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: 'path":"x"}' } }] }, finish_reason: null }] },
    textEvent(' late words'),
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
  ]).join('') + t.finish().join(''));
  const starts = events.filter((e) => e.event === 'content_block_start').map((e) => [e.data.index, e.data.content_block.type, e.data.content_block.id || '']);
  assert.deepEqual(starts, [[0, 'text', ''], [1, 'tool_use', 'call_a'], [2, 'tool_use', 'call_b'], [3, 'text', '']]);
  // 文字块在第一个工具调用开始之前就关掉了；两个工具调用的块在流结束时才关
  const stops = events.filter((e) => e.event === 'content_block_stop').map((e) => e.data.index);
  assert.deepEqual(stops, [0, 1, 2, 3]);
  const argsOf = (index) => events.filter((e) => e.event === 'content_block_delta' && e.data.index === index && e.data.delta.type === 'input_json_delta').map((e) => e.data.delta.partial_json).join('');
  assert.equal(argsOf(1), '{"command":"echo hi"}');
  assert.equal(argsOf(2), '{"file_path":"x"}');
  // 工具调用开始之后才到的文字挪到最后一个块
  const late = events.filter((e) => e.event === 'content_block_delta' && e.data.index === 3);
  assert.deepEqual(late.map((e) => e.data.delta), [{ type: 'text_delta', text: ' late words' }]);
  const delta = events.find((e) => e.event === 'message_delta');
  assert.equal(delta.data.delta.stop_reason, 'tool_use');
  assert.deepEqual(t.message().content.slice(1, 3), [
    { type: 'tool_use', id: 'call_a', name: 'Bash', input: { command: 'echo hi' } },
    { type: 'tool_use', id: 'call_b', name: 'Read', input: { file_path: 'x' } }
  ]);
});

test('应答：不带序号 / 不带 id 的工具调用分段、空应答、被截断的应答', () => {
  // 每段都只有 id 和参数（没有 index）
  const noIndex = compat.createTranslator({ model: 'm' });
  collect(noIndex, [
    { choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'A', arguments: '{"x"' } }] }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ id: 'c1', function: { arguments: ':1}' } }] }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ id: 'c2', function: { name: 'B', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }
  ]);
  noIndex.finish();
  assert.deepEqual(noIndex.message().content.map((b) => [b.id, b.name, b.input]), [['c1', 'A', { x: 1 }], ['c2', 'B', {}]]);

  // 既没有 index 也没有 id 和名称：接到最近一个工具调用上；id 在收尾时补一个
  const bare = compat.createTranslator({ model: 'm' });
  collect(bare, [
    { choices: [{ delta: { tool_calls: [{ function: { name: 'A', arguments: '{"a"' } }] }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ function: { arguments: ':1}' } }] }, finish_reason: 'tool_calls' }] }
  ]);
  bare.finish();
  assert.equal(bare.message().content.length, 1);
  assert.match(bare.message().content[0].id, /^toolu_[0-9a-f]{16}$/);
  assert.deepEqual(bare.message().content[0].input, { a: 1 });

  // 上游一个字都没有返回：给一个空的文字块（CLI 遇到没有任何内容块的应答会改用非流式重发）
  const empty = compat.createTranslator({ model: 'm', inputTokens: 5 });
  const events = parseSse(empty.start() + empty.finish().join(''));
  assert.deepEqual(events.map((e) => e.event), ['message_start', 'content_block_start', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(events.at(-2).data.delta.stop_reason, 'end_turn');
  assert.deepEqual(events.at(-2).data.usage, { input_tokens: 5, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });

  // 输出被 max_tokens 截断
  const cut = compat.createTranslator({ model: 'm' });
  collect(cut, [textEvent('partial', 'length')]);
  cut.finish();
  assert.equal(cut.message().stop_reason, 'max_tokens');

  // 上游给了整条 JSON 应答（非流式）：content 为分段数组时也认
  const whole = compat.createTranslator({ model: 'm' });
  whole.push({ choices: [{ message: { role: 'assistant', content: [{ type: 'text', text: 'one' }], reasoning_content: 'hidden' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2 } });
  whole.finish();
  assert.deepEqual(whole.message(), {
    id: whole.message().id, type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'one' }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 7, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  });
});

test('应答：换行、U+2028 这类会被当成行结束符的字符不会破坏 SSE', () => {
  const t = compat.createTranslator({ model: 'm' });
  // 开块 + 一段文字：正好两个事件，文字里的换行与 U+2028 都没有变成新的行
  const out = collect(t, [textEvent('第一行\n第二行\u2028第三行 🚀')]).join('');
  assert.deepEqual(parseSse(out).map((e) => e.event), ['content_block_start', 'content_block_delta']);
  assert.equal(out.includes('\u2028'), false);
  assert.equal((out.match(/\ndata: /g) || []).length, 2);
  assert.deepEqual(parseSse(out)[1].data.delta, { type: 'text_delta', text: '第一行\n第二行\u2028第三行 🚀' });
  // 一行一个 data（OpenAI 兼容服务都是这个写法）：\r\n 也认，注释行不算数据，没读完的半行留在缓冲区
  const { data, rest } = compat.takeSseData('data: {"a":1}\r\n: comment\ndata: {"b":2}\n\ndata: {"c"');
  assert.deepEqual(data, ['{"a":1}', '{"b":2}']);
  assert.equal(rest, 'data: {"c"');
});

// ==================== 出错之后怎么调整请求 ====================

test('调整：接口地址少写 /v1、max_tokens 的写法与上限、不接受的可选参数、图片输入', () => {
  const body = { model: 'm', messages: [], stream: true, stream_options: { include_usage: true }, max_tokens: 32000, temperature: 1 };
  assert.deepEqual(compat.planRetry({ status: 404, text: 'no route', body, pathMode: 'base' }), { path: 'v1', learn: { path: 'v1' } });
  assert.equal(compat.planRetry({ status: 404, text: 'no route', body, pathMode: 'base', canAppendV1: false }), null);
  assert.equal(compat.planRetry({ status: 404, text: 'no route', body, pathMode: 'v1' }), null);
  // 报错里已经说明是模型的问题：不去猜地址（换了路径再试，拿回来的多半是泛泛的“页面不存在”）
  assert.equal(compat.planRetry({ status: 404, text: '{"error":{"message":"Model gpt-nope not found"}}', body, pathMode: 'base' }), null);

  // 模型不接受 system 角色的消息：系统提示并到第一条 user 消息前面
  const withSystem = { ...body, messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }] };
  const folded = compat.planRetry({ status: 400, text: 'The system role is not supported by this model', body: withSystem });
  assert.deepEqual(folded.learn, { noSystem: true });
  assert.deepEqual(folded.body.messages, [{ role: 'user', content: 'SYS\n\nhi' }, { role: 'assistant', content: 'yo' }]);
  assert.deepEqual(compat.applyQuirks(withSystem, { noSystem: true }).messages[0], { role: 'user', content: 'SYS\n\nhi' });
  const onlySystem = compat.planRetry({ status: 400, text: 'system role is not allowed', body: { messages: [{ role: 'system', content: 'SYS' }] } });
  assert.deepEqual(onlySystem.body.messages, [{ role: 'user', content: 'SYS' }]);

  const rename = compat.planRetry({ status: 400, text: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", body });
  assert.equal(rename.body.max_completion_tokens, 32000);
  assert.equal('max_tokens' in rename.body, false);
  assert.deepEqual(rename.learn, { maxTokensParam: 'max_completion_tokens' });

  const clamp = compat.planRetry({ status: 400, text: '{"error":{"message":"Invalid max_tokens: expected a value between 1 and 8192"}}', body });
  assert.equal(clamp.body.max_tokens, 8192);
  assert.deepEqual(clamp.learn, { maxTokensCap: 8192 });

  const drop = compat.planRetry({ status: 400, text: "Additional properties are not allowed: 'stream_options' was unexpected; temperature does not support 1", body });
  assert.deepEqual(drop.body, { model: 'm', messages: [], stream: true, max_tokens: 32000 });
  assert.deepEqual(drop.learn, { drop: ['stream_options', 'temperature'] });

  // 与“写法”无关的 400、以及鉴权失败：不重试
  assert.equal(compat.planRetry({ status: 400, text: 'messages: content required', body }), null);
  assert.equal(compat.planRetry({ status: 401, text: 'Incorrect API key', body }), null);

  const vision = compat.planRetry({ status: 400, text: 'image_url is not supported by this model', body: { messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }, { type: 'file', file: { file_data: 'data:application/pdf;base64,AA' } }] }] }, hasNonText: true });
  assert.deepEqual(vision.learn, { noNonText: true });
  assert.equal(vision.body.messages[0].content.length, 3);
  assert.ok(vision.body.messages[0].content.every((part) => part.type === 'text'));

  // 学到的写法直接套到之后的请求上：先改名再限幅；去掉的参数不再带
  const next = compat.applyQuirks({ ...body, stream_options: { include_usage: true } }, compat.mergeQuirks(rename.learn, compat.mergeQuirks(clamp.learn, drop.learn)));
  assert.deepEqual(next, { model: 'm', messages: [], stream: true, max_completion_tokens: 8192 });
  assert.deepEqual(compat.mergeQuirks({ drop: ['stop'] }, { drop: ['stop', 'temperature'], path: 'v1' }), { drop: ['stop', 'temperature'], path: 'v1' });
  assert.equal(compat.chatCompletionsUrl('https://api.example.com/v1/', 'base'), 'https://api.example.com/v1/chat/completions');
  assert.equal(compat.chatCompletionsUrl('https://api.example.com', 'v1'), 'https://api.example.com/v1/chat/completions');
});

test('估算与错误格式', () => {
  assert.ok(compat.estimateTokens('a'.repeat(360)) >= 100 && compat.estimateTokens('a'.repeat(360)) <= 120);
  assert.ok(compat.estimateTokens('中'.repeat(100)) >= 100 && compat.estimateTokens('中'.repeat(100)) <= 130);
  assert.ok(compat.estimateTokens('中文 english 123') > 0);
  assert.deepEqual(compat.anthropicError(401, 'bad key'), { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'bad key' } } });
  assert.equal(compat.anthropicError(400, 'x').body.error.type, 'invalid_request_error');
  assert.equal(compat.anthropicError(503, 'x').body.error.type, 'overloaded_error');
  assert.equal(compat.anthropicError(500, 'x').body.error.type, 'api_error');
  assert.equal(compat.anthropicError(200, 'x').status, 502);
  assert.equal(compat.anthropicError(429, 'x').body.error.type, 'rate_limit_error');
});

// ==================== 网关（真实的回环 HTTP） ====================

const profiles = new Map();
/** 网关按 ID 取配置：每换一个上游，都要把配置里的接口地址换成新的（use 做这件事并返回这份配置） */
const use = (baseUrl, over = {}) => { const item = profile({ baseUrl, ...over }); profiles.set(item.id, item); return item; };
/** 每个用例起一个新的网关（系统分配端口）。lookup 用来替换“按 ID 取配置”这一步 */
async function startGateway({ lookup, ...options } = {}) {
  await gw.stopOpenAICompatGateway();
  await gw.startOpenAICompatGateway({ getProfile: lookup || ((id) => profiles.get(id) || null), ports: [0], ...options });
}
async function call(p, body, { headers = {}, suffix = '/v1/messages?beta=true', method = 'POST', signal } = {}) {
  return fetch(`${gw.openAICompatGatewayUrl(p.id)}${suffix}`, {
    method, headers: { 'content-type': 'application/json', 'x-api-key': p.apiKey || 'anything', ...headers },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined, signal
  });
}
const okStream = (text) => sse([textEvent(text.slice(0, 2)), textEvent(text.slice(2), 'stop'), usageEvent(12, 3)]);

test('网关：只监听 127.0.0.1；地址形态；鉴权、路径、方法不对时的应答', async () => {
  profiles.set('prof-openai-1', profile());
  await startGateway();
  const info = gw.openAICompatGatewayInfo();
  assert.equal(info.listening, true);
  assert.equal(info.loopbackOnly, true);
  assert.ok(Number.isInteger(info.port) && info.port > 0);
  assert.match(gw.openAICompatGatewayUrl('prof-openai-1'), new RegExp(`^http://127\\.0\\.0\\.1:${info.port}/openai/prof-openai-1$`));
  assert.equal(JSON.stringify(info).includes('secret-key'), false);
  assert.throws(() => gw.openAICompatGatewayUrl('../evil'), /不合法/);

  const p = profile();
  let res = await call(p, ANTHROPIC, { headers: { 'x-api-key': 'wrong-key-0001' } });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.type, 'authentication_error');

  res = await call({ ...p, id: 'no-such-profile' }, ANTHROPIC);
  assert.equal(res.status, 404);
  profiles.set('prof-other', { ...p, id: 'prof-other', provider: 'anthropic' });
  res = await call({ ...p, id: 'prof-other' }, ANTHROPIC);
  assert.equal(res.status, 404);        // 不是 OpenAI 兼容接口的配置不能借道这里

  res = await call(p, ANTHROPIC, { suffix: '/v1/whatever' });
  assert.equal(res.status, 404);
  res = await call(p, null, { method: 'GET' });
  assert.equal(res.status, 405);
  res = await call(p, '{not json');
  assert.equal(res.status, 400);
  res = await call(p, { model: 'alias' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.type, 'invalid_request_error');
});

test('网关：流式请求端到端；发给上游的地址、鉴权头、请求体', async () => {
  const seen = [];
  const up = await startUpstream(async (req, res) => {
    seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, accept: req.headers.accept, body: JSON.parse(await readBody(req)) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(okStream('Hello there'));
  });
  try {
    const p = profile({ baseUrl: `${up.base}/v1` });
    profiles.set(p.id, p);
    await startGateway();
    const res = await call(p, ANTHROPIC, { headers: { authorization: 'Bearer secret-key-abcd1234' } });     // Bearer 写法也认
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const events = parseSse(await res.text());
    assert.deepEqual(events.map((e) => e.event), ['message_start', 'ping', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    assert.equal(events.filter((e) => e.event === 'content_block_delta').map((e) => e.data.delta.text).join(''), 'Hello there');
    assert.deepEqual(events.at(-2).data.usage, { input_tokens: 12, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
    assert.equal(events[0].data.message.model, 'test-model');

    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/v1/chat/completions');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].auth, 'Bearer secret-key-abcd1234');
    assert.equal(seen[0].accept, 'text/event-stream');
    assert.equal(seen[0].body.model, 'test-model');                    // 请求里的模型名只是别名，一律换成配置里填的
    assert.equal(seen[0].body.messages[0].role, 'system');
    assert.equal(seen[0].body.stream, true);
    assert.deepEqual(seen[0].body.tools[0].function.name, 'Bash');

    // 非流式请求：返回一条完整的 Anthropic 消息
    const whole = await call(p, { ...ANTHROPIC, stream: false });
    assert.equal(whole.status, 200);
    assert.match(whole.headers.get('content-type'), /application\/json/);
    const message = await whole.json();
    assert.deepEqual(message.content, [{ type: 'text', text: 'Hello there' }]);
    assert.equal(message.stop_reason, 'end_turn');
    assert.equal(message.usage.input_tokens, 12);

    // token 计数：不访问上游，给估算值
    const before = seen.length;
    const count = await call(p, ANTHROPIC, { suffix: '/v1/messages/count_tokens?beta=true' });
    assert.equal(count.status, 200);
    const counted = await count.json();
    assert.ok(Number.isInteger(counted.input_tokens) && counted.input_tokens > 0, JSON.stringify(counted));
    assert.equal(seen.length, before);
  } finally {
    await up.close();
  }
});

test('网关：上游出错时的状态码与原因（密钥不外泄）、接口地址少写 /v1、写法的调整与记住', async () => {
  const p = profile();
  profiles.set(p.id, p);
  await startGateway();

  // 鉴权失败：上游的报错原文带回来，但密钥要抹掉
  let up = await startUpstream(async (req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization}`, type: 'invalid_request_error' } }));
  });
  try {
    profiles.set(p.id, profile({ baseUrl: `${up.base}/v1` }));
    const res = await call(p, ANTHROPIC, { headers: { 'x-api-key': p.apiKey } });
    // 回给 CLI 的是 400：CLI 遇到 401 会反复重启会话、不会自己结束（真实 CLI 实测）；原因里保留上游的状态码
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.equal(text.includes('secret-key-abcd1234'), false);
    assert.equal(text.includes('Bearer ****'), true);
    assert.equal(JSON.parse(text).error.type, 'invalid_request_error');
    assert.ok(JSON.parse(text).error.message.includes('HTTP 401'), JSON.parse(text).error.message);
  } finally { await up.close(); }

  // 接口地址少写了 /v1：先试 <地址>/chat/completions（404），再试 <地址>/v1/chat/completions
  const hits = [];
  up = await startUpstream(async (req, res) => {
    hits.push(req.url);
    if (!req.url.startsWith('/v1/')) { res.writeHead(404); return res.end('no route'); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(okStream('via v1'));
  });
  try {
    const viaV1 = profile({ baseUrl: up.base });
    profiles.set(p.id, viaV1);
    let res = await call(p, ANTHROPIC);
    assert.equal(res.status, 200);
    assert.equal(await textOf(res), 'via v1');
    // 第二次请求直接走 /v1（学到的写法），不再先撞一次 404
    res = await call(p, ANTHROPIC);
    await res.text();
    assert.deepEqual(hits, ['/chat/completions', '/v1/chat/completions', '/v1/chat/completions']);
  } finally { await up.close(); }

  // 上游不认 max_tokens，输出上限也比请求里的小：调整后重试，之后的请求直接按调整后的写法发
  const sent = [];
  up = await startUpstream(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    sent.push(body);
    if (body.max_tokens !== undefined) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error' } })); }
    if (body.max_completion_tokens > 8192) { res.writeHead(400); return res.end(JSON.stringify({ error: { message: 'Invalid max_completion_tokens: must be no more than 8192' } })); }
    if (body.stream_options) { res.writeHead(400); return res.end(JSON.stringify({ error: { message: "Additional properties are not allowed: 'stream_options' was unexpected" } })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(okStream('adjusted'));
  });
  try {
    const tuned = profile({ baseUrl: `${up.base}/v1` });
    profiles.set(p.id, tuned);
    let res = await call(p, ANTHROPIC);
    assert.equal(res.status, 200);
    assert.equal(await textOf(res), 'adjusted');
    assert.equal(sent.length, 4);                                      // 原样 → 改名 → 限幅 → 去掉 stream_options
    for (let i = 0; i < 2; i++) { res = await call(p, ANTHROPIC); assert.equal(res.status, 200); await res.text(); }
    assert.equal(sent.length, 6);                                      // 之后的两次都是一次成功
    assert.deepEqual(Object.keys(sent[5]).sort(), ['max_completion_tokens', 'messages', 'model', 'stream', 'temperature', 'tools']);
    assert.equal(sent[5].max_completion_tokens, 8192);
    assert.deepEqual(gw.learnedQuirks(tuned), { maxTokensParam: 'max_completion_tokens', maxTokensCap: 8192, drop: ['stream_options'] });
  } finally { await up.close(); }

  // 调整之后仍然被拒：把上游的原话报出来
  up = await startUpstream(async (req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'messages[0]: content is required' } })); });
  try {
    profiles.set(p.id, profile({ baseUrl: `${up.base}/v1` }));
    const res = await call(p, ANTHROPIC);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.type, 'invalid_request_error');
    assert.ok(body.error.message.includes('messages[0]: content is required'));
  } finally { await up.close(); }

  // 限流、过载、服务端错误：状态码与类型原样带回去（CLI 据此重试）；上游要求的等待时间（retry-after）也带过去
  for (const [status, type] of [[429, 'rate_limit_error'], [503, 'overloaded_error'], [500, 'api_error'], [408, 'timeout_error']]) {
    up = await startUpstream((req, res) => { res.writeHead(status, { 'retry-after': status === 429 ? '7' : 'later' }); res.end(JSON.stringify({ error: { message: 'x' } })); });
    try {
      profiles.set(p.id, profile({ baseUrl: `${up.base}/v1` }));
      const res = await call(p, ANTHROPIC);
      const body = await res.json();
      assert.equal(res.status, status, `HTTP ${status}`);
      assert.equal(body.error.type, type);
      assert.equal(res.headers.get('retry-after'), status === 429 ? '7' : null);
    } finally { await up.close(); }
  }

  // 鉴权失败、没有权限、接口或模型不存在：都按 400 回给 CLI（见网关里的 statusForCli），原因里保留上游的状态码
  for (const [status, word] of [[401, 'HTTP 401'], [403, 'HTTP 403'], [404, 'HTTP 404'], [422, 'HTTP 422']]) {
    up = await startUpstream((req, res) => { res.writeHead(status); res.end(JSON.stringify({ error: { message: 'model does not exist' } })); });
    try {
      profiles.set(p.id, profile({ baseUrl: `${up.base}/v1` }));
      const res = await call(p, ANTHROPIC);
      const body = await res.json();
      assert.equal(res.status, 400, `上游 ${status}`);
      assert.equal(body.error.type, 'invalid_request_error');
      assert.ok(body.error.message.includes(word), body.error.message);
      assert.ok(body.error.message.includes('model does not exist'), body.error.message);      // 上游的原话也带着
    } finally { await up.close(); }
  }
});

test('网关：没有填密钥的配置不校验、转发时不带 Authorization；连不上上游、地址跳转、应答里带错误', async () => {
  let authSeen;
  let res;
  let up = await startUpstream(async (req, res) => { authSeen = req.headers.authorization; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(okStream('local')); });
  try {
    const keyless = profile({ id: 'prof-keyless', apiKey: '', baseUrl: `${up.base}/v1` });
    profiles.set(keyless.id, keyless);
    await startGateway();
    res = await call(keyless, ANTHROPIC);
    assert.equal(res.status, 200);
    await res.text();
    assert.equal(authSeen, undefined);
    res = await call(keyless, ANTHROPIC, { headers: { 'x-api-key': 'devforge-openai-compat-local' } });
    assert.equal(res.status, 200);
    await res.text();
  } finally { await up.close(); }

  // 连不上上游：502 + 看得懂的原因，不带着内部报错
  const free = createNetServer();
  free.listen(0, '127.0.0.1');
  await once(free, 'listening');
  const deadPort = free.address().port;
  await new Promise((resolve) => free.close(resolve));
  res = await call(use(`http://127.0.0.1:${deadPort}/v1`), ANTHROPIC);
  assert.equal(res.status, 502);
  let body = await res.json();
  assert.equal(body.error.type, 'api_error');
  assert.ok(body.error.message.includes('连接被拒绝'), body.error.message);

  // 地址跳转：不跟着走（跟过去会把密钥带到另一个地址）
  up = await startUpstream((req, res) => { res.writeHead(302, { location: 'https://elsewhere.invalid/v1/chat/completions' }); res.end(); });
  try {
    res = await call(use(`${up.base}/v1`), ANTHROPIC);
    // 按“请求有误”报出来（400）：CLI 不会对它反复重试
    assert.equal(res.status, 400);
    body = await res.json();
    assert.equal(body.error.type, 'invalid_request_error');
    assert.ok(body.error.message.includes('跳转'), body.error.message);
  } finally { await up.close(); }

  // 状态码 200、正文却是错误
  up = await startUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'quota exceeded', code: 429 } })); });
  try {
    res = await call(use(`${up.base}/v1`), ANTHROPIC);
    // 还没发应答头就发现是错误：按错误的状态码回
    assert.equal(res.status, 429);
    body = await res.json();
    assert.equal(body.error.type, 'rate_limit_error');
  } finally { await up.close(); }

  // 上游不支持流式，直接给了一整条 JSON 或一段纯文字
  up = await startUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'plain json' }, finish_reason: 'stop' }] })); });
  try {
    res = await call(use(`${up.base}/v1`), ANTHROPIC);
    assert.ok(parseSse(await res.text()).some((e) => e.event === 'content_block_delta' && e.data.delta.text === 'plain json'));
  } finally { await up.close(); }
  up = await startUpstream((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('just text'); });
  try {
    res = await call(use(`${up.base}/v1`), ANTHROPIC);
    assert.ok(parseSse(await res.text()).some((e) => e.event === 'content_block_delta' && e.data.delta.text === 'just text'));
  } finally { await up.close(); }
});

test('网关：CLI 中途断开时取消上游请求；上游中途断线时用错误事件收尾，网关继续可用', async () => {
  let upstreamClosed = false;
  let up = await startUpstream((req, res) => {
    res.on('close', () => { upstreamClosed = true; });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(textEvent('beg'))}\n\n`);
    const timer = setInterval(() => { try { res.write(`data: ${JSON.stringify(textEvent('.'))}\n\n`); } catch { clearInterval(timer); } }, 20);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const p = use(`${up.base}/v1`);
    await startGateway({ pingMs: 50 });
    const controller = new AbortController();
    const res = await call(p, ANTHROPIC, { signal: controller.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('beg')) text += decoder.decode((await reader.read()).value, { stream: true });
    controller.abort();
    for (let i = 0; i < 100 && !upstreamClosed; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(upstreamClosed, true, '上游请求应该随 CLI 的断开一起取消');
    for (let i = 0; i < 20 && gw.openAICompatGatewayInfo().stats.inFlight > 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(gw.openAICompatGatewayInfo().stats.inFlight, 0);
  } finally { await up.close(); }

  // 应答头已经发出、上游才断线：只能用事件报错；之后网关照常工作
  let crashed = 0;
  up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(textEvent('half'))}\n\n`);
    setTimeout(() => { crashed++; res.destroy(); }, 40);
  });
  try {
    const res = await call(use(`${up.base}/v1`), ANTHROPIC);
    assert.equal(res.status, 200);
    const events = parseSse(await res.text());
    assert.equal(events.at(-1).event, 'error');
    assert.equal(events.at(-1).data.error.type, 'api_error');
    assert.deepEqual(events.at(-2).data.delta, { type: 'text_delta', text: 'half' });
    assert.equal(crashed, 1);
    // 这次失败在网关的计数里留下记录，在途请求归零
    const stats = gw.openAICompatGatewayInfo().stats;
    assert.ok(stats.errors >= 1);
    assert.equal(stats.inFlight, 0);
  } finally { await up.close(); }

  up = await startUpstream((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(okStream('still alive')); });
  try {
    const res = await call(use(`${up.base}/v1`), ANTHROPIC);
    assert.equal(res.status, 200);
    assert.equal(await textOf(res), 'still alive');
  } finally { await up.close(); }
});

test('网关：预设端口被占用时换一个端口；重复启动不会开第二个；查找配置出错不影响进程', async () => {
  const blocker = createNetServer();
  blocker.listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  const busy = blocker.address().port;
  try {
    await startGateway({ ports: [busy, 0] });
    const info = gw.openAICompatGatewayInfo();
    assert.equal(info.listening, true);
    assert.notEqual(info.port, busy);
    const first = gw.openAICompatGatewayBaseUrl();
    await gw.startOpenAICompatGateway({ getProfile: () => { throw new Error('database is locked'); }, ports: [0] });
    assert.equal(gw.openAICompatGatewayBaseUrl(), first);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  // 取配置这一步出错：这一个请求回 500，网关和进程都不受影响
  await startGateway({ lookup: () => { throw new Error('database is locked'); } });
  profiles.set('prof-broken', profile({ id: 'prof-broken' }));
  let res = await call(profile({ id: 'prof-broken' }), ANTHROPIC);
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.type, 'api_error');

  await startGateway();
  const up = await startUpstream((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(okStream('after failure')); });
  try {
    res = await call(use(`${up.base}/v1`), ANTHROPIC);
    assert.equal(res.status, 200);
    assert.equal(await textOf(res), 'after failure');
  } finally { await up.close(); }
});

test('报错原因的分类', () => {
  assert.ok(gw.describeUpstreamFailure(404, '{"error":{"message":"Model gpt-nope not found"}}').includes('模型不存在'));
  assert.ok(gw.describeUpstreamFailure(404, '').includes('/v1'));
  assert.ok(gw.describeUpstreamFailure(302, '').includes('跳转'));
  assert.ok(gw.describeUpstreamFailure(400, 'plain text error').includes('plain text error'));
  assert.ok(gw.describeUpstreamFailure(401, `key ${'k'.repeat(40)}`, ['k'.repeat(40)]).includes('****'));
  assert.equal(gw.describeNetworkFailure(Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }) })), '连接被拒绝：接口地址或端口不对，或者服务没有启动');
  assert.equal(gw.describeNetworkFailure(Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }) })), '域名无法解析：请检查接口地址');
  assert.equal(gw.describeNetworkFailure(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })), '等待上游应答超时');
  assert.equal(gw.scrubDetail('token secret-key-abcd1234 here', ['secret-key-abcd1234']), 'token **** here');
});
