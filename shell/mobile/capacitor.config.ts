import type { CapacitorConfig } from '@capacitor/cli';

const devUrl = process.env.SHELL_DEV_URL;

const config: CapacitorConfig = {
  appId: 'com.selfsystem.shell',
  appName: 'Self Shell',
  webDir: 'dist',
  server: devUrl ? {
    url: devUrl,
    cleartext: true,
  } : undefined,
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#fcfbf9',
  },
  android: {
    backgroundColor: '#fcfbf9',
    allowMixedContent: true,
  },
  plugins: {
    Keyboard: {
      resize: 'body',
      resizeOnFullScreen: true,
    },
  },
};

export default config;
