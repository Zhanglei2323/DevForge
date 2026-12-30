import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteDb } from './sqlite.js';
import { createRollbackEngine } from '../helpers/version-rollback.js';
import { getVersionStore, VERSIONING_PATHS } from './versioning.js';
import { isTaskRunning } from './app-removal.js';
import { isPublishing } from './publish.js';
import { tryAcquire } from '../helpers/op-lock.js';

/**
 * 版本回退在正式环境里的装配（TASK-12）。回退怎么做在 helpers/version-rollback.js（纯逻辑，可以单测）；
 * 这里只负责把它接到真实的东西上：代码仓库的位置、数据库里的应用登记、版本记录、任务与发布的忙碌状态、与“彻底删除应用”的互斥。
 *
 * 调用入口是 routes/git.routes.js：
 *   GET  /api/git/rollback-plan?hash=   回退之前的影响范围
 *   POST /api/git/checkout { hash, token }
 */

// 与 modules/git.js 相同：应用代码卷在控制容器里挂在 /app/app
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../app');

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...(extra || {}) });

function tableColumns() {
  return new Set(sqliteDb.prepare('PRAGMA table_info(interactive_pages)').all().map((column) => column.name));
}

/** 版本记录里的一行 → 可以写回数据库的一行：只保留表现在确实有的列 */
function writableRow(row) {
  const columns = tableColumns();
  const out = {};
  for (const [key, value] of Object.entries(row || {})) if (columns.has(key)) out[key] = value;
  return out;
}

// 引擎需要的数据库操作（都是应用登记这一张表）
const db = {
  async listPages() {
    return sqliteDb.prepare('SELECT * FROM interactive_pages ORDER BY created_at, id').all();
  },
  /** 依赖这个登记的东西有多少（智创会话以 page_id 外键关联，删除登记会级联删除它们） */
  async dependentsOf(id) {
    return sqliteDb.prepare('SELECT COUNT(*) AS n FROM cocreate_sessions WHERE page_id = ?').get(id)?.n || 0;
  },
  async prepareRow(row) {
    return writableRow(row);
  },
  async removePage(id) {
    sqliteDb.prepare('DELETE FROM interactive_pages WHERE id = ?').run(id);
  },
  async insertPage(row) {
    const data = writableRow(row);
    const keys = Object.keys(data);
    if (!keys.length) throw new Error('这条应用登记里没有可以写回的内容');
    sqliteDb.prepare(`INSERT INTO interactive_pages (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((key) => data[key]));
  }
};

let engine = null;
export function getRollbackEngine() {
  if (!engine) {
    engine = createRollbackEngine({
      appDir: APP_DIR,
      dataDir: VERSIONING_PATHS.root,
      db,
      store: getVersionStore(),
      // AI 正在改代码的时候不能回退；发布在读代码仓库的时候也不能
      activity: () => ({ tasks: isTaskRunning(), publishing: isPublishing() })
    });
    // 上一次回退做到一半时服务退出或重启了：记一条日志，界面上的影响范围里也会提示怎么恢复
    const hint = engine.recoveryHint();
    if (hint) console.error('[VersionRollback] ' + hint);
  }
  return engine;
}

/** 回退之前的影响范围（给界面展示） */
export async function planRollback(hash) {
  return getRollbackEngine().buildPlan(hash);
}

/**
 * 执行回退。token 必须是用户刚看到的影响范围里带的那个。
 * 与“彻底删除应用”互斥：两边都带失败恢复，同时进行会互相破坏。
 */
export async function executeRollback(hash, token) {
  const lock = tryAcquire('rollback');
  if (!lock.ok) throw fail(409, lock.message);
  try {
    return await getRollbackEngine().execute(hash, token);
  } finally {
    lock.release();
  }
}
