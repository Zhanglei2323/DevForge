import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteDb } from './sqlite.js';
import { createVersionStore } from '../helpers/version-store.js';
import { getHeadCommit } from './git.js';

/**
 * 项目版本记录（TASK-12）。
 *
 * 每个提交记一份“当时控制台里有哪些应用、各自是怎么登记的”（helpers/version-store.js 负责读写）。
 * 用途：
 *   - 回退时知道目标版本里有哪些应用：代码里已经没有的，登记随之撤销；代码里有而登记里没有的，按记录补回来；
 *   - 回退之前给“回退前的那个提交”也记一份，回退回来的时候登记能跟着回来；
 *   - 每份记录带着这次提交来自哪个对话、哪个项目、因为什么产生。
 *
 * 记录存在控制台的数据目录（与数据库同一个卷，随备份一起走），不新增数据库表。
 * 存取失败只记一条日志：版本记录是辅助信息，不能因为它写不进去让任务失败。
 */

// 与 sqlite.js 的数据库同一个目录（容器里是 /app/data，在数据卷里）
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../data');
export const VERSIONING_PATHS = {
  root: DATA_DIR,
  versions: path.join(DATA_DIR, 'versioning', 'versions'),
  rollbacks: path.join(DATA_DIR, 'versioning', 'rollbacks')
};

const store = createVersionStore({ dir: VERSIONING_PATHS.versions });
export function getVersionStore() { return store; }

/** 当前的应用登记（整行）。数据库还没准备好时返回空数组 */
export function pageRows() {
  try {
    return sqliteDb.prepare('SELECT * FROM interactive_pages ORDER BY created_at, id').all();
  } catch {
    return [];
  }
}

/** 给某个提交记一份版本记录；这个提交已经有记录时不覆盖（历史版本对应的登记以当时为准）。返回是否写入了新记录 */
export function recordVersion(commit, meta = {}) {
  try {
    return store.record(String(commit || ''), pageRows(), meta);
  } catch (error) {
    console.warn('[Versioning] 版本记录没有写成:', error.message);
    return false;
  }
}

/**
 * 登记变了而代码没变（例如只是移除了一个应用的登记、没有提交）：让最新提交的记录反映现在的登记
 * （这个提交原本是哪条对话、哪个项目产生的，保持不变）。
 * 代码仓库一个提交都没有时什么都不做。
 */
export async function refreshHeadVersion(meta = {}) {
  try {
    const head = await getHeadCommit();
    if (!head) return false;
    store.refresh(head, pageRows(), { trigger: 'registration', ...meta });
    return true;
  } catch (error) {
    console.warn('[Versioning] 版本记录没有更新:', error.message);
    return false;
  }
}
