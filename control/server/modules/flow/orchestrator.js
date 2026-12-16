/**
 * Flow Orchestrator — 顶层入口，串联 plan → compile → execute 三阶段
 *
 * 返回与 callClaudeCode() 相同格式的结果: { stdout, stderr, rawOutput, sessionId }
 */
import { broadcast } from '../websocket.js';
import { generatePlan } from './planner.js';
import { compilePlan } from './compiler.js';
import { executeFlowCode, executeStepsDirect } from './executor.js';
import { createRuntime } from './runtime.js';
import { checkAndRefactor } from './refactor-check.js';

// 活跃的 flow AbortController 注册表
const activeFlows = new Map();

/**
 * 运行 Flow
 * @param {object} options
 * @param {string} options.requirement - 用户需求
 * @param {string} options.conversationId - 会话 ID
 * @param {Array} options.attachments - 附件
 * @param {Array} options.targetApps - 目标应用
 * @param {Array} options.targetSkills - 目标 Skills
 * @param {Array} options.targetStyles - 目标样式
 * @param {string|null} options.sessionId - Claude Code 会话 ID
 * @returns {object} { stdout, stderr, rawOutput, sessionId }
 */
export async function runFlow(options) {
  const { conversationId } = options;
  const abortController = new AbortController();
  activeFlows.set(conversationId, abortController);

  try {
    // ===== Phase 1: Plan =====
    broadcastPhase(conversationId, 'planning', '分析需求，生成流程计划...');

    let plan;
    try {
      plan = await generatePlan(options.requirement, {
        targetApps: options.targetApps,
        attachments: options.attachments
      });
    } catch (e) {
      console.error('[Flow] Plan 阶段失败，退化为直接调用:', e.message);
      return fallbackDirect(options);
    }

    // 广播 plan
    broadcast({
      type: 'flow_plan',
      conversationId,
      plan: {
        goal: plan.goal,
        steps: plan.steps.map(s => ({ id: s.id, description: s.description, type: s.type }))
      }
    });

    console.log(`[Flow] Plan: ${plan.goal} (${plan.steps.length} 步)`);

    // 创建 runtime context
    const ctx = createRuntime({
      ...options,
      abortController
    });

    // ===== Phase 2: Compile（仅复杂 plan） =====
    let flowCode = null;
    if (plan.steps.length > 2) {
      broadcastPhase(conversationId, 'compiling', '将流程计划编译为执行代码...');

      try {
        flowCode = await compilePlan(plan, conversationId);
      } catch (e) {
        console.warn('[Flow] Compile 阶段失败，使用直接执行模式:', e.message);
      }
    }

    // ===== Phase 3: Execute =====
    broadcastPhase(conversationId, 'executing', '执行流程...');

    try {
      if (flowCode) {
        await executeFlowCode(flowCode, ctx);
      } else {
        await executeStepsDirect(plan, ctx);
      }
    } catch (e) {
      // 部分步骤可能已完成，仍返回已有结果
      console.error(`[Flow] 执行中断: ${e.message}`);
      const partial = ctx._getAggregatedResult();
      if (partial.stdout) {
        return partial; // 有部分结果，返回
      }
      throw e; // 完全没有结果，抛出
    }

    // ===== Phase 4: Refactor Check（兜底拆分超大文件） =====
    broadcastPhase(conversationId, 'refactor-check', '检测超大文件...');
    try {
      await checkAndRefactor(ctx);
    } catch (e) {
      console.warn(`[Flow] 重构检查失败（不影响主流程）: ${e.message}`);
    }

    broadcastPhase(conversationId, 'completed', '流程执行完成');
    return ctx._getAggregatedResult();

  } finally {
    activeFlows.delete(conversationId);
  }
}

/**
 * 中止正在执行的 Flow
 * @returns {boolean} 是否找到并中止了 flow
 */
export function abortFlow(conversationId) {
  const controller = activeFlows.get(conversationId);
  if (controller) {
    controller.abort();
    activeFlows.delete(conversationId);
    return true;
  }
  return false;
}

/**
 * 广播 flow 阶段变化
 */
function broadcastPhase(conversationId, phase, message) {
  console.log(`[Flow:${conversationId}] Phase: ${phase} — ${message}`);
  broadcast({
    type: 'flow_phase',
    conversationId,
    phase,
    message
  });
}

/**
 * Fallback：直接用 callClaudeCode
 */
async function fallbackDirect(options) {
  const { callClaudeCode } = await import('../claude.js');
  return callClaudeCode(
    options.requirement,
    options.conversationId,
    options.attachments || [],
    options.targetApps || [],
    options.targetSkills || [],
    options.sessionId,
    options.targetStyles || []
  );
}
