/**
 * UI Styles 模块 —— 管理 AI 生成的 HTML 风格案例
 * 存储在 data/ui-styles/ 目录，与 skills 类似的文件式存储
 */
import { readdir, readFile, writeFile, mkdir, rm } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function getStylesDir() {
  return resolve(__dirname, '../../../data/ui-styles');
}

async function ensureStylesDir() {
  const dir = getStylesDir();
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  return dir;
}

/**
 * 获取所有风格（列表，不含 HTML 内容）
 */
export async function getStyles() {
  const dir = await ensureStylesDir();
  const styles = [];

  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const metaFile = resolve(dir, entry.name, 'meta.json');
      if (!existsSync(metaFile)) continue;

      try {
        const meta = JSON.parse(await readFile(metaFile, 'utf8'));
        styles.push({
          name: meta.name || entry.name,
          description: meta.description || '',
          folder: entry.name,
          createdAt: meta.createdAt || null
        });
      } catch {}
    }
  } catch {}

  return styles.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

/**
 * 获取单个风格（含完整 HTML）
 */
export async function getStyle(name) {
  const dir = getStylesDir();
  const folder = resolve(dir, name);
  const metaFile = resolve(folder, 'meta.json');
  const htmlFile = resolve(folder, 'style.html');

  if (!existsSync(metaFile)) return null;

  const meta = JSON.parse(await readFile(metaFile, 'utf8'));
  const html = existsSync(htmlFile) ? await readFile(htmlFile, 'utf8') : '';

  return {
    name: meta.name || name,
    description: meta.description || '',
    html,
    folder: name,
    createdAt: meta.createdAt || null
  };
}

/**
 * 创建风格
 */
export async function createStyle(name, description, html, thumbnailBuffer = null) {
  const dir = await ensureStylesDir();
  const folder = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '');
  const stylePath = resolve(dir, folder);

  if (!existsSync(stylePath)) {
    await mkdir(stylePath, { recursive: true });
  }

  const meta = {
    name,
    description,
    createdAt: new Date().toISOString()
  };

  await writeFile(resolve(stylePath, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  await writeFile(resolve(stylePath, 'style.html'), html, 'utf8');

  if (thumbnailBuffer) {
    await writeFile(resolve(stylePath, 'thumbnail.png'), thumbnailBuffer);
  }

  return { ...meta, folder, html };
}

/**
 * 更新风格
 */
export async function updateStyle(name, description, html) {
  const dir = getStylesDir();
  const folder = resolve(dir, name);
  const metaFile = resolve(folder, 'meta.json');

  if (!existsSync(metaFile)) throw new Error('风格不存在');

  const meta = JSON.parse(await readFile(metaFile, 'utf8'));
  if (description !== undefined) meta.description = description;
  meta.updatedAt = new Date().toISOString();

  await writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8');
  if (html !== undefined) {
    await writeFile(resolve(folder, 'style.html'), html, 'utf8');
  }

  return meta;
}

/**
 * 删除风格
 */
export async function deleteStyle(name) {
  const dir = getStylesDir();
  const folder = resolve(dir, name);
  if (existsSync(folder)) {
    await rm(folder, { recursive: true });
  }
}
