<template>
  <section id="architecture" class="py-20 px-6 bg-paper">
    <div class="max-w-4xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">架构概览</h2>
      <p class="text-ink-500 text-center mb-14 max-w-xl mx-auto">
        控制台负责对话、调度和版本管理；AI 执行引擎在隔离的容器里改代码；应用在开发与生产两个容器里运行
      </p>

      <div class="flex flex-col gap-6">
        <!-- Control 容器 -->
        <div class="rounded-2xl border-2 border-brand-300 bg-brand-50/50 p-8">
          <div class="flex items-center gap-3 mb-4">
            <div class="w-10 h-10 rounded-lg bg-brand-500 flex items-center justify-center text-white font-bold text-sm">C</div>
            <div>
              <h3 class="font-bold text-ink-900 text-lg">控制台（控制容器）</h3>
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
            <span class="text-xs mt-1">Docker API 与共享代码卷</span>
          </div>
        </div>

        <!-- App 容器 -->
        <div class="rounded-2xl border-2 border-ink-200 bg-ink-100/50 p-8">
          <div class="flex items-center gap-3 mb-4">
            <div class="w-10 h-10 rounded-lg bg-ink-700 flex items-center justify-center text-white font-bold text-sm">A</div>
            <div>
              <h3 class="font-bold text-ink-900 text-lg">应用容器（DEV 与 PROD 各一个）</h3>
              <p class="text-ink-500 text-sm">Vue 3 前端 + Express 后端；DEV 带热更新，PROD 运行构建后的版本</p>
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
  'AI 对话与任务队列',
  'Claude Code CLI 执行引擎',
  '版本管理与发布',
  'WebSocket 实时通信'
]

const appItems = [
  'AI 写出的页面与接口',
  '开发环境：保存即生效',
  '生产环境：构建后的版本',
  '应用自己的数据'
]
</script>
