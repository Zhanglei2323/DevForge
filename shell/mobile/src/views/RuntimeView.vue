<template>
  <div class="runtime-page">
    <!-- App WebView -->
    <iframe
      v-if="appUrl"
      ref="iframeRef"
      :src="appUrl"
      class="app-frame"
      allow="bluetooth; camera; microphone; geolocation; clipboard-read; clipboard-write"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
    ></iframe>

    <!-- Debug Toolbar (hidden by default, swipe down to reveal) -->
    <transition name="slide">
      <div v-if="showToolbar" class="debug-toolbar">
        <button @click="handleReload" class="toolbar-btn">刷新</button>
        <button @click="handleBackToPicker" class="toolbar-btn">切换应用</button>
        <button @click="handleClearSession" class="toolbar-btn danger">退出登录</button>
        <button @click="showToolbar = false" class="toolbar-btn close">关闭</button>
      </div>
    </transition>

    <!-- Toolbar trigger area (tap top edge) -->
    <div
      class="toolbar-trigger"
      @click="showToolbar = !showToolbar"
    >
      <div class="trigger-handle"></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useShellState } from '../composables/useShellState';

const router = useRouter();
const { runtimeState, clearPath, clearAuth, persistedState } = useShellState();

const iframeRef = ref<HTMLIFrameElement | null>(null);
const showToolbar = ref(false);

const appUrl = computed(() => runtimeState.currentUrl);

onMounted(() => {
  if (!runtimeState.currentPath) {
    router.replace('/picker');
  }
});

function handleReload() {
  if (iframeRef.value) {
    iframeRef.value.src = iframeRef.value.src;
  }
  showToolbar.value = false;
}

function handleBackToPicker() {
  clearPath();
  showToolbar.value = false;
  router.replace('/picker');
}

async function handleClearSession() {
  try {
    await fetch(`${persistedState.controlUrl}/api/auth/logout`, {
      method: 'POST',
    });
  } catch {}
  await clearAuth();
  showToolbar.value = false;
  router.replace('/login');
}
</script>

<style scoped>
.runtime-page {
  width: 100%;
  height: 100vh;
  position: relative;
  background: #fff;
}

.app-frame {
  width: 100%;
  height: 100%;
  border: none;
}

.toolbar-trigger {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 100px;
  height: 20px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 1000;
  cursor: pointer;
  padding-top: env(safe-area-inset-top);
}

.trigger-handle {
  width: 36px;
  height: 4px;
  background: rgba(0, 0, 0, 0.2);
  border-radius: 2px;
  margin-bottom: 4px;
}

.debug-toolbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  padding-top: calc(env(safe-area-inset-top) + 12px);
  background: rgba(26, 26, 26, 0.95);
  backdrop-filter: blur(10px);
  z-index: 999;
}

.toolbar-btn {
  flex: 1;
  padding: 10px 8px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 6px;
  background: transparent;
  color: #fff;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.toolbar-btn:active {
  background: rgba(255, 255, 255, 0.1);
}

.toolbar-btn.danger {
  border-color: #e53e3e;
  color: #fc8181;
}

.toolbar-btn.close {
  flex: 0;
  padding: 10px 14px;
  border-color: rgba(255, 255, 255, 0.1);
  color: #999;
}

.slide-enter-active, .slide-leave-active {
  transition: transform 0.25s ease;
}

.slide-enter-from, .slide-leave-to {
  transform: translateY(-100%);
}
</style>
