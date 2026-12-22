<template>
  <div class="absolute inset-0 flex flex-col">
    <!-- 未选择应用：选择要开会的应用 -->
    <template v-if="!session">
      <PageSelector @select="startSession" @resume="resumeSession" />
    </template>

    <!-- 会议进行中：左边是应用页面，右边是会议面板 -->
    <template v-else>
      <div class="flex items-center justify-between gap-3 h-11 px-3 sm:px-4 border-b border-line bg-panel shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <h3 class="text-sm font-semibold text-fg shrink-0 flex items-center gap-2"><i class="ph ph-users-three text-accent"></i>智创会议</h3>
          <span class="text-[13px] text-fg-2 truncate">{{ session.page?.title }}</span>
          <code class="mono text-fg-3 hidden sm:inline shrink-0">{{ session.page?.route_path }}</code>
          <span class="chip shrink-0">#{{ session.meeting_number }}</span>
        </div>
        <div class="flex items-center gap-0.5 shrink-0 ml-3">
          <button
            type="button"
            @click="toggleAutoConfirm"
            class="icon-btn icon-btn-sm"
            :class="session.auto_confirm ? 'icon-btn-active' : ''"
            :title="session.auto_confirm ? '自动执行需求：点击关闭' : '手动确认需求：点击开启自动'"
          >
            <i class="ph ph-lightning"></i>
          </button>
          <button
            type="button"
            @click="openInNewWindow"
            class="icon-btn icon-btn-sm"
            title="新窗口打开"
          >
            <i class="ph ph-arrow-up-right"></i>
          </button>
          <button
            type="button"
            @click="refreshIframe"
            class="icon-btn icon-btn-sm"
            title="刷新"
          >
            <i class="ph ph-arrows-clockwise"></i>
          </button>
          <button
            type="button"
            @click="endSession"
            class="icon-btn icon-btn-sm hover:!text-err"
            title="结束会议"
          >
            <i class="ph ph-stop-circle"></i>
          </button>
        </div>
      </div>

      <div class="flex-1 min-h-0 flex">
        <!-- 应用页面 -->
        <div class="flex-[7] min-w-0 relative bg-sunken">
          <div v-if="iframeLoading" class="absolute inset-0 flex items-center justify-center bg-sunken z-10">
            <div class="flex flex-col items-center gap-3 text-fg-3">
              <i class="ph ph-circle-notch text-2xl animate-spin"></i>
              <span class="text-[13px]">加载中...</span>
            </div>
          </div>
          <!-- 应用自己的开发页面。沙箱里不放行“跳转顶层窗口”：应用代码不能把控制台带到别的地址 -->
          <iframe
            ref="iframeRef"
            :src="iframeSrc"
            class="w-full h-full border-0"
            title="会议中的应用页面"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
            @load="iframeLoading = false"
          ></iframe>
        </div>

        <!-- 会议面板 -->
        <div class="flex-[3] min-w-[300px] max-w-[400px] border-l border-line flex flex-col bg-panel overflow-hidden">
          <AudioRecorder
            :session="session"
            @transcribed="onTranscribed"
            @segment-start="onSegmentStart"
            @recording-change="isRecording = $event"
          />

          <div class="tabs shrink-0">
            <button
              type="button"
              v-for="tab in tabs"
              :key="tab.key"
              @click="activeTab = tab.key"
              class="tab flex-1 justify-center"
              :class="{ 'tab-active': activeTab === tab.key }"
            >
              {{ tab.label }}
              <span v-if="tab.count !== undefined" class="ml-1 text-fg-3 tabular-nums">{{ tab.count }}</span>
            </button>
          </div>

          <div class="flex-1 overflow-hidden">
            <TranscriptPanel
              v-show="activeTab === 'transcripts'"
              class="h-full overflow-y-auto"
              :transcripts="transcripts"
              :analyzing="analyzing"
            />
            <RequirementsList
              v-show="activeTab === 'requirements'"
              class="h-full overflow-y-auto"
              :requirements="requirements"
              :session="session"
              @confirm="confirmRequirement"
              @reject="rejectRequirement"
            />
            <ConversationTab
              v-show="activeTab === 'conversation'"
              class="h-full"
              :conversation-id="session?.conversation_id"
            />
          </div>

          <TextInputBar
            :submitting="textSubmitting"
            @analyze="onTextAnalyze"
            @direct="onTextDirect"
          />
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch, computed } from 'vue'
import { useRoute } from 'vue-router'
import PageSelector from '../components/cocreate/PageSelector.vue'
import AudioRecorder from '../components/cocreate/AudioRecorder.vue'
import TranscriptPanel from '../components/cocreate/TranscriptPanel.vue'
import RequirementsList from '../components/cocreate/RequirementsList.vue'
import ConversationTab from '../components/cocreate/ConversationTab.vue'
import TextInputBar from '../components/cocreate/TextInputBar.vue'

const API = ''
const route = useRoute()

const session = ref(null)
const appBaseUrl = ref('')
const iframeSrc = ref('')
const iframeLoading = ref(true)
const iframeRef = ref(null)
const activeTab = ref('transcripts')
const isRecording = ref(false)
const transcripts = ref([])
const requirements = ref([])
const analyzing = ref(false)
const textSubmitting = ref(false)
const domLog = ref([])      // { t: 秒, selector } — 录音期间 DOM 指向记录
let segmentStartTime = 0    // 当前片段开始时间

const tabs = computed(() => [
  { key: 'transcripts', label: '转录', count: transcripts.value.length },
  { key: 'requirements', label: '需求', count: requirements.value.length },
  { key: 'conversation', label: '对话' },
])

// ==================== 初始化 ====================

async function fetchConfig() {
  try {
    const r = await fetch(`${API}/api/config`)
    const d = await r.json()
    appBaseUrl.value = d.appExternalUrl || `http://${location.hostname}:5174`
  } catch {
    appBaseUrl.value = `http://${location.hostname}:5174`
  }
}

onMounted(async () => {
  await fetchConfig()
  // 优先恢复已有会话: /cocreate?sessionId=xxx
  if (route.query.sessionId) {
    await resumeSession(route.query.sessionId)
  } else if (route.query.pageId) {
    // 从 Collection 页面跳转: /cocreate?pageId=xxx
    // 先检查该页面是否有活跃会话
    const active = await findActiveSession(route.query.pageId)
    if (active) {
      await resumeSession(active.id)
    } else {
      await startSession({ id: route.query.pageId })
    }
  }
  window.addEventListener('message', handleIframeMessage)
})

onUnmounted(() => {
  window.removeEventListener('message', handleIframeMessage)
})

// ==================== DOM Inspector Message Handler ====================

function handleIframeMessage(event) {
  const data = event.data
  if (!data || data.source !== 'cocreate-inspector') return

  if (data.type === 'hover' && isRecording.value) {
    const t = Math.round((Date.now() - segmentStartTime) / 100) / 10  // 相对片段开始的秒数，0.1s精度
    const last = domLog.value[domLog.value.length - 1]
    if (last && last.selector === data.selector) return  // 同一个不重复
    domLog.value.push({ t, selector: data.selector })
  }
}

// ==================== 会话管理 ====================

async function findActiveSession(pageId) {
  try {
    const r = await fetch(`${API}/api/cocreate/sessions?pageId=${pageId}`)
    const d = await r.json()
    if (d.success && d.data) {
      return d.data.find(s => s.status !== 'ended') || null
    }
  } catch {}
  return null
}

async function resumeSession(sessionId) {
  try {
    const r = await fetch(`${API}/api/cocreate/sessions/${sessionId}`)
    const d = await r.json()
    if (!d.success) throw new Error(d.error)
    session.value = d.data
    iframeLoading.value = true
    iframeSrc.value = `${appBaseUrl.value}${d.data.page.route_path}?cocreate=1`

    // 加载已有的转录和需求数据
    const [trRes, reqRes] = await Promise.all([
      fetch(`${API}/api/cocreate/sessions/${sessionId}/transcripts`).then(r => r.json()),
      fetch(`${API}/api/cocreate/sessions/${sessionId}/requirements`).then(r => r.json()),
    ])
    if (trRes.success) transcripts.value = trRes.data || []
    if (reqRes.success) requirements.value = reqRes.data || []
  } catch (err) {
    console.error('Failed to resume session:', err)
  }
}

async function startSession(pageOrParams) {
  try {
    const pageId = pageOrParams.id || pageOrParams.pageId
    // 如果传入的只有 id，先获取完整页面信息
    const r = await fetch(`${API}/api/cocreate/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId, autoConfirm: true }),
    })
    const d = await r.json()
    if (!d.success) throw new Error(d.error)
    session.value = d.data
    iframeLoading.value = true
    iframeSrc.value = `${appBaseUrl.value}${d.data.page.route_path}?cocreate=1`
  } catch (err) {
    console.error('Failed to start session:', err)
  }
}

async function endSession() {
  if (!session.value) return
  try {
    await fetch(`${API}/api/cocreate/sessions/${session.value.id}/end`, { method: 'POST' })
    session.value = null
    transcripts.value = []
    requirements.value = []
    domLog.value = []
    sessionStartTime = 0
  } catch (err) {
    console.error('Failed to end session:', err)
  }
}

async function toggleAutoConfirm() {
  if (!session.value) return
  const newVal = !session.value.auto_confirm
  try {
    await fetch(`${API}/api/cocreate/sessions/${session.value.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_confirm: newVal }),
    })
    session.value.auto_confirm = newVal
  } catch {}
}

function openInNewWindow() {
  if (iframeSrc.value) window.open(iframeSrc.value.replace('?cocreate=1', ''), '_blank')
}

function refreshIframe() {
  if (iframeRef.value) {
    iframeLoading.value = true
    iframeRef.value.src = iframeSrc.value
  }
}

// ==================== 转录与分析 ====================

function onSegmentStart() {
  segmentStartTime = Date.now()
}

async function onTranscribed(payload) {
  const { text, chunks } = typeof payload === 'string' ? { text: payload, chunks: [] } : payload
  if (!session.value || !text.trim()) return

  const segmentNumber = transcripts.value.length + 1
  const domEntries = [...domLog.value]
  domLog.value = []

  // 将 Whisper chunks（带时间戳的文字）与 DOM 记录按时间关联
  // chunks: [{ text: "把这个", timestamp: [0.0, 1.5] }, ...]
  // domEntries: [{ t: 2.1, selector: "..." }, ...]
  // 结果: "把这个[→ button.calc-btn] 地方改成红色"
  let mergedText = text
  if (chunks.length > 0 && domEntries.length > 0) {
    let lastDom = null
    mergedText = chunks.map(c => {
      const [, end] = c.timestamp || [0, 0]
      let dom = null
      for (let i = domEntries.length - 1; i >= 0; i--) {
        if (domEntries[i].t <= end) { dom = domEntries[i].selector; break }
      }
      const txt = c.text.trim()
      // 只在 DOM 变化时标注一次，连续相同不重复
      if (dom && dom !== lastDom) {
        lastDom = dom
        return `${txt}[→ ${dom}]`
      }
      return txt
    }).join(' ')
  }

  // 保存转录片段
  try {
    const r = await fetch(`${API}/api/cocreate/sessions/${session.value.id}/transcripts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawText: mergedText,
        segmentNumber,
        domTimeline: domEntries.length > 0 ? domEntries : null,
      }),
    })
    const d = await r.json()
    if (d.success) transcripts.value.push(d.data)
  } catch (err) {
    console.error('Failed to save transcript:', err)
    return
  }

  // 调用 LLM 分析
  await analyzeTranscripts()
}

async function analyzeTranscripts() {
  if (!session.value) return
  analyzing.value = true
  try {
    const r = await fetch(`${API}/api/cocreate/sessions/${session.value.id}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    const d = await r.json()
    if (d.success) {
      requirements.value = d.data.requirements

      // 自动执行模式：ready 状态的需求直接发送
      if (session.value.auto_confirm) {
        for (const req of d.data.requirements) {
          if (req.status === 'ready') {
            await confirmRequirement(req)
          }
        }
      }
    }
  } catch (err) {
    console.error('Failed to analyze:', err)
  } finally {
    analyzing.value = false
  }
}

// ==================== 需求管理 ====================

async function confirmRequirement(req) {
  try {
    await fetch(`${API}/api/cocreate/requirements/${req.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    })
    req.status = 'confirmed'
    await sendRequirementToClaudeCode(req)
  } catch (err) {
    console.error('Failed to confirm requirement:', err)
  }
}

async function rejectRequirement(req) {
  try {
    await fetch(`${API}/api/cocreate/requirements/${req.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected' }),
    })
    req.status = 'rejected'
  } catch (err) {
    console.error('Failed to reject requirement:', err)
  }
}

// ==================== 人工对话输入 ====================

async function onTextAnalyze(text) {
  if (!session.value || !text) return
  textSubmitting.value = true
  try {
    // 复用转录管线：保存为片段 → 调 LLM 分析需求
    await onTranscribed({ text, chunks: [] })
  } finally {
    textSubmitting.value = false
  }
}

async function onTextDirect(text) {
  if (!session.value || !text) return
  textSubmitting.value = true
  try {
    // 跳过分析,先保存为转录片段留痕,再直接把原文发给 Claude Code
    const segmentNumber = transcripts.value.length + 1
    try {
      const r = await fetch(`${API}/api/cocreate/sessions/${session.value.id}/transcripts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: text, segmentNumber, domTimeline: null }),
      })
      const d = await r.json()
      if (d.success) transcripts.value.push(d.data)
    } catch (err) {
      console.error('Failed to save text transcript:', err)
    }

    const messageContent = `【智创会议 #${session.value.meeting_number} - 直接指令】
页面：${session.value.page?.title || ''} (${session.value.page?.route_path || ''})

${text}

请根据以上指令修改页面代码。`

    try {
      await fetch(`${API}/api/conversations/${session.value.conversation_id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: messageContent,
          targetApps: session.value.page ? [{
            id: session.value.page.id,
            title: session.value.page.title,
            route_path: session.value.page.route_path,
          }] : [],
        }),
      })
      activeTab.value = 'conversation'
    } catch (err) {
      console.error('Failed to send direct message:', err)
    }
  } finally {
    textSubmitting.value = false
  }
}

async function sendRequirementToClaudeCode(req) {
  if (!session.value) return

  // 构建讨论记录 — rawText 里已内嵌 [→ selector] 标注
  const transcriptContext = transcripts.value
    .map(t => `[片段${t.segment_number}] ${t.raw_text}`)
    .join('\n')

  const messageContent = `【智创会议 #${session.value.meeting_number} - 需求实现】
页面：${session.value.page?.title || ''} (${session.value.page?.route_path || ''})

确认的需求：${req.content}

本次会议讨论记录（文字中 [→ CSS选择器] 标注了说话时鼠标指向的页面 DOM 元素）：
---
${transcriptContext}
---

请根据以上需求修改页面代码。[→ ...] 标注表示说"这个/这里"时用户指向的具体 DOM 元素。`

  try {
    // 前端模拟发送消息到对话
    await fetch(`${API}/api/conversations/${session.value.conversation_id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: messageContent,
        targetApps: session.value.page ? [{
          id: session.value.page.id,
          title: session.value.page.title,
          route_path: session.value.page.route_path,
        }] : [],
      }),
    })

    // 更新需求状态为 sent
    await fetch(`${API}/api/cocreate/requirements/${req.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'sent' }),
    })
    req.status = 'sent'
    // 自动切换到对话标签查看处理进度
    activeTab.value = 'conversation'
  } catch (err) {
    console.error('Failed to send requirement to Claude Code:', err)
  }
}
</script>
