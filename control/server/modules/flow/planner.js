/**
 * Flow Planner — 使用 LLM (默认 GPT-5.4) 分析用户需求，生成流程 Plan JSON
 */
import { callLlm, isLlmConfigured } from '../llm.js';
import { sqliteDb } from '../sqlite.js';
import { getTemplatesSummary } from './templates.js';

const DEFAULT_PLANNER_MODEL = 'openai/gpt-5.4';

/**
 * 获取 flow 配置
 */
export function getFlowConfig() {
  try {
    const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'flowConfig'").get();
    if (row) return JSON.parse(row.value);
  } catch {}
  return { enabled: false, plannerModel: DEFAULT_PLANNER_MODEL };
}

const PLANNER_SYSTEM_PROMPT = `你是一个任务分解专家。你的职责是将用户的需求分解为多个可执行的步骤（Plan），每个步骤由 Claude Code 独立执行。

【项目结构】
- app/frontend/ : Vue 3 前端应用（Tailwind CSS 4，端口 5174）
- app/server/   : Node.js + Express 后端（端口 3001）
- .claude/skills/ : Skills 配置目录

【可用模板】
${getTemplatesSummary()}

【输出格式】
你必须且只能输出一个 JSON 对象，不要输出其他任何内容。格式如下：
{
  "goal": "一句话描述最终目标",
  "templateUsed": "模板名称或null",
  "steps": [
    {
      "id": "s1",
      "type": "claude",
      "description": "步骤描述（中文，简短）",
      "prompt": "给 Claude Code 的详细指令（包含具体文件路径、代码要求等）"
    }
  ]
}

【默认产物结构（硬性约定，step.prompt 中必须按此路径下发指令）】
前端新页面 → 源码文件夹 app/frontend/src/views/xxx/，包含:
  index.vue（入口 + 路由心跳）、components/（子组件）、composables/（use*.js）、api.js
后端新模块 → 源码文件夹 app/server/routes/xxx/，包含:
  index.js（router 入口）、handlers/（按子资源拆分）、service.js（纯业务逻辑）
仅在功能极简（<50 行）时允许单文件。这样可从源头避免超大文件，减少后续重构。

【规则】
1. 每个步骤只做一件聚焦的事（创建一个文件/修改一个文件/安装一个依赖等）
2. step.prompt 必须具体且自包含：包含确切的文件路径、具体的代码要求
3. step.type 可以是 "claude"（调用 Claude Code）或 "validate"（验证上一步结果）
4. 简单需求（纯问答、单文件修改）返回 1 步 plan
5. 复杂需求（创建应用、多文件修改）参考模板分解为 3-6 步，按上述文件夹结构逐文件创建
6. 步骤不超过 8 个
7. prompt 中用相对路径（app/frontend/...、app/server/...）
8. prompt 中严禁使用 localhost，API 调用用相对路径 fetch('/api/xxx')`;

/**
 * 使用 LLM 生成 Plan
 * @param {string} requirement - 用户需求
 * @param {object} context - 额外上下文（附件、目标应用等）
 * @returns {object} Plan JSON
 */
export async function generatePlan(requirement, context = {}) {
  if (!isLlmConfigured()) {
    return createFallbackPlan(requirement);
  }

  const config = getFlowConfig();
  const model = config.plannerModel || DEFAULT_PLANNER_MODEL;

  let userPrompt = `用户需求：${requirement}`;
  if (context.targetApps?.length) {
    userPrompt += `\n目标应用：${context.targetApps.map(a => `${a.title}(${a.route_path})`).join(', ')}`;
  }
  if (context.attachments?.length) {
    userPrompt += `\n附件：${context.attachments.map(f => f.name).join(', ')}`;
  }

  try {
    console.log(`[Flow:Planner] 使用 ${model} 生成 Plan...`);
    const result = await callLlm([
      { role: 'system', content: PLANNER_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt }
    ], model, { temperature: 0.2, max_tokens: 4096 });

    const plan = parsePlanJSON(result);
    console.log(`[Flow:Planner] Plan 生成完成: ${plan.steps.length} 步`);
    return plan;
  } catch (e) {
    console.error('[Flow:Planner] Plan 生成失败:', e.message);
    return createFallbackPlan(requirement);
  }
}

/**
 * 从 LLM 输出中提取 JSON
 */
function parsePlanJSON(raw) {
  // 去掉 markdown 代码围栏
  let cleaned = raw.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();

  // 尝试直接解析
  try {
    const plan = JSON.parse(cleaned);
    return validatePlan(plan);
  } catch {}

  // 尝试提取 JSON 块
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const plan = JSON.parse(jsonMatch[0]);
      return validatePlan(plan);
    } catch {}
  }

  throw new Error('无法解析 Plan JSON');
}

/**
 * 校验 Plan 结构
 */
function validatePlan(plan) {
  if (!plan.steps || !Array.isArray(plan.steps) || plan.steps.length === 0) {
    throw new Error('Plan 缺少 steps');
  }

  // 确保每个步骤有必需字段
  plan.steps = plan.steps.map((step, i) => ({
    id: step.id || `s${i + 1}`,
    type: step.type || 'claude',
    description: step.description || `步骤 ${i + 1}`,
    prompt: step.prompt || '',
    dependsOn: step.dependsOn || []
  }));

  // 限制步骤数
  if (plan.steps.length > 8) {
    plan.steps = plan.steps.slice(0, 8);
  }

  return plan;
}

/**
 * Fallback：无法使用 LLM 时，生成单步 Plan
 */
function createFallbackPlan(requirement) {
  return {
    goal: requirement.slice(0, 100),
    templateUsed: null,
    steps: [{
      id: 's1',
      type: 'claude',
      description: '执行需求',
      prompt: requirement
    }]
  };
}
