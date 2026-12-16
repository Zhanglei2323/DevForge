/**
 * Flow Runtime — 提供 ctx 对象给 flow 代码使用
 *
 * ctx 是 flow JS 代码的执行上下文，封装了 claude 调用、广播、文件操作等能力
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { resolve as pathResolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { callClaudeCode } from '../claude.js';
import { broadcast } from '../websocket.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * 创建 flow runtime context
 * @param {object} options
 * @param {string} options.requirement - 原始用户需求
 * @param {string} options.conversationId - 会话 ID
 * @param {Array} options.attachments - 文件附件
 * @param {Array} options.targetApps - 目标应用
 * @param {Array} options.targetSkills - 目标 Skills
 * @param {Array} options.targetStyles - 目标样式
 * @param {string|null} options.sessionId - Claude Code 会话 ID
 * @param {AbortController} options.abortController - 取消控制器
 * @returns {object} ctx 对象
 */
export function createRuntime(options) {
  const {
    requirement,
    conversationId,
    attachments = [],
    targetApps = [],
    targetSkills = [],
    targetStyles = [],
    sessionId: initialSessionId = null,
    abortController
  } = options;

  const projectRoot = pathResolve(__dirname, '../../../..');
  const tempDir = pathResolve(projectRoot, 'app', 'temp', conversationId);

  let currentSessionId = initialSessionId;
  const stepResults = [];       // 收集各步骤结果
  let allStdout = '';           // 聚合所有 stdout
  let allRawOutput = '';        // 聚合所有 rawOutput

  function checkAborted() {
    if (abortController?.signal?.aborted) {
      throw new Error('Flow 已被用户取消');
    }
  }

  const ctx = {
    // ===== 属性 =====
    requirement,
    conversationId,
    tempDir,

    get aborted() {
      return abortController?.signal?.aborted || false;
    },

    // ===== Claude Code 调用 =====
    async claude(prompt, opts = {}) {
      checkAborted();

      const result = await callClaudeCode(
        prompt,
        conversationId,
        opts.attachments || attachments,
        opts.targetApps || targetApps,
        opts.targetSkills || targetSkills,
        currentSessionId,
        opts.targetStyles || targetStyles
      );

      // 更新 sessionId 以保持会话连续性
      if (result.sessionId) {
        currentSessionId = result.sessionId;
      }

      allStdout += result.stdout + '\n';
      allRawOutput += result.rawOutput + '\n';
      stepResults.push(result);

      return result;
    },

    // ===== 步骤状态广播 =====
    step(id, description) {
      checkAborted();
      broadcast({
        type: 'flow_step',
        conversationId,
        stepId: id,
        status: 'running',
        description
      });
    },

    complete(id) {
      broadcast({
        type: 'flow_step',
        conversationId,
        stepId: id,
        status: 'completed'
      });
    },

    fail(id, error) {
      broadcast({
        type: 'flow_step',
        conversationId,
        stepId: id,
        status: 'failed',
        error: error?.message || String(error)
      });
    },

    // ===== 日志 =====
    log(message) {
      console.log(`[Flow:${conversationId}] ${message}`);
      broadcast({
        type: 'flow_log',
        conversationId,
        message
      });
    },

    // ===== 文件操作 =====
    readFile(filePath) {
      const absPath = pathResolve(projectRoot, filePath);
      return readFileSync(absPath, 'utf8');
    },

    writeFile(filePath, content) {
      const absPath = pathResolve(projectRoot, filePath);
      const dir = dirname(absPath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(absPath, content, 'utf8');
    },

    // ===== 广播自定义消息 =====
    broadcast(message) {
      broadcast({
        type: 'flow_broadcast',
        conversationId,
        message
      });
    }
  };

  // 获取聚合结果（orchestrator 调用）
  ctx._getAggregatedResult = () => ({
    stdout: allStdout.trim(),
    stderr: '',
    rawOutput: allRawOutput,
    sessionId: currentSessionId,
    stepResults
  });

  return ctx;
}
