import { resolve as pathResolve } from 'path';
import { existsSync, readdirSync, statSync, readFileSync } from 'fs';
import { rename as fsRename, mkdir as fsMkdir, rm as fsRm } from 'fs/promises';
import { createHash } from 'crypto';
import { createSkill, updateSkill, getSkill } from '../modules/skills.js';

/**
 * 根据文件扩展名猜测 MIME 类型
 */
export function guessMimeType(fileName) {
  const ext = (fileName.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
  const mimeMap = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
    pdf: 'application/pdf', zip: 'application/zip', json: 'application/json',
    txt: 'text/plain', csv: 'text/csv', html: 'text/html', css: 'text/css',
    js: 'application/javascript', xml: 'application/xml', md: 'text/markdown',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  return mimeMap[ext] || 'application/octet-stream';
}

/**
 * 计算文件内容的短签名（md5 前 16 位，足以检测变化）
 */
function fileSignature(fullPath) {
  try {
    const buf = readFileSync(fullPath);
    return createHash('md5').update(buf).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

/**
 * 递归收集目录下所有文件的相对路径及其内容签名
 * 返回 Map<relPath, signature>，用于后续检测新增和被修改的文件
 */
export function collectAllFiles(baseDir) {
  const result = new Map();
  function walk(dir, prefix) {
    try {
      const entries = readdirSync(dir);
      for (const name of entries) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const full = pathResolve(dir, name);
        try {
          const stat = statSync(full);
          if (stat.isDirectory()) walk(full, rel);
          else if (stat.isFile()) result.set(rel, fileSignature(full));
        } catch {}
      }
    } catch {}
  }
  walk(baseDir, '');
  return result;
}

/**
 * 扫描 temp 目录中新增或被修改的文件
 * existingFiles 为 Map<relPath, signature>，通过比对签名检测变化
 */
export function scanNewFiles(tempDir, existingFiles, conversationId) {
  const files = [];
  try {
    if (!existsSync(tempDir)) return files;
    scanDir(tempDir, '');
  } catch (e) {
    console.warn('[scanNewFiles] 扫描失败:', e.message);
  }
  if (files.length > 0) {
    console.log(`[scanNewFiles] 发现 ${files.length} 个新增/修改文件:`, files.map(f => f.name).join(', '));
  }
  return files;

  function scanDir(dir, relPrefix) {
    const entries = readdirSync(dir);
    for (const name of entries) {
      const relName = relPrefix ? `${relPrefix}/${name}` : name;
      try {
        const fullPath = pathResolve(dir, name);
        const stat = statSync(fullPath);
        if (stat.isDirectory()) {
          scanDir(fullPath, relName);
        } else if (stat.isFile()) {
          // 跳过内部文件（如 .history.md、.TODO.md）
          if (name.startsWith('.')) continue;
          // 跳过执行前就已存在且内容未变的文件
          const oldSig = existingFiles.get(relName);
          if (oldSig !== undefined) {
            const newSig = fileSignature(fullPath);
            if (oldSig === newSig) continue; // 内容未变，跳过
          }
          files.push({
            name,
            path: `app/temp/${conversationId}/${relName}`,
            size: stat.size,
            type: guessMimeType(name)
          });
        }
      } catch {}
    }
  }
}

/**
 * 合并 extractFileInfo 和 scanNewFiles 的结果，按 path 去重
 */
export function mergeFileAttachments(tagFiles, scannedFiles) {
  if (scannedFiles.length === 0) return tagFiles;
  if (tagFiles.length === 0) return scannedFiles;
  const seen = new Set(tagFiles.map(f => f.path));
  const merged = [...tagFiles];
  for (const f of scannedFiles) {
    if (!seen.has(f.path)) {
      merged.push(f);
    }
  }
  return merged;
}

/**
 * 抢救被误放到 app/temp/ 根目录的文件（Claude 有时忽略 conversationId 子目录）
 */
export async function rescueMisplacedFiles(tempRootDir, tempDir, existingTempRootFiles, conversationId) {
  try {
    if (existsSync(tempRootDir)) {
      const afterRootFiles = readdirSync(tempRootDir);
      for (const name of afterRootFiles) {
        if (existingTempRootFiles.has(name)) continue; // 之前就有的，跳过
        const fullPath = pathResolve(tempRootDir, name);
        try {
          const stat = statSync(fullPath);
          if (!stat.isFile()) continue; // 只移动文件，不移动目录（子目录可能是其他对话的）
          const destPath = pathResolve(tempDir, name);
          await fsMkdir(tempDir, { recursive: true });
          await fsRename(fullPath, destPath);
          console.log(`[FileRescue] 移动误放文件: ${name} -> temp/${conversationId}/${name}`);
        } catch (e) {
          console.warn(`[FileRescue] 移动失败 ${name}:`, e.message);
        }
      }
    }
  } catch (e) {
    console.warn(`[FileRescue] 扫描失败:`, e.message);
  }
}

/**
 * 扫描 temp 目录中 Claude Code 直接写入的 skill 文件，安装到正式目录后清理
 * 返回格式与 extractAndSaveSkill 一致：[{ name, description }] | null
 */
export async function extractSkillsFromTemp(tempDir) {
  const skillsDir = pathResolve(tempDir, 'skills');
  if (!existsSync(skillsDir)) return null;

  const skills = [];
  try {
    const entries = readdirSync(skillsDir);
    for (const folderName of entries) {
      const folderPath = pathResolve(skillsDir, folderName);
      try {
        const stat = statSync(folderPath);
        if (!stat.isDirectory()) continue;
      } catch { continue; }

      const skillFile = pathResolve(folderPath, 'SKILL.md');
      if (!existsSync(skillFile)) continue;

      try {
        const raw = readFileSync(skillFile, 'utf8');
        const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
        if (!fmMatch) {
          console.warn(`[SkillTemp] ${folderName}/SKILL.md frontmatter 格式不正确，跳过`);
          continue;
        }

        const meta = {};
        for (const line of fmMatch[1].split('\n')) {
          const m = line.match(/^(\w+):\s*(.+)$/);
          if (m) meta[m[1]] = m[2].trim();
        }
        const body = fmMatch[2].trim();
        const name = meta.name || folderName;
        const description = meta.description || '';

        const existing = await getSkill(name);
        if (existing) {
          await updateSkill(name, description, body);
          console.log(`[SkillTemp] 已更新 Skill: ${name}`);
        } else {
          await createSkill(name, description, body);
          console.log(`[SkillTemp] 已创建 Skill: ${name}`);
        }
        skills.push({ name, description });
      } catch (e) {
        console.error(`[SkillTemp] 处理 Skill 失败 (${folderName}): ${e.message}`);
      }
    }

    // 清理临时 skills 目录
    await fsRm(skillsDir, { recursive: true });
    console.log(`[SkillTemp] 临时 skills 目录已清理`);
  } catch (e) {
    console.error(`[SkillTemp] 扫描失败: ${e.message}`);
  }

  return skills.length > 0 ? skills : null;
}

/** 等待 ms 毫秒，每 step 毫秒看一眼 shouldStop()；它变成 true 时提前结束。返回 true 表示提前结束 */
function waitUnlessStopped(ms, step, shouldStop) {
  const tick = remaining => new Promise(resolve => setTimeout(() => {
    const left = remaining - step;
    if (left <= 0 || shouldStop?.()) return resolve(left > 0);
    resolve(tick(left));
  }, Math.min(step, remaining)));
  return tick(ms);
}

/**
 * 重启应用容器并验证是否能正常启动，失败则调用 Claude Code 修复（最多重试 3 次）
 * 返回 { ok, reason }：ok 为 false 时 reason 是给用户看的原因。调用方必须据此决定任务显示成"完成"还是"验证失败"。
 * checkAppServices 可选：传入时除了容器状态，还会确认前端开发服务器和后端真的在响应。
 * shouldStop 可选：返回 true 表示用户在收尾期间点了中断。这时不打断已经开始的重启或自动修复，
 * 但在可以停下的位置（还没开始重启、等待应用启动期间、还没开始自动修复）结束验证，返回 { ok: false, cancelled: true, reason }。
 */
export async function verifyAppAfterChange(conversationId, requestId, { broadcast, restartAppProject, getAppStatus, getAppLogs, verifyAndFixApp, checkAppServices, shouldStop }) {
  const MAX_RETRIES = 3;
  const cancelledResult = () => ({ ok: false, cancelled: true, reason: '应用验证已取消' });

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    // 可以停下的位置：还没有开始重启
    if (shouldStop?.()) return cancelledResult();

    console.log(`[Verify] 第 ${attempt} 次验证应用启动...`);
    broadcast({ type: 'processing', conversationId, requestId, message: `正在验证应用 (${attempt}/${MAX_RETRIES})...` });

    try {
      await restartAppProject();          // 重启一旦开始就做完，中途停下会留下状态不明的应用
    } catch (e) {
      console.error('[Verify] 重启失败:', e.message);
    }

    // 等待应用启动。等待本身可以随时停下：重启已经做完，剩下的只是等
    if (await waitUnlessStopped(8000, 500, shouldStop)) return cancelledResult();

    // 检查应用状态：先看容器是否在运行，再看服务是否真的在响应
    const status = await getAppStatus();
    let reason = null;
    if (!(status.frontend.running && status.server.running)) {
      reason = '应用容器没有在运行';
    } else if (checkAppServices) {
      const services = await checkAppServices();
      if (services) {
        const down = [services.backend ? '' : '后端', services.frontend ? '' : '前端'].filter(Boolean);
        if (down.length) reason = `${down.join('和')}服务没有响应`;
      }
    }
    if (!reason) {
      console.log('[Verify] 应用正常运行');
      return { ok: true };
    }

    // 获取错误日志
    const errorLog = await getAppLogs(100);
    console.log(`[Verify] 应用启动失败（${reason}），错误日志:\n${errorLog.slice(0, 500)}`);

    if (attempt >= MAX_RETRIES) {
      console.error('[Verify] 达到最大重试次数，放弃修复');
      broadcast({ type: 'processing', conversationId, requestId, message: '应用验证失败，请手动检查' });
      // 错误日志只保留最像原因的几行，压成一行放进回复
      const lines = errorLog.split('\n').map(l => l.trim()).filter(Boolean);
      const telling = lines.filter(l => /error|cannot|failed|exception|EADDR|ENOENT|SyntaxError|TypeError/i.test(l)).slice(-2);
      const excerpt = (telling.length ? telling : lines.slice(-2)).join(' ').replace(/\s+/g, ' ').slice(0, 300);
      return {
        ok: false,
        reason: `应用验证失败：重启应用并自动修复 ${MAX_RETRIES} 次后，${reason}。请手动检查应用。${excerpt ? `最近的错误日志：${excerpt}` : ''}`,
      };
    }

    // 调用 Claude Code 修复之前也是可以停下的位置（修复是一次新的模型调用）
    if (shouldStop?.()) return cancelledResult();
    broadcast({ type: 'processing', conversationId, requestId, message: `应用启动失败，正在自动修复 (${attempt}/${MAX_RETRIES})...` });
    try {
      await verifyAndFixApp(errorLog, conversationId);
      console.log('[Verify] 修复完成，准备重新验证...');

      // 修复后需要安装可能新增的依赖
      const { exec } = await import('child_process');
      await new Promise((resolve) => {
        exec(
          `docker exec ${process.env.APP_CONTAINER_NAME || 'digital-avatar-app-dev'} sh -c 'cd /app/server && pnpm install --silent 2>/dev/null; cd /app/frontend && pnpm install --silent 2>/dev/null'`,
          { timeout: 60000 },
          () => resolve()
        );
      });
    } catch (e) {
      console.error('[Verify] 修复失败:', e.message);
    }
  }

  return { ok: false, reason: '应用验证失败：请手动检查应用。' };
}
