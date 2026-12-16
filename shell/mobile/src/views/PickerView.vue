<template>
  <div class="picker-page">
    <header class="header">
      <h1>选择应用</h1>
      <button @click="handleLogout" class="btn-logout">退出登录</button>
    </header>

    <!-- Search -->
    <div class="search-bar">
      <input
        v-model="searchQuery"
        type="text"
        placeholder="搜索或输入路径..."
        @keydown.enter="handleCustomPath"
      />
    </div>

    <!-- Recent paths -->
    <section v-if="recentPaths.length && !searchQuery" class="section">
      <h2 class="section-title">最近使用</h2>
      <div class="path-list">
        <button
          v-for="path in recentPaths"
          :key="path"
          @click="handleSelect(path)"
          class="path-item recent"
        >
          <span class="path-icon">&#x1f551;</span>
          <span class="path-text">{{ path }}</span>
        </button>
      </div>
    </section>

    <!-- All pages -->
    <section class="section">
      <h2 class="section-title">
        {{ searchQuery ? '搜索结果' : '全部应用' }}
      </h2>

      <div v-if="loading" class="loading">加载中...</div>

      <div v-else-if="filteredPages.length === 0" class="empty">
        <p>未找到应用</p>
        <button
          v-if="searchQuery"
          @click="handleCustomPath"
          class="btn-custom"
        >
          打开 "{{ searchQuery }}" 作为自定义路径
        </button>
      </div>

      <div v-else class="path-list">
        <button
          v-for="page in filteredPages"
          :key="page.id"
          @click="handleSelect(page.routePath)"
          class="path-item"
        >
          <div class="path-info">
            <span class="path-name">{{ page.title }}</span>
            <span class="path-route">{{ page.routePath }}</span>
          </div>
          <span
            class="status-dot"
            :class="page.status"
          ></span>
        </button>
      </div>
    </section>

    <!-- Manual path input -->
    <section class="section">
      <h2 class="section-title">自定义路径</h2>
      <div class="custom-input">
        <input
          v-model="customPath"
          type="text"
          placeholder="/my-app"
          @keydown.enter="handleCustomPath"
        />
        <button @click="handleCustomPath" class="btn-go">打开</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useShellState } from '../composables/useShellState';

const router = useRouter();
const { persistedState, selectPath, clearAuth } = useShellState();

interface PageInfo {
  id: string;
  title: string;
  routePath: string;
  status: string;
  description?: string;
}

const pages = ref<PageInfo[]>([]);
const searchQuery = ref('');
const customPath = ref('');
const loading = ref(true);

const recentPaths = computed(() => persistedState.recentPaths);

const filteredPages = computed(() => {
  if (!searchQuery.value) return pages.value;
  const q = searchQuery.value.toLowerCase();
  return pages.value.filter(p =>
    p.title.toLowerCase().includes(q) ||
    p.routePath.toLowerCase().includes(q) ||
    (p.description || '').toLowerCase().includes(q)
  );
});

onMounted(async () => {
  await fetchPages();
});

async function fetchPages() {
  loading.value = true;
  try {
    const controlUrl = persistedState.controlUrl;
    const res = await fetch(`${controlUrl}/api/pages`, {
    });
    if (!res.ok) throw new Error('获取页面列表失败');
    const data = await res.json();
    const list = data.data || data.pages || data || [];
    pages.value = (Array.isArray(list) ? list : []).map((p: any) => ({
      id: p.id,
      title: p.title || p.pwa_name || p.route_path,
      routePath: p.route_path,
      status: p.status,
      description: p.description,
    }));
  } catch (err) {
    console.error('Failed to load pages:', err);
  } finally {
    loading.value = false;
  }
}

function handleSelect(path: string) {
  selectPath(path);
  router.replace('/runtime');
}

function handleCustomPath() {
  const path = customPath.value || searchQuery.value;
  if (!path) return;
  handleSelect(path);
}

async function handleLogout() {
  try {
    await fetch(`${persistedState.controlUrl}/api/auth/logout`, {
      method: 'POST',
    });
  } catch {}
  await clearAuth();
  router.replace('/login');
}
</script>

<style scoped>
.picker-page {
  min-height: 100vh;
  padding: 16px;
  padding-bottom: 100px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.header h1 {
  font-size: 24px;
  font-weight: 700;
}

.btn-logout {
  padding: 6px 12px;
  border: 1px solid #ddd;
  border-radius: 6px;
  background: transparent;
  font-size: 13px;
  color: #666;
  cursor: pointer;
}

.search-bar {
  margin-bottom: 20px;
}

.search-bar input {
  width: 100%;
  padding: 12px 14px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-size: 15px;
  outline: none;
  background: #fff;
}

.search-bar input:focus {
  border-color: #333;
}

.section {
  margin-bottom: 24px;
}

.section-title {
  font-size: 13px;
  font-weight: 600;
  color: #888;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 8px;
}

.path-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.path-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: #fff;
  border: 1px solid #eee;
  border-radius: 10px;
  cursor: pointer;
  text-align: left;
  width: 100%;
  transition: background 0.15s;
}

.path-item:active {
  background: #f5f5f5;
}

.path-item.recent {
  background: #fafafa;
}

.path-icon {
  font-size: 18px;
}

.path-text {
  font-size: 15px;
  font-weight: 500;
  font-family: monospace;
}

.path-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.path-name {
  font-size: 15px;
  font-weight: 500;
}

.path-route {
  font-size: 12px;
  color: #888;
  font-family: monospace;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ccc;
}

.status-dot.active {
  background: #48bb78;
}

.status-dot.building {
  background: #ecc94b;
}

.status-dot.inactive {
  background: #ccc;
}

.loading, .empty {
  text-align: center;
  padding: 32px;
  color: #888;
  font-size: 14px;
}

.btn-custom {
  margin-top: 12px;
  padding: 10px 16px;
  background: #1a1a1a;
  color: #fff;
  border: none;
  border-radius: 6px;
  font-size: 14px;
  cursor: pointer;
}

.custom-input {
  display: flex;
  gap: 8px;
}

.custom-input input {
  flex: 1;
  padding: 12px 14px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-size: 15px;
  font-family: monospace;
  outline: none;
  background: #fff;
}

.custom-input input:focus {
  border-color: #333;
}

.btn-go {
  padding: 12px 20px;
  background: #1a1a1a;
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}

.btn-go:active {
  opacity: 0.8;
}
</style>
