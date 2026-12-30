#!/usr/bin/env node
/**
 * 用真实的 Claude Code CLI + 真实的 OpenAI 兼容服务，验证“OpenAI 兼容接口”这条链路（会调用真实模型，有费用）。
 *
 * 由 openai_compat_real_test.sh 在 control 镜像的一次性容器里启动：
 *
 *   真实 CLI（claude 用户） → 协议转换网关（被测代码） → 真实的 OpenAI 兼容服务
 *
 * 一共两次 CLI 调用（模型请求大约 3–6 次：CLI 自己还会有后台调用）：
 *   1. 纯文字：回复一句话（与界面上的“测试 CLI”相同，--max-turns 1）；
 *   2. 工具往返：让模型用 Bash 执行一条命令，再把输出带进下一轮（模型要支持工具调用才会成功）。
 * 第 1 次失败（鉴权、地址、模型不对）时不再做第 2 次，如实报告原因。
 *
 * 密钥只从环境变量读，只在内存里用：不输出、不落盘；写进过程文件的请求头只有“有没有”。
 *
 * 环境变量：
 *   DEVFORGE_TEST_OPENAI_BASE_URL   接口地址（填到 /v1 这一级）
 *   DEVFORGE_TEST_OPENAI_MODEL      模型名称
 *   DEVFORGE_TEST_API_KEY           密钥（本地服务不需要时可以不设）
 *   HARNESS_OUT                     过程文件目录（默认 /work/out）
 * 退出码 = 失败数。
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = process.env.HARNESS_OUT || '/work/out';
const SERVER = process.env.SS_SERVER_ROOT || '/server';
const GATEWAY_PORT = 18464;
const baseUrl = String(process.env.DEVFORGE_TEST_OPENAI_BASE_URL || '').trim();
const model = String(process.env.DEVFORGE_TEST_OPENAI_MODEL || '').trim();
const apiKey = String(process.env.DEVFORGE_TEST_API_KEY || '');
const uid = 1001;
const gid = 1001;
const home = '/home/claude';
const MARKER = 'devforge-real-ok';

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(40)} ${String(detail).split(apiKey.length > 3 ? apiKey : '\u0000').join('****')}`);
};
fs.mkdirSync(OUT, { recursive: true });

// 上游真实收到的请求数、学到的写法：从网关这边观察（网关自己不记录请求内容）
// 临时配置文件里有密钥：放在容器自己的 /tmp 里（不是挂载进来的目录），跑完即删，不会落到宿主机的磁盘上
const runDir = '/tmp/devforge-openai-real-run';
const settingsPath = '/tmp/devforge-openai-real-settings.json';
const eventsOf = (stdout) => stdout.split('\n').filter((line) => line.trim().startsWith('{')).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);
const lastJson = (text) => eventsOf(text).at(-1) || null;
const textOf = (message) => (message?.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('');

function writeSettings(gatewayUrl) {
  const env = {
    ANTHROPIC_API_KEY: apiKey || 'devforge-openai-compat-local', ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_BASE_URL: gatewayUrl, ANTHROPIC_MODEL: model
  };
  for (const key of ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) env[key] = model;
  for (const key of ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) env[key] = '';
  fs.writeFileSync(settingsPath, JSON.stringify({ env }, null, 1), { mode: 0o600 });
  fs.chownSync(settingsPath, uid, gid);
}

function runCli(args, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('/usr/bin/claude', ['--model', model, '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', ...args, '--settings', settingsPath], {
      cwd: runDir, uid, gid, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, USER: 'claude', LANG: 'C.UTF-8', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1' }
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    // 输出里万一带着密钥（上游把它回显在报错里）：写文件之前先抹掉
    const scrub = (text) => (apiKey.length > 3 ? text.split(apiKey).join('****') : text);
    child.stdout.on('data', (chunk) => { stdout += scrub(chunk.toString()); });
    child.stderr.on('data', (chunk) => { stderr += scrub(chunk.toString()); });
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stdout, stderr, elapsedMs: Date.now() - started });
    });
  });
}

async function main() {
  let gw;
  try {
    if (!baseUrl || !model) {
      record('运行条件', false, '没有设置 DEVFORGE_TEST_OPENAI_BASE_URL / DEVFORGE_TEST_OPENAI_MODEL');
      return;
    }
    gw = await import(pathToFileURL(path.join(SERVER, 'modules/openai-compat-gateway.js')).href);
    const profile = { id: 'real-test', provider: 'openai', baseUrl, apiKey, proxyKey: '', model };
    await gw.startOpenAICompatGateway({ getProfile: () => profile, ports: [GATEWAY_PORT] });
    fs.mkdirSync(runDir, { recursive: true });
    fs.chmodSync(runDir, 0o777);
    writeSettings(gw.openAICompatGatewayUrl(profile.id));
    record('协议转换网关在运行', gw.openAICompatGatewayInfo().listening === true, `监听 127.0.0.1:${gw.openAICompatGatewayInfo().port}`);

    // 1) 纯文字
    const plain = await runCli(['-p', 'Reply with exactly: OK', '--max-turns', '1'], 120000);
    fs.writeFileSync(path.join(OUT, 'real-plain-cli-stdout.jsonl'), plain.stdout);
    fs.writeFileSync(path.join(OUT, 'real-plain-cli-stderr.log'), plain.stderr);
    const plainResult = lastJson(plain.stdout);
    const plainText = String(plainResult?.result ?? textOf(eventsOf(plain.stdout).filter((e) => e.type === 'assistant').at(-1)?.message) ?? '').trim();
    const requestsAfterPlain = gw.openAICompatGatewayInfo().stats.requests;
    record('真实上游：纯文字回复', plain.code === 0 && plainResult?.is_error === false && /OK/i.test(plainText) && plainText.length <= 40,
      `退出码 ${plain.code}，is_error=${plainResult?.is_error}，用时 ${(plain.elapsedMs / 1000).toFixed(1)} 秒，回复 ${JSON.stringify(plainText.slice(0, 60))}，CLI → 网关 ${requestsAfterPlain} 次请求`);
    if (plainResult?.usage) record('真实上游：用量', plainResult.usage.input_tokens > 0 && plainResult.usage.output_tokens > 0, `input ${plainResult.usage.input_tokens}，output ${plainResult.usage.output_tokens}`);
    record('真实上游：密钥不在 CLI 的输出里', apiKey.length <= 3 || !(plain.stdout + plain.stderr).includes(apiKey), apiKey ? 'stdout / stderr 里都没有' : '（没有设置密钥，未检查）');

    // 2) 工具往返：第 1 次没有成功就不做（免得白等、白花额度）
    if (!(plain.code === 0 && plainResult?.is_error === false)) {
      record('真实上游：工具往返', false, '上一步没有成功，这一步没有执行');
      return;
    }
    const tool = await runCli(['-p', `Use the Bash tool to run exactly this command: echo ${MARKER}. Then reply with the exact output of the command.`, '--max-turns', '4'], 240000);
    fs.writeFileSync(path.join(OUT, 'real-tool-cli-stdout.jsonl'), tool.stdout);
    fs.writeFileSync(path.join(OUT, 'real-tool-cli-stderr.log'), tool.stderr);
    const events = eventsOf(tool.stdout);
    const toolResult = events.find((e) => e.type === 'result');
    const toolUses = events.filter((e) => e.type === 'assistant').flatMap((e) => (e.message?.content || []).filter((b) => b.type === 'tool_use'));
    const toolResults = events.filter((e) => e.type === 'user').flatMap((e) => (e.message?.content || []).filter((b) => b.type === 'tool_result'));
    const finalText = textOf(events.filter((e) => e.type === 'assistant').at(-1)?.message);
    const stats = gw.openAICompatGatewayInfo().stats;
    record('真实上游：CLI 正常结束', tool.code === 0 && toolResult?.is_error === false, `退出码 ${tool.code}，is_error=${toolResult?.is_error}，用时 ${(tool.elapsedMs / 1000).toFixed(1)} 秒，CLI → 网关 ${stats.requests - requestsAfterPlain} 次请求`);
    record('真实上游：模型发起了工具调用，CLI 执行了', toolUses.length >= 1 && toolUses.some((b) => b.name === 'Bash' && String(b.input?.command || '').includes(MARKER)),
      `tool_use：${JSON.stringify(toolUses.map((b) => [b.name, String(b.input?.command ?? JSON.stringify(b.input)).slice(0, 70)]))}`);
    record('真实上游：工具输出带进了下一轮', toolResults.length >= 1 && toolResults.some((b) => JSON.stringify(b.content).includes(MARKER)), `tool_result：${JSON.stringify(toolResults.map((b) => String(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).slice(0, 60)))}`);
    record('真实上游：最终回复里有命令的输出', finalText.includes(MARKER), JSON.stringify(finalText.slice(0, 80)));
    record('真实上游：密钥不在 CLI 的输出里', apiKey.length <= 3 || !(tool.stdout + tool.stderr).includes(apiKey), apiKey ? 'stdout / stderr 里都没有' : '（没有设置密钥，未检查）');
    record('真实上游：网关没有积压在途请求', stats.inFlight === 0 && stats.errors === 0, `在途 ${stats.inFlight}，出错 ${stats.errors}`);
    const learned = gw.learnedQuirks(profile);
    console.log(`NOTE  这家服务的写法（被上游拒绝后自动调整的）  ${JSON.stringify(learned)}`);
  } catch (error) {
    record('测试脚本自己出错了', false, String(error?.stack || error).split('\n').slice(0, 5).join(' | ').slice(0, 500));
  } finally {
    if (gw) await gw.stopOpenAICompatGateway();
    try { fs.rmSync(runDir, { recursive: true, force: true }); fs.rmSync(settingsPath, { force: true }); } catch {}
    const outUid = Number(process.env.HARNESS_OUT_UID);
    try {
      if (Number.isInteger(outUid) && outUid > 0) {
        fs.chownSync(OUT, outUid, Number(process.env.HARNESS_OUT_GID));
        for (const name of fs.readdirSync(OUT)) fs.chownSync(path.join(OUT, name), outUid, Number(process.env.HARNESS_OUT_GID));
      }
    } catch {}
  }
  const fails = results.filter((item) => !item.ok).length;
  fs.writeFileSync(path.join(OUT, 'real-test-summary.json'), JSON.stringify({ results, fails }, null, 1));
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
}

main();
