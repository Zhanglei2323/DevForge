<template>
  <div class="absolute inset-0 flex w-full h-full bg-bg">
    <!-- 窄屏：列表抽屉的遮罩 -->
    <div v-if="showSidebar" class="fixed inset-0 bg-black/60 z-50 md:hidden" @click="showSidebar = false"></div>

    <ConversationList
      :conversations="filteredConversations"
      :activeId="activeId"
      :open="showSidebar"
      :collapsed="listCollapsed"
      :processingIds="processingList"
      :queuedIds="queuedList"
      :unreadIds="[...unreadSet]"
      :watchIds="[...watchSet]"
      :hasWatchItems="hasWatchItems"
      :showWatchOnly="showWatchOnly"
      :projects="projects"
      :filterProjectId="listState.projectId"
      :archivedView="listState.archived"
      :query="listState.q"
      :hasMore="listState.hasMore"
      :total="listState.total"
      :loading="listState.loading"
      :loadStatus="listState.status"
      :loadError="listState.error"
      :projectsStatus="projectsState.status"
      @retry="retryList"
      @select="onSelect"
      @create="createConv"
      @delete="deleteConv"
      @rename="renameConv"
      @toggle-watch="toggleWatchConv"
      @toggle-watch-filter="showWatchOnly = !showWatchOnly"
      @search="onSearch"
      @filter-project="onFilterProject"
      @toggle-archived="onToggleArchived"
      @load-more="fetchConvs({ append: true })"
      @pin="(id, value) => updateMeta(id, { pinned: value })"
      @archive="archiveConv"
      @set-project="(id, projectId) => updateMeta(id, { appProjectId: projectId })"
      @open-tasks="openTasksFor"
    />

    <div class="flex-1 flex flex-col min-w-0 min-h-0">
      <!-- 提示条：切换模型后的恢复说明、选定的配置被停用等 -->
      <div v-if="activeNotice" class="shrink-0 flex items-start gap-2 px-4 py-2 text-xs leading-5 bg-amber-50 border-b border-amber-200 text-amber-600" data-testid="chat-notice" role="status">
        <i class="ph ph-warning-circle text-base mt-px shrink-0"></i>
        <span>{{ activeNotice }}</span>
        <button v-if="actionError" type="button" class="btn btn-sm shrink-0 -my-1" @click="actionError = ''" title="关闭提示">知道了</button>
      </div>

      <!-- 对话内容没有读到：如实说明原因并提供重试，不显示成一条空对话 -->
      <div v-if="messagesError" class="shrink-0 flex items-start gap-2 px-4 py-2 text-xs leading-5 bg-red-50 border-b border-red-200 text-red-400" data-testid="messages-error" role="alert">
        <i class="ph ph-plug text-base mt-px shrink-0"></i>
        <span class="flex-1 min-w-0">对话内容没有读到：{{ reasonOf(messagesError) }}</span>
        <button type="button" class="btn btn-sm shrink-0 -my-0.5" @click="retryMessages">重试</button>
      </div>

      <ChatPanel
        :conversationId="activeId"
        :messages="messages"
        :isProcessing="isProcessing"
        :processingNote="cancelNote.id && cancelNote.id === activeId ? cancelNote.text : ''"
        :chatTitle="currentTitle"
        :todoContent="todoContent"
        :watchMsgIds="watchMsgIds"
        :pages="pages"
        :skills="skills"
        :uiStyles="uiStyles"
        :mentionError="mentionError"
        :uiStylesError="uiStylesError"
        :queuedMessageIds="currentQueuedMessageIds"
        :flowState="flowState"
        :listCollapsed="listCollapsed"
        :contextOpen="contextOpen && isWide"
        :userLabel="userLabel"
        @send="handleSend"
        @cancel="cancelTask"
        @toggle-sidebar="toggleList"
        @toggle-context="toggleContext"
        @toggle-watch-msg="toggleWatchMsg"
        @remove-queued="removeQueuedMessage"
        @retry-mention="retryMention"
        @retry-ui-styles="fetchUiStyles"
      >
        <template #header-actions>
          <!-- 本次任务使用的模型：发送前就能看到；点击可以为这个会话换一份配置 -->
          <div v-if="activeConv" ref="modelMenuRef" class="relative">
            <button type="button" @click="closeMore(); modelMenuOpen = !modelMenuOpen" title="这个会话使用的模型配置" data-testid="model-chip"
              class="model-chip" :class="modelInfo && modelInfo.effective ? 'is-set' : ''">
              <i class="ph ph-cpu text-sm shrink-0"></i>
              <span class="truncate">{{ modelLabel }}</span>
              <i class="ph ph-caret-down text-[10px] shrink-0 text-fg-3"></i>
            </button>
            <div v-if="modelMenuOpen" class="menu right-0 top-full mt-1.5 w-72">
              <div class="menu-label">这个会话使用的模型配置</div>
              <button v-for="item in modelOptions" :key="item.id" type="button" class="menu-item" @click="chooseModel(item.id)">
                <i :class="modelInfo && modelInfo.selected && modelInfo.selected.id === item.id ? 'ph ph-check-circle text-accent' : 'ph ph-circle'"></i>
                <span class="min-w-0">
                  <span class="block text-[13px] font-medium text-fg truncate">
                    {{ item.name }}
                    <span v-if="item.isDefault" class="ml-1 text-[10px] font-medium text-accent bg-accent-tint border border-accent-soft rounded-sm px-1 align-middle">默认</span>
                    <span v-if="!item.enabled" class="ml-1 text-[10px] font-medium text-fg-3 bg-raised border border-line rounded-sm px-1 align-middle">已停用</span>
                  </span>
                  <span class="block text-[11px] text-fg-3 truncate">{{ item.providerLabel }} · {{ item.model }}</span>
                </span>
              </button>
              <div class="menu-sep"></div>
              <button type="button" class="menu-item" @click="chooseModel(null)">
                <i :class="!modelInfo || !modelInfo.selected ? 'ph ph-check-circle text-accent' : 'ph ph-circle'"></i>
                <span class="min-w-0">
                  <span class="block text-[13px] font-medium text-fg">跟随默认配置</span>
                  <span class="block text-[11px] text-fg-3">新任务使用当时的默认配置{{ modelInfo && modelInfo.default ? `（现在是「${modelInfo.default.name}」）` : '' }}</span>
                </span>
              </button>
              <!-- 模型配置没有读到：说明原因，可以重试；不显示成“没有任何模型配置” -->
              <div v-if="modelError" class="px-3 py-2 text-[11px] text-err leading-snug" data-testid="model-load-error">
                模型配置没有读到：{{ reasonOf(modelError) }}。
                <button type="button" class="text-accent hover:underline" @click="retryModel">重试</button>
              </div>
              <div v-else-if="modelInfo && !modelInfo.effective" class="px-3 py-2 text-[11px] text-fg-3 leading-snug">
                还没有任何模型配置，任务沿用 Claude CLI 自己的全局配置。可以在「设置 → 模型配置」里添加。
              </div>
            </div>
          </div>

          <button v-if="activeConv" type="button" @click="closeMore(); updateMeta(activeId, { pinned: !activeConv.pinned })" :title="activeConv.pinned ? '取消置顶' : '置顶'"
            class="icon-btn icon-btn-sm hidden sm:inline-flex" :class="{ 'icon-btn-active': activeConv.pinned }">
            <i class="ph ph-push-pin"></i>
          </button>
          <button v-if="activeConv" type="button" @click="closeMore(); archiveConv(activeId, !activeConv.archived)" :title="activeConv.archived ? '取消归档' : '归档'"
            class="icon-btn icon-btn-sm hidden sm:inline-flex">
            <i class="ph ph-archive-box"></i>
          </button>

          <!-- 更多：重命名、移到项目、任务记录、删除 -->
          <div v-if="activeConv" ref="moreMenuRef" class="relative">
            <button type="button" class="icon-btn icon-btn-sm" title="更多操作" data-testid="chat-more" @click="modelMenuOpen = false; moreOpen = !moreOpen">
              <i class="ph ph-dots-three"></i>
            </button>
            <div v-if="moreOpen" class="menu right-0 top-full mt-1.5 w-52" data-testid="chat-more-menu">
              <button type="button" class="menu-item" @click="renameCurrent"><i class="ph ph-pencil-simple"></i>重命名</button>
              <button type="button" class="menu-item" @click="moreOpen = false; toggleWatchConv(activeId)">
                <i class="ph ph-bookmark-simple"></i>{{ watchSet.has(activeId) ? '取消待查看' : '标记为待查看' }}
              </button>
              <button type="button" class="menu-item" @click="moreOpen = false; openTasksFor(activeId)"><i class="ph ph-list-checks"></i>在任务中心查看</button>
              <div class="menu-sep"></div>
              <div class="menu-label">移到项目</div>
              <div class="max-h-48 overflow-y-auto">
                <button type="button" class="menu-item justify-between" @click="moreOpen = false; updateMeta(activeId, { appProjectId: null })">
                  <span class="inline-flex items-center gap-2.5"><i class="ph ph-folder-simple"></i>不属于项目</span>
                  <i v-if="!activeConv.app_project_id" class="ph ph-check text-accent"></i>
                </button>
                <button type="button" v-for="p in projects" :key="p.id" class="menu-item justify-between" @click="moreOpen = false; updateMeta(activeId, { appProjectId: p.id })">
                  <span class="inline-flex items-center gap-2.5 truncate"><i class="ph ph-folder"></i>{{ p.name }}</span>
                  <i v-if="activeConv.app_project_id === p.id" class="ph ph-check text-accent shrink-0"></i>
                </button>
              </div>
              <div class="menu-sep"></div>
              <button type="button" class="menu-item menu-item-danger" @click="moreOpen = false; deleteConv(activeId)"><i class="ph ph-x"></i>删除</button>
            </div>
          </div>
        </template>
      </ChatPanel>
    </div>

    <!-- 右侧上下文：当前项目、模型、任务状态、引用与附件 -->
    <ChatContext
      v-if="contextOpen && isWide"
      :conversation="activeConv"
      :project="activeProject"
      :projectApps="activeProject ? appsOf(activeProject.id) : []"
      :messages="messages"
      :modelLabel="modelLabel"
      :modelNote="modelNote"
      :status="contextStatus"
      :queuedCount="currentQueuedMessageIds.length"
      :devBaseUrl="appBaseUrl"
    />

    <!-- 并行任务确认弹窗 -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="parallelConfirm" class="modal-backdrop" @click.self="cancelParallel"></div>
      </Transition>
      <div v-if="parallelConfirm" class="fixed inset-0 z-[101] flex items-center justify-center p-4 pointer-events-none">
        <div class="modal w-full max-w-sm pointer-events-auto animate-fade-in-up">
          <div class="px-5 pt-5 pb-4">
            <div class="flex items-center gap-2.5 mb-3">
              <span class="inline-flex items-center justify-center w-8 h-8 rounded-md bg-amber-50 text-warn shrink-0"><i class="ph ph-warning text-lg"></i></span>
              <h4 class="text-[15px] font-semibold text-fg">并行执行确认</h4>
            </div>
            <p class="text-[13px] text-fg-2">当前有任务正在运行，确定要并行执行吗？</p>
            <div class="mt-3 border border-line rounded-md overflow-hidden">
              <div v-for="t in runningTasks" :key="t.id" class="flex items-center gap-2.5 px-3 h-9 text-[13px] text-fg-2 border-b border-line-0 last:border-b-0">
                <i class="ph ph-circle-notch animate-spin text-accent shrink-0"></i>
                <span class="truncate">{{ t.title }}</span>
              </div>
            </div>
          </div>
          <div class="grid grid-cols-2 border-t border-line">
            <button type="button" @click="cancelParallel" class="btn btn-ghost rounded-none h-12">取消</button>
            <button type="button" @click="confirmParallel" class="btn rounded-none h-12 text-accent border-l border-line bg-accent-tint hover:bg-accent-soft">确认并行</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch, provide } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import ConversationList from '../components/ConversationList.vue'
import ChatPanel from '../components/ChatPanel.vue'
import ChatContext from '../components/ChatContext.vue'
import { createReconnectingSocket } from '../utils/reconnecting-socket'
import { request, reasonOf } from '../utils/api'
import { useWorkspace, setCurrentProject, setContextTitle, RECONNECTED } from '../composables/useWorkspace'

const router = useRouter()
const route = useRoute()

const API = ''

const conversations = ref([])
const activeId = ref(null)
const messages = ref([])
const isProcessing = ref(false)
// 收尾阶段点了中断：任务要先做完当前这一步才会停，这里记下提示文字和它所属的对话（任务结束时清空）
const cancelNote = ref({ id: '', text: '' })
const FINISHING_NOTE = '正在收尾：当前步骤完成后停止'
const clearCancelNote = (id) => { if (cancelNote.value.id && cancelNote.value.id === id) cancelNote.value = { id: '', text: '' } }
const streamingOutput = ref('')
// 实时输出直接“提供”给显示它的 ChatStreamBody，不作为属性一层层往下传：
// 属性每变一次，收到它的组件（连同上面的历史消息列表）就要重新渲染一遍（F7：长对话里流式输出不卡）
provide('chat-stream-output', streamingOutput)
const showSidebar = ref(false)
let socket = null
let hasConnected = false        // 是否已经成功连过一次：重连时需要补拉断线期间的变化
const processingList = ref([])
const queuedList = ref([])
const unreadSet = ref(new Set())
const todoContent = ref(null)
let todoTimer = null
const flowState = ref(null)
// 对话级消息排队: Map<conversationId, Set<messageId>>
const conversationQueuedMsgs = ref(new Map())

// App pages 列表（用于 @mention）
const pages = ref([])
const pagesError = ref(null)
// Skills 列表（用于 @mention）
const skills = ref([])
const skillsError = ref(null)
// UI 风格列表（用于 @@ 触发）
const uiStyles = ref([])
const uiStylesError = ref(null)
// 输入 @ 时候选面板的原因：列表是空的、又有一项没有读到时，面板里说明原因并提供重试（原来失败和“确实没有”分不出来）
const mentionError = computed(() => (!pages.value.length ? pagesError.value : (!skills.value.length ? skillsError.value : null)))
// 项目列表（会话可以归属到项目；侧栏按项目筛选）—— 与顶栏的"当前项目"共用同一份
const { projects, projectsState, currentProject, currentProjectId, appBaseUrl, appsOf, loginUser } = useWorkspace()
const userLabel = computed(() => loginUser.value || '我')

// 这三个列表没有读到时保留上一次读到的内容，并记下原因（见 utils/api.js）
async function fetchPages() {
  const res = await request(`${API}/api/pages`)
  if (res.ok) pages.value = res.data || []
  pagesError.value = res.ok ? null : res
}

async function fetchSkills() {
  const res = await request(`${API}/api/skills`)
  if (res.ok) skills.value = res.data || []
  skillsError.value = res.ok ? null : res
}

async function fetchUiStyles() {
  const res = await request(`${API}/api/ui-styles`)
  if (res.ok) uiStyles.value = res.data || []
  uiStylesError.value = res.ok ? null : res
}
function retryMention() {
  if (!pages.value.length) fetchPages()
  if (!skills.value.length) fetchSkills()
}

// ---- 布局：会话列表可收起，右侧上下文可展开 / 收起（记在浏览器里） ----
const KEY_LIST = 'devforge.chatListCollapsed'
const KEY_CTX = 'devforge.chatContextOpen'
const readPref = (key) => { try { return localStorage.getItem(key) || '' } catch { return '' } }
const writePref = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch {} }
const listCollapsed = ref(readPref(KEY_LIST) === '1')
const contextOpen = ref(readPref(KEY_CTX) !== '0')
// 右侧上下文只在窗口足够宽时显示（1280 起）
const isWide = ref(window.innerWidth >= 1280)
const onResize = () => { isWide.value = window.innerWidth >= 1280 }
window.addEventListener('resize', onResize)
function toggleList() {
  if (window.innerWidth < 768) { showSidebar.value = !showSidebar.value; return }
  listCollapsed.value = !listCollapsed.value
  writePref(KEY_LIST, listCollapsed.value ? '1' : '')
}
function toggleContext() {
  contextOpen.value = !contextOpen.value
  writePref(KEY_CTX, contextOpen.value ? '' : '0')
}

// 待查看功能
const watchSet = ref(new Set(JSON.parse(localStorage.getItem('watchConvIds') || '[]')))
// watchMessageMap: { msgId: convId } — 记录每条待查看消息所属对话
const watchMessageMap = ref(JSON.parse(localStorage.getItem('watchMsgMap') || '{}'))
const showWatchOnly = ref(false)

function saveWatch() {
  localStorage.setItem('watchConvIds', JSON.stringify([...watchSet.value]))
  localStorage.setItem('watchMsgMap', JSON.stringify(watchMessageMap.value))
}

function toggleWatchConv(id) {
  const s = new Set(watchSet.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  watchSet.value = s
  saveWatch()
}

function toggleWatchMsg(msgId) {
  const map = { ...watchMessageMap.value }
  if (map[msgId]) {
    delete map[msgId]
  } else {
    map[msgId] = activeId.value
  }
  watchMessageMap.value = map
  saveWatch()
}

const watchMsgIds = computed(() => Object.keys(watchMessageMap.value))
const hasWatchItems = computed(() => watchSet.value.size > 0 || watchMsgIds.value.length > 0)

// 包含待查看消息的对话 ID 集合
const watchMsgConvIds = computed(() => new Set(Object.values(watchMessageMap.value)))

const filteredConversations = computed(() => {
  if (!showWatchOnly.value) return conversations.value
  return conversations.value.filter(c =>
    watchSet.value.has(c.id) || watchMsgConvIds.value.has(c.id)
  )
})

// 当前对话的排队消息 ID 列表
const currentQueuedMessageIds = computed(() => {
  if (!activeId.value) return []
  const set = conversationQueuedMsgs.value.get(activeId.value)
  return set ? [...set] : []
})

async function removeQueuedMessage(messageId) {
  if (!activeId.value) return
  const id = activeId.value
  // 没有移除成功时这条消息留在排队里，并说明原因（原来失败时只在浏览器控制台里记一笔，界面上没有任何反应）
  const res = await request(`${API}/api/conversations/${id}/queue/${messageId}`, { method: 'DELETE' })
  if (!res.ok) { showActionError(`移除排队消息没有成功：${res.error}`); return }
  // 本地更新
  const set = conversationQueuedMsgs.value.get(id)
  if (set) {
    set.delete(messageId)
    if (set.size === 0) conversationQueuedMsgs.value.delete(id)
    conversationQueuedMsgs.value = new Map(conversationQueuedMsgs.value)
  }
  // 从消息列表中移除
  if (activeId.value === id) messages.value = messages.value.filter(m => m.id !== messageId)
}

// 并行确认弹窗
const parallelConfirm = ref(false)
let pendingPayload = null

const runningTasks = computed(() => {
  return processingList.value
    .filter(id => id !== activeId.value)
    .map(id => {
      const conv = convIndex.value.get(id) || conversations.value.find(c => c.id === id)
      return { id, title: conv ? conv.title : '未知对话' }
    })
})

// ---- 会话管理（TASK-05）：分页列表、搜索、按项目筛选、归档 ----
// conversations 是当前列表这一页的数据；convIndex 汇集所有已知会话的整理信息（标题、归属、置顶…），
// 当前会话不在列表这一页里时（被筛选掉、在下一页）标题和状态照样能显示
const convIndex = ref(new Map())
// 按项目筛选与顶栏的"当前项目"是同一件事：带着 ?project= 进来时以它为准
const initialProject = typeof route.query.project === 'string' && route.query.project ? route.query.project : currentProjectId.value
// status：idle | ready | error（没有读到列表时 error 里是原因；界面上显示“没有读到”并提供重试，不显示成“没有对话”）
const listState = ref({ q: '', projectId: initialProject, archived: false, total: 0, hasMore: false, loading: false, status: 'idle', error: null })
const PAGE_SIZE = 100
let listSeq = 0          // 只采用最后一次请求的结果

const indexRow = (row) => {
  if (!row || !row.id) return
  convIndex.value.set(row.id, { ...(convIndex.value.get(row.id) || {}), ...row })
}
const patchConv = (id, patch) => {
  indexRow({ id, ...patch })
  const item = conversations.value.find(c => c.id === id)
  if (item) Object.assign(item, patch)
}
const activeConv = computed(() => (activeId.value ? convIndex.value.get(activeId.value) || null : null))
const activeProject = computed(() => (activeConv.value && activeConv.value.app_project_id
  ? projects.value.find(p => p.id === activeConv.value.app_project_id) || null
  : null))

const currentTitle = computed(() => {
  if (!activeId.value) return '选择一个对话'
  const conv = convIndex.value.get(activeId.value) || conversations.value.find(c => c.id === activeId.value)
  return conv ? conv.title : '对话'
})
// 顶栏"/"后面显示当前对话的标题
watch(currentTitle, (title) => { setContextTitle(title === '选择一个对话' ? '' : title) }, { immediate: true })

const filterKey = () => { const { q, projectId, archived } = listState.value; return JSON.stringify([q, projectId, archived]) }
let loadedFilter = null      // 当前显示的列表是在哪一组筛选条件下读到的

async function fetchConvs({ append = false } = {}) {
  const { q, projectId, archived } = listState.value
  const seq = ++listSeq
  const filter = filterKey()
  const offset = append ? conversations.value.length : 0
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), archived: archived ? '1' : '0' })
  if (q) params.set('q', q)
  if (projectId) params.set('projectId', projectId)
  listState.value.loading = true
  const res = await request(`${API}/api/conversations/list?${params}`)
  if (seq !== listSeq) return          // 期间筛选条件变了，或又发了一次请求：丢弃这次的结果
  listState.value.loading = false
  // 没有读到列表：记下原因，界面据此显示“没有读到”和重试，不显示成“没有对话”。
  // 已经显示的内容保留；但如果筛选条件变了（换了项目、输了关键词），旧内容不属于现在的筛选，清掉
  const failed = (error) => {
    if (!append && loadedFilter !== filter) { conversations.value = []; listState.value.total = 0; listState.value.hasMore = false; loadedFilter = null }
    listState.value.status = 'error'
    listState.value.error = error
  }
  if (!res.ok) return failed(res)
  const d = res.raw || {}
  if (!Array.isArray(d.data)) return failed({ kind: 'parse', label: '数据解析异常', error: '控制台返回的列表格式不正确' })
  const rows = d.data
  conversations.value = append ? [...conversations.value, ...rows] : rows
  rows.forEach(indexRow)
  listState.value.total = typeof d.total === 'number' ? d.total : rows.length
  listState.value.hasMore = conversations.value.length < listState.value.total
  listState.value.status = 'ready'
  listState.value.error = null
  loadedFilter = filter
  if (!activeId.value && rows.length) {
    const saved = localStorage.getItem('activeConvId')
    const found = saved && rows.find(c => c.id === saved)
    activeId.value = found ? saved : rows[0].id
    localStorage.setItem('activeConvId', activeId.value)
  }
}
const retryList = () => fetchConvs()

/**
 * 按项目筛选的条件要和服务端的项目列表对得上。项目可能在另一台设备（或别的窗口）上被删除，
 * 地址栏里的 ?project= 也可能指向一个已经不存在的项目：这时不再按它筛选——否则列表是空的，
 * 而顶栏显示的是“全部项目”，看起来就像对话都不见了。
 */
function reconcileProjectFilter() {
  if (!projectsState.value.loaded) return false
  const id = listState.value.projectId
  if (!id || projects.value.some(p => p.id === id)) return false
  listState.value = { ...listState.value, projectId: '', q: '' }
  showActionError('筛选的项目已经不存在，已改为显示全部对话')
  fetchConvs()
  return true          // 已经重新读了一次列表
}
// 项目列表在本页面挂载之后才读到（通常如此）：读到时核对。挂载时项目列表可能已经读到了，所以 onMounted 里也核对一次
watch(projectsState, reconcileProjectFilter)

let listRefreshTimer = null
// 别的窗口改了某个会话（置顶、归档、换项目）：先更新已知信息，稍后刷新一次列表
function scheduleListRefresh() {
  clearTimeout(listRefreshTimer)
  listRefreshTimer = setTimeout(() => { fetchConvs() }, 400)
}

function onSearch(q) {
  listState.value = { ...listState.value, q }
  showWatchOnly.value = false
  fetchConvs()
}
function onFilterProject(projectId) {
  listState.value = { ...listState.value, projectId }
  showWatchOnly.value = false
  setCurrentProject(projectId)
  fetchConvs()
}
function onToggleArchived() {
  listState.value = { ...listState.value, archived: !listState.value.archived, q: '' }
  showWatchOnly.value = false
  fetchConvs()
}
// 其他页面（项目页的"查看对话"）要求按项目筛选
function onFilterConversations(e) {
  const projectId = e.detail?.projectId || ''
  listState.value = { ...listState.value, projectId }
  showWatchOnly.value = false
  setCurrentProject(projectId)
  fetchConvs()
  reconcileProjectFilter()
}
// 在顶栏切换了项目：会话列表跟着按它筛选。
// 也包括“当前项目”被自动清掉的情况（工作台发现它已经不在项目列表里，见 useWorkspace.js）
watch(currentProjectId, (id) => {
  if (id === listState.value.projectId) return
  const previous = listState.value.projectId
  listState.value = { ...listState.value, projectId: id, q: '' }
  showWatchOnly.value = false
  if (!id && previous && projectsState.value.loaded && !projects.value.some(p => p.id === previous)) {
    showActionError('原来选中的项目已经不存在，已改为显示全部对话')
  }
  fetchConvs()
})

// 操作失败的原因（例如选用的模型配置已停用）显示在提示条里，几秒后消失
const actionError = ref('')
let actionErrorTimer = null
const showActionError = (text) => {
  actionError.value = text
  clearTimeout(actionErrorTimer)
  actionErrorTimer = setTimeout(() => { actionError.value = '' }, 8000)
}

const moreOpen = ref(false)
const moreMenuRef = ref(null)
const closeMore = () => { moreOpen.value = false }

async function updateMeta(id, patch) {
  modelMenuOpen.value = false
  moreOpen.value = false
  // 没有成功时说明原因（原来只有控制台给出 error 时才提示；网络不通、服务器异常时点击没有任何反应）
  const res = await request(`${API}/api/conversations/${id}/meta`, { method: 'PATCH', body: patch })
  if (res.ok && res.data) {
    patchConv(id, res.data)
    if ('archived' in patch) await fetchConvs()    // 归档 / 取消归档后会话要从一个列表移到另一个列表
    if ('modelProfileId' in patch) fetchModelInfo()
    return true
  }
  showActionError(`操作没有成功：${res.ok ? '控制台没有返回更新后的对话' : res.error}`)
  return false
}

// 归档 / 取消归档。如果动的是当前打开的对话，它会从当前列表里移走：接着显示相邻的对话，列表空了就回到未选中状态
async function archiveConv(id, value) {
  const list = conversations.value
  const idx = list.findIndex(c => c.id === id)
  const next = idx >= 0 ? (list[idx + 1] || list[idx - 1]) : (list[0] || null)
  const ok = await updateMeta(id, { archived: value })
  if (!ok || activeId.value !== id) return
  if (next) onSelect(next.id)
  else { activeId.value = null; messages.value = []; localStorage.removeItem('activeConvId') }
}

function openTasksFor(conversationId) {
  router.push({ path: '/tasks', query: { conversationId } })
}

// 头部"更多"里的重命名
function renameCurrent() {
  moreOpen.value = false
  const title = window.prompt('重命名对话', currentTitle.value || '')
  if (title !== null && title.trim()) renameConv(activeId.value, title.trim())
}

// ---- 这个会话使用的模型配置：发送前就显示出来，任务执行时用 ----
const modelInfo = ref(null)
const modelProfiles = ref([])
const modelMenuOpen = ref(false)
const modelMenuRef = ref(null)
// 没有读到模型配置时的原因：读不到不等于“没有配置”，界面上要如实说明
const modelInfoError = ref(null)          // 当前会话生效的配置没有读到
const modelProfilesError = ref(null)      // 配置清单没有读到
const modelError = computed(() => modelInfoError.value || modelProfilesError.value)

async function fetchModelInfo() {
  const id = activeId.value
  modelInfoError.value = null
  if (!id) { modelInfo.value = null; return }
  const res = await request(`${API}/api/model-profiles/runtime?conversationId=${encodeURIComponent(id)}`)
  // 应答回来时已经切换到别的对话：不覆盖
  if (activeId.value !== id) return
  if (!res.ok || !res.raw || res.raw.success !== true) { modelInfo.value = null; modelInfoError.value = res.ok ? { kind: 'parse', label: '数据解析异常', error: '控制台返回的内容格式不正确' } : res; return }
  modelInfo.value = res.data
}
async function fetchModelProfiles() {
  const res = await request(`${API}/api/model-profiles`)
  if (!res.ok || !Array.isArray(res.data)) {
    modelProfilesError.value = res.ok ? { kind: 'parse', label: '数据解析异常', error: '控制台返回的清单格式不正确' } : res
    return
  }
  modelProfiles.value = res.data
  modelProfilesError.value = null
}
const retryModel = () => { fetchModelProfiles(); if (activeId.value) fetchModelInfo() }
const modelLabel = computed(() => {
  if (modelInfoError.value) return '模型配置没有读到'
  const effective = modelInfo.value?.effective
  return effective ? `${effective.name} · ${effective.model}` : 'CLI 全局配置'
})
// 右侧上下文里对模型配置的说明
const modelNote = computed(() => {
  if (modelInfoError.value) return `模型配置没有读到：${modelInfoError.value.error}`
  const info = modelInfo.value
  if (!info || !info.effective) return '没有模型配置，任务沿用 Claude CLI 自己的全局配置'
  if (info.selected && info.effective.id !== info.selected.id) return `这个会话选定的配置「${info.selected.name}」已停用，新任务将使用「${info.effective.name}」`
  return info.selected ? '这个会话指定了这份配置' : `跟随默认配置${info.default ? `「${info.default.name}」` : ''}`
})
const modelOptions = computed(() => {
  const selected = modelInfo.value?.selected
  const list = modelProfiles.value.filter(p => p.enabled || (selected && p.id === selected.id))
  if (selected && !list.some(p => p.id === selected.id)) list.unshift(selected)
  return list
})
async function chooseModel(profileId) {
  modelMenuOpen.value = false
  if (!activeId.value) return
  const current = modelInfo.value?.selected?.id || null
  if (current === profileId) return
  await updateMeta(activeId.value, { modelProfileId: profileId })
}
function onDocClick(e) {
  if (modelMenuOpen.value && modelMenuRef.value && !modelMenuRef.value.contains(e.target)) modelMenuOpen.value = false
  if (moreOpen.value && moreMenuRef.value && !moreMenuRef.value.contains(e.target)) moreOpen.value = false
}
const activeNotice = computed(() => {
  if (actionError.value) return actionError.value
  const info = modelInfo.value
  if (!info || !activeId.value) return ''
  if (info.usesFallback) {
    return `会话选定的模型配置「${info.selected ? info.selected.name : ''}」已停用，新任务将使用默认配置${info.effective ? `「${info.effective.name}」` : ''}。`
  }
  if (info.resumeCheck && info.resumeCheck.pending) return info.resumeCheck.notice
  return ''
})
// 右侧上下文里的任务状态：只反映真实状态
const contextStatus = computed(() => {
  if (isProcessing.value) return cancelNote.value.id === activeId.value ? 'finishing' : 'running'
  return currentQueuedMessageIds.value.length ? 'queued' : 'idle'
})

// 当前对话的内容没有读到的原因（界面上说明原因并提供重试，不显示成一条空对话）
const messagesError = ref(null)
async function fetchMessages(id) {
  if (!id) { messages.value = []; messagesError.value = null; return }
  const res = await request(`${API}/api/conversations/${id}/messages`)
  // 应答回来时已经切换到别的对话：不覆盖
  if (activeId.value !== id) return
  if (!res.ok || !Array.isArray(res.data)) {
    if (!res.ok) messagesError.value = res
    else messagesError.value = { kind: 'parse', label: '数据解析异常', error: '控制台返回的消息格式不正确' }
    return
  }
  messages.value = res.data
  messagesError.value = null
}
const retryMessages = () => { if (activeId.value) fetchMessages(activeId.value) }

function onSelect(id) {
  activeId.value = id
  localStorage.setItem('activeConvId', id)
  showSidebar.value = false
  // 清除未读标记
  const s = new Set(unreadSet.value)
  s.delete(id)
  unreadSet.value = s
}

const creating = ref(false)
async function createConv() {
  if (creating.value) return
  creating.value = true
  try {
    // 新对话归到当前项目下。项目以“项目列表里确实存在的当前项目”为准：浏览器里记住的旧项目 ID 不带进请求
    // （项目已被删除时带着它，控制台会以“项目不存在”拒绝，原来这里没有任何提示，看起来就像按钮没反应）
    const res = await request(`${API}/api/conversations`, {
      method: 'POST', body: { title: '新对话', appProjectId: currentProject.value ? currentProjectId.value : undefined }
    })
    if (!res.ok || !res.data || !res.data.id) {
      showActionError(`新建对话没有成功：${res.ok ? '控制台没有返回新对话' : res.error}`)
      return
    }
    indexRow(res.data)
    await fetchConvs()
    activeId.value = res.data.id
    localStorage.setItem('activeConvId', res.data.id)
    showSidebar.value = false
  } finally {
    creating.value = false
  }
}

async function deleteConv(id) {
  if (!confirm('删除此对话？对话记录和任务记录会一并删除，无法恢复。')) return
  const res = await request(`${API}/api/conversations/${id}`, { method: 'DELETE' })
  // 没有删掉时对话留在列表里，并说明原因
  if (!res.ok) { showActionError(`删除对话没有成功：${res.error}`); return }
  if (activeId.value === id) { activeId.value = null; messages.value = []; localStorage.removeItem('activeConvId') }
  fetchConvs()
}

async function renameConv(id, title) {
  const res = await request(`${API}/api/conversations/${id}`, { method: 'PATCH', body: { title } })
  // 没有成功时界面上的名字不改，并说明原因（原来控制台拒绝时界面上的名字照改，刷新后又变回去；网络不通时没有任何反应）
  if (res.ok) patchConv(id, { title })
  else showActionError(`重命名没有成功：${res.error}`)
}

async function sendMessage(payload) {
  const { content, files, targetApps, targetSkills, targetStyles, useFlow } = payload
  if (!activeId.value) return

  if (!content?.trim() && (!files || !files.length)) return

  let uploadedAttachments = []

  // 先上传文件
  if (files && files.length > 0) {
    const formData = new FormData()
    for (const f of files) formData.append('files', f)
    // 附件没有传上去就不发这条消息：原来会不带附件照发，看上去像模型已经拿到了文件
    // 附件最大 50MB，网络慢时上传时间不设上限（与原来的行为一致）
    const upload = await request(`${API}/api/conversations/${activeId.value}/upload`, { method: 'POST', body: formData, timeoutMs: 0 })
    if (!upload.ok || !Array.isArray(upload.data)) {
      messages.value.push(
        { id: 'tmp-' + Date.now(), conversation_id: activeId.value, role: 'user', content: content?.trim() || '', created_at: new Date().toISOString() },
        { id: 'err-' + Date.now(), role: 'system', created_at: new Date().toISOString(),
          content: `附件没有上传成功，这条消息没有发送：${upload.ok ? '控制台没有返回附件信息' : upload.error}` }
      )
      return
    }
    uploadedAttachments = upload.data
  }

  // 本地乐观消息（包含 @ 提及信息）
  const localAttachments = uploadedAttachments.length > 0 ? [...uploadedAttachments] : []
  if (targetApps && targetApps.length > 0) {
    targetApps.forEach(a => localAttachments.push({ type: 'mention_app', id: a.id, title: a.title, route_path: a.route_path }))
  }
  if (targetSkills && targetSkills.length > 0) {
    targetSkills.forEach(s => localAttachments.push({ type: 'mention_skill', name: s.name, description: s.description }))
  }
  if (targetStyles && targetStyles.length > 0) {
    targetStyles.forEach(s => localAttachments.push({ type: 'mention_style', name: s.name, description: s.description }))
  }
  messages.value.push({
    id: 'tmp-' + Date.now(), conversation_id: activeId.value,
    role: 'user', content: content?.trim() || '',
    attachments: localAttachments.length > 0 ? localAttachments : null,
    created_at: new Date().toISOString()
  })

  // 发送消息
  try {
    const r = await fetch(`${API}/api/conversations/${activeId.value}/messages`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: content?.trim() || '',
        attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
        targetApps: targetApps || undefined,
        targetSkills: targetSkills || undefined,
        targetStyles: targetStyles || undefined,
        useFlow: useFlow || undefined
      })
    })
    const d = await r.json().catch(() => ({}))
    // 消息没有被接收（例如模型配置不可用）：保留用户刚输入的内容，并把原因显示出来
    if (!r.ok || d.success === false) {
      messages.value.push({
        id: 'err-' + Date.now(), role: 'system',
        content: `消息没有被接收：${d.error || '请求失败'}`, created_at: new Date().toISOString()
      })
      return
    }
    if (d.notice) {
      messages.value.push({ id: 'note-' + Date.now(), role: 'system', content: d.notice, created_at: new Date().toISOString() })
    }
  } catch (e) {
    console.error('Send failed:', e)
    // 请求没有等到应答（网络中断）：说明一声，不然刚输入的内容看上去像已经发出去了
    messages.value.push({ id: 'err-' + Date.now(), role: 'system', created_at: new Date().toISOString(),
      content: '消息可能没有发送出去：网络连接中断。请刷新对话确认，没有的话重新发送' })
  }
}

// 发送前检查是否需要并行确认
function handleSend(payload) {
  const otherRunning = processingList.value.filter(id => id !== activeId.value)
  if (otherRunning.length > 0) {
    pendingPayload = payload
    parallelConfirm.value = true
    return
  }
  sendMessage(payload)
}

function confirmParallel() {
  parallelConfirm.value = false
  if (pendingPayload) {
    sendMessage(pendingPayload)
    pendingPayload = null
  }
}

function cancelParallel() {
  parallelConfirm.value = false
  pendingPayload = null
}

async function cancelTask() {
  if (!activeId.value) return
  const res = await request(`${API}/api/conversations/${activeId.value}/cancel`, { method: 'POST' })
  // 没有成功时说明原因（原来只在浏览器控制台里记一笔）
  if (!res.ok) { showActionError(`中断任务没有成功：${res.error}`); return }
  // 模型已经执行完、任务正在收尾（重启应用、提交版本）时不会立刻停下：告诉用户当前这一步做完才会停。
  // 应答回来时任务如果已经停下（界面上已不在处理中），就不再显示提示
  cancelNote.value = res.raw && res.raw.finishing && isProcessing.value ? { id: activeId.value, text: FINISHING_NOTE } : { id: '', text: '' }
}

function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
  // 断开后自动重连（规则见 utils/reconnecting-socket.js）；组件卸载后不再重连
  socket = createReconnectingSocket(url, async (e) => {
    const data = JSON.parse(e.data)

    if (data.type === 'connected') {
      processingList.value = data.processing || []
      queuedList.value = data.queued || []
      // 初始化对话级消息队列
      const cq = data.conversationQueues || {}
      const newMap = new Map()
      for (const [convId, msgIds] of Object.entries(cq)) {
        newMap.set(convId, new Set(msgIds))
      }
      conversationQueuedMsgs.value = newMap
      if (activeId.value) {
        isProcessing.value = processingList.value.includes(activeId.value)
      }
      if (hasConnected) {
        // 断线重连：断线期间到达的消息和任务结果不会补发，重新拉取当前会话
        fetchConvs()
        if (activeId.value) { fetchMessages(activeId.value); fetchModelInfo() }
      }
      hasConnected = true
      return
    }

    if (data.type === 'message_queued') {
      const { conversationId, messageId } = data
      if (!conversationQueuedMsgs.value.has(conversationId)) {
        conversationQueuedMsgs.value.set(conversationId, new Set())
      }
      conversationQueuedMsgs.value.get(conversationId).add(messageId)
      conversationQueuedMsgs.value = new Map(conversationQueuedMsgs.value)
      return
    }

    if (data.type === 'message_dequeued') {
      const { conversationId, messageId } = data
      const set = conversationQueuedMsgs.value.get(conversationId)
      if (set) {
        set.delete(messageId)
        if (set.size === 0) conversationQueuedMsgs.value.delete(conversationId)
        conversationQueuedMsgs.value = new Map(conversationQueuedMsgs.value)
      }
      return
    }

    if (data.type === 'queued') {
      if (data.conversationId) queuedList.value = [...new Set([...queuedList.value, data.conversationId])]
      return
    }

    if (data.type === 'claude_output') {
      if (data.conversationId && data.conversationId === activeId.value) {
        streamingOutput.value += data.message
      }
      return
    }

    // ===== Flow events =====
    if (data.type === 'flow_phase') {
      if (data.conversationId === activeId.value) {
        if (!flowState.value) flowState.value = { phase: data.phase, steps: [] }
        else flowState.value = { ...flowState.value, phase: data.phase }
      }
      return
    }
    if (data.type === 'flow_plan') {
      if (data.conversationId === activeId.value && data.plan?.steps) {
        flowState.value = {
          phase: flowState.value?.phase || 'planning',
          steps: data.plan.steps.map(s => ({ id: s.id, description: s.description, status: 'pending' }))
        }
      }
      return
    }
    if (data.type === 'flow_step') {
      if (data.conversationId === activeId.value && flowState.value) {
        const steps = flowState.value.steps.map(s =>
          s.id === data.stepId ? { ...s, status: data.status, description: data.description || s.description } : s
        )
        flowState.value = { ...flowState.value, steps }
      }
      return
    }
    if (data.type === 'flow_log') {
      return // silently consumed for now
    }

    // 收尾阶段点了中断：服务端广播的“正在收尾”提示和中断接口的应答谁先到不一定，哪一个到了都显示提示；
    // 其余带着 conversationId 的事件（任务结束、下一条消息开始）到来时撤掉提示
    if (data.conversationId && data.type === 'processing' && String(data.message || '').startsWith('正在收尾')) {
      cancelNote.value = { id: data.conversationId, text: FINISHING_NOTE }
    } else if (data.conversationId) {
      clearCancelNote(data.conversationId)
    }

    if (data.type === 'processing') {
      if (data.conversationId) {
        processingList.value = [...new Set([...processingList.value, data.conversationId])]
        queuedList.value = queuedList.value.filter(id => id !== data.conversationId)
      }
      if (data.conversationId && data.conversationId !== activeId.value) return
      isProcessing.value = true
      streamingOutput.value = ''
    } else if (data.type === 'completed') {
      if (data.conversationId) {
        processingList.value = processingList.value.filter(id => id !== data.conversationId)
        // 非当前查看的对话完成时标记为未读
        if (data.conversationId !== activeId.value) {
          unreadSet.value = new Set([...unreadSet.value, data.conversationId])
        }
      }
      if (data.conversationId && data.conversationId !== activeId.value) {
        fetchConvs()
        return
      }
      // 先加载最终消息，再清除流式输出（避免闪烁）
      await fetchMessages(activeId.value)
      const hasMore = conversationQueuedMsgs.value.has(data.conversationId) && conversationQueuedMsgs.value.get(data.conversationId).size > 0
      isProcessing.value = hasMore
      streamingOutput.value = ''
      flowState.value = null
      fetchConvs()
      // 任务结束后模型配置的恢复提示可能变化（在新模型上成功恢复了会话）
      if (!hasMore) fetchModelInfo()
    } else if (data.type === 'error') {
      if (data.conversationId) {
        processingList.value = processingList.value.filter(id => id !== data.conversationId)
        // 出错也标记为未读，让用户知道有更新
        if (data.conversationId !== activeId.value) {
          unreadSet.value = new Set([...unreadSet.value, data.conversationId])
        }
      }
      if (data.conversationId && data.conversationId !== activeId.value) return
      // 如果还有排队消息，保持 processing 状态
      const hasMoreAfterError = conversationQueuedMsgs.value.has(data.conversationId) && conversationQueuedMsgs.value.get(data.conversationId).size > 0
      isProcessing.value = hasMoreAfterError
      streamingOutput.value = ''
      flowState.value = null
      messages.value.push({
        id: 'err-' + Date.now(), role: 'system',
        content: data.message || '出错', created_at: new Date().toISOString()
      })
    } else if (data.type === 'cancelled') {
      if (data.conversationId) {
        processingList.value = processingList.value.filter(id => id !== data.conversationId)
        queuedList.value = queuedList.value.filter(id => id !== data.conversationId)
        // 清除该对话的消息排队
        conversationQueuedMsgs.value.delete(data.conversationId)
        conversationQueuedMsgs.value = new Map(conversationQueuedMsgs.value)
      }
      if (data.conversationId === activeId.value) {
        isProcessing.value = false
        streamingOutput.value = ''
        flowState.value = null
        fetchMessages(activeId.value)
      }
    } else if (data.type === 'title_updated') {
      patchConv(data.conversationId, { title: data.title })
    } else if (data.type === 'conversation_updated') {
      // WebSocket 消息类型 conversation_updated：某个会话的整理信息（置顶、归档、项目、模型配置）变了
      indexRow(data.conversation)
      if (activeId.value === data.conversation?.id) fetchModelInfo()
      scheduleListRefresh()
    }
  })
  socket.open()
}

// 监听来自其他页面的对话切换事件（一键修Bug、项目页的对话入口）
function onSwitchConversation(e) {
  const id = e.detail?.id
  if (id) {
    // 新建的会话可能落在当前的筛选条件之外（例如正在按别的项目筛选）：清掉筛选再选中它
    const { q, projectId, archived } = listState.value
    if (q || projectId || archived) {
      listState.value = { ...listState.value, q: '', projectId: '', archived: false }
      setCurrentProject('')
    }
    activeId.value = id
    localStorage.setItem('activeConvId', id)
    fetchConvs()
  }
}

watch(activeId, (id) => {
  fetchMessages(id)
  isProcessing.value = id ? processingList.value.includes(id) : false
  modelMenuOpen.value = false
  moreOpen.value = false
  fetchModelInfo()
})

// TODO 进度轮询
async function fetchTodo() {
  if (!activeId.value) return
  try {
    const r = await fetch(`${API}/api/conversations/${activeId.value}/todo`)
    const d = await r.json()
    todoContent.value = d.content || null
  } catch {
    todoContent.value = null
  }
}

function startTodoPoll() {
  stopTodoPoll()
  fetchTodo()
  todoTimer = setInterval(fetchTodo, 3000)
}

function stopTodoPoll() {
  if (todoTimer) { clearInterval(todoTimer); todoTimer = null }
  todoContent.value = null
}

watch(isProcessing, (val) => {
  if (val) startTodoPoll()
  else stopTodoPoll()
})
// 与控制台恢复通信（断网恢复，或连续几轮没读到之后重新读到）：补拉列表、当前对话的内容和模型配置
function onReconnected() {
  fetchConvs()
  if (activeId.value) { fetchMessages(activeId.value); fetchModelInfo() }
}

onMounted(() => {
  if (!reconcileProjectFilter()) fetchConvs()
  fetchPages()
  fetchSkills()
  fetchUiStyles()
  fetchModelProfiles()
  connectWs()
  window.addEventListener('switch-conversation', onSwitchConversation)
  window.addEventListener('filter-conversations', onFilterConversations)
  window.addEventListener(RECONNECTED, onReconnected)
  document.addEventListener('click', onDocClick)
})
onUnmounted(() => {
  if (socket) socket.close()
  stopTodoPoll()
  clearTimeout(listRefreshTimer)
  setContextTitle('')
  window.removeEventListener('switch-conversation', onSwitchConversation)
  window.removeEventListener('filter-conversations', onFilterConversations)
  window.removeEventListener(RECONNECTED, onReconnected)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('click', onDocClick)
  clearTimeout(actionErrorTimer)
})
</script>

<style scoped>
.model-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  max-width: 15rem;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s, background-color 0.12s;
}
.model-chip:hover { color: var(--text-primary); border-color: var(--border-strong); background: var(--surface-raised); }
.model-chip.is-set { color: var(--accent); border-color: var(--brand-300); background: var(--accent-tint); }
.model-chip.is-set:hover { color: var(--accent-hover); border-color: var(--accent); background: var(--accent-soft); }
.fade-enter-active, .fade-leave-active { transition: opacity 0.16s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
