/**
 * Flow Templates — 预定义流程模板
 * planner 在分析需求时参考这些模板，生成定制化的 Plan
 */

export const templates = {
  'create-app': {
    name: '创建应用',
    description: '创建完整应用（后端 routes/xxx/ 文件夹 + 前端 views/xxx/ 文件夹 + 路由注册 + 画布端口接入）',
    steps: [
      { type: 'claude', description: '创建后端源码文件夹', promptHint: '创建 app/server/routes/xxx/ 目录：index.js（router 入口）、handlers/（按子资源拆分）、service.js（纯业务逻辑），并在 app/server/index.js 中 import 注册' },
      { type: 'claude', description: '创建前端源码文件夹', promptHint: '创建 app/frontend/src/views/xxx/ 目录：index.vue（入口 + heartbeat + canvas-bridge）、components/（子组件）、composables/（use*.js）、api.js（后端接口封装）' },
      { type: 'claude', description: '注册前端路由', promptHint: '在 app/frontend/src/router/index.js 追加懒加载路由，component 指向 ../views/xxx/index.vue' },
      { type: 'claude', description: '代码检查与修正', promptHint: '检查所有新建文件：文件夹结构完整、每个文件 < 500 行、import 路径正确、API 用相对路径、画布端口声明完整' }
    ]
  },

  'code-review': {
    name: '代码审查',
    description: '分析代码 → 提出改进建议 → 应用修复',
    steps: [
      { type: 'claude', description: '分析代码问题', promptHint: '阅读目标代码，列出潜在问题（安全、性能、可维护性）' },
      { type: 'claude', description: '应用修复', promptHint: '根据上一步分析结果，逐一修复代码问题' },
      { type: 'validate', description: '验证修复', promptHint: '确认修复后的代码无语法错误，逻辑一致' }
    ]
  },

  'multi-file-edit': {
    name: '多文件编辑',
    description: '分析影响范围 → 逐文件修改 → 一致性校验',
    steps: [
      { type: 'claude', description: '分析影响范围', promptHint: '确定需要修改的所有文件列表及每个文件的修改内容' },
      { type: 'claude', description: '执行修改', promptHint: '按计划逐一修改文件' },
      { type: 'validate', description: '一致性校验', promptHint: '检查所有修改的文件之间接口一致、import 正确' }
    ]
  },

  'fix-bug': {
    name: '修复Bug',
    description: '定位问题 → 修复 → 验证',
    steps: [
      { type: 'claude', description: '定位问题根因', promptHint: '阅读相关代码和错误信息，找到根本原因' },
      { type: 'claude', description: '实施修复', promptHint: '修复代码，确保不引入新问题' },
      { type: 'validate', description: '验证修复', promptHint: '检查修复是否完整，是否有边界情况遗漏' }
    ]
  }
};

/**
 * 生成模板摘要，供 planner 提示词使用
 */
export function getTemplatesSummary() {
  return Object.entries(templates).map(([id, t]) =>
    `- ${id}: ${t.description}（${t.steps.length}步: ${t.steps.map(s => s.description).join(' → ')}）`
  ).join('\n');
}
