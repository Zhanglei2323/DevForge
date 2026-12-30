<template>
  <!-- 应用的一行：名称、路由、状态与标记，右侧是打开 DEV / PROD、可视化编辑和更多操作 -->
  <div class="app-row group" :data-testid="testId" :data-page-id="page.id">
    <button type="button" class="min-w-0 flex-1 text-left cursor-pointer" :title="page.description || '预览'" @click="$emit('action', 'preview', page)">
      <div class="flex items-center gap-2 min-w-0">
        <span class="dot shrink-0" :class="statusDotClass" :title="statusText"></span>
        <span class="text-[13px] font-medium text-fg truncate group-hover:text-accent transition-colors">{{ page.title }}</span>
        <!-- 标记：升级后待处理、访问密码、应用自己的页面内登录 -->
        <span v-if="page.accessLocked" class="chip border-amber-200 bg-amber-50 text-warn" title="升级前依靠控制台登录保护，现已锁住：请设置访问密码或关闭保护">
          <i class="ph ph-lock-key"></i>待处理
        </span>
        <span v-else-if="page.hasAccessPassword" class="chip border-brand-300 bg-accent-tint text-accent" title="已设置访问密码：访客打开页面需要输入">
          <i class="ph ph-key"></i>访问密码
        </span>
        <span v-if="page.hasAuthPassword" class="chip" title="应用内有自己的登录（模型生成），由应用代码负责">
          <i class="ph ph-user-circle"></i>页面内登录
        </span>
        <span v-if="projectName" class="chip max-w-[10rem]" :title="`所属项目：${projectName}`">
          <i class="ph ph-folder"></i><span class="truncate">{{ projectName }}</span>
        </span>
      </div>
      <div class="flex items-center gap-2 mt-0.5 pl-[15px] min-w-0">
        <code class="mono text-fg-3 shrink-0 whitespace-nowrap max-w-[45%] truncate" :title="page.route_path">{{ page.route_path }}</code>
        <span v-if="page.description" class="text-xs text-fg-3 truncate min-w-0">{{ page.description }}</span>
      </div>
    </button>

    <div class="app-row-actions flex items-center gap-1.5 shrink-0" @click.stop>
      <a :href="devUrl" target="_blank" rel="noopener" class="btn btn-sm" title="在新窗口打开（开发环境）" data-testid="app-open-dev">
        <i class="ph ph-arrow-square-out"></i>DEV
      </a>
      <a v-if="prodAvailable" :href="prodUrl" target="_blank" rel="noopener" class="btn btn-sm" title="在新窗口打开（生产环境）" data-testid="app-open-prod">
        <i class="ph ph-rocket-launch"></i>PROD
      </a>
      <button type="button" class="icon-btn icon-btn-sm" title="可视化编辑：在开发页面里选中元素，告诉 AI 要怎么改" @click="$emit('action', 'visual-edit', page)">
        <i class="ph ph-cursor-click"></i>
      </button>
      <PageMenu :page="page" :projects="projects" variant="list" @action="(action, p, payload) => $emit('action', action, p, payload)" />
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import PageMenu from './PageMenu.vue'
import { envUrl } from '../composables/useWorkspace.js'

const props = defineProps({
  page: { type: Object, required: true },
  projects: { type: Array, default: () => [] },
  devBaseUrl: { type: String, default: '' },
  prodBaseUrl: { type: String, default: '' },
  // 行的测试标识：项目里的应用用 project-app，未归属的应用用 page-card
  testId: { type: String, default: 'app-row' },
  showProject: { type: Boolean, default: false }
})
defineEmits(['action'])

const prodAvailable = computed(() => !!props.prodBaseUrl)
// 从控制台打开：控制台和应用不在同一个主机名上、入口走得通时，从入口进去（TASK-11-CLOSE，见 utils/env-links.js）
const devUrl = computed(() => envUrl('dev', props.devBaseUrl, props.page.route_path))
const prodUrl = computed(() => envUrl('prod', props.prodBaseUrl, props.page.route_path))
const projectName = computed(() => {
  if (!props.showProject || !props.page.app_project_id) return ''
  const project = (props.projects || []).find((p) => p.id === props.page.app_project_id)
  return project ? project.name : ''
})

const statusDotClass = computed(() => {
  if (props.page.status === 'active') return 'bg-ok'
  if (props.page.status === 'building') return 'bg-warn animate-pulse'
  return 'bg-line-2'
})
const statusText = computed(() => {
  if (props.page.status === 'active') return '运行中'
  if (props.page.status === 'building') return '构建中'
  return '已停止'
})
</script>

<style scoped>
.app-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 52px;
  padding: 8px 12px 8px 16px;
  border-bottom: 1px solid var(--border-subtle);
  transition: background-color 0.12s;
}
.app-row:last-child { border-bottom: 0; }
.app-row:hover { background: var(--surface-raised); }

/* 手机：一行放不下名称和 DEV / PROD 按钮，操作换到名称下面 */
@media (max-width: 639px) {
  .app-row { flex-wrap: wrap; row-gap: 8px; padding-right: 10px; }
  .app-row-actions { flex-basis: 100%; justify-content: flex-end; }
}
</style>
