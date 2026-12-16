<template>
  <div class="shell-app">
    <router-view />
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();

// Shell state (persisted in localStorage for desktop)
const state = {
  get authToken() { return localStorage.getItem('shell_auth_token'); },
  set authToken(v: string | null) {
    if (v) localStorage.setItem('shell_auth_token', v);
    else localStorage.removeItem('shell_auth_token');
  },
  get controlUrl() { return localStorage.getItem('shell_control_url') || ''; },
  set controlUrl(v: string) { localStorage.setItem('shell_control_url', v); },
  get appUrl() { return localStorage.getItem('shell_app_url') || ''; },
  set appUrl(v: string) { localStorage.setItem('shell_app_url', v); },
};

declare const Shell: any;

onMounted(async () => {
  if (state.authToken && state.controlUrl) {
    // 已登录 → 自动注册调试机 + 日志上报
    if (typeof Shell !== 'undefined') {
      Shell.setLogTarget(state.controlUrl).catch(() => {});
      Shell.registerDebug(state.controlUrl).catch(() => {});
    }
    router.replace('/picker');
  } else {
    router.replace('/login');
  }
});
</script>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, .shell-app {
  width: 100%;
  height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: #fcfbf9;
  color: #1a1a1a;
}
</style>
