import { randomBytes } from 'crypto';
import { writeFileSync, unlinkSync, chownSync } from 'fs';

/**
 * 一次任务的模型配置文件（TASK-05 多模型配置）。
 *
 * Claude Code 的用户级 settings.json 里的 env 块会覆盖进程环境变量（2026-12-19 用真实 CLI 实测），
 * 而命令行 --settings 传入的设置优先级最高。所以每个任务把自己的配置写进一个临时文件，用 --settings 传给 CLI：
 *   - 并发任务各用各的密钥和模型，不会串用；
 *   - 任务开始后修改全局配置，不影响已经在运行的任务；
 *   - 密钥不进命令行参数（进程列表里看不到），文件权限 0600，CLI 退出后即删除。
 *
 * env 为空对象时不生成文件，返回 null（沿用 CLI 自己的全局配置）。
 */
export function createRuntimeSettingsFile(env, owner = null) {
  const keys = Object.keys(env || {});
  if (!keys.length) return null;
  const safeEnv = {};
  for (const key of keys) {
    // 环境变量名只允许大写字母、数字和下划线；值统一成字符串
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(key)) continue;
    const value = env[key];
    if (value === undefined || value === null) continue;
    safeEnv[key] = String(value);
  }
  if (!Object.keys(safeEnv).length) return null;
  const path = `/tmp/devforge-model-${randomBytes(12).toString('hex')}.json`;
  writeFileSync(path, JSON.stringify({ env: safeEnv }), { encoding: 'utf8', mode: 0o600 });
  // CLI 以非 root 用户运行：文件要让它读得到
  if (owner && Number.isInteger(owner.uid)) {
    try { chownSync(path, owner.uid, owner.gid); } catch {}
  }
  let removed = false;
  return {
    path,
    cleanup() {
      if (removed) return;
      removed = true;
      try { unlinkSync(path); } catch {}
    }
  };
}
