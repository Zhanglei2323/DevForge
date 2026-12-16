<template>
  <section id="features" class="py-20 px-6">
    <div class="max-w-6xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">核心特性</h2>
      <p class="text-ink-500 text-center mb-14 max-w-xl mx-auto">
        不是又一个 AI 聊天机器人，而是一个会自我进化的系统
      </p>

      <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
        <div v-for="feature in features" :key="feature.title"
             class="p-6 rounded-2xl bg-paper border border-ink-100 hover:border-brand-200 hover:shadow-lg hover:shadow-brand-500/5 transition-all">
          <div class="w-12 h-12 rounded-xl bg-brand-50 flex items-center justify-center text-2xl mb-4">
            {{ feature.icon }}
          </div>
          <h3 class="text-lg font-semibold text-ink-900 mb-2">{{ feature.title }}</h3>
          <p class="text-ink-500 text-sm leading-relaxed">{{ feature.desc }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
const features = [
  {
    icon: '💬',
    title: '对话即功能',
    desc: '描述需求后 AI 自动生成前端页面、后端 API 和路由，即时部署到 Docker 容器。'
  },
  {
    icon: '🔓',
    title: '完全自由，零架构限制',
    desc: '页面、API、定时任务、爬虫、数据处理……想加什么就加什么，不受框架约束。'
  },
  {
    icon: '📝',
    title: '技能系统',
    desc: '用 Markdown 定义可复用技能，将 API 集成和自动化抽象为 AI 可理解的文档。'
  },
  {
    icon: '🐳',
    title: 'Docker-in-Docker 架构',
    desc: '控制容器管理应用容器，代码热更新，环境完全隔离且可定制。'
  },
  {
    icon: '⚡',
    title: '实时反馈',
    desc: 'WebSocket 实时推送 AI 执行过程和状态，所有操作可视化追踪。'
  },
  {
    icon: '🔧',
    title: '自动修复',
    desc: '检测到错误时自动触发修复流程，代码是可消耗品——坏了不调试，重新生成。'
  },
  {
    icon: '📱',
    title: 'PWA 支持',
    desc: '可安装到桌面/手机主屏幕，支持离线缓存，随时随地访问你的数字分身。'
  },
]
</script>
