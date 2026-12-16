/**
 * Flow Compiler — 使用 Claude Code 将 Plan JSON 转化为可执行 JS 代码
 *
 * 对于简单 plan（1-2步），跳过编译直接返回 null
 */
import { callClaudeCode } from '../claude.js';

const COMPILER_PROMPT_TEMPLATE = `你是一个代码生成器。将以下 Plan JSON 转化为一个 async 函数体（JavaScript），这个函数体在 ctx 上下文中执行。

【ctx API】
- await ctx.claude(prompt: string) → { stdout, stderr, sessionId }  // 调用 Claude Code
- ctx.step(id: string, description: string)  // 标记步骤开始
- ctx.complete(id: string)                   // 标记步骤完成
- ctx.fail(id: string, error: Error)         // 标记步骤失败
- ctx.log(message: string)                   // 输出日志
- ctx.readFile(path: string) → string        // 读取文件
- ctx.writeFile(path: string, content: string) // 写入文件
- ctx.requirement: string                     // 原始用户需求
- ctx.conversationId: string                  // 会话 ID
- ctx.aborted: boolean                        // 是否已取消

【Plan JSON】
PLAN_PLACEHOLDER

【要求】
1. 只输出函数体代码，不要输出 function 声明、export、markdown 围栏
2. 每个步骤用 ctx.step() / ctx.complete() / ctx.fail() 包裹
3. 使用 try/catch 处理每步错误，失败时调用 ctx.fail() 并 throw
4. 在每步开始前检查 ctx.aborted
5. 代码精简，不要添加多余的注释和日志
6. 可以使用上一步的结果（r1.stdout）来影响后续步骤的 prompt`;

/**
 * 将 Plan 编译为 JS 代码
 * @param {object} plan - Plan JSON
 * @param {string} conversationId - 会话 ID
 * @returns {string|null} JS 代码，或 null（简单 plan 不需要编译）
 */
export async function compilePlan(plan, conversationId) {
  // 简单 plan 不需要编译
  if (plan.steps.length <= 2) {
    console.log('[Flow:Compiler] 简单 plan，跳过编译');
    return null;
  }

  const prompt = COMPILER_PROMPT_TEMPLATE.replace('PLAN_PLACEHOLDER', JSON.stringify(plan, null, 2));

  try {
    console.log('[Flow:Compiler] 编译 plan 为 JS 代码...');
    const result = await callClaudeCode(prompt, conversationId, [], [], [], null, []);

    const code = extractCode(result.stdout);
    if (!code) {
      console.warn('[Flow:Compiler] 未能提取有效代码');
      return null;
    }

    // 基本校验：代码中应该包含 ctx.
    if (!code.includes('ctx.')) {
      console.warn('[Flow:Compiler] 代码不含 ctx 调用，疑似无效');
      return null;
    }

    console.log(`[Flow:Compiler] 编译完成，代码长度: ${code.length}`);
    return code;
  } catch (e) {
    console.error('[Flow:Compiler] 编译失败:', e.message);
    return null;
  }
}

/**
 * 从 Claude 输出中提取纯 JS 代码
 */
function extractCode(output) {
  if (!output) return null;

  // 尝试提取 markdown 代码块中的 JS
  const codeBlockMatch = output.match(/```(?:javascript|js)?\n([\s\S]*?)\n```/);
  if (codeBlockMatch) return codeBlockMatch[1].trim();

  // 如果输出本身就是代码（包含 ctx.step 等标记）
  if (output.includes('ctx.step') || output.includes('ctx.claude')) {
    // 去掉开头可能的解释性文字
    const lines = output.split('\n');
    const codeStart = lines.findIndex(l => l.includes('ctx.') || l.trim().startsWith('if') || l.trim().startsWith('const') || l.trim().startsWith('let') || l.trim().startsWith('try'));
    if (codeStart >= 0) {
      return lines.slice(codeStart).join('\n').trim();
    }
    return output.trim();
  }

  return null;
}
