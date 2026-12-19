<template>
  <div class="flex flex-col h-full">
    <!-- Messages -->
    <div ref="scrollContainer" class="flex-1 overflow-y-auto p-3 space-y-3">
      <!-- Empty state -->
      <div v-if="messages.length === 0 && !streamingOutput" class="text-center py-8 text-ink-400">
        <i class="ph ph-chat-teardrop text-3xl mb-2 block"></i>
        <p class="text-sm">确认需求后，请求和 AI 回复会显示在这里</p>
      </div>

      <!-- Message list -->
      <div
        v-for="msg in messages"
        :key="msg.id"
        class="space-y-1"
      >
        <!-- Role badge -->
        <div class="flex items-center gap-1.5">
          <span v-if="msg.role === 'user'"
            class="text-xs font-medium text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded"
          >需求提交</span>
          <span v-else-if="msg.role === 'assistant'"
            class="text-xs font-medium text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded"
          >AI 回复</span>
          <span v-else
            class="text-xs font-medium text-ink-400 bg-stone-100 px-1.5 py-0.5 rounded"
          >系统</span>
          <span class="text-xs text-ink-300">{{ formatTime(msg.created_at) }}</span>
        </div>

        <!-- Content -->
        <div
          class="text-sm leading-relaxed rounded-xl p-3"
          :class="msg.role === 'user' ? 'bg-brand-50 text-ink-800' : msg.role === 'assistant' ? 'bg-surface text-ink-800' : 'bg-red-50 text-red-600'"
        >
          <!-- User messages: show condensed version (just the requirement part) -->
          <template v-if="msg.role === 'user'">
            <p class="whitespace-pre-wrap">{{ extractRequirement(msg.content) }}</p>
            <details v-if="msg.content.includes('会议讨论记录')" class="mt-2">
              <summary class="text-xs text-brand-500 cursor-pointer">展开完整上下文</summary>
              <pre class="text-xs text-ink-500 mt-1 whitespace-pre-wrap max-h-40 overflow-y-auto">{{ msg.content }}</pre>
            </details>
          </template>
          <!-- Assistant messages -->
          <template v-else>
            <p class="whitespace-pre-wrap">{{ msg.content }}</p>
          </template>
        </div>
      </div>

      <!-- Streaming output -->
      <div v-if="streamingOutput" class="space-y-1">
        <div class="flex items-center gap-1.5">
          <span class="text-xs font-medium text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">AI 处理中</span>
          <svg class="animate-spin w-3 h-3 text-brand-500" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
            <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
          </svg>
        </div>
        <div class="text-sm leading-relaxed rounded-xl p-3 bg-surface text-ink-800">
          <pre class="whitespace-pre-wrap font-sans text-sm">{{ streamingOutput }}</pre>
        </div>
      </div>

      <!-- Processing indicator (no streaming yet) -->
      <div v-if="isProcessing && !streamingOutput" class="flex items-center gap-2 px-3 py-2.5 bg-brand-50 rounded-xl">
        <svg class="animate-spin w-4 h-4 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
          <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
        </svg>
        <span class="text-xs text-brand-600">Claude Code 正在处理需求...</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { createReconnectingSocket } from '../../utils/reconnecting-socket'

const props = defineProps({
  conversationId: String,
})

const API = ''
const messages = ref([])
const streamingOutput = ref('')
const isProcessing = ref(false)
const scrollContainer = ref(null)
let ws = null

function formatTime(isoStr) {
  if (!isoStr) return ''
  return new Date(isoStr).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function extractRequirement(content) {
  // Extract just the requirement line from the full message
  const match = content.match(/确认的需求[：:]\s*(.+?)(?:\n|$)/)
  if (match) return match[1].trim()
  // Fallback: first 2 lines
  return content.split('\n').slice(0, 2).join('\n')
}

async function fetchMessages() {
  if (!props.conversationId) return
  try {
    const r = await fetch(`${API}/api/conversations/${props.conversationId}/messages`)
    const d = await r.json()
    if (d.success) {
      messages.value = d.data || []
      await nextTick()
      scrollToBottom()
    }
  } catch {}
}

function scrollToBottom() {
  if (scrollContainer.value) {
    scrollContainer.value.scrollTop = scrollContainer.value.scrollHeight
  }
}

function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
  // 断开后自动重连（规则见 utils/reconnecting-socket.js）；组件卸载后不再重连
  if (!ws) ws = createReconnectingSocket(url, async (e) => {
    const data = JSON.parse(e.data)
    if (!data.conversationId || data.conversationId !== props.conversationId) return

    if (data.type === 'claude_output') {
      streamingOutput.value += data.message
      await nextTick()
      scrollToBottom()
    } else if (data.type === 'processing') {
      isProcessing.value = true
      streamingOutput.value = ''
    } else if (data.type === 'completed') {
      isProcessing.value = false
      streamingOutput.value = ''
      await fetchMessages()
    } else if (data.type === 'error') {
      isProcessing.value = false
      streamingOutput.value = ''
      messages.value.push({
        id: 'err-' + Date.now(),
        role: 'system',
        content: data.message || '处理出错',
        created_at: new Date().toISOString(),
      })
    } else if (data.type === 'cancelled') {
      isProcessing.value = false
      streamingOutput.value = ''
    }
  })

  ws.open()
}

watch(() => props.conversationId, () => {
  if (props.conversationId) fetchMessages()
}, { immediate: true })

onMounted(() => {
  connectWs()
})

onUnmounted(() => {
  if (ws) { ws.close(); ws = null }
})
</script>
