<template>
  <!-- 终端与日志：应用、控制台的日志与终端，以及 Shell 调试机的输出（原来是侧栏日志面板，现在单独一页） -->
  <div class="absolute inset-0 flex flex-col">
    <div class="page-head">
      <div class="min-w-0">
        <h1 class="text-h1">终端与日志</h1>
        <p class="page-sub">应用与控制台的实时日志，以及在容器里打开终端。</p>
      </div>
    </div>
    <div class="flex-1 min-h-0 page-x pb-6">
      <div class="h-full panel overflow-hidden">
        <LogPanel
          :appLines="appLogLines"
          :controlLines="controlLogLines"
          :shellLines="shellLogLines"
          :appBase="appLogBase"
          :controlBase="controlLogBase"
          :shellBase="shellLogBase"
          :activeTab="activeTab"
          :loadState="logLoad"
          :loadError="logLoadError"
          @update:activeTab="activeTab = $event"
          @retry="fetchInitialLogs"
          @clear="clearLogs(activeTab)"
          @fix-bug="handleFixBug"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import LogPanel from '../components/LogPanel.vue'
import { useLogs } from '../composables/useLogs'

const router = useRouter()
const { appLogLines, controlLogLines, shellLogLines, appLogBase, controlLogBase, shellLogBase, fetchInitialLogs, clearLogs, logLoad, logLoadError } = useLogs()
const activeTab = ref('app')

onMounted(() => { fetchInitialLogs() })

// 把最近的应用日志交给 AI 分析：新建一个对话并发送日志，然后跳到对话页
async function handleFixBug({ logType, logContent }) {
  try {
    const convRes = await fetch('/api/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `修复${logType}Bug` })
    })
    const convData = await convRes.json()
    if (!convData.success) return

    const conversationId = convData.data.id
    const message = `应用${logType}出现错误，请根据以下日志分析并修复问题：\n\n\`\`\`\n${logContent}\n\`\`\``
    await fetch(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message })
    })

    localStorage.setItem('activeConvId', conversationId)
    router.push('/chat')
    // 通知对话页切换到新对话（如果它已经挂载）
    window.dispatchEvent(new CustomEvent('switch-conversation', { detail: { id: conversationId } }))
  } catch (e) {
    console.error('Fix bug failed:', e)
  }
}
</script>
