import express from 'express';
import { resolve as pathResolve, dirname } from 'path';
import { existsSync } from 'fs';
import { execFile, spawn } from 'child_process';
import multer from 'multer';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const router = express.Router();

const APP_CONTAINER = process.env.APP_CONTAINER_NAME || 'digital-avatar-app-dev';
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

/**
 * 在应用容器里执行一段 shell 脚本。args 是 docker exec 的参数数组（不含开头的 "docker"）。
 * 参数按数组直接传给 docker，不经过控制容器的外层 shell：
 * 路径里的 $() 、反引号等只会作为脚本中单引号内的普通字符，不会被当成命令执行。
 */
function dockerExecCmd(args, maxBuffer = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { timeout: 15000, maxBuffer }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve(stdout);
    });
  });
}

function safePath(p) {
  // 禁止 .. 遍历，允许从 / 开始的任意路径
  const normalized = ('/' + p).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  if (normalized.includes('..')) return null;
  // 去除路径中的单引号，防止 shell 注入
  return normalized.replace(/'/g, '');
}

// 列出目录
router.get('/api/app/files', async (req, res) => {
  try {
    const dirPath = safePath(req.query.path || '/');
    if (!dirPath) return res.status(400).json({ success: false, error: '非法路径' });

    // 用 ls -la（兼容 BusyBox/Alpine）
    const output = await dockerExecCmd(['exec', APP_CONTAINER, 'sh', '-c', `ls -la '${dirPath}' 2>&1`]);
    const lines = output.split('\n').filter(l => l.trim() && !l.startsWith('total'));
    const items = [];
    for (const line of lines) {
      // BusyBox ls -la 格式: perms links owner group size month day time/year name
      const parts = line.split(/\s+/);
      if (parts.length < 8) continue;
      const perms = parts[0];
      const size = parseInt(parts[4]) || 0;
      const date = parts[5] + ' ' + parts[6] + ' ' + parts[7];
      const name = parts.slice(8).join(' ');
      if (name === '.' || name === '..') continue;
      items.push({
        name,
        type: perms.startsWith('d') ? 'directory' : perms.startsWith('l') ? 'link' : 'file',
        size,
        modified: date,
        permissions: perms
      });
    }
    // 目录在前，文件在后
    items.sort((a, b) => (a.type === 'directory' ? -1 : 1) - (b.type === 'directory' ? -1 : 1) || a.name.localeCompare(b.name));
    res.json({ success: true, data: items, path: dirPath });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 读取文件内容
router.get('/api/app/files/content', async (req, res) => {
  try {
    const filePath = safePath(req.query.path);
    if (!filePath) return res.status(400).json({ success: false, error: '非法路径' });

    // 先检查文件大小（wc -c 兼容 BusyBox）
    const sizeStr = (await dockerExecCmd(['exec', APP_CONTAINER, 'sh', '-c', `wc -c < '${filePath}' 2>/dev/null || echo -1`])).trim();
    const fileSize = parseInt(sizeStr);
    if (isNaN(fileSize)) return res.status(404).json({ success: false, error: '文件不存在' });
    if (fileSize > 512 * 1024) return res.status(400).json({ success: false, error: '文件过大（>512KB），不支持预览' });

    const content = await dockerExecCmd(['exec', APP_CONTAINER, 'sh', '-c', `cat '${filePath}'`]);
    res.json({ success: true, data: { content, size: fileSize, path: filePath } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 保存文件内容
router.put('/api/app/files/content', async (req, res) => {
  try {
    const { path, content } = req.body;
    const filePath = safePath(path);
    if (!filePath) return res.status(400).json({ success: false, error: '非法路径' });
    if (typeof content !== 'string') return res.status(400).json({ success: false, error: '缺少内容' });
    if (Buffer.byteLength(content, 'utf-8') > 1024 * 1024) {
      return res.status(400).json({ success: false, error: '内容过大（>1MB）' });
    }

    // 通过 stdin 管道写入容器，避免 shell 参数长度限制
    const proc = spawn('docker', ['exec', '-i', APP_CONTAINER, 'sh', '-c', `cat > '${filePath}'`]);
    let stderr = '';
    proc.stderr.on('data', d => stderr += d);
    proc.stdin.write(content);
    proc.stdin.end();

    await new Promise((resolve, reject) => {
      proc.on('close', code => code === 0 ? resolve() : reject(new Error(stderr || '写入失败')));
      proc.on('error', reject);
    });

    res.json({ success: true, path: filePath });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 上传文件
router.post('/api/app/files/upload', upload.single('file'), async (req, res) => {
  try {
    const dirPath = safePath(req.body.path || '/app');
    if (!dirPath) return res.status(400).json({ success: false, error: '非法路径' });
    if (!req.file) return res.status(400).json({ success: false, error: '未选择文件' });

    const fileName = req.file.originalname.replace(/['"\\]/g, '');
    const targetPath = dirPath.replace(/\/$/, '') + '/' + fileName;

    // 通过 stdin 传输文件内容到容器
    const base64 = req.file.buffer.toString('base64');
    await dockerExecCmd(['exec', '-i', APP_CONTAINER, 'sh', '-c', `echo '${base64}' | base64 -d > '${targetPath}'`]);
    res.json({ success: true, path: targetPath });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 下载文件
router.get('/api/app/files/download', async (req, res) => {
  try {
    const filePath = safePath(req.query.path);
    if (!filePath) return res.status(400).json({ success: false, error: '非法路径' });

    const fileName = filePath.split('/').pop();

    // 优先从本地文件系统直接读取（性能更好，无大小限制）
    const projectRoot = pathResolve(__dirname, '../../..');
    const localPath = pathResolve(projectRoot, filePath.slice(1)); // 去掉开头的 /
    if (localPath.startsWith(pathResolve(projectRoot, 'app')) && existsSync(localPath)) {
      return res.download(localPath, fileName);
    }

    // 回退：通过 Docker exec 读取
    const base64Data = (await dockerExecCmd(['exec', APP_CONTAINER, 'sh', '-c', `cat '${filePath}' | base64`], 50 * 1024 * 1024)).replace(/\s/g, '');
    const buffer = Buffer.from(base64Data, 'base64');

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 删除文件/目录
router.delete('/api/app/files', async (req, res) => {
  try {
    const targetPath = safePath(req.query.path);
    if (!targetPath) return res.status(400).json({ success: false, error: '非法路径' });
    if (targetPath === '/' || targetPath === '/app') return res.status(400).json({ success: false, error: '不能删除根目录' });

    await dockerExecCmd(['exec', APP_CONTAINER, 'sh', '-c', `rm -rf '${targetPath}'`]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
