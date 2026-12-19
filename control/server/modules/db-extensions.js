import { sqliteDb } from './sqlite.js';

/**
 * TASK-05（DevForge）新增的表和字段。
 *
 * 全部是"只增不改"：新表用 IF NOT EXISTS，新字段先查 PRAGMA table_info 再 ALTER，所以可以重复执行；
 * 不修改、不删除任何已有的表和字段，已有数据原样保留。旧版本代码遇到这些多余的表和字段照常运行，
 * 回滚时换回旧镜像、沿用同一个数据库即可（需要彻底撤销时用下面 rollback() 列出的语句）。
 *
 * 原有建表与迁移语句仍在 modules/sqlite.js 里，这里不放。
 */

const TABLES = {
  // 产品级的"项目"：一组应用端 + 相关会话的逻辑归属。画板用的 projects 表是另一回事
  app_projects: `CREATE TABLE IF NOT EXISTS app_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  // 模型配置：每份配置自带服务提供方、地址、密钥、模型。密钥只在服务端使用，接口返回时脱敏
  model_profiles: `CREATE TABLE IF NOT EXISTS model_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    base_url TEXT,
    api_key TEXT,
    proxy_url TEXT,
    proxy_key TEXT,
    model TEXT,
    extra_env TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_api_test TEXT,
    last_api_test_at TEXT,
    last_cli_test TEXT,
    last_cli_test_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  // 任务记录：任务中心的数据来源。状态由真实任务事件写入，不编造进度
  tasks: `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    conversation_id TEXT,
    message_id TEXT,
    source TEXT NOT NULL DEFAULT 'chat',
    title TEXT,
    model_profile_id TEXT,
    model_name TEXT,
    status TEXT NOT NULL,
    step TEXT,
    reason TEXT,
    queued_at TEXT,
    started_at TEXT,
    finished_at TEXT,
    created_at TEXT NOT NULL
  )`,
  // 生产环境发布记录：每次发布（重新构建并重启生产容器）的真实结果。
  // 发布时对应的代码提交叫 commit_hash（commit 是 SQL 保留字，不能直接当列名）
  publish_records: `CREATE TABLE IF NOT EXISTS publish_records (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    commit_hash TEXT,
    subject TEXT,
    dirty_count INTEGER,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    reason TEXT,
    detail TEXT,
    trigger TEXT NOT NULL DEFAULT 'console'
  )`
};

// 新表自身可能缺列的清单（例如从只带部分字段的中间版本升级时按表补齐）
const OWN_COLUMNS = {
  app_projects: { description: "TEXT DEFAULT ''" },
  model_profiles: { extra_env: 'TEXT', last_api_test: 'TEXT', last_api_test_at: 'TEXT', last_cli_test: 'TEXT', last_cli_test_at: 'TEXT' },
  tasks: { step: 'TEXT', reason: 'TEXT', model_profile_id: 'TEXT', model_name: 'TEXT' },
  publish_records: { commit_hash: 'TEXT', subject: 'TEXT', dirty_count: 'INTEGER', reason: 'TEXT', detail: 'TEXT', trigger: "TEXT NOT NULL DEFAULT 'console'" }
};

const COLUMNS = [
  // 归属字段是普通的文本列（不声明外键）：删除项目时由 routes/app-projects.routes.js 在同一个事务里显式清空这些归属。
  // 不用外键的原因：SQLite 不允许删除带外键定义的列，撤销本扩展的语句（ROLLBACK_SQL）就没法用了
  ['interactive_pages', 'app_project_id', 'TEXT'],
  ['interactive_pages', 'access_password_hash', 'TEXT'],
  ['interactive_pages', 'access_password_updated_at', 'TEXT'],
  ['conversations', 'app_project_id', 'TEXT'],
  ['conversations', 'model_profile_id', 'TEXT'],
  ['conversations', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
  ['conversations', 'archived', 'INTEGER NOT NULL DEFAULT 0']
];

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_pages_app_project ON interactive_pages(app_project_id)',
  'CREATE INDEX IF NOT EXISTS idx_conversations_app_project ON conversations(app_project_id)',
  'CREATE INDEX IF NOT EXISTS idx_conversations_list ON conversations(archived, pinned, updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON tasks(status, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_conversation ON tasks(conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_publish_started ON publish_records(started_at)'
];

const tableExists = (name) => !!sqliteDb.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(name);
const columnNames = (table) => sqliteDb.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);

/**
 * 执行迁移（幂等）。返回这次新增了哪些表和字段，便于测试和日志。
 */
export function ensureSchema() {
  const added = { tables: [], columns: [] };
  const now = new Date().toISOString();
  for (const [name, sql] of Object.entries(TABLES)) {
    if (!tableExists(name)) {
      sqliteDb.exec(sql);
      added.tables.push(name);
    } else {
      // 表已存在但可能缺列（例如从只带部分字段的中间版本升级）：按表补齐
      for (const [column, type] of Object.entries(OWN_COLUMNS[name] || {})) {
        if (!columnNames(name).includes(column)) {
          sqliteDb.exec(`ALTER TABLE ${name} ADD COLUMN ${column} ${type}`);
          added.columns.push(`${name}.${column}`);
        }
      }
    }
  }
  for (const [table, column, def] of COLUMNS) {
    if (!columnNames(table).includes(column)) {
      sqliteDb.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
      added.columns.push(`${table}.${column}`);
    }
  }
  for (const sql of INDEXES) sqliteDb.exec(sql);
  if (added.tables.length || added.columns.length) {
    console.log(`[DB] TASK-05 结构已就绪（${now}）：新增表 ${added.tables.join(', ') || '无'}；新增字段 ${added.columns.join(', ') || '无'}`);
  }
  return added;
}

/** 供文档和人工回滚参考：撤销 TASK-05 结构的语句（不会自动执行；deploy/tests/task05_server_unit_test.mjs 会验证它们可用） */
export const ROLLBACK_SQL = [
  // 先删原有表上新加的索引（它们依赖下面要删的字段）
  'DROP INDEX IF EXISTS idx_pages_app_project', 'DROP INDEX IF EXISTS idx_conversations_app_project', 'DROP INDEX IF EXISTS idx_conversations_list', 'DROP INDEX IF EXISTS idx_messages_conversation_created',
  'DROP TABLE IF EXISTS publish_records', 'DROP TABLE IF EXISTS tasks', 'DROP TABLE IF EXISTS model_profiles', 'DROP TABLE IF EXISTS app_projects',
  'ALTER TABLE conversations DROP COLUMN archived', 'ALTER TABLE conversations DROP COLUMN pinned', 'ALTER TABLE conversations DROP COLUMN model_profile_id',
  'ALTER TABLE conversations DROP COLUMN app_project_id',
  'ALTER TABLE interactive_pages DROP COLUMN access_password_updated_at', 'ALTER TABLE interactive_pages DROP COLUMN access_password_hash',
  'ALTER TABLE interactive_pages DROP COLUMN app_project_id'
];
