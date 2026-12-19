<template>
  <div class="task-view absolute inset-0 w-full h-full overflow-y-auto pb-32">
    <div class="max-w-5xl mx-auto px-6 pt-5 sm:pt-12 pb-8">
      <!-- 标题 -->
      <div class="flex items-start justify-between gap-4">
        <div>
          <h1 class="text-3xl font-serif font-semibold tracking-tight text-ink-900">任务中心</h1>
          <p class="text-ink-500 mt-2 font-medium">对话与画板里的全部任务，状态来自真实的执行事件。</p>
        </div>
        <button type="button" @click="fetchTasks()" :disabled="loading" title="刷新"
          class="w-9 h-9 shrink-0 flex items-center justify-center bg-paper border border-stone-200 text-ink-500 hover:text-ink-900 rounded-full shadow-subtle transition-colors disabled:opacity-50">
          <i class="ph ph-arrows-clockwise" :class="{ 'animate-spin': loading }"></i>
        </button>
      </div>

      <!-- 筛选：状态 + 项目 -->
      <div class="mt-6 space-y-3">
        <div class="flex flex-wrap gap-1.5">
          <button v-for="s in STATUS_TABS" :key="s.value" type="button" @click="statusFilter = s.value" :data-status="s.value"
            class="px-3 py-1.5 rounded-full text-xs font-medium border transition-colors"
            :class="statusFilter === s.value ? 'bg-brand-50 text-brand-700 border-brand-100' : 'bg-paper text-ink-500 border-stone-200 hover:text-ink-900'">
            {{ s.label }}
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <select v-model="projectId" class="px-3 py-1.5 text-xs bg-paper border border-stone-200 rounded-full outline-none focus:border-brand-300 transition-colors max-w-full">
            <option value="">全部项目</option>
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <span v-if="summary" class="text-xs text-ink-400">{{ summary }}</span>
        </div>
      </div>

      <!-- 提示 -->
      <div v-if="notice" class="mt-4 p-3 rounded-xl text-xs font-medium flex items-start justify-between gap-3"
        :class="noticeError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-surface text-ink-700 border border-stone-200'">
        <span>{{ notice }}</span>
        <button type="button" @click="notice = ''; noticeKind = ''; noticeError = false" title="关闭提示"
          class="shrink-0 w-5 h-5 flex items-center justify-center rounded-full hover:bg-stone-100 transition-colors">
          <i class="ph ph-x text-xs"></i>
        </button>
      </div>

      <!-- 任务列表 -->
      <div v-if="tasks.length" class="mt-4 space-y-2">
        <div v-for="t in tasks" :key="t.id" class="task-card p-4 bg-paper rounded-2xl border shadow-subtle"
          :class="isActive(t) ? 'border-stone-200' : 'border-stone-100'" :data-task-id="t.id" :data-status="t.status">
          <div class="flex items-start gap-3">
            <span class="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0" :class="[statusOf(t).dot, isActive(t) ? 'animate-pulse' : '']"></span>
            <div class="flex-1 min-w-0">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <p class="text-sm font-medium text-ink-900 break-words">{{ t.title }}</p>
                  <p class="text-xs text-ink-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span v-if="t.source === 'canvas'" class="inline-flex items-center gap-1"><i class="ph ph-frame-corners"></i>画板任务</span>
                    <span v-else class="inline-flex items-center gap-1"><i class="ph ph-chat-teardrop-text"></i>{{ t.conversation_title || '（会话已删除）' }}</span>
                    <span class="inline-flex items-center gap-1"><i class="ph ph-folder-simple"></i>{{ t.project_name || '不属于项目' }}</span>
                  </p>
                </div>
                <span class="task-status shrink-0 text-[11px] px-2 py-0.5 rounded-full border font-medium" :class="statusOf(t).chip">{{ statusOf(t).label }}</span>
              </div>

              <!-- 只显示任务记录里真实存在的字段；没有百分比对进度作推测 -->
              <dl class="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-xs">
                <div class="min-w-0">
                  <dt class="text-ink-400">模型</dt>
                  <dd class="text-ink-800 font-medium truncate" :title="modelText(t)">{{ modelText(t) }}</dd>
                </div>
                <div class="min-w-0">
                  <dt class="text-ink-400">实际开始</dt>
                  <dd class="text-ink-800 font-medium">{{ fmtTime(t.started_at) }}</dd>
                </div>
                <div class="min-w-0">
                  <dt class="text-ink-400">{{ isActive(t) ? '已用时' : '耗时' }}</dt>
                  <dd class="task-elapsed text-ink-800 font-medium">
                    {{ elapsedText(t) }}<span v-if="t.status === 'queued' && !t.started_at && t.queue_position" class="text-ink-400 font-normal">（排在第 {{ t.queue_position }} 位）</span>
                  </dd>
                </div>
                <div class="min-w-0">
                  <dt class="text-ink-400">{{ reasonLabel(t) }}</dt>
                  <dd class="task-step text-ink-800 break-words" :class="{ 'text-red-600': t.status === 'failed' || t.status === 'verify_failed' }">{{ stepText(t) }}</dd>
                </div>
              </dl>

              <div v-if="canOpen(t) || isActive(t)" class="mt-3 flex flex-wrap items-center gap-2">
                <button v-if="canOpen(t)" type="button" @click="openConversation(t)"
                  class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 transition-colors">
                  <i class="ph ph-chat-teardrop-text mr-1"></i>打开对话
                </button>
                <button v-if="isActive(t)" type="button" @click="cancelTask(t)" :disabled="!!cancelling[t.id]"
                  class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-red-50 hover:text-red-600 hover:border-red-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                  {{ cancelling[t.id] ? '正在取消...' : (t.status === 'finishing' ? '中断（当前步骤完成后停止）' : '取消') }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="tasks.length < total" class="flex justify-center pt-2">
          <button type="button" @click="fetchTasks({ append: true })" :disabled="loadingMore"
            class="text-xs font-medium px-4 py-2 rounded-full border border-stone-200 bg-paper text-ink-600 hover:bg-stone-50 disabled:opacity-50 transition-colors">
            {{ loadingMore ? '加载中...' : '加载更多' }}
          </button>
        </div>
      </div>

      <div v-else-if="loading" class="mt-16 text-center text-ink-400 text-sm">加载中...</div>

      <!-- 没有读到任务列表：如实说"没读到"，不显示成"没有任务" -->
      <div v-else-if="loadFailed" class="mt-16 text-center text-ink-400">
        <div class="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3">
          <i class="ph ph-plug text-2xl text-ink-300"></i>
        </div>
        <p class="text-sm font-medium text-ink-700">任务列表没有读到</p>
        <p class="text-xs mt-1">原因见上方提示。任务本身不受影响。</p>
        <button type="button" @click="fetchTasks()" class="mt-4 text-xs font-medium px-4 py-2 rounded-full border border-stone-200 bg-paper text-ink-600 hover:bg-stone-50 transition-colors">重试</button>
      </div>

      <div v-else class="mt-16 text-center text-ink-400">
        <div class="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3">
          <i class="ph ph-list-checks text-2xl text-ink-300"></i>
        </div>
        <p class="text-sm font-medium text-ink-700">{{ statusFilter === 'active' ? '当前没有进行中的任务' : '没有符合条件的任务' }}</p>
        <p class="text-xs mt-1">在对话或画板里发送需求后，任务会出现在这里</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { createReconnectingSocket } from '../utils/reconnecting-socket'

/**
 * 全局任务中心（TASK-05）。
 *
 * 列表里的每一条都是服务端任务记录的原样呈现：状态、当前步骤、失败原因、实际开始时间都来自真实的执行事件，
 * 这里不估算进度百分比。"已用时"是界面按开始时间算出来的（进行中的任务算到此刻，每秒刷新）。
 *
 * 更新来源：实时事件 task_updated（先就地更新这一条，再重新拉取以对齐排序和筛选）；
 * 连接建立或重连后、以及每 10 秒的轮询兜底，都会重新拉取 —— 刷新页面或断线重连后状态可以恢复。
 * 取消任务走服务端原有的取消处理（同一个会话的中断逻辑），这里不另建一套。
 */
const router = useRouter()
const API = ''
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const PAGE_SIZE = 50
const MAX_WINDOW = 200             // 接口单次最多返回 200 条
const POLL_MS = 10000              // 实时事件之外的轮询间隔（兜底）
const ACTIVE_STATUSES = ['queued', 'running', 'finishing']

const STATUS_TABS = [
  { value: 'active', label: '进行中' }, { value: 'all', label: '全部' },
  { value: 'queued', label: '排队中' }, { value: 'running', label: '执行中' }, { value: 'finishing', label: '正在收尾' },
  { value: 'completed', label: '已完成' }, { value: 'failed', label: '执行失败' },
  { value: 'verify_failed', label: '应用验证失败' }, { value: 'cancelled', label: '已取消' }
]
const STATUS_META = {
  queued: { label: '排队中', dot: 'bg-amber-400', chip: 'bg-amber-50 text-amber-700 border-amber-200' },
  running: { label: '执行中', dot: 'bg-brand-500', chip: 'bg-brand-50 text-brand-700 border-brand-100' },
  finishing: { label: '正在收尾', dot: 'bg-violet-400', chip: 'bg-violet-50 text-violet-700 border-violet-200' },
  completed: { label: '已完成', dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  failed: { label: '执行失败', dot: 'bg-red-500', chip: 'bg-red-50 text-red-700 border-red-200' },
  verify_failed: { label: '应用验证失败', dot: 'bg-orange-500', chip: 'bg-orange-50 text-orange-700 border-orange-200' },
  cancelled: { label: '已取消', dot: 'bg-stone-300', chip: 'bg-stone-100 text-ink-500 border-stone-200' }
}
const UNKNOWN_STATUS = { label: '未知', dot: 'bg-stone-300', chip: 'bg-stone-100 text-ink-500 border-stone-200' }
const REASON_STATUSES = ['failed', 'verify_failed', 'cancelled']

const tasks = ref([])
const total = ref(0)
const statusFilter = ref('active')
const projectId = ref('')
const projects = ref([])
const loading = ref(true)
const loadFailed = ref(false)     // 最近一次读取失败：列表内容未知
const loadingMore = ref(false)
const cancelling = ref({})        // id -> 取消请求进行中
const notice = ref('')
const noticeError = ref(false)
const noticeKind = ref('')         // load：读取失败（读取成功后撤掉）；cancel：取消失败（等用户处理）；info：一般提示
const now = ref(Date.now())
let socket = null
let pollTimer = null
let tickTimer = null
let refetchTimer = null
let noticeTimer = null
let requestSeq = 0                // 用来丢弃已经过期的响应（发出请求之后又切换了筛选）

/** 发请求并统一处理返回。成功：{ ok: true, data, raw }；失败：{ ok: false, error } */
async function request(path, options = {}) {
  try {
    const r = await fetch(`${API}${path}`, options)
    const d = await r.json().catch(() => ({}))
    if (!r.ok || !d.success) return { ok: false, error: d.error || `请求失败（HTTP ${r.status}）`, raw: d }
    return { ok: true, data: d.data, raw: d }
  } catch (e) {
    return { ok: false, error: '网络错误，请稍后重试' }
  }
}

const statusOf = (t) => STATUS_META[t.status] || { ...UNKNOWN_STATUS, label: t.status || UNKNOWN_STATUS.label }
const isActive = (t) => ACTIVE_STATUSES.includes(t.status)
// 画板任务的会话不是用来对话的，不提供"打开对话"
const canOpen = (t) => t.source !== 'canvas' && !!t.conversation_id && t.conversation_exists !== false
const modelText = (t) => [t.model_profile_name, t.model_name].filter(Boolean).join(' · ') || '—'
const reasonLabel = (t) => (REASON_STATUSES.includes(t.status) ? '原因' : '当前步骤')

function stepText(t) {
  if (REASON_STATUSES.includes(t.status)) return t.reason || '—'
  if (t.step) return t.step
  return t.status === 'queued' ? '等待执行' : '—'
}

const summary = computed(() => {
  if (!total.value) return ''
  return `共 ${total.value} 条${tasks.value.length < total.value ? `，已显示 ${tasks.value.length} 条` : ''}`
})

// ==================== 时间 ====================

function fmtTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

function fmtDuration(ms) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
  return `${Math.floor(minutes / 60)} 小时 ${String(minutes % 60).padStart(2, '0')} 分`
}

/** 已用时：进行中的任务算到此刻；已结束的算到结束时间；还没开始的显示"—" */
function elapsedText(t) {
  if (!t.started_at) return '—'
  const start = Date.parse(t.started_at)
  const end = isActive(t) ? now.value : (t.finished_at ? Date.parse(t.finished_at) : now.value)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—'
  return fmtDuration(end - start)
}

// 只有列表里有"已开始、尚未结束"的任务时才每秒刷新一次
const hasTicking = computed(() => tasks.value.some(t => isActive(t) && t.started_at))
watch(hasTicking, (on) => {
  clearInterval(tickTimer)
  tickTimer = null
  if (on) tickTimer = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })

// ==================== 读取 ====================

function showNotice(text, kind) {
  notice.value = text
  noticeKind.value = kind
  noticeError.value = kind === 'load' || kind === 'cancel'
  clearTimeout(noticeTimer)
  if (kind === 'info') noticeTimer = setTimeout(() => { notice.value = '' }, 4000)
}

async function fetchTasks({ append = false } = {}) {
  const my = ++requestSeq
  if (append) loadingMore.value = true
  else loading.value = true
  // 刷新时保持已经加载的范围（最多 200 条）；"加载更多"只往后追加一页
  const limit = append ? PAGE_SIZE : Math.max(PAGE_SIZE, Math.min(MAX_WINDOW, tasks.value.length || PAGE_SIZE))
  const params = new URLSearchParams({ status: statusFilter.value, limit: String(limit), offset: String(append ? tasks.value.length : 0) })
  if (projectId.value) params.set('projectId', projectId.value)
  const res = await request(`/api/tasks?${params}`)
  // 发出这个请求之后又切换了筛选：结果已过期，不采用（由后发的那次请求负责界面）
  if (my !== requestSeq) return
  loading.value = false
  loadingMore.value = false
  if (!res.ok) {
    if (!append) loadFailed.value = true
    return showNotice(`读取任务失败：${res.error}`, 'load')
  }
  loadFailed.value = false
  // 上一次的"读取失败"提示：这次读到了就撤掉（取消失败等其它提示不受影响）
  if (noticeKind.value === 'load') {
    notice.value = ''
    noticeKind.value = ''
    noticeError.value = false
  }
  const data = Array.isArray(res.data) ? res.data.filter(Boolean) : []
  const reported = res.raw && Number.isFinite(Number(res.raw.total)) ? Number(res.raw.total) : null
  if (append) {
    const known = new Set(tasks.value.map(t => t.id))
    tasks.value = [...tasks.value, ...data.filter(t => !known.has(t.id))]
  } else {
    tasks.value = data
  }
  total.value = reported !== null ? reported : tasks.value.length
}

async function fetchProjects() {
  const res = await request('/api/app-projects')
  if (res.ok && Array.isArray(res.data)) projects.value = res.data.map(p => ({ id: p.id, name: p.name }))
}

// 切换筛选后从第一页重新读取
watch([statusFilter, projectId], () => { fetchTasks() })

// ==================== 实时更新 ====================

function scheduleRefetch() {
  clearTimeout(refetchTimer)
  refetchTimer = setTimeout(() => { fetchTasks() }, 400)
}

function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
  // 断开后自动重连（规则见 utils/reconnecting-socket.js）；组件卸载后不再重连
  socket = createReconnectingSocket(url, (e) => {
    let data
    try { data = JSON.parse(e.data) } catch { return }
    if (data.type === 'connected') {
      // 连接建立或重连：断线期间的变化不会补发，重新读取
      fetchTasks()
      return
    }
    if (data.type === 'task_updated' && data.task && data.task.id) {
      // 这条任务已经在列表里：先就地更新，界面立刻反映；排序和它是否还符合当前筛选，以重新拉取的结果为准
      const index = tasks.value.findIndex(t => t.id === data.task.id)
      if (index >= 0) tasks.value[index] = { ...tasks.value[index], ...data.task }
      scheduleRefetch()
    }
  })
  socket.open()
}

// ==================== 操作 ====================

function openConversation(t) {
  if (!canOpen(t)) return
  // 与"一键修 Bug"的跳转方式一致：记住当前会话 → 通知对话页 → 跳转
  localStorage.setItem('activeConvId', t.conversation_id)
  window.dispatchEvent(new CustomEvent('switch-conversation', { detail: { id: t.conversation_id } }))
  router.push('/chat')
}

async function cancelTask(t) {
  if (!isActive(t) || cancelling.value[t.id]) return
  // 执行中、收尾中的任务先确认；还在排队、尚未开始的直接取消
  if (t.status !== 'queued' && !confirm(t.status === 'finishing'
    ? '任务正在收尾（登记页面、验证应用、提交版本）。中断后会在当前这一步做完时停止，确定中断吗？'
    : `确定中断这个任务？\n「${t.title}」`)) return
  cancelling.value = { ...cancelling.value, [t.id]: true }
  const res = await request(`/api/tasks/${t.id}/cancel`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })
  const rest = { ...cancelling.value }
  delete rest[t.id]
  cancelling.value = rest
  if (!res.ok) return showNotice(`取消失败：${res.error}`, 'cancel')
  // 模型已经执行完、任务正在收尾时不会立刻停下：告诉用户当前这一步做完才会停
  if (res.raw && res.raw.finishing) showNotice('正在收尾：当前步骤完成后停止', 'info')
  else showNotice('已请求取消', 'info')
  await fetchTasks()
}

onMounted(() => {
  fetchTasks()
  fetchProjects()
  connectWs()
  pollTimer = setInterval(() => { if (!document.hidden) fetchTasks() }, POLL_MS)
})

onUnmounted(() => {
  if (socket) socket.close()
  clearInterval(pollTimer)
  clearInterval(tickTimer)
  clearTimeout(refetchTimer)
  clearTimeout(noticeTimer)
  requestSeq++             // 还在路上的响应不再写进界面
})
</script>
