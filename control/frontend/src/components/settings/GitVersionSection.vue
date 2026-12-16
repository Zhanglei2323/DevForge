<template>
  <div>
    <div class="flex items-center justify-between mb-4">
      <div>
        <h3 class="font-medium text-ink-900">Git 版本管理</h3>
        <p class="text-xs text-ink-500 mt-0.5">代码变更自动保存，支持回滚到任意历史版本</p>
      </div>
      <div class="flex items-center gap-2">
        <span v-if="commits.length" class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ commits.length }} 条</span>
        <button @click="fetchCommits" class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-stone-100 rounded-full transition-colors" title="刷新">
          <i class="ph ph-arrows-clockwise text-sm" :class="{ 'animate-spin': gitLoading }"></i>
        </button>
      </div>
    </div>

    <div v-if="gitMessage" class="mb-3 p-3 rounded-lg text-xs font-medium" :class="gitMessageError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'">
      {{ gitMessage }}
    </div>

    <!-- Commit History -->
    <div v-if="commits.length" class="space-y-1.5">
      <div v-for="(c, i) in commits" :key="c.hash"
        class="group flex items-center gap-3 p-3 rounded-xl border transition-colors"
        :class="c.current ? 'bg-brand-50/50 border-brand-200' : 'bg-surface border-stone-200 hover:border-stone-300'">
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2">
            <code class="text-xs font-mono text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">{{ c.hash }}</code>
            <span v-if="c.current" class="text-[10px] px-2 py-0.5 bg-brand-500 text-white rounded-full font-medium">当前</span>
          </div>
          <p class="text-sm text-ink-700 mt-1 truncate">{{ c.message }}</p>
          <p class="text-[11px] text-ink-400 mt-0.5">{{ formatDate(c.date) }}</p>
        </div>
        <button v-if="!c.current"
          @click="handleCheckout(c.hash, c.message)"
          :disabled="gitLoading"
          class="shrink-0 text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-amber-50 hover:border-amber-300 hover:text-amber-700 opacity-0 group-hover:opacity-100 transition-all disabled:opacity-40">
          回滚
        </button>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else-if="!gitLoading" class="text-center py-10 text-ink-400">
      <div class="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3">
        <i class="ph ph-git-branch text-2xl text-ink-300"></i>
      </div>
      <p class="text-sm font-medium text-ink-700">暂无提交记录</p>
      <p class="text-xs mt-1">通过对话创建页面后会自动记录代码版本</p>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const commits = ref([])
const gitLoading = ref(false)
const gitMessage = ref('')
const gitMessageError = ref(false)

async function fetchCommits() {
  gitLoading.value = true
  try {
    const r = await fetch(`${API}/api/git/commits`)
    const d = await r.json()
    if (d.success) commits.value = d.data
  } catch {} finally {
    gitLoading.value = false
  }
}

async function handleCheckout(hash, message) {
  if (!confirm(`确定回滚到版本 ${hash}？\n「${message}」\n\n回滚后应用将自动重启。`)) return
  gitLoading.value = true
  gitMessage.value = ''
  try {
    const r = await fetch(`${API}/api/git/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash })
    })
    const d = await r.json()
    if (d.success) {
      gitMessage.value = `已回滚到 ${hash}，应用正在重启...`
      gitMessageError.value = false
      fetchCommits()
    } else {
      gitMessage.value = `回滚失败: ${d.error}`
      gitMessageError.value = true
    }
  } catch (e) {
    gitMessage.value = `回滚失败: ${e.message}`
    gitMessageError.value = true
  } finally {
    gitLoading.value = false
  }
}

function formatDate(s) {
  if (!s) return ''
  const d = new Date(s)
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

watch(() => props.visible, (v) => { if (v) fetchCommits() }, { immediate: true })
</script>
