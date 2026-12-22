<template>
  <!-- 发布与版本：原来在"设置 → 版本与发布"里，现在单独一页（版本、回退、发布记录都在这里） -->
  <div class="page">
    <div class="page-head">
      <div class="min-w-0">
        <h1 class="text-h1">发布与版本</h1>
        <p class="page-sub">DEV 与 PROD 各自运行的版本、提交历史、整体回退，以及发布到生产环境的结果。</p>
      </div>
      <div class="hidden md:flex items-center gap-5 shrink-0 pb-0.5">
        <span class="status" :class="devStatusClass" data-testid="release-dev-status">
          <span class="dot" :class="statusDot(appStatus)"></span>DEV {{ devLabel }}
        </span>
        <span class="status" :class="prodStatusClass" data-testid="release-prod-status">
          <span class="dot" :class="statusDot(prodStatus)"></span>PROD {{ prodLabel }}
        </span>
      </div>
    </div>
    <div class="page-body">
      <div class="max-w-[1180px]">
        <GitVersionSection :visible="true" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import GitVersionSection from '../components/settings/GitVersionSection.vue'
import { useWorkspace } from '../composables/useWorkspace'

const { appStatus, prodStatus } = useWorkspace()
const devLabel = computed(() => (appStatus.value === 'running' ? '运行中' : appStatus.value === 'restarting' ? '重启中' : '已停止'))
const prodLabel = computed(() => (prodStatus.value === 'running' ? '运行中' : prodStatus.value === 'publishing' ? '发布中' : '已停止'))
const statusDot = (s) => (s === 'running' ? 'bg-ok' : s === 'restarting' || s === 'publishing' ? 'bg-warn animate-pulse' : 'bg-line-2')
const devStatusClass = computed(() => (appStatus.value === 'running' ? 'status-ok' : 'status-muted'))
const prodStatusClass = computed(() => (prodStatus.value === 'running' ? 'status-ok' : 'status-muted'))
</script>
