<template>
  <section class="pt-32 pb-20 px-6">
    <div class="max-w-4xl mx-auto text-center">
      <!-- 螃蟹图标 -->
      <div class="mb-8 flex justify-center">
        <img src="/icon.svg" alt="DevForge" class="w-28 h-28 rounded-3xl shadow-2xl shadow-brand-500/30" />
      </div>

      <h1 class="text-5xl md:text-6xl font-bold text-ink-900 mb-6 tracking-tight">
        DevForge
      </h1>
      <p class="text-xl md:text-2xl text-brand-600 font-semibold mb-4">
        开发万物并实时预览
      </p>
      <p class="text-lg text-ink-500 mb-10 max-w-2xl mx-auto leading-relaxed">
        用自然语言描述需求，就能完成应用开发、可视化编辑、实时预览、<br/>
        版本管理和生产发布。让每个人都能通过 AI 构建自己的应用。
      </p>

      <!-- CTA 按钮 -->
      <div class="flex flex-col sm:flex-row items-center justify-center gap-4">
        <a href="#quickstart"
           class="px-8 py-3.5 rounded-xl bg-brand-500 text-white font-semibold text-lg hover:bg-brand-600 transition-colors shadow-lg shadow-brand-500/25">
          快速开始
        </a>
        <a href="https://github.com/Zhanglei2323/self-system-next" target="_blank"
           class="px-8 py-3.5 rounded-xl bg-ink-100 text-ink-700 font-semibold text-lg hover:bg-ink-200 transition-colors">
          查看源码
        </a>
      </div>

      <!-- 亮点标签 -->
      <div class="mt-14 flex flex-wrap justify-center gap-3">
        <span v-for="tag in tags" :key="tag"
              class="px-4 py-1.5 rounded-full bg-brand-50 text-brand-700 text-sm font-medium">
          {{ tag }}
        </span>
      </div>
    </div>
  </section>
</template>

<script setup>
const tags = [
  'AI 对话式开发', '实时预览与热更新', '可视化编辑',
  'Git 版本管理', 'DEV / PROD 隔离', '多模型配置'
]
</script>
