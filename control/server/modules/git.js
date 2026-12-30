import { exec, execFile } from 'child_process';
import { existsSync } from 'fs';
import { writeFile, readFile, mkdir, stat } from 'fs/promises';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { protectionOf } from '../helpers/version-rollback.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const APP_DIR = resolve(__dirname, '../../../app');
const GIT_CONFIG_PATH = resolve(__dirname, '../../../.claude/git-config.json');

const GIT_USER_NAME = process.env.GIT_USER_NAME || 'DevForge Bot';
const GIT_USER_EMAIL = process.env.GIT_USER_EMAIL || 'bot@devforge.local';
const GIT_AUTO_PUSH = process.env.GIT_AUTO_PUSH === 'true';

// 运行时远程配置（优先持久化文件，回退到环境变量）
let runtimeRepoUrl = '';
let runtimeToken = '';
let initialized = false;

// ---- 配置持久化 ----

async function loadGitConfig() {
  try {
    if (existsSync(GIT_CONFIG_PATH)) {
      const raw = await readFile(GIT_CONFIG_PATH, 'utf8');
      const cfg = JSON.parse(raw);
      runtimeRepoUrl = cfg.repoUrl || '';
      runtimeToken = cfg.token || '';
    }
  } catch {}
  // 持久化为空时，从环境变量解析
  if (!runtimeRepoUrl && process.env.GIT_REMOTE_URL) {
    const parsed = parseAuthUrl(process.env.GIT_REMOTE_URL);
    runtimeRepoUrl = parsed.repoUrl;
    runtimeToken = parsed.token;
  }
}

async function saveGitConfig() {
  try {
    const dir = dirname(GIT_CONFIG_PATH);
    if (!existsSync(dir)) await mkdir(dir, { recursive: true });
    await writeFile(GIT_CONFIG_PATH, JSON.stringify({ repoUrl: runtimeRepoUrl, token: runtimeToken }), 'utf8');
  } catch (e) {
    console.error('[Git] Failed to save config:', e.message);
  }
}

// 从 https://x-access-token:TOKEN@github.com/user/repo.git 解析
function parseAuthUrl(url) {
  const match = url.match(/^(https?:\/\/)[^:]+:([^@]+)@(.+)$/);
  if (match) return { repoUrl: match[1] + match[3], token: match[2] };
  return { repoUrl: url, token: '' };
}

// 组合带认证的 URL
function buildAuthUrl() {
  if (!runtimeRepoUrl) return '';
  if (!runtimeToken) return runtimeRepoUrl;
  return runtimeRepoUrl.replace(/^(https?:\/\/)/, `$1x-access-token:${runtimeToken}@`);
}

// ---- 对外接口：远程配置管理 ----

export function getGitRemoteConfig() {
  return {
    repoUrl: runtimeRepoUrl,
    hasToken: !!runtimeToken,
    autoPush: GIT_AUTO_PUSH
  };
}

export async function updateGitRemoteConfig(repoUrl, token) {
  runtimeRepoUrl = (repoUrl || '').trim();
  // token 传空字符串表示不改，传 null 或特定值表示清除
  if (token !== undefined) runtimeToken = (token || '').trim();
  await saveGitConfig();

  if (initialized && runtimeRepoUrl) {
    const authUrl = buildAuthUrl();
    try {
      await gitExec('git remote get-url origin');
      await gitExec(`git remote set-url origin "${authUrl}"`);
    } catch {
      await gitExec(`git remote add origin "${authUrl}"`);
    }
    console.log(`[Git] Remote updated: ${runtimeRepoUrl}`);
  } else if (initialized && !runtimeRepoUrl) {
    try { await gitExec('git remote remove origin'); } catch {}
    console.log('[Git] Remote removed');
  }
}

// ---- Git 操作 ----

function gitExec(command) {
  return new Promise((resolve, reject) => {
    exec(command, {
      cwd: APP_DIR,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve(stdout.trim());
    });
  });
}

export async function initGitRepo() {
  if (initialized) return;

  // 先加载持久化的远程配置
  await loadGitConfig();

  try {
    if (!existsSync(APP_DIR)) {
      console.log('[Git] App directory not found, skipping init');
      return;
    }

    try {
      await gitExec(`git config --global --add safe.directory ${APP_DIR}`);
    } catch {}

    const isRepo = existsSync(resolve(APP_DIR, '.git'));

    if (!isRepo) {
      console.log('[Git] Initializing new git repository...');

      const gitignore = [
        'node_modules/', '.pnpm-store/', '.vite/', 'dist/', '*.log', '.DS_Store', 'pnpm-lock.yaml', 'temp/'
      ].join('\n') + '\n';
      await writeFile(resolve(APP_DIR, '.gitignore'), gitignore, 'utf8');

      await gitExec('git init');
      await gitExec(`git config user.name "${GIT_USER_NAME}"`);
      await gitExec(`git config user.email "${GIT_USER_EMAIL}"`);

      await gitExec('git add -A');
      await gitExec('git commit -m "Initial commit: app project scaffolding"');
      console.log('[Git] Initial commit created');
    } else {
      await gitExec(`git config user.name "${GIT_USER_NAME}"`);
      await gitExec(`git config user.email "${GIT_USER_EMAIL}"`);
      console.log('[Git] Existing git repository found');
    }

    if (runtimeRepoUrl) {
      const authUrl = buildAuthUrl();
      try {
        await gitExec('git remote get-url origin');
        await gitExec(`git remote set-url origin "${authUrl}"`);
      } catch {
        await gitExec(`git remote add origin "${authUrl}"`);
      }
      console.log(`[Git] Remote configured: ${runtimeRepoUrl}`);
    }

    initialized = true;
    console.log('[Git] Repository ready');
  } catch (error) {
    console.error('[Git] Initialization failed:', error.message);
  }
}

/** 按参数执行 git（不经过 shell）：提交信息、路径这类来自用户内容的值一律走这里，不会被当成 shell 语法。input 是写给它标准输入的内容 */
function gitArgs(args, { cwd = APP_DIR, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], {
      cwd, timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().split('\n')[0].slice(0, 300)));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

/** 当前 HEAD 的完整提交号；仓库不可用或一个提交都没有时返回空串 */
export async function getHeadCommit() {
  try {
    if (!initialized) await initGitRepo();
    if (!initialized) return '';
    return (await gitArgs(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
  } catch {
    return '';
  }
}

/**
 * 工作区“代码”的内容指纹（TASK-12）：用来判断“这次任务有没有真的改动代码”。
 * 由三部分组成：HEAD；受版本管理的文件相对 HEAD 的改动（状态、路径和文件当前内容的哈希 ——
 * 同一个文件在任务前后都是“已修改”而内容不同，也算改动）；没有被忽略的未跟踪文件（路径、大小、修改时间）。
 * 什么都没变，指纹就不变；改动改回原样，指纹也回到原样。
 *
 * 不算代码的路径不计入（业务数据、上传文件、密钥与环境配置、数据库文件，规则见 helpers/version-rollback.js 的 protectionOf）：
 * 应用运行时就会写这些文件（例如 server/data/ 下的数据），它们的改动不是这次任务改了代码，不能因此产生版本。
 * 取不到时返回 null：调用方退回原来的判断方式（登记了页面 / 技能 / 样式才算有改动）。
 */
export async function workingTreeSignature() {
  try {
    if (!initialized) await initGitRepo();
    if (!initialized) return null;
    const head = (await gitArgs(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')).trim();
    if (!head) return null;                 // 一个提交都没有：没有可比的基准
    const raw = await gitArgs(['diff', '--name-status', '-z', '--no-color', 'HEAD', '--']);
    const tokens = raw.split('\0');
    const entries = [];
    for (let i = 0; i < tokens.length && tokens[i] !== '';) {
      const status = tokens[i][0];
      const rel = tokens[i + 1];
      i += status === 'C' || status === 'R' ? 3 : 2;
      if (!protectionOf(rel)) entries.push({ status, rel, hash: '' });
    }
    // 改动过的文件逐个取内容哈希（一次调用）。文件名里有换行的没法按行列出：只记状态和路径
    const toHash = entries.filter((e) => e.status !== 'D' && !e.rel.includes('\n'));
    const hashes = toHash.length ? (await gitArgs(['hash-object', '--stdin-paths'], { input: toHash.map((e) => e.rel).join('\n') + '\n' })).split('\n') : [];
    toHash.forEach((e, n) => { e.hash = hashes[n] || ''; });
    const others = await gitArgs(['ls-files', '--others', '--exclude-standard', '-z']);
    const extra = [];
    for (const rel of others.split('\0').filter(Boolean)) {
      if (protectionOf(rel)) continue;
      try {
        const st = await stat(resolve(APP_DIR, rel));
        extra.push(`${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        extra.push(`${rel}:missing`);
      }
    }
    const tracked = entries.map((e) => `${e.status} ${e.rel} ${e.hash}`).sort();
    return `${head}|${tracked.join(';')}|${extra.sort().join(';')}`;
  } catch (error) {
    console.warn('[Git] 工作区指纹没有取到:', error.message);
    return null;
  }
}

/**
 * 提交代码改动。没有传 paths 时提交全部改动（原来的行为）；传了 paths 时只提交列出来的路径 ——
 * “彻底删除应用”用它保证提交里只有计划内的文件，运行中的应用在同一时间写进仓库的文件不会被带进去。
 * 返回 { committed, commitHash（短号）, commitId（完整提交号）, error }。
 */
export async function commitChanges(message, { paths = null } = {}) {
  try {
    if (!initialized) await initGitRepo();
    if (!initialized) return { committed: false, error: 'Git repository not initialized' };

    const status = await gitExec('git -c core.quotePath=false status --porcelain');
    if (!status) {
      console.log('[Git] No changes to commit');
      return { committed: false, error: 'No changes detected' };
    }

    // 提交信息里带着用户需求的前几个字：按参数传给 git，里面的引号、反引号、$ 都只是普通字符
    const sanitized = String(message || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 200);
    let only = Array.isArray(paths) && paths.length ? paths.map(String) : null;
    if (only) {
      // 路径按字面量匹配（文件名里的 * ? [ 不当成通配符）。已经不存在、仓库里也没有记录的路径
      // （例如没提交过就被删掉的文件）不在提交之列
      const literal = (rel) => `:(literal)${rel}`;
      const tracked = new Set((await gitArgs(['ls-files', '-z', '--', ...only.map(literal)])).split('\0').filter(Boolean));
      only = only.filter((rel) => tracked.has(rel) || existsSync(resolve(APP_DIR, rel)));
      if (!only.length) return { committed: false, error: 'No changes detected' };
      const spec = only.map(literal);
      await gitArgs(['add', '-A', '--', ...spec]);
      await gitArgs(['commit', '--quiet', '-m', sanitized, '--', ...spec]);
    } else {
      await gitExec('git add -A');
      await gitArgs(['commit', '--quiet', '-m', sanitized]);
    }

    const commitId = (await gitArgs(['rev-parse', 'HEAD'])).trim();
    const commitHash = commitId.slice(0, 7);
    console.log(`[Git] Committed: ${commitHash} - ${sanitized.slice(0, 80)}`);

    if (GIT_AUTO_PUSH && runtimeRepoUrl) {
      try { await pushToRemote(); }
      catch (e) { console.error('[Git] Push failed (commit preserved locally):', e.message); }
    }

    return { committed: true, commitHash, commitId };
  } catch (error) {
    console.error('[Git] Commit failed:', error.message);
    return { committed: false, error: error.message };
  }
}

export async function pushToRemote() {
  if (!runtimeRepoUrl) throw new Error('No remote URL configured');
  const branch = await gitExec('git branch --show-current');
  await gitExec(`git push -u origin ${branch}`);
  console.log(`[Git] Pushed to origin/${branch}`);
}

export async function getCommitHistory(limit = 30) {
  try {
    if (!initialized) await initGitRepo();
    if (!initialized) return [];

    const currentHash = await gitExec('git rev-parse --short HEAD');
    const log = await gitExec(`git log --format="%h||%s||%ai" -${limit}`);
    if (!log) return [];

    return log.split('\n').map(line => {
      const [hash, message, date] = line.split('||');
      return { hash, message, date, current: hash === currentHash };
    });
  } catch (error) {
    console.error('[Git] Get history failed:', error.message);
    return [];
  }
}

export async function getGitStatus() {
  try {
    if (!initialized) return { initialized: false };
    const branch = await gitExec('git branch --show-current');
    const log = await gitExec('git log --oneline -5');
    const status = await gitExec('git -c core.quotePath=false status --short');
    return { initialized: true, branch, recentCommits: log, status, remoteConfig: getGitRemoteConfig() };
  } catch (error) {
    return { initialized: false, error: error.message };
  }
}
