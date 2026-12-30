<template>
  <!-- 会话列表：搜索、按项目筛选、时间分组；每行只留标题、时间和状态，低频操作收进"更多"菜单 -->
  <aside class="conv-list" :class="{ 'is-open': open, 'is-collapsed': collapsed }" aria-label="对话列表">
    <div class="conv-head">
      <div class="flex items-center gap-2 min-w-0">
        <h2 class="text-sm font-semibold text-fg truncate">{{ archivedView ? '已归档' : '对话' }}</h2>
        <span v-if="total" class="text-xs text-fg-3 tabular-nums">{{ total }}</span>
      </div>
      <div class="flex items-center gap-0.5 shrink-0">
        <button v-if="hasWatchItems && !archivedView" type="button" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': showWatchOnly }"
          @click="$emit('toggle-watch-filter')" :title="showWatchOnly ? '显示全部对话' : '只看标记为待查看的对话'">
          <i class="ph ph-bookmark-simple"></i>
        </button>
        <button type="button" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': archivedView }" @click="$emit('toggle-archived')"
          :title="archivedView ? '返回对话列表' : '查看已归档的对话'">
          <i class="ph ph-archive-box"></i>
        </button>
        <button v-if="!archivedView" type="button" class="new-btn" @click="$emit('create')" title="新对话" data-testid="new-conversation">
          <i class="ph ph-plus"></i>
        </button>
      </div>
    </div>

    <div class="px-3 pb-2 space-y-2 shrink-0">
      <div class="search-box">
        <i class="ph ph-magnifying-glass"></i>
        <input v-model="searchInput" type="search" placeholder="搜索标题或消息内容" autocomplete="off" class="input input-sm" />
        <button v-if="searchInput" type="button" class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2" @click="searchInput = ''" title="清除搜索">
          <i class="ph ph-x"></i>
        </button>
      </div>
      <div v-if="projects.length" class="flex items-center gap-1 overflow-x-auto scrollbar-none">
        <button type="button" class="fchip" :class="{ 'is-on': !filterProjectId }" @click="$emit('filter-project', '')">全部</button>
        <button v-for="p in projects" :key="p.id" type="button" class="fchip" :class="{ 'is-on': filterProjectId === p.id }"
          @click="$emit('filter-project', p.id)" :title="p.name">{{ p.name }}</button>
      </div>
    </div>

    <div class="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
      <!-- 没有读到列表（网络异常、服务器异常、数据无法解析…）：如实说“没读到”，提供重试；不显示成“没有对话” -->
      <div v-if="loadStatus === 'error' && !conversations.length" class="empty py-10" data-testid="conv-load-error" role="alert">
        <i class="ph ph-plug"></i>
        <p class="empty-title">对话列表没有读到</p>
        <p>{{ reasonOf(loadError) }}</p>
        <button type="button" class="btn btn-sm mt-3" @click="$emit('retry')">重试</button>
      </div>
      <!-- 已经显示着上一次读到的列表，这一次没有刷新成功：列表上方说明，内容保留 -->
      <div v-else-if="loadStatus === 'error'" class="load-stale" data-testid="conv-load-stale" role="alert">
        <i class="ph ph-plug"></i>
        <span class="flex-1 min-w-0">列表没有刷新：{{ loadError.label }}</span>
        <button type="button" class="text-accent hover:underline shrink-0" @click="$emit('retry')">重试</button>
      </div>

      <div v-else-if="!conversations.length && projectsStatus === 'error' && filterProjectId" class="empty py-10" data-testid="conv-filter-blocked" role="alert">
        <i class="ph ph-plug"></i>
        <p class="empty-title">项目列表没有读到，暂时无法按项目筛选对话</p>
        <p>对话本身不受影响。网络恢复后会自动重试。</p>
        <button type="button" class="btn btn-sm mt-3" @click="$emit('filter-project', '')">查看全部对话</button>
      </div>

      <div v-else-if="!conversations.length && waiting" class="empty py-10" data-testid="conv-loading">
        <i class="ph ph-circle-notch animate-spin"></i>
        <p>读取中…</p>
      </div>

      <div v-else-if="!conversations.length" class="empty py-10">
        <i class="ph ph-chat-teardrop-text"></i>
        <p>{{ emptyText }}</p>
        <button v-if="filterProjectGone" type="button" class="btn btn-sm mt-3" @click="$emit('filter-project', '')">查看全部对话</button>
      </div>

      <!-- 按时间分组；置顶的单独一组排在最前 -->
      <template v-for="group in groups" :key="group.key">
        <div class="group-label">{{ group.label }}</div>
        <div
          v-for="c in group.items" :key="c.id"
          class="conv-row group"
          :class="{ 'is-active': c.id === activeId }"
          @click="$emit('select', c.id)"
        >
          <span class="status-dot" :class="dotClass(c)" :title="statusTitle(c)"></span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 min-w-0">
              <i v-if="c.pinned && editingId !== c.id" class="ph ph-push-pin text-accent text-xs shrink-0" title="已置顶"></i>
              <input v-if="editingId === c.id" ref="editInput"
                v-model="editingTitle"
                @keydown.enter="confirmEdit(c.id)"
                @keydown.escape="cancelEdit"
                @blur="confirmEdit(c.id)"
                @click.stop
                class="edit-input" />
              <div v-else @dblclick.stop="startEdit(c)" class="truncate font-medium text-[13px] leading-5" data-testid="conv-title" :title="`${c.title}（双击重命名）`">{{ c.title }}</div>
            </div>
            <div class="text-xs text-fg-3 leading-4 flex items-center gap-1.5 min-w-0">
              <span class="shrink-0 tabular-nums">{{ fmt(c.updated_at) }}</span>
              <span v-if="c.project_name" class="truncate inline-flex items-center gap-0.5 text-fg-2"><i class="ph ph-folder text-[11px]"></i>{{ c.project_name }}</span>
            </div>
            <!-- 搜索命中消息正文时显示的一小段上下文 -->
            <div v-if="c.snippet" class="text-xs text-fg-2 leading-4 line-clamp-2 mt-0.5">{{ c.snippet }}</div>
            <div v-if="runningText(c)" class="text-xs mt-0.5 font-medium inline-flex items-center gap-1"
              :class="c.running === 'queued' ? 'text-warn' : 'text-accent'">
              <i class="ph ph-circle-notch animate-spin text-xs"></i>{{ runningText(c) }}
            </div>
          </div>
          <div class="conv-more relative flex items-center shrink-0" @click.stop>
            <button type="button" @click="toggleMenu(c.id)" class="icon-btn icon-btn-sm more-btn" title="更多操作">
              <i class="ph ph-dots-three"></i>
            </button>
            <div v-if="menuId === c.id" class="menu right-0 top-7 w-52" data-testid="conv-menu-dropdown">
              <button type="button" @click="menuAction('rename', c)" class="menu-item"><i class="ph ph-pencil-simple"></i>重命名</button>
              <button type="button" @click="menuAction('pin', c)" class="menu-item">
                <i class="ph ph-push-pin"></i>{{ c.pinned ? '取消置顶' : '置顶' }}
              </button>
              <button type="button" @click="menuAction('archive', c)" class="menu-item">
                <i class="ph ph-archive-box"></i>{{ c.archived ? '取消归档' : '归档' }}
              </button>
              <button type="button" @click="menuAction('watch', c)" class="menu-item">
                <i class="ph ph-bookmark-simple"></i>{{ watchIds.includes(c.id) ? '取消待查看' : '标记为待查看' }}
              </button>
              <button type="button" @click="menuAction('tasks', c)" class="menu-item">
                <i class="ph ph-list-checks"></i>在任务中心查看
              </button>
              <div class="menu-sep"></div>
              <div class="menu-label">移到项目</div>
              <div class="max-h-48 overflow-y-auto">
                <button type="button" @click="menuAction('set-project', c, null)" class="menu-item justify-between">
                  <span class="inline-flex items-center gap-2.5"><i class="ph ph-folder-simple"></i>不属于项目</span>
                  <i v-if="!c.app_project_id" class="ph ph-check text-accent"></i>
                </button>
                <button type="button" v-for="p in projects" :key="p.id" @click="menuAction('set-project', c, p.id)" class="menu-item justify-between">
                  <span class="inline-flex items-center gap-2.5 truncate"><i class="ph ph-folder"></i>{{ p.name }}</span>
                  <i v-if="c.app_project_id === p.id" class="ph ph-check text-accent shrink-0"></i>
                </button>
              </div>
              <div class="menu-sep"></div>
              <button type="button" @click="menuAction('delete', c)" class="menu-item menu-item-danger"><i class="ph ph-x"></i>删除</button>
            </div>
          </div>
        </div>
      </template>

      <button v-if="hasMore" type="button" @click="$emit('load-more')" :disabled="loading" class="load-more">
        {{ loading ? '加载中…' : `加载更多（还有 ${remaining} 条）` }}
      </button>
    </div>
  </aside>
</template>

<script setup>
import { ref, computed, nextTick, watch, onMounted, onUnmounted } from 'vue'
import { clock, day } from '../utils/datetime'
import { reasonOf } from '../utils/api'

const props = defineProps({
  conversations: Array,
  activeId: String,
  open: Boolean,
  // 桌面端把列表收起来（只留对话区）
  collapsed: Boolean,
  processingIds: { type: Array, default: () => [] },
  queuedIds: { type: Array, default: () => [] },
  unreadIds: { type: Array, default: () => [] },
  watchIds: { type: Array, default: () => [] },
  hasWatchItems: { type: Boolean, default: false },
  showWatchOnly: { type: Boolean, default: false },
  // 会话管理
  projects: { type: Array, default: () => [] },
  filterProjectId: { type: String, default: '' },
  archivedView: { type: Boolean, default: false },
  query: { type: String, default: '' },
  hasMore: { type: Boolean, default: false },
  total: { type: Number, default: 0 },
  loading: { type: Boolean, default: false },
  // 列表的读取情况（TASK-11）：idle | loading | ready | error；没有读到时 loadError 是原因（见 utils/api.js）
  loadStatus: { type: String, default: 'ready' },
  loadError: { type: Object, default: null },
  // 项目列表的读取情况（idle | loading | ready | error）：按项目筛选时，要先确认这个项目还在，才能说“这个项目下没有对话”
  projectsStatus: { type: String, default: 'ready' }
})
const emit = defineEmits([
  'select', 'create', 'delete', 'rename', 'toggle-watch', 'toggle-watch-filter',
  'search', 'filter-project', 'toggle-archived', 'load-more', 'pin', 'archive', 'set-project', 'open-tasks', 'retry'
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
  if (menuId.value && !e.target.closest?.('.conv-more')) closeMenu()
}
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => { document.removeEventListener('click', onDocClick); clearTimeout(searchTimer) })

function menuAction(action, c, extra) {
  closeMenu()
  if (action === 'delete') emit('delete', c.id)
  else if (action === 'rename') startEdit(c)
  else if (action === 'pin') emit('pin', c.id, !c.pinned)
  else if (action === 'archive') emit('archive', c.id, !c.archived)
  else if (action === 'watch') emit('toggle-watch', c.id)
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
const statusTitle = (c) => runningText(c) || (props.unreadIds.includes(c.id) ? '有新回复' : '')
const dotClass = (c) => {
  if (isFinishing(c)) return 'is-processing'
  if (isProcessing(c)) return 'is-processing'
  if (isQueued(c)) return 'is-queued'
  if (props.unreadIds.includes(c.id)) return 'is-unread'
  return 'is-idle'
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

// 筛选的项目还在不在：项目列表读到之后才能判断
const projectsReady = computed(() => props.projectsStatus === 'ready')
const filterProjectGone = computed(() => !!props.filterProjectId && projectsReady.value && !props.projects.some(p => p.id === props.filterProjectId))
// 还不能下结论的时刻：第一次读取还没有返回；或者按项目筛选、而项目列表还没读到
// （这期间服务端按一个可能已经不存在的项目返回了空列表，不能据此显示“这个项目下还没有对话”）
const waiting = computed(() => (props.loadStatus !== 'ready' && props.loadStatus !== 'error')
  || (!!props.filterProjectId && !projectsReady.value && props.projectsStatus !== 'error'))

const emptyText = computed(() => {
  if (props.showWatchOnly) return '暂无待查看项'
  if (props.query) return `没有找到“${props.query}”相关的对话`
  if (props.filterProjectId) return filterProjectGone.value ? '筛选的项目已经不存在，对话没有被删除' : '这个项目下还没有对话'
  if (props.archivedView) return '没有已归档的对话'
  return '暂无对话'
})

function fmt(s) {
  if (!s) return ''
  const d = new Date(s), n = new Date()
  return d.toDateString() === n.toDateString()
    ? clock(d)
    : day(d)
}
</script>

<style scoped>
.conv-list {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 264px;
  height: 100%;
  background: var(--sidebar);
  border-right: 1px solid var(--border);
}
.conv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
  height: 52px;
  padding: 0 8px 0 16px;
}
.new-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-left: 4px;
  border: 0;
  border-radius: 4px;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 16px;
  cursor: pointer;
  transition: background-color 0.15s;
}
.new-btn:hover { background: var(--accent-hover); }
/* 这一次没有刷新成功：上一次读到的列表保留，上方说明原因并提供重试（TASK-11） */
.load-stale {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 2px 2px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 18px;
}
.load-stale > i { flex: none; font-size: 14px; color: var(--danger); }
.fchip {
  flex: none;
  height: 24px;
  max-width: 9rem;
  padding: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 22px;
  cursor: pointer;
  transition: color 0.12s, background-color 0.12s, border-color 0.12s;
}
.fchip:hover { color: var(--text-primary); border-color: var(--border-strong); }
.fchip.is-on { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-soft); }
.group-label {
  padding: 12px 8px 4px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.conv-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 6px 7px 10px;
  margin-bottom: 1px;
  border-radius: 4px;
  border-left: 2px solid transparent;
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  transition: background-color 0.12s;
}
.conv-row:hover { background: var(--surface-raised); }
.conv-row.is-active { background: var(--surface-raised); border-left-color: var(--accent); }
.status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 7px;
  border-radius: 50%;
  background: transparent;
}
.status-dot.is-processing { background: var(--accent); animation: pulse-dot 1.5s ease-in-out infinite; }
.status-dot.is-queued { background: var(--warning); }
.status-dot.is-unread { background: var(--info); }
@keyframes pulse-dot {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.more-btn { opacity: 0; }
.conv-row:hover .more-btn, .conv-row.is-active .more-btn, .conv-row:focus-within .more-btn { opacity: 1; }
.edit-input {
  width: 100%;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--surface-sunken);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 22px;
  outline: none;
}
.load-more {
  width: 100%;
  margin-top: 8px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.load-more:hover { color: var(--accent); border-color: var(--border-strong); }
.load-more:disabled { opacity: 0.5; cursor: default; }
.scrollbar-none { scrollbar-width: none; }
.scrollbar-none::-webkit-scrollbar { display: none; }

/* 桌面端：可以整个收起来 */
@media (min-width: 768px) {
  .conv-list.is-collapsed { display: none; }
}

/* 窄屏：列表变成抽屉 */
@media (max-width: 767px) {
  .conv-list {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 60;
    width: 84vw;
    max-width: 320px;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }
  .conv-list.is-open { transform: translateX(0); }
  .more-btn { opacity: 1; }
}
</style>
