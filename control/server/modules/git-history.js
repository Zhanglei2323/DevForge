import { exec } from 'child_process';
import { resolve as pathResolve, dirname } from 'path';
import { fileURLToPath } from 'url';

/**
 * 应用代码仓库的版本查询（TASK-05：版本与发布）。
 *
 * 只读：这里不做提交、推送、回退，也不另建版本系统 —— 回退在 modules/version-rollback.js 与 helpers/version-rollback.js（TASK-12 重做）。
 * 提供三样东西：带搜索和分页的提交历史、当前版本信息（HEAD 与未提交改动的数量）、某个提交的信息。
 * 仓库位置、执行方式与 git.js 相同（git.js 里的 gitExec 没有导出，这里按同样的参数另写一份只读版本）。
 */

const APP_DIR = pathResolve(dirname(fileURLToPath(import.meta.url)), '../../../app');
// 提交之间用换行分隔，字段之间用 0x1f 分隔（提交信息里出现 "||" 也不会错位）
// 时间用 %ci：格式与原来 getCommitHistory 的 %ai 一致（"2026-12-18 13:42:10 +0000"），界面上显示不变
const FIELDS = '%H%x1f%h%x1f%ci%x1f%an%x1f%s';
const HASH_RE = /^[0-9a-f]{6,40}$/;

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 30;

function gitExec(command) {
  return new Promise((resolve, reject) => {
    exec(command, {
      cwd: APP_DIR,
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || error.message).trim()));
      else resolve(stdout);
    });
  });
}

// 提交信息原样放进单引号里传给 git；--fixed-strings 让它按字面匹配，不当正则处理
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

const parseLine = (line) => {
  const [commit, shortCommit, date, author, message] = line.split('\x1f');
  return commit ? { hash: shortCommit || commit.slice(0, 7), commit, shortCommit: shortCommit || commit.slice(0, 7), date, author, message } : null;
};

/** 带搜索和分页的提交历史。q 按字面匹配提交信息（不区分大小写） */
export async function searchCommitHistory({ q = '', limit = DEFAULT_LIMIT, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || DEFAULT_LIMIT, MAX_LIMIT));
  const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
  const query = String(q || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200);
  const grep = query ? ` --fixed-strings -i --grep=${shellQuote(query)}` : '';

  let total;
  let log;
  try {
    total = query
      ? (await gitExec(`git log${grep} --format=%H`)).split('\n').filter(Boolean).length
      : parseInt((await gitExec('git rev-list --count HEAD')).trim(), 10) || 0;
    log = total ? (await gitExec(`git log${grep} --format=${shellQuote(FIELDS)} -n ${safeLimit} --skip ${safeOffset}`)).trim() : '';
  } catch (error) {
    // 还没有任何提交，或者仓库不可用
    return { data: [], total: 0, limit: safeLimit, offset: safeOffset, q: query, error: error.message.slice(0, 200) };
  }

  let current = '';
  try { current = (await gitExec('git rev-parse HEAD')).trim(); } catch {}
  const data = log ? log.split('\n').map(parseLine).filter(Boolean).map((item) => ({ ...item, current: item.commit === current })) : [];
  return { data, total, limit: safeLimit, offset: safeOffset, q: query };
}

/** 当前版本：HEAD 的提交、时间、说明，以及工作区里未提交改动的数量 */
export async function getHeadInfo() {
  const line = (await gitExec(`git log -1 --format=${shellQuote(FIELDS)}`)).trim();
  const info = parseLine(line);
  if (!info) return null;
  const status = await gitExec('git status --porcelain');
  let branch = '';
  try { branch = (await gitExec('git branch --show-current')).trim(); } catch {}
  return { ...info, dirtyCount: status.split('\n').filter(Boolean).length, branch };
}

/** 某个提交的信息（hash 只接受十六进制的提交号） */
export async function getCommitInfo(hash) {
  if (!HASH_RE.test(String(hash || ''))) return null;
  const info = parseLine((await gitExec(`git log -1 --format=${shellQuote(FIELDS)} ${hash}`)).trim());
  return info || null;
}

/**
 * 某个版本的文件内容是否与当前工作区完全一致（提交树相同，且没有未提交的改动）。
 * 回退接口用它判断"本来就是这个版本"：这时 git 没有可提交的改动，如实告诉用户，而不是报一条 git 的原始错误
 */
export async function sameAsWorkingTree(hash) {
  if (!HASH_RE.test(String(hash || ''))) return false;
  const [tree, headTree, status] = await Promise.all([
    gitExec(`git rev-parse ${hash}^{tree}`),
    gitExec('git rev-parse HEAD^{tree}'),
    gitExec('git status --porcelain')
  ]);
  return !!tree && tree === headTree && !status.trim();
}

/** 提交号格式是否合法（回退接口用） */
export const isCommitHash = (value) => HASH_RE.test(String(value || ''));
