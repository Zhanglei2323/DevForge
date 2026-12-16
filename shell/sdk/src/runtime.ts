import type { Platform, RuntimeInfo, ShellBridge, BridgeType } from './types.js';

const SDK_VERSION = '0.1.0';

function bridgeToPlatform(bridgeType: BridgeType): Platform {
  if (bridgeType === 'capacitor') {
    const device = (window as any).Capacitor?.getPlatform?.();
    if (device === 'ios') return 'ios';
    if (device === 'android') return 'android';
    return 'web';
  }
  if (bridgeType === 'electron') {
    const platform = (window as any).__SHELL_PLATFORM__;
    if (platform === 'darwin') return 'macos';
    if (platform === 'linux') return 'linux';
    return 'windows';
  }
  return 'web';
}

export function createRuntimeModule(bridge: ShellBridge) {
  const platform = bridgeToPlatform(bridge.type);

  return {
    getPlatform(): Platform {
      return platform;
    },

    getVersion(): string {
      return SDK_VERSION;
    },

    isNative(): boolean {
      return bridge.type !== 'web';
    },

    getInfo(): RuntimeInfo {
      return {
        platform,
        version: SDK_VERSION,
        isNative: bridge.type !== 'web',
        shellVersion: (window as any).__SHELL_VERSION__,
      };
    },

    getBridgeType(): BridgeType {
      return bridge.type;
    },
  };
}

export type RuntimeModule = ReturnType<typeof createRuntimeModule>;
