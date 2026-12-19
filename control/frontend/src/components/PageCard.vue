<template>
  <div @click="$emit('action', 'preview', page)" class="bg-paper border border-stone-200 p-6 rounded-3xl hover:border-stone-300 hover:shadow-float transition-all duration-400 group flex flex-col h-full relative cursor-pointer" data-testid="page-card">
    <div class="flex items-center justify-between mb-2">
      <h3 class="font-serif font-bold text-ink-900 text-xl truncate pr-2 group-hover:text-brand-700 transition-colors">{{ page.title }}</h3>
      <div class="w-2.5 h-2.5 rounded-full shrink-0" :class="statusDotClass" :title="page.status"></div>
    </div>

    <!-- 标记：所属项目、访问密码、应用自己的页面内登录 -->
    <div v-if="projectName || page.hasAccessPassword || page.accessLocked || page.hasAuthPassword" class="flex flex-wrap items-center gap-1.5 mb-3">
      <span v-if="projectName" class="badge bg-stone-100 text-ink-600 border-stone-200 max-w-[9rem]" :title="`所属项目：${projectName}`">
        <i class="ph ph-folder text-xs"></i><span class="truncate">{{ projectName }}</span>
      </span>
      <span v-if="page.accessLocked" class="badge bg-amber-50 text-amber-700 border-amber-200" title="升级前依靠控制台登录保护，现已锁住：请设置访问密码或关闭保护">
        <i class="ph ph-lock-key text-xs"></i>待处理
      </span>
      <span v-else-if="page.hasAccessPassword" class="badge bg-brand-50 text-brand-700 border-brand-100" title="已设置访问密码：访客打开页面需要输入">
        <i class="ph ph-key text-xs"></i>访问密码
      </span>
      <span v-if="page.hasAuthPassword" class="badge bg-stone-100 text-ink-500 border-stone-200" title="应用内有自己的登录（模型生成），由应用代码负责">
        <i class="ph ph-user-circle text-xs"></i>页面内登录
      </span>
    </div>

    <p v-if="page.description" class="text-ink-500 text-sm leading-relaxed flex-1">{{ page.description }}</p>
    <div v-else class="flex-1"></div>

    <div class="flex items-center justify-between gap-2 mt-auto pt-4">
      <span class="text-xs font-mono text-ink-400 bg-surface px-2.5 py-1 rounded-md border border-stone-100 truncate">{{ page.route_path }}</span>
      <div class="flex gap-1 shrink-0" @click.stop>
        <!-- 可视化编辑：在开发页面里选中元素，告诉 AI 要怎么改 -->
        <button @click="$emit('action', 'visual-edit', page)" class="card-btn hover:text-violet-500" title="可视化编辑：在开发页面里选中元素，告诉 AI 要怎么改">
          <i class="ph ph-cursor-click"></i>
        </button>
        <button @click="$emit('action', 'preview', page)" class="card-btn" title="预览">
          <i class="ph ph-eye"></i>
        </button>
        <button @click="$emit('action', 'open', page)" class="card-btn" title="新窗口打开（开发）">
          <i class="ph ph-arrow-up-right"></i>
        </button>
        <button v-if="prodAvailable" @click="$emit('action', 'openProd', page)" class="card-btn text-emerald-600 bg-emerald-50 border-emerald-200 hover:bg-emerald-100" title="新窗口打开（生产）">
          <i class="ph ph-rocket-launch"></i>
        </button>
        <PageMenu :page="page" :projects="projects" @action="(action, p, payload) => $emit('action', action, p, payload)" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import PageMenu from './PageMenu.vue'

const props = defineProps({
  page: Object,
  prodAvailable: { type: Boolean, default: false },
  projects: { type: Array, default: () => [] }
})
defineEmits(['action'])

const projectName = computed(() => {
  if (!props.page?.app_project_id) return ''
  const project = (props.projects || []).find((p) => p.id === props.page.app_project_id)
  return project ? project.name : ''
})

const statusDotClass = computed(() => {
  if (props.page.status === 'active') return 'bg-emerald-500'
  if (props.page.status === 'building') return 'bg-brand-500 animate-organic'
  return 'bg-stone-300'
})
</script>

<style scoped>
.card-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  color: #44403c;
  background-color: #fafaf9;
  border: 1px solid #e7e5e4;
  transition: color 0.15s, background-color 0.15s, box-shadow 0.15s, border-color 0.15s;
}
.card-btn:hover { background-color: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06); border-color: #d6d3d1; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 8px;
  border-radius: 9999px;
  border-width: 1px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
</style>
