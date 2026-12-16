<template>
  <section id="comparison" class="py-20 px-6">
    <div class="max-w-4xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">与其他平台的区别</h2>
      <p class="text-ink-500 text-center mb-14 max-w-2xl mx-auto">
        如果传统 Agent 平台是个人 AI 的 Android，那 Self-System 就是程序员的 AI Linux——你不下载 App，你编译整个操作系统
      </p>

      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b-2 border-ink-200">
              <th class="text-left py-4 px-4 text-ink-500 font-medium">维度</th>
              <th class="text-left py-4 px-4">
                <span class="inline-flex items-center gap-2 text-brand-600 font-bold">
                  <img src="/icon.svg" class="w-5 h-5 rounded" alt="" /> Self-System
                </span>
              </th>
              <th class="text-left py-4 px-4 text-ink-600 font-semibold">传统 Agent 平台</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.dim" class="border-b border-ink-100">
              <td class="py-4 px-4 text-ink-500 font-medium">{{ row.dim }}</td>
              <td class="py-4 px-4 text-ink-800">{{ row.self }}</td>
              <td class="py-4 px-4 text-ink-500">{{ row.other }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<script setup>
const rows = [
  { dim: '核心范式', self: 'AI 生成代码，系统自生长', other: '消息路由 / 工作流编排' },
  { dim: '定制深度', self: '无限制（生成任意代码）', other: 'Plugin API 或预设组件边界内' },
  { dim: '扩展方式', self: '对话即功能', other: 'SDK / 拖拽编排' },
  { dim: '目标用户', self: '程序员', other: '所有人' },
]
</script>
