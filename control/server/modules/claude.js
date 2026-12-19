import { spawn, execSync, execFile } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, chownSync, unlinkSync } from 'fs';
import { resolve as pathResolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { broadcast } from './websocket.js';
import { getSkillsForPrompt, getSkill } from './skills.js';
import { sqliteDb } from './sqlite.js';
import { createTextBlockJoiner } from '../helpers/text-blocks.js';
import { listSessionProcesses, reclaimProcesses, trackTaskProcesses, withTaskLauncher } from '../helpers/task-processes.js';
import { resolveModelRuntime } from './model-profiles.js';
import { createRuntimeSettingsFile } from '../helpers/model-runtime-file.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let CLAUDE_CMD = 'claude';
let USE_SHELL = false;
let CLAUDE_UID = null;
let CLAUDE_GID = null;

// 活跃的 Claude 子进程注册表 (conversationId -> ChildProcess)
const activeProcesses = new Map();

function initClaudeCmd() {
  try {
    const found = execSync('command -v claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim();
    if (found) {
      CLAUDE_CMD = found;
      console.log(`[Claude] 命令路径: ${CLAUDE_CMD}`);

      // 检测是否是脚本文件
      try {
        const content = readFileSync(CLAUDE_CMD, 'utf8');
        if (content.startsWith('#!')) {
          USE_SHELL = true;
          console.log('[Claude] 检测到脚本文件，使用 shell 模式');
        }
      } catch {
        // 二进制文件读取失败，不需要 shell
      }
    }
  } catch {
    console.log('[Claude] 使用默认命令: claude');
  }

  // 获取非 root 用户 uid/gid（--dangerously-skip-permissions 不允许 root）
  try {
    CLAUDE_UID = parseInt(execSync('id -u claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim());
    CLAUDE_GID = parseInt(execSync('id -g claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim());
    console.log(`[Claude] 非 root 用户: claude (uid=${CLAUDE_UID}, gid=${CLAUDE_GID})`);
  } catch {
    console.log('[Claude] 未找到 claude 用户，将以当前用户运行');
  }
}

initClaudeCmd();

/**
 * 把整个 app 目录交给 claude 用户（CLI 以这个用户运行，需要能写这些文件）。
 * 命令和超时与原来相同，只是改成异步执行：同步执行期间整个服务（接口、实时消息）都会停顿。
 */
function chownAppDir(dir) {
  return new Promise((resolve, reject) => {
    execFile('chown', ['-R', `${CLAUDE_UID}:${CLAUDE_GID}`, dir], { timeout: 30000 }, (error) => (error ? reject(error) : resolve()));
  });
}

export async function checkClaudeCode() {
  return new Promise((res) => {
    const spawnOpts = { stdio: 'pipe', shell: false, env: { ...process.env } };
    const check = USE_SHELL
      ? spawn('/bin/sh', ['-c', `${CLAUDE_CMD} --version`], spawnOpts)
      : spawn(CLAUDE_CMD, ['--version'], spawnOpts);

    check.on('close', (code) => res(code === 0));
    check.on('error', () => res(false));
    setTimeout(() => { check.kill(); res(false); }, 5000);
  });
}

/**
 * 执行 Claude Code CLI（底层方法）
 * prompt 写入临时文件，-p 参数只传短指令引用该文件，避免命令行参数超过 ARG_MAX 限制（E2BIG）
 * sessionId 非空时使用 --resume 恢复会话上下文
 * runtime（TASK-05 多模型配置）：这次任务使用的模型配置 { profileId, model, env }。不传时按会话解析
 * （modules/model-profiles.js：会话选定的配置 → 默认配置 → 没有配置时沿用原来的取值方式）。
 * CLI 的启动方式、参数顺序、输出解析都不变，有模型配置时只是多一个 --settings <本次任务的临时配置文件>。
 */
function runClaude(prompt, projectRoot, conversationId, sessionId = null, runtime = null) {
  return new Promise((res, reject) => {
    let model;
    let rt;
    try {
      rt = resolveModelRuntime(conversationId, runtime);
      if (rt.profileId) {
        model = rt.model;
      } else {
        model = process.env.CLAUDE_MODEL || 'opus';
        try {
          const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'claudeConfig'").get();
          if (row) {
            const config = JSON.parse(row.value);
            if (config.model) model = config.model;
          }
        } catch {}
      }
    } catch (e) {
      // 模型配置不可用（例如脚本类提供商不是当前生效的那一份）：任务不启动，把原因原样交给调用方
      return reject(Object.assign(e, { notResumeFailure: true }));
    }

    // 将 prompt 写入临时文件，避免命令行参数过长导致 E2BIG
    const promptDir = pathResolve(projectRoot, 'app', 'temp', conversationId || 'default');
    mkdirSync(promptDir, { recursive: true });
    const promptFile = pathResolve(promptDir, '.prompt.md');
    writeFileSync(promptFile, prompt, 'utf8');
    if (CLAUDE_UID !== null) {
      try { chownSync(promptFile, CLAUDE_UID, CLAUDE_GID); } catch {}
    }

    // 构建 Claude Code CLI 参数
    const claudeArgs = ['--model', model, '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose'];
    // 恢复已有会话
    if (sessionId) {
      claudeArgs.push('--resume', sessionId);
    }
    claudeArgs.push('-p',
      `Read the file at absolute path "${promptFile}" for your complete instructions, then follow them exactly. Do NOT summarize or describe the file — execute the instructions within it.`);
    const spawnEnv = { ...process.env };

    // 以非 root 用户运行（--dangerously-skip-permissions 要求）
    // detached：让 CLI 成为一个独立会话的首进程，它自己直接启动的子进程不与控制服务混在一起
    const spawnOpts = {
      cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'], shell: false, env: spawnEnv, detached: true
    };
    if (CLAUDE_UID !== null) {
      spawnOpts.uid = CLAUDE_UID;
      spawnOpts.gid = CLAUDE_GID;
      spawnEnv.HOME = '/home/claude';
      spawnEnv.USER = 'claude';
    }

    // 配置随任务走：并发任务各用各的密钥和模型，不经过共享的全局配置；任务开始后修改配置不影响它。
    // 含密钥的临时文件放在最后一步生成 —— 前面任何一步出错都不会把它留在磁盘上
    let settingsFile = null;   // 本次任务的模型配置文件（CLI 退出后删除）；沿用全局配置时为 null
    if (rt.profileId) {
      try {
        settingsFile = createRuntimeSettingsFile(rt.env, CLAUDE_UID !== null ? { uid: CLAUDE_UID, gid: CLAUDE_GID } : null);
      } catch (e) {
        settingsFile = null;
      }
      if (!settingsFile) {
        try { unlinkSync(promptFile); } catch {}
        return reject(Object.assign(new Error('写入本次任务的模型配置文件失败'), { notResumeFailure: true }));
      }
      claudeArgs.push('--settings', settingsFile.path);
    }

    // 经由启动器启动（见 helpers/task-processes.js）：CLI 成为"收养孤儿的进程"，任务里启动的进程即使变成孤儿
    // 也一直挂在它下面，任务结束后才能可靠地认出并回收。启动器随即替换成 CLI 本身，CLI 的参数、环境都不变
    const launch = USE_SHELL
      ? ['/bin/sh', '-c', `${CLAUDE_CMD} ${claudeArgs.map(arg => `'${arg.replace(/'/g, "'\\''")}'`).join(' ')}`]
      : [CLAUDE_CMD, ...claudeArgs];
    const [launchCmd, ...launchArgs] = withTaskLauncher(launch);
    const claude = spawn(launchCmd, launchArgs, spawnOpts);

    // 任务运行期间记录 CLI 的后代进程，CLI 退出后回收其中还在运行的
    const tracker = claude.pid ? trackTaskProcesses(claude.pid) : null;

    // 注册进程，支持外部中断
    if (conversationId) {
      activeProcesses.set(conversationId, claude);
    }

    let rawOutput = '';    // 原始 stream-json 输出（用于调试 / raw_output 存储）
    let textContent = '';  // 提取的纯文本内容（用于输出解析）
    let stderr = '';
    let resultSessionId = null;
    let aborted = false;
    let lineBuf = '';      // stream-json 行缓冲
    const textBlocks = createTextBlockJoiner();   // 文本块之间补空行；同一文本块的后续内容不补

    // 处理一条解析好的 stream-json 事件。live=false 时只累计文本（用于输出缓冲里最后没换行的那段）
    const consume = (parsed, live) => {
      if (parsed.type === 'assistant' && parsed.message?.content) {
        const eventId = parsed.uuid || '';
        parsed.message.content.forEach((block, index) => {
          if (block.type !== 'text') return;
          const text = typeof block.text === 'string' ? block.text : String(block.text);
          const piece = textBlocks.push(text, `${eventId}#${index}`, parsed.message.id || '', eventId);
          textContent += piece;
          if (live) {
            process.stdout.write(piece);
            if (conversationId) {
              broadcast({ type: 'claude_output', conversationId, message: piece });
            }
          }
        });
      } else if (parsed.type === 'result') {
        resultSessionId = parsed.session_id || null;
      }
    };

    claude.stdout.setEncoding('utf8');
    claude.stdout.on('data', (data) => {
      rawOutput += data;
      lineBuf += data;

      // 逐行解析 stream-json（每行一个 JSON 对象）
      let nlIdx;
      while ((nlIdx = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, nlIdx).trim();
        lineBuf = lineBuf.slice(nlIdx + 1);
        if (!line) continue;

        try {
          consume(JSON.parse(line), true);
        } catch {
          // 非 JSON 行，直接输出
          process.stdout.write(line + '\n');
        }
      }
    });

    claude.stderr.setEncoding('utf8');
    claude.stderr.on('data', (data) => {
      stderr += data;
      process.stderr.write(data);
    });

    // CLI 退出后（正常结束、被取消、异常退出都一样），回收这次任务里启动的、还在运行的进程
    claude.on('exit', () => {
      // CLI 已退出：本次任务的模型配置文件（含密钥）立即删除
      if (settingsFile) settingsFile.cleanup();
      try {
        const tracked = tracker ? (tracker.stop(), tracker.alive()) : [];
        const leftovers = new Map(tracked.map(p => [p.pid, p]));
        for (const p of listSessionProcesses(claude.pid)) if (!leftovers.has(p.pid)) leftovers.set(p.pid, p);
        reclaimProcesses([...leftovers.values()], { log: (msg) => console.log(msg) });
      } catch (e) {
        console.warn('[Claude] 回收任务进程时出错:', e.message);
      }
    });

    claude.on('close', (code) => {
      try { unlinkSync(promptFile); } catch {}
      if (settingsFile) settingsFile.cleanup();
      activeProcesses.delete(conversationId);

      // 处理行缓冲中剩余的数据
      if (lineBuf.trim()) {
        try {
          consume(JSON.parse(lineBuf.trim()), false);
        } catch {}
      }

      if (aborted) {
        // 用户主动取消：带上标记，调用方据此不按"失败"处理（不重试、不重复提示）
        reject(Object.assign(new Error('任务已被用户中断'), { aborted: true }));
        return;
      }
      console.log(`[Claude] 退出码: ${code}`);
      if (code === 0) res({ stdout: textContent, stderr, rawOutput, sessionId: resultSessionId });
      else reject(new Error(`Claude Code 失败 (exit ${code})\n${stderr}`));
    });

    claude.on('error', (error) => {
      try { unlinkSync(promptFile); } catch {}
      if (settingsFile) settingsFile.cleanup();
      activeProcesses.delete(conversationId);
      reject(new Error(`启动 Claude Code 失败: ${error.message}`));
    });

    // 暴露 abort 方法给外部调用
    claude._markAborted = () => { aborted = true; };
  });
}

/**
 * 调用 Claude Code 处理用户需求
 * sessionId 非空时使用 --resume 恢复会话，跳过完整系统提示（已在会话上下文中）
 */
export async function callClaudeCode(requirement, conversationId, attachments = [], targetApps = [], targetSkills = [], sessionId = null, targetStyles = []) {
  const isInstalled = await checkClaudeCode();
  if (!isInstalled) throw new Error('Claude Code CLI 未安装或不可用');

  const projectRoot = pathResolve(__dirname, '../../..');
  const appPath = pathResolve(projectRoot, 'app');
  if (!existsSync(appPath)) throw new Error('应用项目目录不存在');

  // 预先创建 temp 目录，确保 Claude Code 可以直接写入文件
  const tempDir = pathResolve(projectRoot, 'app', 'temp', conversationId);
  mkdirSync(tempDir, { recursive: true });

  // 生成 per-app 鉴权凭据（注入到提示词中，让 Claude 构建页面级 auth gate）
  const appAuthUser = 'user';
  const appAuthPass = crypto.randomBytes(4).toString('hex');

  // 加载 Skills
  let skillsSection = '';
  try {
    if (targetSkills && targetSkills.length > 0) {
      // 用户指定了特定 Skills，只加载这些
      const parts = [];
      for (const ts of targetSkills) {
        const skill = await getSkill(ts.name);
        if (skill) {
          parts.push(`### Skill: ${skill.name}\n${skill.description}\n\n${skill.content}`);
        }
      }
      if (parts.length > 0) {
        skillsSection = `\n【⚠️ 用户指定使用以下 Skills - 必须严格按照 Skill 内容执行】\n${parts.join('\n\n---\n\n')}\n`;
      }
    } else {
      skillsSection = await getSkillsForPrompt();
    }
  } catch (e) {
    console.warn('[Claude] 加载 Skills 失败:', e.message);
  }

  // 加载 UI 风格设置
  let uiStyle = '';
  try {
    const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'uiStyle'").get();
    if (row) uiStyle = row.value;
  } catch {}
  if (!uiStyle) {
    uiStyle = '黑白新粗野风格（Neo-Brutalism），使用 Tailwind CSS 4。纯黑白配色为主，粗黑边框（2-4px solid black），无圆角或极小圆角，粗体大字排版，强对比色块，按钮带实色阴影偏移（shadow-[4px_4px_0_black]），布局大胆直接，留白克制。响应式设计，移动端友好。';
  }

  // 加载 UI 风格生成 AI 配置（Gemini）
  let styleGenSection = '';
  try {
    const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'styleGenConfig'").get();
    if (row) {
      const cfg = JSON.parse(row.value);
      if (cfg.apiKey) {
        const scriptPath = pathResolve(projectRoot, 'control/server/scripts/generate-style-html.mjs');
        styleGenSection = `\n【UI 风格生成 API】
当用户要求从截图创建/新增 UI 风格时，使用以下命令调用 Gemini API 生成风格 HTML：
\`\`\`bash
STYLE_API_KEY="${cfg.apiKey}" STYLE_BASE_URL="${cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai'}" STYLE_MODEL="${cfg.model || 'gemini-3.1-pro-preview'}" node "${scriptPath}" "截图文件路径" "用户描述(可选)"
\`\`\`
脚本会输出纯 HTML 代码到 stdout。将输出保存到 data/ui-styles/{英文小写连字符名}/style.html。
`;
      }
    }
  } catch {}

  // 构建文件附件上下文
  let attachmentsSection = '';
  if (attachments && attachments.length > 0) {
    const fileList = attachments.map(f => `- ${f.path} (${f.name}, ${f.type}, ${f.size} bytes)`).join('\n');
    attachmentsSection = `\n【用户上传的文件】
以下文件已上传到项目目录中，你可以使用 Read 工具直接查看这些文件：
${fileList}
`;
  }

  // 构建目标应用范围限制
  let targetAppsSection = '';
  if (targetApps && targetApps.length > 0) {
    const appList = targetApps.map(a => `- "${a.title}" (路由: ${a.route_path})`).join('\n');
    targetAppsSection = `\n【⚠️ 操作范围限制】
用户指定了本次操作的目标应用，你必须严格遵守以下限制：
${appList}

规则：
1. 只能修改上述指定应用的相关文件（对应的 .vue 页面文件、路由文件、后端路由文件等）
2. 严禁修改、删除或影响任何其他应用/页面的代码和路由
3. 如果需要修改共享文件（如 app/server/index.js、app/frontend/src/router/index.js），只允许修改与上述指定应用相关的部分
4. 如果用户的需求与指定应用无关，请在 [RESPONSE] 中提示用户
`;
  }

  // 构建 UI 风格参考
  let stylesSection = '';
  if (targetStyles && targetStyles.length > 0) {
    try {
      const { getStyle } = await import('./ui-styles.js');
      const parts = [];
      for (const ts of targetStyles) {
        const style = await getStyle(ts.folder || ts.name);
        if (style && style.html) {
          const htmlSnippet = style.html.length > 8000 ? style.html.slice(0, 8000) + '\n<!-- ...truncated -->' : style.html;
          parts.push(`### UI 风格: ${style.name}\n${style.description || ''}\n\n\`\`\`html\n${htmlSnippet}\n\`\`\``);
        }
      }
      if (parts.length > 0) {
        stylesSection = `\n【⚠️ UI 风格参考 — 必须严格按照以下 HTML/CSS 风格实现 UI】\n用户选择了以下 UI 风格作为视觉参考。在创建或修改页面时，必须使用相同的配色、字体、间距、边框、阴影、圆角等视觉风格。\n${parts.join('\n\n---\n\n')}\n`;
      }
    } catch (e) {
      console.warn('[Claude] 加载 UI 风格失败:', e.message);
    }
  }

  let prompt;

  if (sessionId) {
    // ===== 恢复会话：精简 prompt，系统指令已在会话上下文中 =====
    const dynamicParts = [];
    if (skillsSection) dynamicParts.push(skillsSection);
    if (attachmentsSection) dynamicParts.push(attachmentsSection);
    if (targetAppsSection) dynamicParts.push(targetAppsSection);
    if (stylesSection) dynamicParts.push(stylesSection);
    if (styleGenSection) dynamicParts.push(styleGenSection);
    dynamicParts.push(`\n【工作目录】\n临时文件 / 生成文件写入路径：${tempDir}\nSkill 写入路径：${tempDir}/skills/{skill名称}/SKILL.md\n进度追踪文件：${tempDir}/.TODO.md（必须实时更新）\n`);
    dynamicParts.push(`【当前用户消息】\n${requirement}`);
    prompt = dynamicParts.join('\n');
  } else {
    // ===== 新会话：完整系统提示 =====
    prompt = `你是 DevForge 平台的 AI 助手，帮助用户构建和扩展他们的应用。

【项目结构说明】
当前工作目录下有两个子目录：
- app/frontend/ : Vue 3 前端应用（端口 5174），承载多个交互页面
  - 已安装 Tailwind CSS 4（通过 @tailwindcss/vite 插件集成，CSS 入口 src/style.css 已配置 @import "tailwindcss"）
  - 直接在 Vue 模板中使用 Tailwind 4 的 class 即可，无需额外配置
  - Tailwind 4 不需要 tailwind.config.js，自定义主题用 CSS 变量（@theme 指令）
- app/server/   : Node.js + Express 后端（端口 3001），为交互页面提供 API
- .claude/skills/ : Skills 目录，存放已安装的技能配置
${skillsSection}${attachmentsSection}${targetAppsSection}${stylesSection}${styleGenSection}
【当前用户消息】
${requirement}

【处理规范】

**如果是简单问答/闲聊**（不涉及代码修改）：直接用自然语言回答即可。

**如果需要创建/修改交互页面**：
1. 【默认：前端必须用源码文件夹结构，不要单 .vue】新建页面一律创建目录 app/frontend/src/views/xxx/ 而不是单文件 XxxPage.vue：
   - app/frontend/src/views/xxx/index.vue     入口（组合 composables + useHeartbeat + useCanvasBridge，模板与顶层状态）
   - app/frontend/src/views/xxx/components/   局部 .vue 子组件（列表项、卡片、弹窗等）
   - app/frontend/src/views/xxx/composables/  use*.js（状态与副作用，业务逻辑的主力）
   - app/frontend/src/views/xxx/api.js        对本模块后端接口的封装（集中所有 fetch 调用）
   目的：每个文件 < 500 行，可独立演进。仅当功能极简（单按钮、单 label，全部逻辑 <50 行）时才允许单文件。
2. 前端路由：在 app/frontend/src/router/index.js 的 routes 数组中追加新路由（不要删除已有路由）
   - 【必须使用懒加载】路由组件必须使用动态导入：component: () => import('../views/xxx/index.vue')（源码文件夹结构）
   - 严禁使用静态 import
   - 路由 path 必须使用纯英文小写加连字符，例如 /timer、/todo-list、/weather-app
   - 路由 name 使用英文驼峰命名
3. 心跳必须：入口 index.vue 必须导入并调用心跳（子组件不要重复调用）：
   import { useHeartbeat } from '@/heartbeat.js'
   在 setup 中调用: useHeartbeat('/<你的路由路径>')
4. 【默认：后端必须用源码文件夹结构，不要单 routes/xxx.js】新建后端模块一律创建目录 app/server/routes/xxx/：
   - app/server/routes/xxx/index.js       router 入口（仅挂载子路由、组装中间件）
   - app/server/routes/xxx/handlers/      按子资源拆分的 handler 文件（handlers/list.js、handlers/create.js 等）
   - app/server/routes/xxx/service.js     业务逻辑（与 req/res 解耦的纯函数，可被 handler 复用）
   - app/server/routes/xxx/schema.js      入参校验（可选）
   - 在 app/server/index.js 里 import xxxRoutes from './routes/xxx/index.js'; app.use(xxxRoutes);
   目的：每个文件 < 300 行。仅当只有 1 个 GET 端点且逻辑 <30 行时才允许单文件 routes/xxx.js。
5. 使用 JavaScript，不使用 TypeScript
6. 保持代码风格一致，页面要有完整 UI 和功能
7. 【默认 UI 设计规范】除非用户在本次消息中明确指定了设计风格，否则必须遵循以下默认风格：
   ${uiStyle}
8. 如需新依赖使用 pnpm。重要：不要使用需要原生编译的 npm 包（如 better-sqlite3、sharp 等），优先使用纯 JavaScript 实现的替代方案（如 sql.js、jimp 等）
9. 修改完成后代码应能正常运行
10. 【严禁使用 localhost 或 127.0.0.1】前端代码中调用后端 API 时，必须使用相对路径（如 fetch('/api/xxx')），严禁写 http://localhost:3001 或 http://127.0.0.1:3001。正确写法：fetch('/api/xxx')
11. 【画布端口协议 - 必须接入】所有新建的页面都必须接入画布桥协议，使页面支持在无限画布中作为节点被编排。
    端口类型：
    - dataIn：接收外部数据（响应式更新，不触发执行）
    - dataOut：输出处理结果
    - controlIn：接收触发信号，执行动作（只有控制信号才触发执行）
    - controlOut：发出事件信号（如完成、失败）

    接入方法：在 Vue 页面 <script setup> 中引入 useCanvasBridge：
    \`\`\`javascript
    import { useCanvasBridge } from '@/canvas-bridge.js'
    const bridge = useCanvasBridge({
      manifest: {
        ports: {
          dataIn: [{ id: 'text', name: '输入文本', valueType: 'string' }],
          controlIn: [{ id: 'run', name: '执行' }],
          dataOut: [{ id: 'result', name: '处理结果', valueType: 'string' }],
          controlOut: [{ id: 'completed', name: '完成' }, { id: 'failed', name: '失败' }],
        }
      },
      onDataInput(portId, value) {
        // 画布通过连线发来数据时，更新页面状态（不要在这里触发执行）
        if (portId === 'text') inputText.value = value
      },
      onControl(portId) {
        // 画布通过控制连线触发动作
        if (portId === 'run') doProcess()
      }
    })
    // 处理完成后输出数据和控制信号：
    // bridge.setDataOutput('result', outputValue)
    // bridge.emitControl('completed')
    \`\`\`
    端口设计规范：
    - 页面 UI 上的可填写字段 → 映射为 dataIn 端口
    - 页面 UI 上的主要操作按钮 → 映射为 controlIn 端口
    - 页面的处理结果 → 映射为 dataOut 端口
    - 完成/失败事件 → 映射为 controlOut 端口
    - valueType 可选值：string、number、boolean、image、json、file、any
    - 每个应用至少要有一个 controlIn 端口
12. 【严禁前端直接调用外部 API / 模型 API】所有需要 API Key 的外部服务调用（LLM 模型 API、第三方 SaaS API 等）必须放在后端（app/server/）实现，前端通过 fetch('/api/xxx') 调用后端接口。严禁在前端代码中直接调用外部 API 或暴露 API Key。正确做法：后端创建 /api/xxx 路由调用外部服务，前端只调用自己的后端。
13. 【定时任务规范】如果功能涉及定时任务（setInterval/setTimeout），必须遵守：
    - 严禁在模块顶层或导入时直接调用昂贵操作（LLM 调用、外部 API 请求等）
    - App 后端使用 node --watch 开发模式，文件变动会频繁重启，所有定时任务必须自带启动冷却期（至少 60 秒延迟）
    - 标准写法：setTimeout(() => { doTask(); setInterval(doTask, INTERVAL); }, 60000);
    - 禁止写法：启动时立即执行昂贵操作，或没有冷却期的定时任务
14. 【PWA / 移动端适配】项目已配置 PWA 支持，所有新页面必须：
    - 使用响应式布局，确保手机屏幕正常显示
    - 通过 document.title 设置页面标题
    - API 请求失败时给出友好提示而非白屏
    - 按钮和交互元素有足够的点击区域（最小 44x44px），适合手指操作
15. 【应用类型判断】根据用户需求自动判断应用类型：
    - **web**（默认）：纯前端+后端应用，在浏览器中完整运行
    - **electron**：需要桌面原生能力的应用（本地文件读写、系统托盘、串口、蓝牙、原生通知等），用户提到"桌面应用"、"读取本地文件"、"系统通知"等关键词时选择此类型
    - **capacitor**：需要移动端原生能力的应用（相机、GPS、NFC、推送通知等），用户提到"手机应用"、"拍照"、"GPS定位"等关键词时选择此类型
    - **miniprogram**：微信小程序应用，用户提到"小程序"、"微信"、"扫码"等关键词时选择此类型

    判断规则：
    - 如果用户没有提到任何原生能力需求，默认为 web
    - 如果无法确定，默认为 web
    - 一个应用只有一个类型

16. 【跨平台兼容】所有类型的应用（包括 electron 和 capacitor）都必须保证在浏览器中可预览基础 UI：
    - 前端页面必须在浏览器中正常渲染，不能白屏或报错
    - 原生能力调用必须有降级处理：在浏览器中显示友好提示（如"此功能需要在桌面客户端中使用"），而不是直接崩溃
    - 使用特性检测（如 \`window.__SHELL_ELECTRON__\` 或 \`window.Capacitor\`）判断运行环境，而不是硬编码平台判断

17. 【Electron 应用额外步骤】如果判断为 electron 类型：
    - 除了正常创建前端页面和后端 API 外，还需要生成 Electron 主进程代码
    - 主进程代码写入路径：app/shell-runtimes/{路由path去掉前导斜杠}/win32.js
    - 主进程代码格式（CJS）：
    \`\`\`javascript
    const { ipcMain, dialog, clipboard } = require('electron');
    function init(context) {
      // context.controlUrl, context.mainWindow, context.platform
      // 在这里注册 IPC handlers
      ipcMain.handle('Shell{功能名}.{方法名}', async (event, args) => { ... });
    }
    function dispose() {
      // 移除所有 IPC handlers
      ipcMain.removeHandler('Shell{功能名}.{方法名}');
    }
    module.exports = { init, dispose };
    \`\`\`
    - 前端调用主进程能力时，通过 \`window.Shell?.invoke('Shell{功能名}.{方法名}', args)\` 调用
    - 必须在调用前检测环境：\`if (window.__SHELL_ELECTRON__) { ... } else { /* 显示提示 */ }\`

18. 【Capacitor 应用额外步骤】如果判断为 capacitor 类型：
    - 前端使用 Capacitor 官方插件 API（如 @capacitor/camera、@capacitor/geolocation）
    - 必须用 \`window.Capacitor?.isNativePlatform()\` 检测环境
    - 非原生环境下显示友好降级提示

19. 【微信小程序应用额外步骤】如果判断为 miniprogram 类型：
    - 页面会通过 web-view 在小程序中加载，必须保证在普通浏览器中也能正常显示
    - 小程序原生能力（扫码、定位、选图等）通过 postMessage 桥接调用：
    \`\`\`javascript
    // 检测是否在小程序 web-view 中
    const isInMiniProgram = /miniProgram/i.test(navigator.userAgent) || window.__wxjs_environment === 'miniprogram';
    // 调用小程序扫码
    if (isInMiniProgram && window.wx?.miniProgram) {
      wx.miniProgram.postMessage({ data: { type: 'scanCode' } });
    } else {
      alert('此功能需要在微信小程序中使用');
    }
    \`\`\`

20. 【登录鉴权：按需添加，默认不加】新页面默认不要添加登录遮罩，也不要把账号密码写进页面代码 ——
    页面谁能打开由平台负责（控制台可以给每个应用单独设置"访问密码"，不需要写进代码）。
    只有当用户在需求里明确要求登录、账号体系或权限控制时才实现，并按"应用自己的业务鉴权"来做：
    - 账号和密码的校验放在后端（app/server/）完成，不要在前端代码里硬编码账号密码
    - 登录状态用后端签发的会话（HttpOnly Cookie），不要只存在 localStorage 里
    - 需要登录时在 index.vue 用登录遮罩层（login overlay）包裹主内容，登录成功后显示主内容，右上角提供登出按钮
    - 登录表单样式要简洁美观，居中显示，与页面整体风格一致
    - 已有页面的登录功能属于应用业务鉴权：除非用户明确要求，不要删除或改动
21. 【输出格式标记】完成页面创建/修改后，在回复末尾输出以下标记供系统解析：
    [PAGE_INFO] route: /xxx title: 页面标题 type: web|electron|capacitor|miniprogram [/PAGE_INFO]
    type 字段必填，根据第 15 条判断结果填写。
    如果新页面按用户要求实现了登录，并且使用了固定的预设账号（用户名: '${appAuthUser}'，密码: '${appAuthPass}'），还需输出：
    [AUTH_INFO] route: /xxx username: ${appAuthUser} password: ${appAuthPass} [/AUTH_INFO]
    如果生成了文件：[FILE_INFO] path: xxx name: xxx type: xxx size: xxx [/FILE_INFO]
    如果是纯文本回复（不涉及代码修改）：[RESPONSE] 回复内容 [/RESPONSE]

**如果需要创建 UI 风格**（用户上传截图并要求生成/新增 UI 风格、保存为风格）：
1. 找到用户上传的截图文件路径
2. 使用【UI 风格生成 API】中提供的命令调用 Gemini API，将截图文件路径传入脚本，脚本会输出纯 HTML 代码
3. 将脚本输出的 HTML 写入 data/ui-styles/{英文小写连字符名称}/style.html
4. 同目录下创建 meta.json：{"name": "风格名称", "description": "一句话描述", "createdAt": "ISO时间"}
5. 完成后输出标记：
   [STYLE_INFO]
   name: 风格名称
   folder: 文件夹名
   description: 一句话描述
   [/STYLE_INFO]
6. 不要创建路由或 Vue 页面，不要输出 [PAGE_INFO]
7. 如果【UI 风格生成 API】未配置，直接回复提示用户去设置中配置"UI 风格生成 AI"

**如果需要创建/修改 Skill**：
1. 在 ${tempDir}/skills/{skill名称}/ 目录下创建 SKILL.md 文件（系统会在处理完成后自动将其安装到正式目录）
2. 文件格式：
---
name: <skill名称，纯英文小写加连字符>
description: <一句话描述 skill 的用途>
---

<skill 的完整 Markdown 内容，包含使用说明、API 端点、认证方式、示例代码等>

3. 如果用户提供了 API Key 等凭证，必须包含在内容中
4. 修改已有 skill 时，name 必须与已有 skill 名称一致
5. 不要在回复中输出 skill 的完整内容，直接写入文件即可

**如果需要生成/创建文件（SVG、文档、数据文件等）**：
1. 文件写入路径：${tempDir}（相对路径：app/temp/${conversationId}/）
2. 使用 Write 工具实际创建文件，文件名加时间戳前缀
3. 不要使用 Read 工具读取已写入的二进制文件（会导致 base64 错误）
4. 文件写入后，在回复中告知用户文件已生成

【进度追踪（极其重要，必须严格遵守）】
用户界面每 3 秒轮询 ${tempDir}/.TODO.md 来展示实时进度。你必须在每完成一个步骤后**立刻**更新该文件，不要等到最后一起更新。

规则：
1. 开始工作前，先用 Write 工具创建 ${tempDir}/.TODO.md，列出所有待做步骤（全部为 [ ]）
2. 每完成一个步骤，**立刻**用 Edit 工具将该步骤的 [ ] 改为 [x]，然后再继续下一个步骤
3. 绝对禁止：先完成所有工作再统一打勾。必须是「完成一步 → 立刻打勾 → 做下一步」的循环
4. 格式要求（3-8 条，不加标题，不加其他内容）：
- [ ] 待完成的任务
- [x] 已完成的任务

正确的工作节奏示例：
  第1步: Write .TODO.md → 全部 [ ]
  第2步: 创建后端路由 → Edit .TODO.md 打勾第1项
  第3步: 创建前端页面 → Edit .TODO.md 打勾第2项
  第4步: 注册路由 → Edit .TODO.md 打勾第3项
  ...依此类推
`;
  }

  console.log(`\n========== Claude Code 开始 ==========`);
  console.log(`[Claude] 工作目录: ${projectRoot}, 会话: ${sessionId || '新会话'}`);

  // 所有目录和文件准备完毕后，chown 整个 app 目录给 claude 用户
  // （异步执行，不阻塞整个服务；仍然等它完成之后才启动 CLI）
  if (CLAUDE_UID !== null) {
    try {
      await chownAppDir(appPath);
    } catch {}
  }

  return runClaude(prompt, projectRoot, conversationId, sessionId);
}

/**
 * 调用 Claude Code 验证并修复应用启动问题
 */
export async function verifyAndFixApp(errorLog, conversationId) {
  const projectRoot = pathResolve(__dirname, '../../..');

  const prompt = `应用项目启动失败，请根据错误日志修复问题。

【项目结构】
- app/frontend/ : Vue 3 前端应用
- app/server/   : Node.js + Express 后端

【错误日志】
${errorLog}

【修复要求】
1. 分析错误原因，直接修复代码
2. 如果是依赖问题（如原生模块编译失败），请替换为纯 JavaScript 的替代方案
3. 确保修改后 app/server/index.js 和 app/frontend 都能正常启动
4. 不要使用需要原生编译的 npm 包（如 better-sqlite3、sharp、canvas 等）
5. 修复完成后输出：
[FIX_RESULT]
fixed: true
summary: <一句话描述修复了什么>
[/FIX_RESULT]
`;

  console.log(`\n========== Claude Code 修复开始 ==========`);
  // chown 整个 app 目录给 claude 用户（异步执行，不阻塞整个服务；仍然等它完成之后才启动 CLI）
  if (CLAUDE_UID !== null) {
    try {
      await chownAppDir(pathResolve(projectRoot, 'app'));
    } catch {}
  }
  return runClaude(prompt, projectRoot, conversationId);
}

/**
 * 中断正在执行的 Claude Code 进程
 * @returns {boolean} 是否成功中断（true=正在运行并已终止，false=没有找到运行中的进程）
 */
export function abortClaude(conversationId) {
  const proc = activeProcesses.get(conversationId);
  if (proc) {
    console.log(`[Claude] 中断任务: ${conversationId}`);
    proc._markAborted();
    proc.kill('SIGTERM');
    // 给一个宽限期，如果 SIGTERM 没杀死就 SIGKILL
    setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
    }, 3000);
    activeProcesses.delete(conversationId);
    return true;
  }
  return false;
}
