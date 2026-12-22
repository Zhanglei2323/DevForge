<template>
  <!-- 应用的"更多操作"菜单：项目归属、访问密码、页面内登录的处理，以及原有的次常用操作 -->
  <div class="relative shrink-0" ref="rootRef" @click.stop>
    <button type="button" @click="toggle" class="icon-btn" :class="[variant === 'card' ? '' : 'icon-btn-sm', { 'icon-btn-active': open }]"
      :title="label || '更多操作'" :data-testid="'page-menu-' + page.id">
      <i class="ph ph-dots-three"></i>
    </button>
    <!-- 菜单比较长：下面放不下时向上展开，两边都放不下时限制高度（内部滚动） -->
    <div v-if="open" ref="menuRef" class="menu right-0 w-60 z-40" :class="dropUp ? 'bottom-full mb-1' : 'top-full mt-1'"
      :style="maxHeight ? { maxHeight: maxHeight + 'px', overflowY: 'auto' } : null" data-testid="page-menu-dropdown">
      <button type="button" @click="fire('visual-edit')" class="menu-item">
        <i class="ph ph-cursor-click"></i>可视化编辑
      </button>

      <!-- 项目归属 -->
      <div class="menu-label">所属项目</div>
      <div class="max-h-48 overflow-y-auto">
        <button type="button" @click="fire('set-project', null)" class="menu-item justify-between">
          <span class="inline-flex items-center gap-2.5 min-w-0"><i class="ph ph-folders"></i>不属于项目</span>
          <i v-if="!page.app_project_id" class="ph ph-check text-accent shrink-0"></i>
        </button>
        <button v-for="p in projects" :key="p.id" type="button" @click="fire('set-project', p.id)" class="menu-item justify-between">
          <span class="inline-flex items-center gap-2.5 truncate"><i class="ph ph-folder"></i>{{ p.name }}</span>
          <i v-if="page.app_project_id === p.id" class="ph ph-check text-accent shrink-0"></i>
        </button>
      </div>
      <button type="button" @click="fire('create-project-with-app')" class="menu-item">
        <i class="ph ph-folder-plus"></i>新建项目并加入
      </button>

      <div class="menu-sep"></div>

      <!-- 访问密码：平台层面的页面访问保护 -->
      <button type="button" @click="fire('access-password')" class="menu-item justify-between">
        <span class="inline-flex items-center gap-2.5">
          <i class="ph ph-key"></i>{{ page.accessLocked ? '访问密码（待处理）' : page.hasAccessPassword ? '修改访问密码' : '设置访问密码' }}
        </span>
        <span v-if="page.accessLocked" class="chip border-amber-200/40 bg-amber-500/10 text-warn">已锁住</span>
      </button>

      <!-- 页面内登录：模型生成的，由应用代码负责 -->
      <template v-if="page.hasAuthPassword">
        <div class="menu-label leading-snug">页面内登录（模型生成，由应用自己负责）</div>
        <button type="button" @click="fire('ask-ai', 'adjust')" class="menu-item">
          <i class="ph ph-user-gear"></i>让 AI 调整登录方式
        </button>
        <button type="button" @click="fire('ask-ai', 'remove')" class="menu-item">
          <i class="ph ph-sign-out"></i>让 AI 移除页面内登录
        </button>
      </template>

      <div class="menu-sep"></div>
      <button type="button" @click="fire('tasks')" class="menu-item">
        <i class="ph ph-list-checks"></i>这个应用的任务记录
      </button>
      <button type="button" @click="fire('cocreate')" class="menu-item">
        <i class="ph ph-users-three"></i>智创会议
      </button>
      <button type="button" @click="fire('pwaSettings')" class="menu-item">
        <i class="ph ph-device-mobile"></i>PWA 设置
      </button>
      <button type="button" @click="fire('shellDebug')" class="menu-item">
        <i class="ph ph-desktop-tower"></i>Shell 调试
      </button>
      <button type="button" @click="fire('exportPage')" class="menu-item">
        <i class="ph ph-package"></i>导出为独立容器
      </button>
      <div class="menu-sep"></div>
      <button type="button" @click="fire('delete')" class="menu-item menu-item-danger">
        <i class="ph ph-trash"></i>删除应用
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, nextTick, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  page: { type: Object, required: true },
  projects: { type: Array, default: () => [] },
  // 卡片里用带边框的按钮，列表里用小一号的纯图标
  variant: { type: String, default: 'card' },
  label: { type: String, default: '' }
})
const emit = defineEmits(['action'])

const open = ref(false)
const rootRef = ref(null)
const menuRef = ref(null)
const dropUp = ref(false)
const maxHeight = ref(0)

async function toggle() {
  open.value = !open.value
  if (!open.value) return
  dropUp.value = false
  maxHeight.value = 0
  await nextTick()
  const btn = rootRef.value?.getBoundingClientRect()
  if (!btn || !menuRef.value) return
  const height = menuRef.value.scrollHeight
  const below = window.innerHeight - btn.bottom - 8
  const above = btn.top - 8
  if (height <= below) return                                // 下面放得下
  if (height <= above) { dropUp.value = true; return }       // 下面放不下、上面放得下：向上展开
  if (above > below) { dropUp.value = true; maxHeight.value = Math.floor(above) }   // 两边都放不下：朝宽裕的一边展开，限制高度
  else maxHeight.value = Math.floor(below)
}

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
