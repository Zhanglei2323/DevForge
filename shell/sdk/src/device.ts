import type { ShellBridge, BleDevice, BleConnection, PickedFile, CapturedImage } from './types.js';

export function createDeviceModule(bridge: ShellBridge) {
  return {
    bluetooth: {
      async scan(duration = 5000): Promise<BleDevice[]> {
        const result = await bridge.invoke('ShellBle.scan', { duration });
        return result as BleDevice[];
      },

      async connect(deviceId: string): Promise<BleConnection> {
        await bridge.invoke('ShellBle.connect', { deviceId });
        return {
          deviceId,
          async disconnect() {
            await bridge.invoke('ShellBle.disconnect', { deviceId });
          },
          async write(serviceUUID, characteristicUUID, data) {
            const encoded = Array.from(new Uint8Array(data));
            await bridge.invoke('ShellBle.write', {
              deviceId,
              serviceUUID,
              characteristicUUID,
              data: encoded,
            });
          },
          async read(serviceUUID, characteristicUUID) {
            const result = await bridge.invoke('ShellBle.read', {
              deviceId,
              serviceUUID,
              characteristicUUID,
            });
            return new Uint8Array(result as number[]).buffer;
          },
        };
      },

      async stopScan(): Promise<void> {
        await bridge.invoke('ShellBle.stopScan');
      },

      onDiscovered(callback: (device: BleDevice) => void): () => void {
        return bridge.on('ShellBle.deviceDiscovered', callback as (data: unknown) => void);
      },
    },

    fs: {
      async pickFile(options?: { accept?: string }): Promise<PickedFile> {
        const result = await bridge.invoke('ShellFs.pickFile', options);
        return result as PickedFile;
      },

      async readFile(path: string): Promise<ArrayBuffer> {
        const result = await bridge.invoke('ShellFs.readFile', { path });
        return result as ArrayBuffer;
      },

      async writeFile(path: string, data: ArrayBuffer): Promise<void> {
        await bridge.invoke('ShellFs.writeFile', { path, data: Array.from(new Uint8Array(data)) });
      },
    },

    camera: {
      async capture(options?: { quality?: number }): Promise<CapturedImage> {
        const result = await bridge.invoke('ShellCamera.capture', options);
        return result as CapturedImage;
      },
    },

    clipboard: {
      async read(): Promise<string> {
        const result = await bridge.invoke('ShellClipboard.read');
        return result as string;
      },

      async write(text: string): Promise<void> {
        await bridge.invoke('ShellClipboard.write', { text });
      },
    },

    notification: {
      async show(options: { title: string; body: string }): Promise<void> {
        await bridge.invoke('ShellNotification.show', options);
      },
    },
  };
}

export type DeviceModule = ReturnType<typeof createDeviceModule>;
