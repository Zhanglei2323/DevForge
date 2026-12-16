<template>
  <section class="pt-32 pb-20 px-6">
    <div class="max-w-4xl mx-auto text-center">
      <!-- 螃蟹图标 -->
      <div class="mb-8 flex justify-center">
        <img src="/icon.svg" alt="Self-System" class="w-28 h-28 rounded-3xl shadow-2xl shadow-brand-500/30" />
      </div>

      <h1 class="text-5xl md:text-6xl font-bold text-ink-900 mb-6 tracking-tight">
        Self-System
      </h1>
      <p class="text-xl md:text-2xl text-brand-600 font-semibold mb-4">
        AI 驱动的自生长系统
      </p>
      <p class="text-lg text-ink-500 mb-10 max-w-2xl mx-auto leading-relaxed">
        通过自然语言对话，渐进式构建你的数字分身。<br/>
        面向程序员的 AI 自生长系统。
      </p>

      <!-- CTA 按钮 -->
      <div class="flex flex-col sm:flex-row items-center justify-center gap-4">
        <a href="#quickstart"
           class="px-8 py-3.5 rounded-xl bg-brand-500 text-white font-semibold text-lg hover:bg-brand-600 transition-colors shadow-lg shadow-brand-500/25">
          快速开始
        </a>
        <a href="https://github.com/MaskerPRC/self-system" target="_blank"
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
  'Vue 3', 'Docker-in-Docker', 'AI 代码生成',
  'PWA', '技能系统', '自动修复', 'MIT 开源'
]
</script>
