import { ref, reactive } from 'vue';
import { Preferences } from '@capacitor/preferences';

/**
 * Shell state management
 *
 * - Auth token: persisted via Capacitor Preferences (survives process kill)
 * - Current path: runtime memory only (cleared on cold start)
 * - Recent paths: persisted for UI convenience
 */

// Runtime state (memory only - lost when process dies)
const runtimeState = reactive({
  currentPath: null as string | null,
  currentUrl: null as string | null,
});

// Persisted state (survives process kill)
const persistedState = reactive({
  authToken: null as string | null,
  baseUrl: '' as string,
  controlUrl: '' as string,
  recentPaths: [] as string[],
});

const isInitialized = ref(false);

const STORAGE_KEYS = {
  AUTH_TOKEN: 'shell_auth_token',
  BASE_URL: 'shell_base_url',
  CONTROL_URL: 'shell_control_url',
  RECENT_PATHS: 'shell_recent_paths',
};

export function useShellState() {
  async function init() {
    if (isInitialized.value) return;

    const [token, baseUrl, controlUrl, recentPaths] = await Promise.all([
      Preferences.get({ key: STORAGE_KEYS.AUTH_TOKEN }),
      Preferences.get({ key: STORAGE_KEYS.BASE_URL }),
      Preferences.get({ key: STORAGE_KEYS.CONTROL_URL }),
      Preferences.get({ key: STORAGE_KEYS.RECENT_PATHS }),
    ]);

    persistedState.authToken = token.value;
    persistedState.baseUrl = baseUrl.value || '';
    persistedState.controlUrl = controlUrl.value || '';
    persistedState.recentPaths = recentPaths.value ? JSON.parse(recentPaths.value) : [];

    isInitialized.value = true;
  }

  async function setAuth(token: string, controlUrl: string, appUrl: string) {
    persistedState.authToken = token;
    persistedState.controlUrl = controlUrl;
    persistedState.baseUrl = appUrl;
    await Promise.all([
      Preferences.set({ key: STORAGE_KEYS.AUTH_TOKEN, value: token }),
      Preferences.set({ key: STORAGE_KEYS.CONTROL_URL, value: controlUrl }),
      Preferences.set({ key: STORAGE_KEYS.BASE_URL, value: appUrl }),
    ]);
  }

  async function clearAuth() {
    persistedState.authToken = null;
    runtimeState.currentPath = null;
    runtimeState.currentUrl = null;
    await Promise.all([
      Preferences.remove({ key: STORAGE_KEYS.AUTH_TOKEN }),
    ]);
  }

  function selectPath(path: string) {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    runtimeState.currentPath = normalized;
    const base = persistedState.baseUrl.replace(/\/$/, '');
    runtimeState.currentUrl = `${base}${normalized}`;

    // Update recent paths
    const recent = persistedState.recentPaths.filter(p => p !== normalized);
    recent.unshift(normalized);
    persistedState.recentPaths = recent.slice(0, 10);
    Preferences.set({
      key: STORAGE_KEYS.RECENT_PATHS,
      value: JSON.stringify(persistedState.recentPaths),
    });
  }

  function clearPath() {
    runtimeState.currentPath = null;
    runtimeState.currentUrl = null;
  }

  return {
    runtimeState,
    persistedState,
    isInitialized,
    init,
    setAuth,
    clearAuth,
    selectPath,
    clearPath,
  };
}
