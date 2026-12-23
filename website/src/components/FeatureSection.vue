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
    title: 'AI 对话式开发',
    desc: '用自然语言描述需求，AI 直接写出前后端代码、安装依赖、启动服务，过程实时推送到界面。'
  },
  {
    icon: '⚡',
    title: '实时预览与热更新',
    desc: '开发环境里代码一改，页面立刻更新；AI 执行期间可以随时看到应用变成了什么样。'
  },
  {
    icon: '🖱️',
    title: '可视化编辑',
    desc: '在应用页面里点选元素、写下要求，AI 修改对应的真实代码，不需要自己找文件。'
  },
  {
    icon: '🗂️',
    title: '项目、会话与任务中心',
    desc: '按项目管理应用，每个项目可以有多个会话；所有正在执行的任务在一个地方查看、取消。'
  },
  {
    icon: '🔁',
    title: 'Git 版本管理与发布',
    desc: 'AI 的每次修改自动提交；可以查看历史、回退，并把应用发布到生产环境。'
  },
  {
    icon: '🧪',
    title: 'DEV / PROD 隔离',
    desc: '开发环境用于边改边看，生产环境运行构建后的稳定版本，互不影响。'
  },
  {
    icon: '🧩',
    title: '多模型配置',
    desc: '接入 Anthropic 兼容接口、通义千问、MiniMax、智谱等模型服务，保存前可以先测试连接。'
  },
]
</script>
