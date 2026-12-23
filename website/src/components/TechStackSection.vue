<template>
  <section class="py-20 px-6">
    <div class="max-w-4xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-14">技术栈</h2>

      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div v-for="item in stack" :key="item.name"
             class="flex items-center gap-4 px-5 py-4 rounded-xl bg-paper border border-ink-100">
          <div class="w-10 h-10 rounded-lg flex items-center justify-center text-lg"
               :style="{ backgroundColor: item.bg }">
            {{ item.icon }}
          </div>
          <div>
            <div class="font-semibold text-ink-900 text-sm">{{ item.name }}</div>
            <div class="text-ink-400 text-xs">{{ item.desc }}</div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
const stack = [
  { icon: '🟢', name: 'Vue 3', desc: '前端框架', bg: '#f0fdf4' },
  { icon: '⚡', name: 'Vite', desc: '构建工具', bg: '#fefce8' },
  { icon: '🎨', name: 'Tailwind CSS 4', desc: '样式方案', bg: '#eff6ff' },
  { icon: '🟩', name: 'Node.js 20', desc: '后端运行时', bg: '#f0fdf4' },
  { icon: '🚂', name: 'Express.js', desc: '后端框架', bg: '#f5f5f4' },
  { icon: '🔌', name: 'WebSocket', desc: '实时通信', bg: '#fdf4ff' },
  { icon: '🗄️', name: 'SQLite', desc: '内置数据库，无需外部服务', bg: '#f0fdf4' },
  { icon: '🐳', name: 'Docker', desc: '容器化部署', bg: '#eff6ff' },
  { icon: '🤖', name: '多模型 AI', desc: 'Anthropic 兼容 / Qwen / MiniMax / 智谱', bg: '#fff7ed' },
]
</script>
