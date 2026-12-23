<template>
  <section id="workflow" class="py-20 px-6">
    <div class="max-w-4xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">从想法到上线</h2>
      <p class="text-ink-500 text-center mb-14 max-w-2xl mx-auto">
        整个过程都在控制台里完成：你负责描述需求和查看效果，写代码、提交版本、发布交给 DevForge
      </p>

      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b-2 border-ink-200">
              <th class="text-left py-4 px-4 text-ink-500 font-medium">阶段</th>
              <th class="text-left py-4 px-4">
                <span class="inline-flex items-center gap-2 text-brand-600 font-bold">
                  <img src="/icon.svg" class="w-5 h-5 rounded" alt="" /> 在 DevForge 里
                </span>
              </th>
              <th class="text-left py-4 px-4 text-ink-600 font-semibold">你会得到什么</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.stage" class="border-b border-ink-100">
              <td class="py-4 px-4 text-ink-500 font-medium">{{ row.stage }}</td>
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
  { stage: '描述需求', self: '在对话里说出想要什么，可以选中页面上的元素提要求', other: 'AI 写出或修改应用代码，过程实时可见' },
  { stage: '边改边看', self: '开发环境保存即生效，刷新就能看到结果', other: '一个持续更新的预览，不满意就继续说' },
  { stage: '版本管理', self: '每次修改自动提交到应用自己的版本库', other: '可以查看历史、回退到任意一版' },
  { stage: '发布上线', self: '把当前版本构建并发布到生产环境', other: '独立的生产地址和完整的发布记录' },
]
</script>
