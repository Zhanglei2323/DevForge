import { BrowserWindow, screen } from 'electron';
import { join } from 'path';

export class WindowManager {
  private isDev: boolean;
  private mainWindow: BrowserWindow | null = null;
  private appWindow: BrowserWindow | null = null;

  constructor(isDev: boolean) {
    this.isDev = isDev;
  }

  getPreloadPath(): string {
    return join(__dirname, '../preload/index.js');
  }

  createMainWindow(): BrowserWindow {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;

    this.mainWindow = new BrowserWindow({
      width: Math.min(1200, width),
      height: Math.min(800, height),
      minWidth: 400,
      minHeight: 600,
      title: 'Self Shell',
      webPreferences: {
        preload: this.getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
      show: false,
    });

    this.mainWindow.once('ready-to-show', () => {
      this.mainWindow?.show();
    });

    return this.mainWindow;
  }

  /**
   * Open the app URL in the main window (replace shell UI with app page)
   */
  async loadAppUrl(url: string): Promise<void> {
    if (!this.mainWindow) return;
    await this.mainWindow.loadURL(url);
  }

  /**
   * Go back to shell UI
   */
  async loadShellUI(): Promise<void> {
    if (!this.mainWindow) return;
    if (this.isDev && process.env.ELECTRON_RENDERER_URL) {
      await this.mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      const rendererPath = join(__dirname, '../renderer/index.html');
      await this.mainWindow.loadFile(rendererPath);
    }
  }

  /**
   * Reload current page
   */
  reload(): void {
    this.mainWindow?.webContents.reload();
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow;
  }
}
