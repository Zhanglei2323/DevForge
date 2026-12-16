/**
 * Flow Refactor Check — Flow 执行完成后的代码体量兜底检查
 *
 * 逻辑：
 * 1. 对 /app/app 跑 `git status --porcelain`，收集本轮 Claude Code 改过/新增的文件
 * 2. 逐个读行数，挑出 > LINE_THRESHOLD 行的文件
 * 3. 若有超大文件，构造重构 prompt，再次调用 ctx.claude() 在同一会话里拆分
 *
 * 设计取舍：
 * - 不对提示词做复杂度分叉（那会让 system prompt 越长越臃肿）
 * - 让 Claude Code 按自然方式写，事后体量超标才触发二次重构
 * - 单次兜底，不递归（避免无限循环；真需要多轮由用户再发需求）
 */
import { execSync } from 'child_process';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, statSync, readFileSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 目标仓库目录：control/server/modules/flow -> 项目根 -> /app/app
const APP_DIR = resolve(__dirname, '../../../../app');

const LINE_THRESHOLD = 1000;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB 以上视为二进制/异常文件，跳过

/**
 * 收集本轮改过的文件（相对 /app/app 的路径）
 */
function listChangedFiles() {
  let output;
  try {
    output = execSync('git status --porcelain', {
      cwd: APP_DIR,
      encoding: 'utf8',
      timeout: 10000
    });
  } catch (e) {
    throw new Error(`git status 失败: ${e.message}`);
  }

  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      // git status --porcelain 格式: "XY path" 或 "?? path"
      const status = line.slice(0, 2);
      const path = line.slice(3).trim();
      return { path, status };
    })
    .filter((f) => !f.status.trim().startsWith('D')); // 排除删除
}

/**
 * 统计文件行数（跳过二进制/过大文件）
 */
function countLines(relPath) {
  const absPath = resolve(APP_DIR, relPath);
  if (!existsSync(absPath)) return null;

  try {
    const stat = statSync(absPath);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_FILE_SIZE_BYTES) return null;

    const content = readFileSync(absPath, 'utf8');
    return content.split('\n').length;
  } catch {
    return null;
  }
}

/**
 * 构造二次调用 Claude Code 的重构 prompt
 */
function buildRefactorPrompt(oversized) {
  const fileList = oversized
    .map((f) => `  - ${f.path}（${f.lines} 行）`)
    .join('\n');

  return `【代码体量兜底检查 — 幂等重构】
本轮变更产生了以下单文件超过 ${LINE_THRESHOLD} 行，违反单一职责原则，需要拆分：

${fileList}

⚠️ 【最高优先级：幂等！幂等！再幂等！】
本任务必须严格幂等。幂等的定义：
- 对同一组输入文件运行本重构指令 N 次，结果必须与运行 1 次完全一致
- 第二次运行时必须检测到"已经是目标结构"并产生 0 个文件变更
- 每一步操作前必须先"检查目标状态是否已达成"，是则跳过该步骤

具体幂等规则（每一条都必须在动手前用 Read/Glob 工具验证）：
【R1】目标路径已是文件夹结构 → 不要重命名、不要移动
  · 若 app/frontend/src/views/xxx/index.vue 已存在 → 不要把其它 XxxPage.vue 搬过来覆盖
  · 若 app/server/routes/xxx/index.js 已存在 → 不要再动原文件路径
  · 只在目标目录不存在或不完整时才创建

【R2】同名 composable / handler / service 已存在 → 复用，不要新建重名
  · 拆分前先 glob 目标目录下已有文件
  · 已存在同名函数 / 已存在同职责文件 → 合并进去或跳过，不要制造 useXxx2.js、handlers/list-v2.js

【R3】import 路径已正确 → 不要再改
  · app/frontend/src/router/index.js 中 component 已指向 views/xxx/index.vue → 跳过
  · app/server/index.js 中 import 已指向 routes/xxx/index.js → 跳过

【R4】文件已 < ${LINE_THRESHOLD} 行 → 跳过
  · 重新 wc -l 每个目标文件；若已达标则从清单中剔除
  · 不要为了"看起来更整齐"而进一步拆分已达标的文件

【R5】不新增任何功能、不改变任何行为
  · 重构 = 搬动代码 + 改 import 路径 + 删旧文件
  · 不引入新依赖、不改公共 API 签名、不改数据结构、不调整默认值

【重构模式 — 仅在幂等规则允许时执行】

1. Vue 页面（位于 app/frontend/src/views/ 下的单 .vue 文件）→ 源码文件夹：
   - app/frontend/src/views/XxxPage.vue → app/frontend/src/views/xxx/index.vue
   - 子组件拆到 app/frontend/src/views/xxx/components/
   - 状态与副作用拆到 app/frontend/src/views/xxx/composables/（use*.js）
   - 后端接口调用集中到 app/frontend/src/views/xxx/api.js
   - 路由 component 改为 () => import('../views/xxx/index.vue')
   - useHeartbeat、useCanvasBridge 只在 index.vue 调用，子组件不要重复调用

2. 后端路由（app/server/routes/xxx.js）→ 源码文件夹：
   - app/server/routes/xxx.js → app/server/routes/xxx/index.js
   - 按子资源拆到 app/server/routes/xxx/handlers/
   - 业务逻辑拆到 app/server/routes/xxx/service.js（纯函数，与 req/res 解耦）
   - app/server/index.js 中 import 更新为 './routes/xxx/index.js'，挂载方式不变

3. 其他超大文件 → 按功能拆为同目录下多个 < ${LINE_THRESHOLD} 行的小文件，对外 export 接口不变

【硬性约束】
- 仅重构上面列出的文件；不要触碰本次变更之外的其他代码
- 每个拆分后的新文件行数必须 < ${LINE_THRESHOLD}
- 完成拆分后删除原单文件，确保 import 路径全部更新，应用仍可运行
- 在 .TODO.md 中为每个原始超大文件建一项，子步骤包括 "已按 R1-R5 检查幂等"
- 如果所有文件都满足"已经是目标结构"的幂等条件（即本重构实际上是空操作），直接在 .TODO.md 中说明 "已是目标结构，无需重构" 并结束任务`;
}

/**
 * 主入口：在 flow 执行成功后调用
 * @param {object} ctx - flow runtime context（runtime.js::createRuntime 产物）
 * @returns {Promise<null|object>} 触发了重构则返回 ctx.claude 的结果；否则 null
 */
export async function checkAndRefactor(ctx) {
  if (!existsSync(APP_DIR)) {
    ctx.log('[refactor-check] /app/app 不存在，跳过');
    return null;
  }

  let changed;
  try {
    changed = listChangedFiles();
  } catch (e) {
    ctx.log(`[refactor-check] ${e.message}，跳过`);
    return null;
  }

  if (changed.length === 0) {
    ctx.log('[refactor-check] 无代码变更，跳过');
    return null;
  }

  const oversized = [];
  for (const f of changed) {
    const lines = countLines(f.path);
    if (lines !== null && lines > LINE_THRESHOLD) {
      oversized.push({ path: f.path, lines });
    }
  }

  if (oversized.length === 0) {
    ctx.log(
      `[refactor-check] 本轮变更 ${changed.length} 个文件，无超过 ${LINE_THRESHOLD} 行的文件，跳过重构`
    );
    return null;
  }

  ctx.log(
    `[refactor-check] 触发重构 — ${oversized.length} 个超大文件：${oversized
      .map((f) => `${f.path}(${f.lines}行)`)
      .join('、')}`
  );

  const prompt = buildRefactorPrompt(oversized);
  return await ctx.claude(prompt);
}
