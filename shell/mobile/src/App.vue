<template>
  <div class="shell-app">
    <router-view />
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useShellState } from './composables/useShellState';
import { App as CapApp } from '@capacitor/app';

const router = useRouter();
const { init, persistedState, runtimeState } = useShellState();

onMounted(async () => {
  await init();

  // State machine: decide initial route
  if (!persistedState.authToken) {
    router.replace('/login');
  } else if (runtimeState.currentPath) {
    // Warm resume (process still alive) - stay on runtime
    router.replace('/runtime');
  } else {
    // Cold start with existing auth - go to picker
    router.replace('/picker');
  }

  // Handle app state changes (background/foreground)
  CapApp.addListener('appStateChange', ({ isActive }) => {
    if (isActive && persistedState.authToken && runtimeState.currentPath) {
      // Returning from background with path - stay on runtime
      router.replace('/runtime');
    }
  });

  // Handle back button on Android
  CapApp.addListener('backButton', () => {
    const currentRoute = router.currentRoute.value.name;
    if (currentRoute === 'runtime') {
      // In runtime, go back to picker (clear path)
      runtimeState.currentPath = null;
      runtimeState.currentUrl = null;
      router.replace('/picker');
    } else if (currentRoute === 'picker') {
      // In picker, minimize app
      CapApp.minimizeApp();
    }
  });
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

/* Safe area padding for iOS notch */
.shell-app {
  padding-top: env(safe-area-inset-top);
  padding-bottom: env(safe-area-inset-bottom);
  padding-left: env(safe-area-inset-left);
  padding-right: env(safe-area-inset-right);
}
</style>
