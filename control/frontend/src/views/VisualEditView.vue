<template>
  <div class="absolute inset-0 w-full h-full flex flex-col bg-surface">
    <!-- 顶栏 -->
    <div class="flex items-center gap-2 sm:gap-3 px-4 sm:px-5 py-3 bg-paper border-b border-stone-200 shrink-0">
      <router-link to="/"
        class="w-8 h-8 -ml-1 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors shrink-0"
        title="返回页面集合">
        <i class="ph ph-arrow-left text-lg"></i>
      </router-link>
      <i class="ph-fill ph-cursor-click text-brand-500 shrink-0"></i>
      <h3 class="font-serif font-semibold text-ink-900 shrink-0">可视化编辑</h3>
      <template v-if="page">
        <span class="text-sm text-ink-600 truncate">{{ page.title }}</span>
        <span class="hidden sm:inline text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100 shrink-0">{{ page.route_path }}</span>
      </template>
      <div v-if="loadState === 'ready'" class="flex items-center gap-1 ml-auto shrink-0">
        <button @click="reloadPreview"
          class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
          title="重新加载">
          <i class="ph ph-arrows-clockwise text-lg"></i>
        </button>
        <button @click="openInNewWindow"
          class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
          title="新窗口打开">
          <i class="ph ph-arrow-up-right text-lg"></i>
        </button>
      </div>
    </div>

    <!-- 加载中 -->
    <div v-if="loadState === 'loading'" class="flex-1 flex flex-col items-center justify-center gap-3 text-ink-400">
      <i class="ph ph-circle-notch text-3xl animate-spin"></i>
      <span class="text-sm">加载中...</span>
    </div>

    <!-- 无法进入编辑：说明原因 -->
    <div v-else-if="loadState !== 'ready'" class="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
      <i class="ph ph-cursor-click text-3xl text-ink-300"></i>
      <p class="text-sm font-medium text-ink-800">{{ noticeTitle }}</p>
      <p class="text-xs text-ink-500 max-w-md leading-relaxed">{{ noticeDetail }}</p>
      <router-link to="/"
        class="mt-2 px-4 py-2 text-sm font-medium text-brand-600 hover:bg-brand-50 rounded-full transition-colors">
        返回页面集合
      </router-link>
    </div>

    <!-- 编辑区：左侧是应用的开发页面，右侧是选中的元素与需求 -->
    <div v-else class="flex-1 min-h-0 flex flex-col sm:flex-row pb-24 sm:pb-20">
      <div class="flex-1 min-w-0 min-h-[45vh] sm:min-h-0 relative bg-paper sm:border-r border-stone-200">
        <div v-if="iframeLoading" class="absolute inset-0 flex items-center justify-center bg-surface z-10">
          <div class="flex flex-col items-center gap-3 text-ink-400">
            <i class="ph ph-circle-notch text-3xl animate-spin"></i>
            <span class="text-sm">加载应用页面...</span>
          </div>
        </div>
        <iframe
          :key="iframeKey"
          ref="iframeRef"
          :src="iframeSrc"
          class="w-full h-full border-0"
          :title="`应用页面：${page.title}`"
          @load="iframeLoading = false"
        ></iframe>
      </div>

      <aside class="sm:w-[360px] shrink-0 max-h-[52vh] sm:max-h-none flex flex-col bg-paper overflow-y-auto">
        <!-- 当前应用 -->
        <section class="px-5 pt-4 pb-3 border-b border-stone-100 shrink-0">
          <div class="text-xs font-medium text-ink-400 mb-1">当前应用</div>
          <div class="text-sm font-medium text-ink-900 truncate">{{ page.title }}</div>
          <div class="text-xs font-mono text-ink-500 mt-0.5 truncate">{{ page.route_path }}</div>
        </section>

        <!-- 选中的元素 -->
        <section class="px-5 py-4 border-b border-stone-100 shrink-0">
          <div class="flex items-center justify-between mb-2">
            <div class="text-xs font-medium text-ink-400">选中的元素</div>
            <button v-if="selected" @click="selected = null"
              class="text-xs font-medium text-ink-500 hover:text-brand-600 transition-colors">重新选择</button>
          </div>
          <p v-if="!selected" class="text-xs text-ink-500 leading-relaxed">
            在左侧页面里点击要修改的元素。
            <template v-if="candidate"><br /><span class="text-ink-400">当前指向：</span><span class="font-mono text-brand-700 break-all">{{ candidate }}</span></template>
          </p>
          <!-- 元素信息全部按纯文本显示（不渲染 HTML） -->
          <div v-else class="space-y-2.5 text-xs">
            <div>
              <div class="text-ink-400 mb-0.5">标签</div>
              <div class="font-mono text-ink-800">&lt;{{ selected.tag }}&gt;</div>
            </div>
            <div>
              <div class="text-ink-400 mb-0.5">CSS 选择器</div>
              <div class="font-mono text-ink-800 break-all bg-surface rounded-lg px-2 py-1.5 border border-stone-100">{{ selected.selector }}</div>
            </div>
            <div v-if="selected.text">
              <div class="text-ink-400 mb-0.5">文字</div>
              <div class="text-ink-800 break-all">{{ selected.text }}</div>
            </div>
            <div v-if="selected.classes.length">
              <div class="text-ink-400 mb-1">class</div>
              <div class="flex flex-wrap gap-1">
                <span v-for="name in selected.classes" :key="name"
                  class="font-mono text-[11px] text-ink-700 bg-surface border border-stone-200 rounded px-1.5 py-0.5 break-all">{{ name }}</span>
              </div>
            </div>
            <div v-if="attrsText">
              <div class="text-ink-400 mb-0.5">属性</div>
              <div class="font-mono text-ink-800 break-all">{{ attrsText }}</div>
            </div>
            <div v-if="selected.component">
              <div class="text-ink-400 mb-0.5">组件文件</div>
              <div class="font-mono text-ink-800 break-all">{{ selected.component }}</div>
            </div>
            <div v-if="selected.componentChain.length > 1">
              <div class="text-ink-400 mb-0.5">所在组件（由内到外）</div>
              <div class="font-mono text-ink-500 break-all">{{ selected.componentChain.join(' → ') }}</div>
            </div>
            <div v-if="selected.excerpt">
              <div class="text-ink-400 mb-0.5">HTML 片段</div>
              <pre class="font-mono text-[11px] text-ink-700 bg-surface border border-stone-100 rounded-lg px-2 py-1.5 whitespace-pre-wrap break-all max-h-40 overflow-y-auto">{{ selected.excerpt }}</pre>
            </div>
          </div>
        </section>

        <!-- 修改要求 -->
        <section class="px-5 py-4 border-b border-stone-100 shrink-0">
          <label for="visual-edit-requirement" class="block text-xs font-medium text-ink-400 mb-1.5">修改要求</label>
          <textarea id="visual-edit-requirement" v-model="requirementText" rows="4" maxlength="2000"
            :disabled="taskState === 'running'"
            class="w-full px-3 py-2 text-sm bg-surface border border-stone-200 rounded-xl outline-none focus:border-brand-400 transition-colors resize-y disabled:opacity-60"
            :placeholder="selected ? '例如：改为蓝色，缩小圆角' : '先在左侧页面选中一个元素'"
            @keydown.ctrl.enter.prevent="submit"
            @keydown.meta.enter.prevent="submit"></textarea>
          <p v-if="submitError" class="mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 break-all">{{ submitError }}</p>
          <button id="visual-edit-submit" type="button" @click="submit" :disabled="!canSubmit" :title="submitHint"
            class="mt-3 w-full py-2.5 bg-brand-500 text-white rounded-xl text-sm font-medium hover:bg-brand-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            <i :class="submitting ? 'ph ph-circle-notch animate-spin' : 'ph-bold ph-magic-wand'" class="mr-1.5"></i>
            {{ submitting ? '提交中...' : '提交修改' }}
          </button>
          <p class="mt-2 text-[11px] text-ink-400 leading-relaxed">
            提交后由 AI 修改这个应用的真实代码（一个普通的对话任务），改动通过热更新直接显示在左侧。Ctrl + Enter 也可提交。
          </p>
        </section>

        <!-- 任务状态 -->
        <section class="px-5 py-4 space-y-3">
          <div v-if="taskState === 'running'" class="flex items-start gap-2 text-xs bg-brand-50 border border-brand-100 rounded-xl px-3 py-2.5">
            <i class="ph ph-circle-notch animate-spin text-brand-500 mt-0.5"></i>
            <div class="min-w-0">
              <div class="font-medium text-brand-700">任务执行中…</div>
              <div class="text-brand-600 mt-0.5 break-all">{{ taskMessage || 'AI 正在处理，完成后左侧页面会自动重新加载。' }}</div>
            </div>
          </div>
          <div v-else-if="taskState === 'finished'" class="flex items-start gap-2 text-xs bg-emerald-50 border border-emerald-100 rounded-xl px-3 py-2.5">
            <i class="ph-fill ph-check-circle text-emerald-500 mt-0.5"></i>
            <div class="min-w-0">
              <div class="font-medium text-emerald-700">修改已完成，左侧页面已重新加载</div>
              <div v-if="taskMessage" class="text-emerald-700 mt-0.5 break-all">{{ taskMessage }}</div>
            </div>
          </div>
          <div v-else-if="taskState === 'failed'" class="flex items-start gap-2 text-xs bg-red-50 border border-red-200 rounded-xl px-3 py-2.5">
            <i class="ph-fill ph-warning-circle text-red-500 mt-0.5"></i>
            <div class="min-w-0">
              <div class="font-medium text-red-700">执行失败</div>
              <div class="text-red-600 mt-0.5 break-all">{{ taskMessage || '请打开对话查看原因。' }}</div>
            </div>
          </div>
          <div v-else-if="taskState === 'cancelled'" class="flex items-start gap-2 text-xs bg-stone-100 border border-stone-200 rounded-xl px-3 py-2.5">
            <i class="ph-fill ph-prohibit text-ink-500 mt-0.5"></i>
            <div class="min-w-0">
              <div class="font-medium text-ink-700">任务已取消</div>
              <div v-if="taskMessage" class="text-ink-500 mt-0.5 break-all">{{ taskMessage }}</div>
            </div>
          </div>
          <div v-if="taskInfo" class="text-[11px] text-ink-400 break-all">{{ taskInfo }}</div>
          <button v-if="conversationId" type="button" @click="openConversation"
            class="w-full py-2 text-sm font-medium text-ink-700 hover:text-brand-600 hover:bg-brand-50 border border-stone-200 hover:border-brand-200 rounded-xl transition-colors">
            <i class="ph ph-chat-teardrop-text mr-1.5"></i>打开对话
          </button>
        </section>
      </aside>
    </div>
  </div>
</template>

<script setup>
/**
 * 可视化编辑（TASK-05）：在应用的开发页面（DEV）里点选一个元素，写下要求，交给 AI 修改真实代码。
 *
 * 流程：
 *   1. 左侧的 iframe 加载应用的开发页面，地址带上可视化编辑参数；页面里的脚本（app/frontend/src/cocreate-inspector.js）
 *      让用户点选元素，并把元素的位置信息发回来 —— 每条消息都先经 utils/visual-edit-protocol.js 校验来源和内容；
 *   2. 点"提交修改" = 发起一个普通的对话任务：新建对话（应用属于某个项目时建在项目下）→ 发送"需求 + 元素信息"，
 *      并指定目标应用。执行的是控制台原有的对话任务（需要登录、由 Claude Code 修改代码），这里没有新的执行入口；
 *   3. 通过实时连接跟踪这个对话的任务状态；完成后重新加载 iframe，看到的就是修改后的页面（热更新通常已经生效）。
 *
 * 权限边界：
 *   - 本页面的接口都需要控制台登录；应用页面里只多了一个"点选元素、上报位置信息"的脚本，没有任何能修改代码的接口；
 *   - iframe 只加载开发环境（DEV）地址；生产环境页面不带可视化编辑参数；
 *   - 来自 iframe 的消息：来源 origin、来源窗口、内容结构任何一项对不上都会被丢弃；
 *   - 页面上采集来的文字（元素文字、HTML 片段等）一律按纯文本显示（插值，不渲染 HTML），并且都限长。
 */
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { createReconnectingSocket } from '../utils/reconnecting-socket'
import {
  buildRequirementText, checkAppBaseUrl, isLegacyInspectorMessage, normalizePage, normalizeTaskEvent, pageIframeUrl,
  parseVisualEditMessage, resolveAppBaseUrl
} from '../utils/visual-edit-protocol'

const API = ''
const route = useRoute()
const router = useRouter()

// loadState：loading 加载中 | no-page 没有指定应用 | not-found 应用不存在 | unavailable 开发页面打不开 | ready 可以编辑
const loadState = ref('loading')
const unavailableReason = ref('')      // invalid | loopback | mixed-content
const page = ref(null)                 // { id, title, route_path, app_project_id }
const appBaseUrl = ref('')
const appOrigin = ref('')              // iframe 里应用页面的 origin：只接受从这里发来的消息
const iframeSrc = ref('')
const iframeLoading = ref(true)
const iframeRef = ref(null)
const iframeKey = ref(0)               // 重新加载时加一，让 iframe 重新创建

const candidate = ref('')              // 鼠标当前指向的元素（选择器）
const selected = ref(null)             // 选中的元素（已经过协议校验）
const requirementText = ref('')
const submitting = ref(false)
const submitError = ref('')
const taskState = ref('idle')          // idle | running | finished | failed | cancelled
const taskMessage = ref('')
const taskInfo = ref('')               // 这次任务用的模型等说明
const conversationId = ref('')         // 这次修改所在的对话
let loadSeq = 0                        // 丢弃过期的加载结果（快速切换应用时）
let loadedPageId = ''                  // 当前显示的是哪个应用
let reloadTimer = null
let socket = null
let earlyResult = null                // 发送接口还没应答时就到达的任务结果，等应答后再用

const noticeTitle = computed(() => ({
  'no-page': '还没有选择应用',
  'not-found': '找不到这个应用',
  invalid: '开发环境地址无效，无法加载页面',
  loopback: '开发环境地址在当前浏览器里打不开',
  'mixed-content': '控制台是 HTTPS，浏览器会拦下 HTTP 的开发页面',
}[loadState.value === 'unavailable' ? unavailableReason.value : loadState.value] || ''))

const noticeDetail = computed(() => {
  if (loadState.value === 'no-page') return '在「页面集合」里找到要修改的应用，点它的「可视化编辑」进入。'
  if (loadState.value === 'not-found') return '它可能已经被删除。回到「页面集合」重新选择。'
  if (unavailableReason.value === 'loopback') {
    return `配置的开发环境地址是 ${appBaseUrl.value}，它指向的是服务器本机，用户浏览器访问不到。请把 .env 里的 APP_EXTERNAL_URL（开发环境的外部访问地址）改成可以从外部访问的地址，然后重启控制容器。`
  }
  if (unavailableReason.value === 'mixed-content') {
    return `开发环境地址（${appBaseUrl.value}）是 HTTP。请为开发环境配置 HTTPS 地址，或者用 HTTP 访问控制台。`
  }
  return `配置的开发环境地址是「${appBaseUrl.value}」。请检查 .env 里的 APP_EXTERNAL_URL（开发环境的外部访问地址），修改后重启控制容器。`
})

const attrsText = computed(() => selected.value
  ? Object.entries(selected.value.attrs).map(([key, value]) => `${key}="${value}"`).join(' ')
  : '')

const canSubmit = computed(() => !!page.value
  && !!selected.value
  && !!requirementText.value.trim()
  && !submitting.value
  && taskState.value !== 'running')

const submitHint = computed(() => {
  if (taskState.value === 'running') return '任务执行中，等它结束后才能提交下一条'
  if (submitting.value) return '正在提交'
  if (!selected.value) return '先在左侧页面里点击选中一个元素'
  if (!requirementText.value.trim()) return '填写修改要求'
  return '把这个元素的修改要求交给 AI 修改'
})

// ==================== 进入页面 ====================

async function load() {
  const seq = ++loadSeq
  loadState.value = 'loading'
  page.value = null
  appOrigin.value = ''
  selected.value = null
  candidate.value = ''

  const raw = route.query.pageId
  const pageId = Array.isArray(raw) ? raw[0] : raw
  if (typeof pageId !== 'string' || !pageId) {
    loadState.value = 'no-page'
    return
  }
  if (pageId !== loadedPageId) {
    // 换了一个应用：上一个应用的任务状态不再显示在这个页面里（任务本身在服务端照常进行，可以从对话页查看）
    loadedPageId = pageId
    taskState.value = 'idle'
    taskMessage.value = ''
    taskInfo.value = ''
    conversationId.value = ''
    submitError.value = ''
    requirementText.value = ''
    earlyResult = null
  }

  // 开发环境地址：与 CoCreateView、CollectionView 的取法一致
  let configUrl = ''
  try {
    const r = await fetch(`${API}/api/config`)
    const d = await r.json()
    configUrl = d.appExternalUrl || ''
  } catch {}
  appBaseUrl.value = resolveAppBaseUrl(configUrl, location.hostname)

  let records = []
  try {
    const r = await fetch(`${API}/api/pages`)
    const d = await r.json()
    records = d.success && Array.isArray(d.data) ? d.data : []
  } catch {}
  if (seq !== loadSeq) return

  const record = records.map(normalizePage).find((item) => item && item.id === pageId)
  if (!record) {
    loadState.value = 'not-found'
    return
  }

  const check = checkAppBaseUrl(appBaseUrl.value, location.origin)
  const url = pageIframeUrl({ appBaseUrl: appBaseUrl.value, routePath: record.route_path, consoleOrigin: location.origin })
  if (!check.ok || !url) {
    unavailableReason.value = check.ok ? 'invalid' : check.reason
    loadState.value = 'unavailable'
    return
  }

  page.value = record
  appBaseUrl.value = check.base
  appOrigin.value = check.origin
  iframeSrc.value = url
  iframeKey.value += 1
  iframeLoading.value = true
  loadState.value = 'ready'
}

// ==================== 来自应用页面的消息 ====================

function onMessage(event) {
  if (!appOrigin.value || !iframeRef.value) return
  // 原来智创用的 hover 消息与可视化编辑无关，直接忽略
  if (isLegacyInspectorMessage(event.data)) return
  // 来源 origin、来源窗口、内容结构，任何一项对不上都会得到 null
  const message = parseVisualEditMessage(event, { appOrigin: appOrigin.value, contentWindow: iframeRef.value.contentWindow })
  if (!message) return
  if (message.type === 'element-selected') selected.value = message.element
  else if (message.type === 'element-deselected') selected.value = null
  else if (message.type === 'element-hover') candidate.value = message.selector
  else if (message.type === 'element-hover-end') candidate.value = ''
}

// ==================== 提交修改 ====================

async function submit() {
  const requirement = requirementText.value.trim()
  if (!canSubmit.value || !requirement) return
  const content = buildRequirementText({ page: page.value, element: selected.value, requirement })
  if (!content) {
    submitError.value = '选中的元素信息不完整，请重新选择元素'
    return
  }

  submitting.value = true
  submitError.value = ''
  taskMessage.value = ''
  taskInfo.value = ''
  earlyResult = null
  try {
    // 1. 新建一个对话（应用属于某个项目时，对话建在项目下）
    const convRes = await fetch(`${API}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `可视化编辑：${page.value.title}`,
        appProjectId: page.value.app_project_id || undefined,
      }),
    })
    const convData = await convRes.json().catch(() => ({}))
    if (!convRes.ok || !convData.success || !convData.data?.id) {
      throw new Error(convData.error || `创建对话失败（${convRes.status}）`)
    }
    conversationId.value = convData.data.id

    // 2. 发送"需求 + 元素信息"，指定目标应用 —— 就是一个普通的对话任务
    const sendRes = await fetch(`${API}/api/conversations/${conversationId.value}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content,
        targetApps: [{ id: page.value.id, title: page.value.title, route_path: page.value.route_path }],
      }),
    })
    const sendData = await sendRes.json().catch(() => ({}))
    // 例如模型配置不可用时接口返回 400，原因写在 error 里；对话已经建好，修好配置后可以直接去对话里重发
    if (!sendRes.ok || !sendData.success) {
      throw new Error(sendData.error || `发送失败（${sendRes.status}）`)
    }

    requirementText.value = ''
    taskState.value = 'running'
    taskMessage.value = sendData.notice || ''
    if (sendData.model?.modelName) {
      taskInfo.value = `模型：${sendData.model.profileName || 'CLI 全局配置'} · ${sendData.model.modelName}`
    }
    // 任务结束得比接口应答还快（例如消息被直接拒绝）：结果已经通过实时连接先到了，这里补上
    const early = earlyResult
    earlyResult = null
    if (early) applyResult(early)
  } catch (err) {
    submitError.value = String(err?.message || err || '提交失败').slice(0, 300)
  } finally {
    submitting.value = false
  }
}

// ==================== 任务状态 ====================

function finishTask(state, message = '') {
  taskState.value = state
  taskMessage.value = String(message || '').slice(0, 300)
  // 完成后重新加载左侧页面：确保看到的是最新结果，同时清掉页面里的选中状态
  if (state === 'finished') reloadPreview()
}

function reloadPreview() {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    iframeKey.value += 1
    iframeLoading.value = true
    selected.value = null
    candidate.value = ''
  }, 1200)
}

/**
 * 连接断开期间错过了任务的结束事件：重连后发现这个会话已经不在执行，就按对话里的消息判断结果。
 * 以服务端的数据为准，不猜测。
 */
let settleTimer = null
async function settleFromHistory(attempt = 0) {
  const id = conversationId.value
  const stillCurrent = () => conversationId.value === id && taskState.value === 'running'
  try {
    const r = await fetch(`${API}/api/conversations/${id}/messages`)
    const d = await r.json()
    if (!stillCurrent()) return
    const list = (d.success && Array.isArray(d.data) ? d.data : []).filter((m) => m && m.conversation_id === id)
    const last = list[list.length - 1]
    if (!last) return finishTask('failed', '没有查到这次任务的结果，请打开对话确认')
    if (last.role === 'assistant') return finishTask('finished')
    if (last.role === 'system') {
      return finishTask(/中断/.test(last.content || '') ? 'cancelled' : 'failed', last.content)
    }
    // 最后一条还是用户的消息：任务可能刚被接收、还没有开始（刚连上时会有这个空档），过几秒再看一次
    if (attempt < 2) {
      settleTimer = setTimeout(() => { settleTimer = null; settleFromHistory(attempt + 1) }, 5000)
      return
    }
    return finishTask('failed', '没有查到这次任务的结果，请打开对话确认')
  } catch {
    if (stillCurrent()) finishTask('failed', '连接中断过，没能确认这次任务的结果，请打开对话查看')
  }
}

/** 任务结束：按结果更新状态；完成后重新加载左侧页面 */
function applyResult(event) {
  finishTask(event.state, event.state === 'finished'
    ? (/验证失败/.test(event.message) ? event.message : '')
    : event.message)
}

function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
  // 断开后自动重连（规则见 utils/reconnecting-socket.js）；组件卸载后不再重连
  socket = createReconnectingSocket(url, (e) => {
    let data
    try {
      data = JSON.parse(e.data)
    } catch {
      return
    }
    if (data.type === 'connected') {
      // （重新）连上：以服务端的实时状态为准。界面显示"执行中"而会话其实已经结束，说明结束事件在断线期间错过了
      if (taskState.value === 'running' && conversationId.value) {
        const busy = [...(data.processing || []), ...(data.queued || [])].includes(conversationId.value)
        if (!busy) settleFromHistory()
      }
      return
    }
    // 只认这次修改所在会话的事件
    const event = normalizeTaskEvent(data, conversationId.value)
    if (!event) return
    if (event.state === 'running') {
      if (taskState.value !== 'running') taskState.value = 'running'
      if (event.message) taskMessage.value = event.message
      return
    }
    if (submitting.value) {
      earlyResult = event
      return
    }
    if (taskState.value !== 'running') return
    applyResult(event)
  })
  socket.open()
}

// ==================== 其他操作 ====================

// 与日志面板"一键修 Bug"的跳转方式相同：记下要打开的对话，切换过去，再通知对话页
function openConversation() {
  if (!conversationId.value) return
  localStorage.setItem('activeConvId', conversationId.value)
  router.push('/chat')
  window.dispatchEvent(new CustomEvent('switch-conversation', { detail: { id: conversationId.value } }))
}

function openInNewWindow() {
  if (loadState.value === 'ready') window.open(`${appBaseUrl.value}${page.value.route_path}`, '_blank')
}

watch(() => route.query.pageId, load)

onMounted(() => {
  load()
  window.addEventListener('message', onMessage)
  connectWs()
})

onUnmounted(() => {
  loadSeq += 1
  window.removeEventListener('message', onMessage)
  if (socket) socket.close()
  clearTimeout(reloadTimer)
  clearTimeout(settleTimer)
})
</script>
