<template>
  <!-- 开发环境（DEV）或生产环境（PROD）的入口与操作。顶栏的下拉菜单和窄屏导航抽屉共用这一份内容，两处不会不一致 -->
  <div class="env-menu">
    <div class="menu-label">{{ title }}</div>
    <!-- 链接经 envUrl：控制台和应用不在同一个主机名上、入口走得通时，从入口进去（TASK-11-CLOSE，见 utils/env-links.js） -->
    <a class="menu-item" :href="envUrl(which, baseUrl)" target="_blank" rel="noopener">
      <i class="ph ph-arrow-square-out"></i><span class="flex-1">{{ isProd ? '打开生产环境首页' : '打开开发环境首页' }}</span>
    </a>
    <template v-if="apps.length">
      <div class="menu-sep"></div>
      <div class="menu-label">{{ appsLabel }}</div>
      <a v-for="p in apps" :key="p.id" class="menu-item" :href="envUrl(which, baseUrl, p.route_path)" target="_blank" rel="noopener">
        <span class="w-4 flex justify-center shrink-0"><span class="dot" :class="pageDot(p)"></span></span>
        <span class="flex-1 truncate">{{ p.title }}</span>
        <span class="mono text-fg-3 truncate max-w-[7rem]">{{ p.route_path }}</span>
      </a>
    </template>
    <div class="menu-sep"></div>
    <template v-if="!isProd">
      <button type="button" class="menu-item" :disabled="running || status === 'restarting'" @click="emit('action', 'start')">
        <i class="ph ph-play"></i>启动开发环境
      </button>
      <button type="button" class="menu-item" :disabled="!running" @click="emit('action', 'stop')">
        <i class="ph ph-stop"></i>停止开发环境
      </button>
      <button type="button" class="menu-item" :disabled="!running" @click="emit('action', 'restart')">
        <i class="ph ph-arrows-clockwise"></i>重启开发环境
      </button>
    </template>
    <button v-else type="button" class="menu-item menu-item-danger" :disabled="!running" @click="emit('action', 'stop')">
      <i class="ph ph-stop"></i>停止生产环境
    </button>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { envUrl } from '../composables/useWorkspace.js'

const props = defineProps({
  // dev = 开发环境，prod = 生产环境
  which: { type: String, default: 'dev' },
  status: { type: String, default: '' },
  baseUrl: { type: String, default: '' },
  // 顶栏当前项目下的应用：可以直接打开
  apps: { type: Array, default: () => [] },
  appsLabel: { type: String, default: '全部应用' }
})
const emit = defineEmits(['action'])

const isProd = computed(() => props.which === 'prod')
const running = computed(() => props.status === 'running')
const statusLabel = computed(() => (props.status === 'running' ? '运行中'
  : props.status === 'restarting' ? '重启中' : props.status === 'publishing' ? '发布中' : '已停止'))
const title = computed(() => (isProd.value ? '生产环境' : '开发环境') + ' · ' + statusLabel.value)
const pageDot = (page) => (page.status === 'active' ? 'bg-ok' : page.status === 'building' ? 'bg-warn animate-pulse' : 'bg-line-2')
</script>
