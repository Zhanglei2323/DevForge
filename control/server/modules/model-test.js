import { spawn, execSync } from 'child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'fs';
import { homedir } from 'os';
import { getProfile, taskEnvFor, PROVIDERS, CATEGORY_TEXT, scrubDetail } from './model-profiles.js';
import { createRuntimeSettingsFile } from '../helpers/model-runtime-file.js';

/**
 * 用真实 Claude Code CLI 验证一份模型配置是否真的可用（TASK-05 连接测试的第二步）。
 *
 * 做法与真实任务一致（同一个 CLI、同一个非 root 用户、同样用 --settings 传入本配置），但：
 *   - 在一个全新的临时目录里执行，提示词只有一句"回复 OK"，最多一轮，不开放工具权限 —— 不改动任何应用代码；
 *   - --no-session-persistence：不保存会话，不产生会话记录，不影响任何正常会话；
 *   - 不进入任务队列，不产生业务任务；
 *   - 有超时：密钥错误或网络不通时 CLI 会一直重试，到时间就结束进程组并如实报告"超时"；
 *   - 结束后删除临时目录、临时配置文件，以及 CLI 为这个目录建的 projects 记录。
 *
 * 能说明什么：接口测试（model-profiles.js 里的 testApiConnection）给出准确的失败原因；
 * 这里的测试回答"按真实任务的调用方式，CLI 能不能跑通"。两者结果分开记录、分开展示。
 */

const httpError = (status, message) => Object.assign(new Error(message), { status });

function cliCommand() {
  try {
    const found = execSync('command -v claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim();
    if (!found) return null;
    return { cmd: found, useShell: readFileSync(found, 'utf8').startsWith('#!') };
  } catch {
    return null;
  }
}

function cliUser() {
  try {
    return {
      uid: parseInt(execSync('id -u claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim(), 10),
      gid: parseInt(execSync('id -g claude', { encoding: 'utf-8', shell: '/bin/sh' }).trim(), 10),
      home: '/home/claude'
    };
  } catch {
    return null;
  }
}

/** CLI 为某个工作目录保存记录时用的目录名：路径里除字母数字以外的字符都换成"-" */
const projectSlug = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

/** 按 CLI 的输出判断失败原因（拿不到准确原因时归为"未知"，由接口测试补充） */
export function classifyCliFailure(text) {
  const t = String(text || '');
  if (/not logged in|authentication|invalid x-api-key|unauthori[sz]ed|\b40[13]\b|permission_denials|api key/i.test(t)) return 'auth';
  if (/model.*(not|invalid|unknown|不存在|无效)|not_found|does not exist|模型不存在/i.test(t)) return 'model';
  if (/\b429\b|rate.?limit|too many requests/i.test(t)) return 'rate_limit';
  if (/\b5\d\d\b|internal server error|overloaded/i.test(t)) return 'server';
  return 'unknown';
}

const lastJsonLine = (output) => {
  const lines = String(output || '').split('\n').map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
  }
  return null;
};

export function testCliConnection(profileId, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    const p = getProfile(profileId);
    if (!p) throw httpError(404, '模型配置不存在');
    const meta = PROVIDERS[p.provider];
    const secrets = [p.apiKey, p.proxyKey];
    const finish = (result) => resolve({
      ok: !!result.ok,
      category: result.category,
      message: result.message,
      latencyMs: result.latencyMs,
      detail: scrubDetail(result.detail, secrets),
      at: new Date().toISOString()
    });

    const cli = cliCommand();
    if (!cli) return finish({ ok: false, category: 'unknown', message: 'Claude Code CLI 未安装或不可用', latencyMs: 0, detail: '' });

    const user = cliUser();
    // 基于环境变量的提供商：用本配置的临时配置文件；脚本类提供商：只能用当前生效的全局配置
    const env = meta.envBased ? taskEnvFor(p) : null;
    const dir = mkdtempSync('/tmp/devforge-model-test-');
    let settingsFile = null;
    try {
      if (user) execSync(`chown ${user.uid}:${user.gid} ${dir}`, { shell: '/bin/sh' });
      settingsFile = createRuntimeSettingsFile(env, user);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      return finish({ ok: false, category: 'unknown', message: `准备测试环境失败：${error.message}`, latencyMs: 0, detail: '' });
    }

    const model = p.model || meta.defaultModel || '';
    const args = ['-p', 'Reply with exactly: OK', '--max-turns', '1', '--no-session-persistence', '--output-format', 'json'];
    if (model) args.unshift('--model', model);
    if (settingsFile) args.push('--settings', settingsFile.path);
    const launch = cli.useShell
      ? ['/bin/sh', '-c', `${cli.cmd} ${args.map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(' ')}`]
      : [cli.cmd, ...args];
    const spawnEnv = { ...process.env };
    const spawnOpts = { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv, detached: true };
    if (user) {
      spawnOpts.uid = user.uid;
      spawnOpts.gid = user.gid;
      spawnEnv.HOME = user.home;
      spawnEnv.USER = 'claude';
    }

    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let child;
    const started = Date.now();
    const cleanup = () => {
      if (settingsFile) settingsFile.cleanup();
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
      // CLI 会为工作目录建一个 projects 记录目录（即使不保存会话）；它是这次测试专用的，一并删除
      const home = user ? user.home : homedir();
      const projectDir = `${home}/.claude/projects/${projectSlug(dir)}`;
      try { if (existsSync(projectDir)) rmSync(projectDir, { recursive: true, force: true }); } catch {}
    };
    const killTree = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);

    try {
      child = spawn(launch[0], launch.slice(1), spawnOpts);
    } catch (error) {
      clearTimeout(timer);
      cleanup();
      return finish({ ok: false, category: 'unknown', message: `启动 CLI 失败：${error.message}`, latencyMs: Date.now() - started, detail: '' });
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', (error) => {
      clearTimeout(timer);
      cleanup();
      finish({ ok: false, category: 'unknown', message: `启动 CLI 失败：${error.message}`, latencyMs: Date.now() - started, detail: '' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const latencyMs = Date.now() - started;
      cleanup();
      if (timedOut) {
        return finish({ ok: false, category: 'timeout', message: `CLI 在 ${Math.round(timeoutMs / 1000)} 秒内没有返回（密钥错误或网络不通时 CLI 会一直重试）`, latencyMs, detail: '' });
      }
      const result = lastJsonLine(stdout);
      if (code === 0 && result && !result.is_error) {
        return finish({ ok: true, category: 'ok', message: 'CLI 可用，已按这份配置完成一次真实调用', latencyMs, detail: scrubDetail(String(result.result || ''), secrets).slice(0, 80) });
      }
      const text = [result?.result, stderr].filter(Boolean).join(' ');
      const category = classifyCliFailure(text);
      finish({ ok: false, category, message: CATEGORY_TEXT[category] ? `CLI 调用失败：${CATEGORY_TEXT[category]}` : 'CLI 调用失败', latencyMs, detail: text });
    });
  });
}
