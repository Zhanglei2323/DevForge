<template>
  <aside class="absolute sm:relative z-50 w-72 h-full bg-surface sm:bg-transparent border-r border-stone-200 flex flex-col transition-transform duration-300 ease-out"
    :class="open ? 'translate-x-0' : '-translate-x-full sm:translate-x-0'">
    <div class="p-5 pb-2 flex items-center justify-between shrink-0">
      <h2 class="font-serif font-semibold text-lg text-ink-900">{{ archivedView ? '已归档' : '对话' }}</h2>
      <div class="flex items-center gap-2">
        <!-- 待查看过滤开关 -->
        <button v-if="hasWatchItems && !archivedView" @click="$emit('toggle-watch-filter')"
          class="h-7 flex items-center gap-1.5 px-2.5 rounded-full text-xs font-medium transition-all duration-200"
          :class="showWatchOnly
            ? 'bg-violet-100 text-violet-600 border border-violet-200'
            : 'bg-stone-100 text-ink-400 border border-stone-200 hover:text-violet-500 hover:border-violet-200'">
          <i class="ph-fill ph-bookmark-simple text-sm"></i>
          <span>待查看</span>
        </button>
        <button @click="$emit('toggle-archived')" :title="archivedView ? '返回对话列表' : '查看已归档的对话'"
          class="h-7 w-7 flex items-center justify-center rounded-full border transition-all duration-200"
          :class="archivedView
            ? 'bg-brand-50 text-brand-600 border-brand-100'
            : 'bg-paper text-ink-400 border-stone-200 hover:text-brand-600 hover:border-brand-300'">
          <i class="ph ph-archive-box text-sm"></i>
        </button>
        <button v-if="!archivedView" @click="$emit('create')" title="新对话"
          class="w-8 h-8 flex items-center justify-center bg-paper border border-stone-200 text-ink-800 hover:border-brand-500 hover:text-brand-600 rounded-full shadow-subtle transition-all">
          <i class="ph-bold ph-plus"></i>
        </button>
      </div>
    </div>

    <!-- 搜索与筛选：按标题或消息内容搜索、按项目筛选 -->
    <div class="px-4 pb-2 space-y-2 shrink-0">
      <div class="relative">
        <i class="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-ink-300 text-sm"></i>
        <input v-model="searchInput" type="search" placeholder="搜索标题或消息内容" autocomplete="off"
          class="w-full pl-8 pr-3 py-2 text-sm bg-paper border border-stone-200 rounded-xl outline-none focus:border-brand-400 transition-colors placeholder:text-ink-300" />
        <button v-if="searchInput" @click="searchInput = ''"
          class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center text-ink-300 hover:text-ink-600">
          <i class="ph ph-x text-xs"></i>
        </button>
      </div>
      <div v-if="projects.length" class="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
        <button @click="$emit('filter-project', '')"
          class="shrink-0 h-7 px-2.5 rounded-full text-xs font-medium border transition-all duration-200"
          :class="!filterProjectId
            ? 'bg-brand-50 text-brand-700 border-brand-100'
            : 'bg-paper text-ink-500 border-stone-200 hover:text-ink-900'">全部</button>
        <button v-for="p in projects" :key="p.id" @click="$emit('filter-project', p.id)"
          class="shrink-0 h-7 px-2.5 rounded-full text-xs font-medium border transition-all duration-200 max-w-[9rem] truncate"
          :class="filterProjectId === p.id
            ? 'bg-brand-50 text-brand-700 border-brand-100'
            : 'bg-paper text-ink-500 border-stone-200 hover:text-ink-900'">{{ p.name }}</button>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto px-3 py-2 space-y-0.5">
      <!-- 空状态 -->
      <div v-if="!conversations.length" class="flex flex-col items-center justify-center py-12 text-ink-400 px-4 text-center">
        <i class="ph-duotone ph-chats-circle text-3xl mb-2 text-ink-200"></i>
        <p class="text-sm">{{ emptyText }}</p>
      </div>

      <!-- 按时间分组；置顶的单独一组排在最前 -->
      <template v-for="group in groups" :key="group.key">
        <div class="px-2 pt-3 pb-1 text-[11px] font-medium text-ink-400 tracking-wide">{{ group.label }}</div>
        <div
          v-for="c in group.items" :key="c.id"
          @click="$emit('select', c.id)"
          class="group flex items-center gap-1 px-2 py-2.5 rounded-2xl cursor-pointer transition-all duration-200 select-none"
          :class="c.id === activeId ? 'bg-paper shadow-subtle border border-stone-100' : 'hover:bg-stone-100 border border-transparent'">
          <!-- 收藏 / 待查看 -->
          <button @click.stop="$emit('toggle-watch', c.id)"
            class="w-6 h-6 flex items-center justify-center shrink-0 rounded-full transition-all duration-200"
            :class="watchIds.includes(c.id)
              ? 'text-violet-400'
              : 'text-ink-200 hover:text-violet-400'"
            :title="watchIds.includes(c.id) ? '取消收藏' : '收藏'">
            <i :class="watchIds.includes(c.id) ? 'ph-fill ph-bookmark-simple' : 'ph ph-bookmark-simple'" class="text-sm"></i>
          </button>
          <div class="overflow-hidden flex-1">
            <div class="flex items-center gap-1.5">
              <!-- 状态圆点 -->
              <span v-if="isFinishing(c)" class="status-dot processing" title="正在收尾"></span>
              <span v-else-if="isProcessing(c)" class="status-dot processing" title="正在回答"></span>
              <span v-else-if="isQueued(c)" class="status-dot queued" title="排队中"></span>
              <span v-else-if="unreadIds.includes(c.id)" class="status-dot unread" title="有新回复"></span>
              <i v-if="c.pinned" class="ph-fill ph-push-pin text-[11px] text-brand-500 shrink-0" title="已置顶"></i>
              <input v-if="editingId === c.id" ref="editInput"
                v-model="editingTitle"
                @keydown.enter="confirmEdit(c.id)"
                @keydown.escape="cancelEdit"
                @blur="confirmEdit(c.id)"
                @click.stop
                class="w-full text-[15px] font-medium bg-white border border-brand-400 rounded-lg px-2 py-0.5 outline-none text-ink-800" />
              <div v-else @dblclick.stop="startEdit(c)" class="text-[15px] font-medium truncate" :class="c.id === activeId ? 'text-brand-700' : 'text-ink-700 group-hover:text-ink-900'">{{ c.title }}</div>
            </div>
            <div class="text-xs mt-0.5 text-ink-400 flex items-center gap-1.5 min-w-0">
              <span class="shrink-0">{{ fmt(c.updated_at) }}</span>
              <span v-if="c.project_name" class="truncate inline-flex items-center gap-0.5 text-ink-500">
                <i class="ph ph-folders text-[11px]"></i>{{ c.project_name }}
              </span>
            </div>
            <!-- 搜索命中消息正文时显示的一小段上下文 -->
            <div v-if="c.snippet" class="text-xs mt-1 text-ink-500 leading-snug line-clamp-2">{{ c.snippet }}</div>
            <div v-if="runningText(c)" class="text-[11px] mt-0.5 font-medium inline-flex items-center gap-1"
              :class="c.running === 'queued' ? 'text-amber-600' : 'text-brand-600'">
              <i class="ph ph-circle-notch animate-spin text-[11px]"></i>{{ runningText(c) }}
            </div>
          </div>
          <div class="relative flex items-center shrink-0" @click.stop>
            <button @click="startEdit(c)" class="w-6 h-6 flex items-center justify-center text-ink-300 hover:text-brand-500 rounded-full" title="重命名">
              <i class="ph ph-pencil-simple text-sm"></i>
            </button>
            <button @click="toggleMenu(c.id)" class="w-6 h-6 flex items-center justify-center text-ink-300 hover:text-ink-700 rounded-full" title="更多操作">
              <i class="ph ph-dots-three-bold text-sm"></i>
            </button>
            <div v-if="menuId === c.id" class="absolute right-0 top-7 z-40 w-48 bg-paper border border-stone-200 rounded-xl shadow-lg py-1 animate-fade-in-up">
              <button @click="menuAction('pin', c)" class="menu-item">
                <i class="ph ph-push-pin text-sm"></i>{{ c.pinned ? '取消置顶' : '置顶' }}
              </button>
              <button @click="menuAction('archive', c)" class="menu-item">
                <i class="ph ph-archive-box text-sm"></i>{{ c.archived ? '取消归档' : '归档' }}
              </button>
              <button @click="menuAction('tasks', c)" class="menu-item">
                <i class="ph ph-list-checks text-sm"></i>在任务中心查看
              </button>
              <div class="px-3 pt-2 pb-1 text-[11px] font-medium text-ink-400">移到项目</div>
              <button @click="menuAction('set-project', c, null)" class="menu-item justify-between">
                <span class="inline-flex items-center gap-2"><i class="ph ph-folders text-sm"></i>不属于项目</span>
                <i v-if="!c.app_project_id" class="ph ph-check text-brand-500 text-sm"></i>
              </button>
              <button v-for="p in projects" :key="p.id" @click="menuAction('set-project', c, p.id)" class="menu-item justify-between">
                <span class="inline-flex items-center gap-2 truncate"><i class="ph ph-folder text-sm"></i>{{ p.name }}</span>
                <i v-if="c.app_project_id === p.id" class="ph ph-check text-brand-500 text-sm shrink-0"></i>
              </button>
              <div class="my-1 border-t border-stone-100"></div>
              <button @click="menuAction('delete', c)" class="menu-item text-red-500 hover:bg-red-50">
                <i class="ph ph-x text-sm"></i>删除
              </button>
            </div>
          </div>
        </div>
      </template>

      <button v-if="hasMore" @click="$emit('load-more')" :disabled="loading"
        class="w-full mt-2 py-2 text-xs font-medium text-ink-500 hover:text-brand-600 hover:bg-brand-50 rounded-xl transition-colors disabled:opacity-50">
        {{ loading ? '加载中…' : `加载更多（还有 ${remaining} 条）` }}
      </button>
    </div>
  </aside>
</template>

<script setup>
import { ref, computed, nextTick, watch, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  conversations: Array,
  activeId: String,
  open: Boolean,
  processingIds: { type: Array, default: () => [] },
  queuedIds: { type: Array, default: () => [] },
  unreadIds: { type: Array, default: () => [] },
  watchIds: { type: Array, default: () => [] },
  hasWatchItems: { type: Boolean, default: false },
  showWatchOnly: { type: Boolean, default: false },
  // TASK-05 会话管理
  projects: { type: Array, default: () => [] },
  filterProjectId: { type: String, default: '' },
  archivedView: { type: Boolean, default: false },
  query: { type: String, default: '' },
  hasMore: { type: Boolean, default: false },
  total: { type: Number, default: 0 },
  loading: { type: Boolean, default: false }
})
const emit = defineEmits([
  'select', 'create', 'delete', 'rename', 'toggle-watch', 'toggle-watch-filter',
  'search', 'filter-project', 'toggle-archived', 'load-more', 'pin', 'archive', 'set-project', 'open-tasks'
])

const editingId = ref(null)
const editingTitle = ref('')
const editInput = ref(null)
const menuId = ref(null)

// 搜索框：输入后稍等再发请求，避免每敲一个字查一次
const searchInput = ref(props.query)
let searchTimer = null
watch(searchInput, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => emit('search', value.trim()), 300)
})

const closeMenu = () => { menuId.value = null }
const toggleMenu = (id) => { menuId.value = menuId.value === id ? null : id }
function onDocClick(e) {
  if (menuId.value && !e.target.closest?.('.relative.flex')) closeMenu()
}
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => { document.removeEventListener('click', onDocClick); clearTimeout(searchTimer) })

function menuAction(action, c, extra) {
  closeMenu()
  if (action === 'delete') emit('delete', c.id)
  else if (action === 'pin') emit('pin', c.id, !c.pinned)
  else if (action === 'archive') emit('archive', c.id, !c.archived)
  else if (action === 'set-project') emit('set-project', c.id, extra)
  else if (action === 'tasks') emit('open-tasks', c.id)
}

function startEdit(c) {
  editingId.value = c.id
  editingTitle.value = c.title
  closeMenu()
  nextTick(() => { editInput.value?.[0]?.focus?.() || editInput.value?.focus?.() })
}

function confirmEdit(id) {
  const title = editingTitle.value.trim()
  if (title && editingId.value === id) {
    emit('rename', id, title)
  }
  editingId.value = null
}

function cancelEdit() {
  editingId.value = null
}

// ---- 任务状态：以实时事件为准，列表接口里的状态作为刷新 / 重连后的补充 ----
const isFinishing = (c) => c.running === 'finishing'
const isProcessing = (c) => !isFinishing(c) && (props.processingIds.includes(c.id) || c.running === 'running')
const isQueued = (c) => props.queuedIds.includes(c.id) || c.running === 'queued'
const runningText = (c) => {
  if (isFinishing(c)) return '正在收尾'
  if (isProcessing(c)) return '执行中'
  if (isQueued(c)) return '排队中'
  return ''
}

// ---- 时间分组 ----
const DAY = 24 * 60 * 60 * 1000
const groups = computed(() => {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterday = today - DAY
  const weekStart = today - ((now.getDay() + 6) % 7) * DAY          // 周一
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const buckets = { pinned: [], today: [], yesterday: [], week: [], month: [], earlier: [] }
  for (const c of props.conversations) {
    const t = new Date(c.updated_at).getTime()
    if (c.pinned && !props.archivedView) buckets.pinned.push(c)
    else if (t >= today) buckets.today.push(c)
    else if (t >= yesterday) buckets.yesterday.push(c)
    else if (t >= weekStart) buckets.week.push(c)
    else if (t >= monthStart) buckets.month.push(c)
    else buckets.earlier.push(c)
  }
  return [['pinned', '置顶'], ['today', '今天'], ['yesterday', '昨天'], ['week', '本周'], ['month', '本月'], ['earlier', '更早']]
    .filter(([key]) => buckets[key].length)
    .map(([key, label]) => ({ key, label, items: buckets[key] }))
})

const remaining = computed(() => Math.max(0, props.total - props.conversations.length))

const emptyText = computed(() => {
  if (props.showWatchOnly) return '暂无待查看项'
  if (props.query) return `没有找到“${props.query}”相关的对话`
  if (props.filterProjectId) return '这个项目下还没有对话'
  if (props.archivedView) return '没有已归档的对话'
  return '暂无对话'
})

function fmt(s) {
  if (!s) return ''
  const d = new Date(s), n = new Date()
  return d.toDateString() === n.toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}
</script>

<style scoped>
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.status-dot.processing {
  background-color: #e05d34;
  animation: pulse-dot 1.5s ease-in-out infinite;
}
.status-dot.queued {
  background-color: #e5a820;
}
.status-dot.unread {
  background-color: #3b82f6;
}
@keyframes pulse-dot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.75); }
}
.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  font-size: 13px;
  color: #444;
  text-align: left;
  transition: background-color 0.15s;
}
.menu-item:hover { background-color: #f5f5f4; }
.scrollbar-none { scrollbar-width: none; }
.scrollbar-none::-webkit-scrollbar { display: none; }
</style>
