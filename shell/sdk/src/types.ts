// ===== Auth =====
export interface Session {
  token: string;
  userId?: string;
  username?: string;
}

export interface LoginCredentials {
  username: string;
  password: string;
}

// ===== App =====
export interface PageInfo {
  id: string;
  title: string;
  description?: string;
  routePath: string;
  status: 'active' | 'inactive' | 'building';
  isFeatured?: boolean;
  pwaName?: string;
  pwaIcon?: string;
  lastHeartbeat?: string;
}

// ===== Device =====
export interface BleDevice {
  id: string;
  name: string;
  rssi?: number;
}

export interface BleConnection {
  deviceId: string;
  disconnect(): Promise<void>;
  write(serviceUUID: string, characteristicUUID: string, data: ArrayBuffer): Promise<void>;
  read(serviceUUID: string, characteristicUUID: string): Promise<ArrayBuffer>;
}

export interface PickedFile {
  name: string;
  path: string;
  size: number;
  mimeType?: string;
  data?: ArrayBuffer;
}

export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
}

// ===== Runtime =====
export type Platform = 'ios' | 'android' | 'windows' | 'macos' | 'linux' | 'web';

export interface RuntimeInfo {
  platform: Platform;
  version: string;
  isNative: boolean;
  shellVersion?: string;
}

// ===== Bridge =====
export type BridgeType = 'capacitor' | 'electron' | 'web';

export interface ShellBridge {
  type: BridgeType;
  invoke(method: string, args?: Record<string, unknown>): Promise<unknown>;
  on(event: string, callback: (data: unknown) => void): () => void;
}

// ===== Config =====
export interface ShellConfig {
  controlUrl: string;
  appUrl: string;
}

// ===== SDK Options =====
export interface ShellSDKOptions {
  controlUrl?: string;
  appUrl?: string;
}
