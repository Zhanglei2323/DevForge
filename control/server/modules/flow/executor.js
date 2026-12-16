/**
 * Flow Executor — 执行编译后的 JS 代码或直接按 Plan 步骤顺序执行
 */
import vm from 'vm';

/**
 * 执行编译后的 flow JS 代码
 * @param {string} flowCode - async 函数体代码
 * @param {object} ctx - runtime context
 * @param {number} timeout - 超时时间（毫秒）
 */
export async function executeFlowCode(flowCode, ctx, timeout = 600000) {
  const sandbox = {
    ctx,
    console: {
      log: (...args) => ctx.log(args.join(' ')),
      error: (...args) => ctx.log('[ERROR] ' + args.join(' ')),
      warn: (...args) => ctx.log('[WARN] ' + args.join(' '))
    },
    Promise,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    JSON,
    Date,
    Error,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Map,
    Set,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    isFinite
  };

  const wrappedCode = `
(async function flow(ctx) {
${flowCode}
})(ctx)
  `.trim();

  const vmContext = vm.createContext(sandbox);
  const script = new vm.Script(wrappedCode, {
    filename: 'flow.js',
    timeout: timeout
  });

  await script.runInContext(vmContext);
}

/**
 * 直接按 Plan 步骤顺序执行（无需编译，用于简单 plan 或编译失败时的降级）
 * @param {object} plan - Plan JSON
 * @param {object} ctx - runtime context
 */
export async function executeStepsDirect(plan, ctx) {
  for (const step of plan.steps) {
    if (ctx.aborted) throw new Error('Flow 已被用户取消');

    ctx.step(step.id, step.description);

    try {
      if (step.type === 'validate') {
        // validate 步骤也使用 Claude Code，但 prompt 前缀加上验证指令
        await ctx.claude(`请检查并验证：${step.prompt}\n如果发现问题，直接修复。`);
      } else {
        await ctx.claude(step.prompt);
      }
      ctx.complete(step.id);
    } catch (e) {
      ctx.fail(step.id, e);
      throw e;
    }
  }
}
