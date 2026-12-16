import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('__SHELL_ELECTRON__', true);
contextBridge.exposeInMainWorld('__SHELL_PLATFORM__', process.platform);
contextBridge.exposeInMainWorld('__SHELL_VERSION__', '0.1.0');

contextBridge.exposeInMainWorld('Shell', {
  // Navigation
  loadAppUrl: (url: string) => ipcRenderer.invoke('shell:loadAppUrl', url),
  loadShellUI: () => ipcRenderer.invoke('shell:loadShellUI'),
  reload: () => ipcRenderer.invoke('shell:reload'),

  // Runtime: check if there's main-process code for a path
  checkRuntime: (controlUrl: string, routePath: string, token?: string) =>
    ipcRenderer.invoke('shell:checkRuntime', controlUrl, routePath, token),

  // Runtime: user approved, load the code
  loadRuntime: (controlUrl: string, routePath: string, code: string, hash: string) =>
    ipcRenderer.invoke('shell:loadRuntime', controlUrl, routePath, code, hash),

  // Runtime: unload
  unloadRuntime: (routePath: string) =>
    ipcRenderer.invoke('shell:unloadRuntime', routePath),

  // Log reporting & debug registration
  setLogTarget: (controlUrl: string) => ipcRenderer.invoke('shell:setLogTarget', controlUrl),
  registerDebug: (controlUrl: string) => ipcRenderer.invoke('shell:registerDebug', controlUrl),

  // System
  getPlatform: () => ipcRenderer.invoke('shell:getPlatform'),
  getVersion: () => ipcRenderer.invoke('shell:getVersion'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),

  // Generic invoke for Shell SDK
  invoke: (method: string, args?: Record<string, unknown>) => {
    // Allow all Shell* and shell:* IPC methods (runtime code registers these)
    if (!method.startsWith('Shell') && !method.startsWith('shell:')) {
      return Promise.reject(new Error(`IPC method not allowed: ${method}`));
    }
    return ipcRenderer.invoke(method, args);
  },

  on: (channel: string, callback: (data: unknown) => void) => {
    const handler = (_event: any, data: unknown) => callback(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
