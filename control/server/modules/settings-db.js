import { sqliteDb } from './sqlite.js';

/**
 * 设置项的同步读写（TASK-05 新增的服务端模块用）。
 *
 * routes/settings.routes.js 里的 readSettings / writeSetting 是给路由用的（async，返回整份设置）。
 * 服务端模块（多模型、发布跟踪等）只需要按键读写个别设置项，且会出现在同步调用链里，所以这里单独提供同步版本。
 * 存储格式与原来完全一致：字符串原样保存，其他类型转成 JSON；读取时能解析就解析，不能就当字符串。
 *
 * 注意：这里读出的是原始值，可能含有明文密钥（例如 claudeConfig）。只能在服务端内部使用，
 * 对外返回前必须脱敏；密钥的读写请走各自的专用接口。
 */

export function getSetting(key) {
  try {
    const row = sqliteDb.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row) return null;
    try { return JSON.parse(row.value); } catch { return row.value; }
  } catch (e) {
    console.error(`[Settings] 读取 ${key} 失败:`, e.message);
    return null;
  }
}

export function setSetting(key, value) {
  const strValue = typeof value === 'string' ? value : JSON.stringify(value);
  sqliteDb.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime(\'now\')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime(\'now\')'
  ).run(key, strValue === undefined ? null : strValue);
}

export function deleteSetting(key) {
  sqliteDb.prepare('DELETE FROM settings WHERE key = ?').run(key);
}
