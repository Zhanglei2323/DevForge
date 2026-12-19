import { readFileSync, existsSync, mkdirSync, copyFileSync, chownSync } from 'fs';
import { writeFile as fsWriteFile } from 'fs/promises';
import { execSync } from 'child_process';
import { homedir } from 'os';
import { join as pathJoin } from 'path';

/**
 * Claude CLI 的全局配置文件（TASK-05 起从 routes/settings.routes.js 原样挪到这里，供多模型模块与旧接口共用）。
 *
 * 说明：全局文件里的 env 块现在只与"默认模型配置"保持同步，用途是兼容 —— 回滚到旧镜像后旧代码仍然可用。
 * 日常任务不再依赖它：每个任务用自己的临时配置文件（见 helpers/model-runtime-file.js）。
 */

// 获取 claude 用户的 home 目录（Docker 环境）
function getClaudeUserHome() {
  try {
    const uid = parseInt(execSync('id -u claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim());
    return { home: '/home/claude', uid, gid: parseInt(execSync('id -g claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim()) };
  } catch {
    return null;
  }
}

// 写入 Claude CLI 配置文件
export async function writeClaudeCliConfig(envBlock) {
  const rootHome = homedir();

  // 写 ~/.claude.json (hasCompletedOnboarding)
  const claudeJsonPath = pathJoin(rootHome, '.claude.json');
  let claudeJson = {};
  try { if (existsSync(claudeJsonPath)) claudeJson = JSON.parse(readFileSync(claudeJsonPath, 'utf8')); } catch {}
  claudeJson.hasCompletedOnboarding = true;
  await fsWriteFile(claudeJsonPath, JSON.stringify(claudeJson, null, 2), 'utf8');

  // 写 ~/.claude/settings.json (env 块)
  const claudeDir = pathJoin(rootHome, '.claude');
  if (!existsSync(claudeDir)) mkdirSync(claudeDir, { recursive: true });
  const claudeSettingsPath = pathJoin(claudeDir, 'settings.json');
  let claudeSettings = {};
  try { if (existsSync(claudeSettingsPath)) claudeSettings = JSON.parse(readFileSync(claudeSettingsPath, 'utf8')); } catch {}
  claudeSettings.env = envBlock;
  await fsWriteFile(claudeSettingsPath, JSON.stringify(claudeSettings, null, 2), 'utf8');

  // 复制到 claude 用户（Docker 环境中 Claude CLI 以非 root 用户运行）
  const claudeUser = getClaudeUserHome();
  if (claudeUser) {
    const userClaudeDir = pathJoin(claudeUser.home, '.claude');
    if (!existsSync(userClaudeDir)) mkdirSync(userClaudeDir, { recursive: true });
    copyFileSync(claudeJsonPath, pathJoin(claudeUser.home, '.claude.json'));
    copyFileSync(claudeSettingsPath, pathJoin(userClaudeDir, 'settings.json'));
    try {
      chownSync(pathJoin(claudeUser.home, '.claude.json'), claudeUser.uid, claudeUser.gid);
      chownSync(userClaudeDir, claudeUser.uid, claudeUser.gid);
      chownSync(pathJoin(userClaudeDir, 'settings.json'), claudeUser.uid, claudeUser.gid);
    } catch {}
  }
}

// 执行外部配置脚本（智谱 / 代理模式）。
// 密钥通过环境变量交给脚本，不写在命令行里：命令行在脚本执行期间能被同容器的其他进程看到。
// 脚本的输出也不再直接进服务的标准错误（容器日志）：失败的输出只会进入报错信息，由调用方抹掉密钥后再处理（TASK-05 的调整，调用方式与原来一致）
export async function execSetupScript(provider, config) {
  const claudeUser = getClaudeUserHome();
  const scriptEnv = { ...process.env, DEVFORGE_SETUP_KEY: String(config.apiKey || ''), DEVFORGE_SETUP_PROXY_KEY: String(config.proxyKey || '') };
  if (provider === 'zhipu') {
    execSync(
      `curl -sO "https://cdn.bigmodel.cn/install/claude_code_env.sh" && printf '%s\\n' "$DEVFORGE_SETUP_KEY" | bash ./claude_code_env.sh && rm -f ./claude_code_env.sh`,
      { encoding: 'utf-8', shell: '/bin/sh', cwd: '/tmp', timeout: 30000, env: scriptEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } else if (provider === 'proxy') {
    execSync(
      `curl -s ${config.proxyUrl}/setup-claude-code.sh | bash -s -- --url ${config.proxyUrl} --key "$DEVFORGE_SETUP_PROXY_KEY"`,
      { encoding: 'utf-8', shell: '/bin/sh', cwd: '/tmp', timeout: 30000, env: scriptEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  }
  // 复制到 claude 用户
  if (claudeUser) {
    try {
      execSync(`cp -r /root/.claude /home/claude/.claude 2>/dev/null; cp /root/.claude.json /home/claude/.claude.json 2>/dev/null; chown -R claude:claude /home/claude`, { shell: '/bin/sh' });
    } catch {}
  }
}
