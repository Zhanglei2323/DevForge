import { resolve as pathResolve, relative, isAbsolute, dirname, sep } from 'path';

/**
 * 路径边界校验 —— 供把路由参数、查询参数用于文件路径的接口共用。
 *
 * Express 会先对参数做 URL 解码再交给处理函数，所以请求里的 "%2e%2e%2f"
 * 到这里已经是 "../"。凡是用请求里的 ID 或名称拼接文件路径的地方，
 * 都必须先经过这里的函数，否则可以读写、删除目录之外（甚至容器内任意位置）的文件。
 */

/**
 * 记录 ID 是否合法（对话、页面、画布项目等的 ID 都是 UUID）。
 * 只允许字母、数字、下划线、中划线，因此不可能带有路径分隔符或 ".."。
 */
export function isSafeId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/**
 * 把不可信的名称解析为 baseDir 的直接子目录，用于"一个名称对应一个目录"的存储
 * （如 skills、ui-styles）。名称里带有分隔符、".."、以 / 开头等情况一律视为越界。
 * 合法时返回解析后的绝对路径，越界返回 null。
 */
export function resolveDirectChild(baseDir, name) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return null;
  const base = pathResolve(baseDir);
  const target = pathResolve(base, name);
  return dirname(target) === base ? target : null;
}

/**
 * 把不可信的文件名解析为 baseDir 内部的路径（允许带子目录）。
 * 合法时返回解析后的绝对路径，越界或指向目录本身时返回 null。
 */
export function resolveInside(baseDir, fileName) {
  if (typeof fileName !== 'string' || !fileName || fileName.includes('\0')) return null;
  const base = pathResolve(baseDir);
  const target = pathResolve(base, fileName);
  const rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return target;
}
