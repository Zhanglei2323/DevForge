import { createBridge, detectBridge } from './bridge.js';
import { createAuthModule } from './auth.js';
import { createAppModule } from './app.js';
import { createDeviceModule } from './device.js';
import { createRuntimeModule } from './runtime.js';
import type { ShellSDKOptions, ShellConfig } from './types.js';

export * from './types.js';
export { detectBridge } from './bridge.js';

/**
 * Initialize the Shell SDK
 *
 * Usage:
 *   const shell = createShell({ controlUrl: 'http://localhost:3000', appUrl: 'http://localhost:5174' });
 *   await shell.auth.login({ username: 'admin', password: '***' });
 *   const pages = await shell.app.listPaths();
 *   shell.app.selectPath('/my-app');
 *
 * Or access the global instance:
 *   window.Shell (automatically set if running inside a shell)
 */
export function createShell(options: ShellSDKOptions = {}) {
  const config: ShellConfig = {
    controlUrl: options.controlUrl || inferControlUrl(),
    appUrl: options.appUrl || inferAppUrl(),
  };

  const bridge = createBridge();
  const authModule = createAuthModule(config);
  const appModule = createAppModule(config, () => authModule.getSession());
  const deviceModule = createDeviceModule(bridge);
  const runtimeModule = createRuntimeModule(bridge);

  const shell = {
    auth: authModule,
    app: appModule,
    device: deviceModule,
    runtime: runtimeModule,
    config,
  };

  // Expose globally for convenience
  if (typeof window !== 'undefined') {
    (window as any).ShellSDK = shell;
  }

  return shell;
}

export type Shell = ReturnType<typeof createShell>;

/**
 * Infer control URL from current page location
 */
function inferControlUrl(): string {
  if (typeof window === 'undefined') return 'http://localhost:3000';
  // If running on app frontend (port 5174/3001), control is on port 3000
  const loc = window.location;
  return `${loc.protocol}//${loc.hostname}:3000`;
}

/**
 * Infer app URL from current page location
 */
function inferAppUrl(): string {
  if (typeof window === 'undefined') return 'http://localhost:5174';
  const loc = window.location;
  return `${loc.protocol}//${loc.hostname}:5174`;
}
