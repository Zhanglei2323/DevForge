<template>
  <section id="architecture" class="py-20 px-6 bg-paper">
    <div class="max-w-4xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">架构概览</h2>
      <p class="text-ink-500 text-center mb-14 max-w-xl mx-auto">
        Control 容器通过 Docker Socket 管理 App 容器，每次对话都可能让系统长出新能力
      </p>

      <div class="flex flex-col gap-6">
        <!-- Control 容器 -->
        <div class="rounded-2xl border-2 border-brand-300 bg-brand-50/50 p-8">
          <div class="flex items-center gap-3 mb-4">
            <div class="w-10 h-10 rounded-lg bg-brand-500 flex items-center justify-center text-white font-bold text-sm">C</div>
            <div>
              <h3 class="font-bold text-ink-900 text-lg">CONTROL 容器（大脑）</h3>
              <p class="text-ink-500 text-sm">:3000 — API + WebSocket + 静态前端</p>
            </div>
          </div>
          <div class="grid sm:grid-cols-2 gap-3">
            <div v-for="item in controlItems" :key="item"
                 class="px-4 py-2.5 rounded-lg bg-paper text-sm text-ink-700 border border-brand-200">
              {{ item }}
            </div>
          </div>
        </div>

        <!-- 连接箭头 -->
        <div class="flex justify-center text-ink-400">
          <div class="flex flex-col items-center">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 14l-7 7m0 0l-7-7m7 7V3"/>
            </svg>
            <span class="text-xs mt-1">Docker API</span>
          </div>
        </div>

        <!-- App 容器 -->
        <div class="rounded-2xl border-2 border-ink-200 bg-ink-100/50 p-8">
          <div class="flex items-center gap-3 mb-4">
            <div class="w-10 h-10 rounded-lg bg-ink-700 flex items-center justify-center text-white font-bold text-sm">A</div>
            <div>
              <h3 class="font-bold text-ink-900 text-lg">APP 容器（身体）</h3>
              <p class="text-ink-500 text-sm">Vue 3 前端 :5174 + Express :3001</p>
            </div>
          </div>
          <div class="grid sm:grid-cols-2 gap-3">
            <div v-for="item in appItems" :key="item"
                 class="px-4 py-2.5 rounded-lg bg-paper text-sm text-ink-700 border border-ink-200">
              {{ item }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
const controlItems = [
  'AI 代码生成引擎',
  'Docker Socket 控制权',
  '代码生成 + 热部署',
  'WebSocket 实时通信',
]

const appItems = [
  '所有 AI 生成的页面',
  '所有 AI 生成的 API',
  'Supabase 云端数据存储',
  'PWA 离线支持',
]
</script>
