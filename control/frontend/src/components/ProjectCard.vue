<template>
  <!-- 项目卡片：项目只是应用和会话的组织关系，不对应独立的容器或代码仓库 -->
  <div class="bg-paper border border-stone-200 rounded-3xl p-5 hover:border-stone-300 transition-colors flex flex-col" data-testid="project-card">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="font-serif font-bold text-ink-900 text-lg truncate flex items-center gap-2" :title="project.name">
          <i class="ph ph-folder-open text-brand-500 shrink-0"></i>
          <span class="truncate">{{ project.name }}</span>
        </h3>
        <p v-if="project.description" class="text-ink-500 text-xs mt-1 leading-relaxed line-clamp-2">{{ project.description }}</p>
      </div>
      <div class="flex items-center gap-0.5 shrink-0">
        <button @click="$emit('edit', project)" class="icon-btn hover:text-brand-600" title="编辑项目">
          <i class="ph ph-pencil-simple text-sm"></i>
        </button>
        <button @click="$emit('delete', project)" class="icon-btn hover:text-red-500" title="删除项目（只解除归属，不删除应用和对话）">
          <i class="ph ph-trash text-sm"></i>
        </button>
      </div>
    </div>

    <div class="text-[11px] text-ink-400 mt-2 mb-3">
      应用 {{ apps.length }} 个 · 对话 {{ project.conversation_count || 0 }} 个
    </div>

    <div class="space-y-1.5">
      <div v-for="app in apps" :key="app.id" class="flex items-center gap-2 pl-2.5 pr-1.5 py-2 bg-surface rounded-xl border border-stone-100" data-testid="project-app">
        <span class="w-2 h-2 rounded-full shrink-0" :class="app.status === 'active' ? 'bg-emerald-500' : 'bg-stone-300'"></span>
        <button @click="$emit('page-action', 'preview', app)" class="min-w-0 flex-1 text-left" title="预览">
          <div class="text-sm font-medium text-ink-800 truncate">{{ app.title }}</div>
          <div class="text-[11px] font-mono text-ink-400 truncate">{{ app.route_path }}</div>
        </button>
        <span v-if="app.accessLocked" class="badge bg-amber-50 text-amber-700 border-amber-200" title="升级前依靠控制台登录保护，现已锁住：请设置访问密码或关闭保护">
          <i class="ph ph-lock-key text-xs"></i>待处理
        </span>
        <span v-else-if="app.hasAccessPassword" class="badge bg-brand-50 text-brand-700 border-brand-100" title="已设置访问密码：访客打开页面需要输入">
          <i class="ph ph-key text-xs"></i>
        </span>
        <span v-if="app.has_auth_password" class="badge bg-stone-100 text-ink-500 border-stone-200" title="应用内有自己的登录（模型生成），由应用代码负责">
          <i class="ph ph-user-circle text-xs"></i>
        </span>
        <div class="flex items-center gap-0.5 shrink-0">
          <button @click="$emit('page-action', 'open', app)" class="icon-btn text-ink-500" title="新窗口打开（开发）">
            <i class="ph ph-arrow-up-right text-sm"></i>
          </button>
          <button v-if="canOpenProd" @click="$emit('page-action', 'openProd', app)" class="icon-btn text-emerald-600" title="新窗口打开（生产）">
            <i class="ph ph-rocket-launch text-sm"></i>
          </button>
          <button @click="$emit('page-action', 'visual-edit', app)" class="icon-btn hover:text-violet-500" title="可视化编辑：在开发页面里选中元素，告诉 AI 要怎么改">
            <i class="ph ph-cursor-click text-sm"></i>
          </button>
          <PageMenu :page="app" :projects="projects" @action="(action, page, payload) => $emit('page-action', action, page, payload)" />
          <button @click="$emit('remove-app', project, app)" class="icon-btn hover:text-ink-800" title="移出项目（之后作为独立应用显示）">
            <i class="ph ph-x text-sm"></i>
          </button>
        </div>
      </div>
      <p v-if="!apps.length" class="text-xs text-ink-400 px-2 py-3">
        这个项目下还没有应用。点"添加应用"把已有的应用加进来，或者在对话里让 AI 创建新的。
      </p>
    </div>

    <div class="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-stone-100">
      <button @click="$emit('add-app', project)" class="pill-btn hover:text-brand-700 hover:bg-brand-50">
        <i class="ph ph-plus text-sm"></i>添加应用
      </button>
      <div class="flex items-center gap-1">
        <button @click="$emit('view-conversations', project)" class="pill-btn">
          <i class="ph ph-chats-circle text-sm"></i>查看对话
        </button>
        <button @click="$emit('new-conversation', project)" class="pill-btn text-brand-600 hover:bg-brand-50">
          <i class="ph ph-chat-teardrop-plus text-sm"></i>新对话
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import PageMenu from './PageMenu.vue'

const props = defineProps({
  project: { type: Object, required: true },
  projects: { type: Array, default: () => [] },
  canOpenProd: { type: Boolean, default: false }
})
defineEmits(['edit', 'delete', 'remove-app', 'add-app', 'view-conversations', 'new-conversation', 'page-action'])

// 项目里的应用清单（接口没带时按空处理）
const apps = computed(() => (Array.isArray(props.project.apps) ? props.project.apps : []))
</script>

<style scoped>
.icon-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  color: #a8a29e;
  transition: color 0.15s, background-color 0.15s;
}
.icon-btn:hover { background-color: rgba(0, 0, 0, 0.04); }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 6px;
  border-radius: 9999px;
  border-width: 1px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border-radius: 9999px;
  font-size: 12px;
  font-weight: 500;
  color: #57534e;
  transition: background-color 0.15s, color 0.15s;
}
.pill-btn:hover { background-color: rgba(0, 0, 0, 0.04); }
</style>
