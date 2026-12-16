import { ipcMain, shell } from 'electron';
import { join } from 'path';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { app } from 'electron';
import { WindowManager } from './window-manager';
import { registerToControl } from './debug-server';

const platform = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
const cacheDir = join(app.getPath('userData'), 'runtime-cache');
if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true });

// Per-path runtime state
const loadedRuntimes = new Map<string, { hash: string; module: any }>();

export function registerCoreIPC(windowManager: WindowManager) {
  // === Navigation ===

  ipcMain.handle('shell:loadAppUrl', async (_event, url: string) => {
    await windowManager.loadAppUrl(url);
    return { success: true };
  });

  ipcMain.handle('shell:loadShellUI', async () => {
    await windowManager.loadShellUI();
    return { success: true };
  });

  ipcMain.handle('shell:reload', () => {
    windowManager.reload();
    return { success: true };
  });

  // === Runtime: Check for update ===
  // Returns { exists, hasUpdate, remoteCode, localCode, hash }

  ipcMain.handle('shell:checkRuntime', async (_event, controlUrl: string, routePath: string, token?: string) => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${controlUrl}/api/shell/runtime?path=${encodeURIComponent(routePath)}&platform=${platform}`, { headers });
      if (!res.ok) return { success: true, exists: false };

      const data = await res.json();
      if (!data.exists) return { success: true, exists: false };

      const loaded = loadedRuntimes.get(routePath);
      const cachedPath = join(cacheDir, `${routePath.replace(/\//g, '_')}-${platform}.js`);
      const localCode = existsSync(cachedPath) ? readFileSync(cachedPath, 'utf-8') : null;

      // 用磁盘缓存的 hash 对比远程 hash，而不是只看内存
      const { createHash } = require('crypto');
      const cachedHash = localCode ? createHash('sha256').update(localCode).digest('hex') : null;
      const hasUpdate = cachedHash !== data.hash; // 缓存hash和远程不一致才算有更新

      return {
        success: true,
        exists: true,
        hasUpdate,
        isFirstLoad: !localCode,
        remoteCode: data.code,
        localCode,
        remoteHash: data.hash,
        localHash: cachedHash,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // === Runtime: User approved, load it ===

  ipcMain.handle('shell:loadRuntime', async (_event, controlUrl: string, routePath: string, code: string, hash: string) => {
    try {
      // Dispose previous runtime for this path
      const prev = loadedRuntimes.get(routePath);
      if (prev?.module?.dispose) {
        try { await prev.module.dispose(); } catch {}
      }

      // Save to cache
      const cachedPath = join(cacheDir, `${routePath.replace(/\//g, '_')}-${platform}.js`);
      writeFileSync(cachedPath, code);

      // Clear require cache
      delete require.cache[cachedPath];

      // Load
      const mod = require(cachedPath);
      if (typeof mod.init === 'function') {
        await mod.init({
          controlUrl,
          routePath,
          mainWindow: windowManager.getMainWindow(),
          platform,
        });
      }

      loadedRuntimes.set(routePath, { hash, module: mod });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // === Runtime: Unload for a path ===

  ipcMain.handle('shell:unloadRuntime', async (_event, routePath: string) => {
    const loaded = loadedRuntimes.get(routePath);
    if (loaded?.module?.dispose) {
      try { await loaded.module.dispose(); } catch {}
    }
    loadedRuntimes.delete(routePath);
    return { success: true };
  });

  // === System ===

  ipcMain.handle('shell:getPlatform', () => platform);

  ipcMain.handle('shell:getVersion', () => ({
    shell: '0.1.0',
    electron: process.versions.electron,
    node: process.versions.node,
  }));

  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    await shell.openExternal(url);
    return { success: true };
  });

  // === Log reporting to self-system ===

  let logControlUrl: string | null = null;

  ipcMain.handle('shell:setLogTarget', (_event, controlUrl: string) => {
    logControlUrl = controlUrl;
    // Hook into console to auto-report runtime logs
    const origLog = console.log;
    const origError = console.error;
    const origWarn = console.warn;

    const sendLog = (logs: string, level: string) => {
      if (!logControlUrl) return;
      fetch(`${logControlUrl}/api/shell/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logs, level }),
      }).catch(() => {});
    };

    console.log = (...args: any[]) => {
      origLog.apply(console, args);
      const msg = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
      if (msg.includes('[Shell') || msg.includes('[win32') || msg.includes('[darwin') || msg.includes('[linux')) {
        sendLog(msg, 'info');
      }
    };

    console.error = (...args: any[]) => {
      origError.apply(console, args);
      const msg = args.map(a => typeof a === 'string' ? a : (a?.stack || JSON.stringify(a))).join(' ');
      sendLog(msg, 'error');
    };

    console.warn = (...args: any[]) => {
      origWarn.apply(console, args);
      const msg = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
      sendLog(msg, 'warn');
    };

    return { success: true };
  });

  // === Register to control as debug machine ===

  ipcMain.handle('shell:registerDebug', (_event, controlUrl: string) => {
    registerToControl(controlUrl);
    return { success: true };
  });
}
