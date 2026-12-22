<template>
  <!-- 已导出的独立容器：一行，右侧是同步、打开、启停、重试、删除 -->
  <div class="flex items-center gap-3 px-4 min-h-[56px] border-b border-line-0 last:border-b-0 hover:bg-stone-50 transition-colors">
    <span class="dot shrink-0" :class="dotClass" :title="statusLabel"></span>
    <div class="flex-1 min-w-0">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-[13px] font-medium text-fg truncate">{{ item.page_title }}</span>
        <span v-if="item.subdomain && domain" class="mono text-info">{{ item.subdomain }}.{{ domain }}</span>
        <span v-else class="mono text-fg-3">:{{ item.port }}</span>
        <span class="chip">{{ item.db_type === 'supabase' ? 'Supabase' : 'SQLite' }}</span>
        <span v-if="item.multi_user_auth" class="chip">多用户</span>
        <span v-if="item.status !== 'running'" class="chip" :class="statusTone">{{ statusLabel }}</span>
      </div>
      <p v-if="item.status === 'running'" class="text-xs text-fg-3 mt-0.5 flex items-center gap-1.5">
        <span>访问账号：{{ item.auth_username }}</span>
        <span>/</span>
        <button type="button" class="font-mono text-fg-2 hover:text-fg cursor-pointer" :title="shown ? '隐藏密码' : '显示密码'" @click="shown = !shown">
          {{ shown ? item.auth_password : '••••••••' }}
        </button>
      </p>
      <p v-if="item.error_message" class="text-xs text-err mt-0.5 break-all">{{ item.error_message }}</p>
    </div>
    <div class="flex items-center gap-0.5 shrink-0">
      <button v-if="item.status === 'running' || item.status === 'stopped'" type="button" class="icon-btn icon-btn-sm" title="同步更新：调用 Claude Code 增量更新代码并重新构建容器" @click="$emit('sync')"><i class="ph ph-arrows-clockwise"></i></button>
      <button v-if="item.status === 'running'" type="button" class="icon-btn icon-btn-sm" title="打开" @click="$emit('open')"><i class="ph ph-arrow-square-out"></i></button>
      <button v-if="item.status === 'running'" type="button" class="icon-btn icon-btn-sm" title="停止" @click="$emit('stop')"><i class="ph ph-stop"></i></button>
      <button v-if="item.status === 'stopped'" type="button" class="icon-btn icon-btn-sm" title="启动" @click="$emit('start')"><i class="ph ph-play"></i></button>
      <button v-if="item.status === 'failed'" type="button" class="icon-btn icon-btn-sm" title="继续导出" @click="$emit('retry')"><i class="ph ph-arrow-clockwise"></i></button>
      <button type="button" class="icon-btn icon-btn-sm hover:!text-err" title="删除（同时删除镜像和构建文件）" @click="$emit('remove')"><i class="ph ph-trash"></i></button>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  item: { type: Object, required: true },
  domain: { type: String, default: '' }
})
defineEmits(['sync', 'open', 'stop', 'start', 'retry', 'remove'])

// 访问密码默认遮住，需要时再显示（以前是在列表里明文显示）
const shown = ref(false)

const dotClass = computed(() => (props.item.status === 'running' ? 'bg-ok'
  : props.item.status === 'building' ? 'bg-warn animate-pulse'
    : props.item.status === 'failed' ? 'bg-err' : 'bg-line-2'))
const statusLabel = computed(() => (props.item.status === 'running' ? '运行中'
  : props.item.status === 'building' ? '构建中' : props.item.status === 'failed' ? '失败' : props.item.status === 'stopped' ? '已停止' : props.item.status))
const statusTone = computed(() => (props.item.status === 'building' ? 'border-amber-200 bg-amber-50 text-warn'
  : props.item.status === 'failed' ? 'border-red-200 bg-red-50 text-err' : ''))
</script>
