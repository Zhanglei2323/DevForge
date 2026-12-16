import { app, BrowserWindow, globalShortcut } from 'electron';
import { join } from 'path';
import { WindowManager } from './window-manager';
import { registerCoreIPC } from './ipc-core';
import { startDebugServer, registerToControl } from './debug-server';

const isDev = !app.isPackaged;

// 远程调试：任意浏览器访问 http://{这台机器IP}:9222 即可调试渲染进程
if (isDev) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222');
  app.commandLine.appendSwitch('remote-debugging-address', '0.0.0.0');
}

let mainWindow: BrowserWindow | null = null;
let windowManager: WindowManager;

async function createWindow() {
  windowManager = new WindowManager(isDev);
  registerCoreIPC(windowManager);

  mainWindow = windowManager.createMainWindow();

  // 启动远程调试 WebSocket 服务（浏览器可通过桥接脚本调用主进程能力）
  if (isDev) startDebugServer();

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }

  // Esc / Ctrl+Shift+H → back to picker
  globalShortcut.register('CommandOrControl+Shift+H', () => windowManager.loadShellUI());

  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.key === 'Escape' && !input.alt && !input.control && !input.shift) {
      const url = mainWindow?.webContents.getURL() || '';
      const rendererUrl = process.env.ELECTRON_RENDERER_URL || '';
      if (rendererUrl && !url.startsWith(rendererUrl)) {
        windowManager.loadShellUI();
      }
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  globalShortcut.unregisterAll();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
