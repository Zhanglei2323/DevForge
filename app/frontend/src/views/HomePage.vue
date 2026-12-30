<template>
  <div class="home">
    <h1>DevForge</h1>
    <p class="sub">DevForge · 应用入口</p>

    <div v-if="state === 'ready' && pages.length" class="page-list">
      <router-link v-for="p in pages" :key="p.id" :to="p.route_path" class="page-item">
        <span class="dot"></span>
        <span class="name">{{ p.title }}</span>
        <span class="path">{{ p.route_path }}</span>
      </router-link>
    </div>
    <p v-else-if="state === 'ready'" class="empty">暂无交互页面，在控制台对话中创建</p>
    <p v-else-if="state === 'unauthorized'" class="empty">
      应用列表只对已登录控制台的访问显示。请先登录 DevForge 控制台，或从控制台顶栏进入本环境后再打开这个页面
    </p>
    <p v-else-if="state === 'failed'" class="empty">暂时读不到应用列表，请稍后刷新再试</p>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'

const pages = ref([])
// loading：读取中；ready：读到了（可能为空）；unauthorized：没有控制台的登录或授权（控制端返回 401）；failed：没读到（网络或服务器异常）
const state = ref('loading')

onMounted(async () => {
  try {
    // 从控制端读活跃页面列表。两种环境都用相对地址：开发环境由 Vite 的代理转给控制端，
    // 生产环境由应用后端转给控制端（原来写死成 http://<主机名>:3000 直连，经反向代理、按域名访问时到不了）。
    // 读不读得到由控制端决定：需要控制台的登录，或公网入口发给这个主机名的授权；没有时它返回 401
    const r = await fetch('/api/pages/active')
    if (r.status === 401) { state.value = 'unauthorized'; return }
    const d = await r.json()
    if (!r.ok || !d.success) throw new Error(String(r.status))
    pages.value = Array.isArray(d.data) ? d.data : []
    state.value = 'ready'
  } catch {
    state.value = 'failed'
  }
})
</script>

<style scoped>
.home { max-width: 700px; margin: 0 auto; padding: 60px 20px; }
h1 { font-size: 28px; font-weight: 900; text-transform: uppercase; letter-spacing: -.02em; text-align: center; }
.sub { text-align: center; font-size: 13px; color: #888; margin-top: 6px; margin-bottom: 40px; }
.page-list { display: flex; flex-direction: column; gap: 8px; }
.page-item {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px; background: white; border: 2px solid #000;
  text-decoration: none; color: #1a1a1a; box-shadow: 3px 3px 0 #000; transition: all .15s;
}
.page-item:hover { transform: translate(1px,1px); box-shadow: 2px 2px 0 #000; background: #f5f5f5; }
.dot { width: 8px; height: 8px; background: #22c55e; border-radius: 50%; flex-shrink: 0; }
.name { font-weight: 600; font-size: 14px; }
.path { margin-left: auto; font-size: 11px; color: #aaa; font-family: monospace; }
.empty { text-align: center; color: #bbb; font-size: 14px; line-height: 1.7; padding: 0 12px; }
</style>
