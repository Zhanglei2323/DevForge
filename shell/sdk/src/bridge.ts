import type { ShellBridge, BridgeType } from './types.js';

/**
 * Detect the current platform bridge type
 */
export function detectBridge(): BridgeType {
  if (typeof window === 'undefined') return 'web';

  // Electron: preload injects Shell API via contextBridge
  if ((window as any).__SHELL_ELECTRON__) return 'electron';

  // Capacitor: check for Capacitor global
  if ((window as any).Capacitor?.isNativePlatform?.()) return 'capacitor';

  return 'web';
}

/**
 * Create a bridge adapter for the current platform
 */
export function createBridge(): ShellBridge {
  const type = detectBridge();

  switch (type) {
    case 'capacitor':
      return createCapacitorBridge();
    case 'electron':
      return createElectronBridge();
    default:
      return createWebBridge();
  }
}

function createCapacitorBridge(): ShellBridge {
  const listeners = new Map<string, Set<(data: unknown) => void>>();

  return {
    type: 'capacitor',
    async invoke(method, args) {
      const Capacitor = (window as any).Capacitor;
      if (!Capacitor) throw new Error('Capacitor not available');

      const [plugin, action] = method.split('.');
      const pluginInstance = Capacitor.Plugins[plugin];
      if (!pluginInstance) throw new Error(`Plugin ${plugin} not found`);
      return pluginInstance[action](args);
    },
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(callback);

      const Capacitor = (window as any).Capacitor;
      let removeListener: (() => void) | null = null;

      if (Capacitor?.Plugins) {
        const [plugin, eventName] = event.split('.');
        const pluginInstance = Capacitor.Plugins[plugin];
        if (pluginInstance?.addListener) {
          pluginInstance.addListener(eventName, callback).then((handle: any) => {
            removeListener = () => handle.remove();
          });
        }
      }

      return () => {
        listeners.get(event)?.delete(callback);
        removeListener?.();
      };
    }
  };
}

function createElectronBridge(): ShellBridge {
  const listeners = new Map<string, Set<(data: unknown) => void>>();

  return {
    type: 'electron',
    async invoke(method, args) {
      const shell = (window as any).Shell;
      if (!shell?.invoke) throw new Error('Electron Shell bridge not available');
      return shell.invoke(method, args);
    },
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(callback);

      const shell = (window as any).Shell;
      let cleanup: (() => void) | null = null;
      if (shell?.on) {
        cleanup = shell.on(event, callback);
      }

      return () => {
        listeners.get(event)?.delete(callback);
        cleanup?.();
      };
    }
  };
}

function createWebBridge(): ShellBridge {
  return {
    type: 'web',
    async invoke(method, _args) {
      throw new Error(`Shell.${method} is not available in browser mode`);
    },
    on(_event, _callback) {
      // No-op in browser mode
      return () => {};
    }
  };
}
