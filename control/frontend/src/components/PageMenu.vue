<template>
  <!-- 应用的"更多操作"菜单：项目归属、访问密码、页面内登录的处理，以及原有的次常用操作 -->
  <div class="relative shrink-0" ref="rootRef" @click.stop>
    <button @click="open = !open" class="menu-trigger" :class="triggerClass" :title="label || '更多操作'" :data-testid="'page-menu-' + page.id">
      <i class="ph ph-dots-three-bold"></i>
    </button>
    <div v-if="open" class="absolute right-0 top-9 z-40 w-60 bg-paper border border-stone-200 rounded-xl shadow-lg py-1 animate-fade-in-up" data-testid="page-menu-dropdown">
      <button @click="fire('visual-edit')" class="menu-item">
        <i class="ph ph-cursor-click text-sm"></i>可视化编辑
      </button>

      <!-- 项目归属 -->
      <div class="px-3 pt-2 pb-1 text-[11px] font-medium text-ink-400">所属项目</div>
      <div class="max-h-40 overflow-y-auto">
        <button @click="fire('set-project', null)" class="menu-item justify-between">
          <span class="inline-flex items-center gap-2"><i class="ph ph-folders text-sm"></i>不属于项目</span>
          <i v-if="!page.app_project_id" class="ph ph-check text-brand-500 text-sm"></i>
        </button>
        <button v-for="p in projects" :key="p.id" @click="fire('set-project', p.id)" class="menu-item justify-between">
          <span class="inline-flex items-center gap-2 truncate"><i class="ph ph-folder text-sm"></i>{{ p.name }}</span>
          <i v-if="page.app_project_id === p.id" class="ph ph-check text-brand-500 text-sm shrink-0"></i>
        </button>
      </div>
      <button @click="fire('create-project-with-app')" class="menu-item">
        <i class="ph ph-folder-plus text-sm"></i>新建项目并加入
      </button>

      <div class="my-1 border-t border-stone-100"></div>

      <!-- 访问密码：平台层面的页面访问保护 -->
      <button @click="fire('access-password')" class="menu-item justify-between">
        <span class="inline-flex items-center gap-2">
          <i class="ph ph-key text-sm"></i>{{ page.accessLocked ? '访问密码（待处理）' : page.hasAccessPassword ? '修改访问密码' : '设置访问密码' }}
        </span>
        <span v-if="page.accessLocked" class="text-[10px] px-1.5 py-px rounded-full bg-amber-50 text-amber-700 border border-amber-200">已锁住</span>
      </button>

      <!-- 页面内登录：模型生成的，由应用代码负责 -->
      <template v-if="page.hasAuthPassword">
        <div class="px-3 pt-2 pb-1 text-[11px] font-medium text-ink-400 leading-snug">页面内登录（模型生成，由应用自己负责）</div>
        <button @click="fire('ask-ai', 'adjust')" class="menu-item">
          <i class="ph ph-user-gear text-sm"></i>让 AI 调整登录方式
        </button>
        <button @click="fire('ask-ai', 'remove')" class="menu-item">
          <i class="ph ph-sign-out text-sm"></i>让 AI 移除页面内登录
        </button>
      </template>

      <div class="my-1 border-t border-stone-100"></div>
      <button @click="fire('tasks')" class="menu-item">
        <i class="ph ph-list-checks text-sm"></i>这个应用的任务记录
      </button>
      <button @click="fire('cocreate')" class="menu-item">
        <i class="ph ph-users-three text-sm"></i>智创会议
      </button>
      <button @click="fire('pwaSettings')" class="menu-item">
        <i class="ph ph-device-mobile text-sm"></i>PWA 设置
      </button>
      <button @click="fire('shellDebug')" class="menu-item">
        <i class="ph ph-desktop-tower text-sm"></i>Shell 调试
      </button>
      <button @click="fire('exportPage')" class="menu-item">
        <i class="ph ph-package text-sm"></i>导出为独立容器
      </button>
      <div class="my-1 border-t border-stone-100"></div>
      <button @click="fire('delete')" class="menu-item text-red-500 hover:bg-red-50">
        <i class="ph ph-trash text-sm"></i>删除应用
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  page: { type: Object, required: true },
  projects: { type: Array, default: () => [] },
  // 卡片里用带边框的按钮，列表里用纯图标
  variant: { type: String, default: 'card' },
  label: { type: String, default: '' }
})
const emit = defineEmits(['action'])

const open = ref(false)
const rootRef = ref(null)
const triggerClass = ref(props.variant === 'card'
  ? 'text-ink-700 bg-surface border border-stone-200 hover:bg-paper hover:shadow-sm hover:border-stone-300 w-8 h-8'
  : 'text-ink-400 hover:text-ink-700 hover:bg-stone-100 w-7 h-7')

function fire(action, payload) {
  open.value = false
  emit('action', action, props.page, payload)
}
function onDocClick(e) {
  if (open.value && rootRef.value && !rootRef.value.contains(e.target)) open.value = false
}
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => document.removeEventListener('click', onDocClick))
</script>

<style scoped>
.menu-trigger {
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  transition: color 0.15s, background-color 0.15s, box-shadow 0.15s;
}
.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  font-size: 13px;
  color: #44403c;
  text-align: left;
  transition: background-color 0.15s;
}
.menu-item:hover { background-color: #f5f5f4; }
</style>
