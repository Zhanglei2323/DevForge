<template>
  <section id="quickstart" class="py-20 px-6 bg-paper">
    <div class="max-w-3xl mx-auto">
      <h2 class="text-3xl font-bold text-ink-900 text-center mb-4">快速开始</h2>
      <p class="text-ink-500 text-center mb-14">
        三步启动你的数字分身
      </p>

      <div class="space-y-8">
        <div v-for="(step, i) in steps" :key="i" class="flex gap-5">
          <div class="flex-shrink-0 w-10 h-10 rounded-full bg-brand-500 text-white flex items-center justify-center font-bold text-sm">
            {{ i + 1 }}
          </div>
          <div class="flex-1 min-w-0">
            <h3 class="font-semibold text-ink-900 mb-3">{{ step.title }}</h3>
            <div class="rounded-xl bg-ink-900 text-ink-200 p-5 font-mono text-sm overflow-x-auto">
              <pre class="whitespace-pre">{{ step.code }}</pre>
            </div>
          </div>
        </div>
      </div>

      <!-- 端口表 -->
      <div class="mt-14">
        <h3 class="font-semibold text-ink-900 mb-4 text-center">启动后可访问</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b-2 border-ink-200">
                <th class="text-left py-3 px-4 text-ink-500 font-medium">服务</th>
                <th class="text-left py-3 px-4 text-ink-500 font-medium">端口</th>
                <th class="text-left py-3 px-4 text-ink-500 font-medium">地址</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="port in ports" :key="port.name" class="border-b border-ink-100">
                <td class="py-3 px-4 text-ink-800 font-medium">{{ port.name }}</td>
                <td class="py-3 px-4 text-ink-600 font-mono text-xs">{{ port.port }}</td>
                <td class="py-3 px-4 text-brand-600 font-mono text-xs">{{ port.url }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
const steps = [
  {
    title: '克隆并配置',
    code: `git clone https://github.com/MaskerPRC/self-system.git
cd self-system
cp .env.example .env
# 编辑 .env 填入 Supabase 和 AI 模型 API Key`,
  },
  {
    title: '初始化数据库',
    code: `# 在 Supabase 中执行 supabase/schema.sql`,
  },
  {
    title: 'Docker 部署',
    code: `docker compose up -d --build`,
  },
]

const ports = [
  { name: '控制面板', port: '42617', url: 'http://localhost:42617' },
  { name: '应用前端', port: '53781', url: 'http://localhost:53781' },
  { name: '应用 API', port: '53783', url: 'http://localhost:53783' },
]
</script>
