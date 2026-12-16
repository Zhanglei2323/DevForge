<template>
  <div class="flex-1 flex flex-col items-center justify-center p-8 overflow-y-auto">
    <div class="w-full max-w-3xl">
      <div class="text-center mb-8">
        <div class="w-16 h-16 bg-brand-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <i class="ph ph-users-three text-3xl text-brand-500"></i>
        </div>
        <h2 class="font-serif text-xl font-semibold text-ink-900 mb-2">智创会议</h2>
        <p class="text-sm text-ink-500">选择一个页面开始新会议，或继续未完成的会议</p>
      </div>

      <div v-if="loading" class="text-center text-ink-400">
        <i class="ph ph-circle-notch text-2xl animate-spin"></i>
      </div>

      <template v-else>
        <!-- Active sessions (can resume) -->
        <div v-if="activeSessions.length > 0" class="mb-8">
          <h3 class="text-sm font-medium text-ink-500 mb-3 flex items-center gap-2">
            <i class="ph ph-play-circle text-brand-500"></i>
            进行中的会议
          </h3>
          <div class="space-y-2">
            <button
              v-for="sess in activeSessions"
              :key="sess.id"
              @click="$emit('resume', sess.id)"
              class="w-full flex items-center gap-4 p-4 bg-brand-50 border border-brand-200 rounded-xl hover:border-brand-400 hover:shadow-md transition-all text-left"
            >
              <div class="w-10 h-10 rounded-xl bg-brand-100 flex items-center justify-center shrink-0">
                <i class="ph-fill ph-users-three text-brand-600 text-lg"></i>
              </div>
              <div class="flex-1 min-w-0">
                <h4 class="font-medium text-ink-900 truncate">{{ sess._pageTitle || '未知页面' }}</h4>
                <div class="flex items-center gap-3 mt-0.5">
                  <span class="text-xs font-mono text-brand-600">#{{ sess.meeting_number }}</span>
                  <span class="text-xs text-ink-400">{{ sess._transcriptCount || 0 }} 段转录</span>
                  <span class="text-xs text-ink-400">{{ formatTime(sess.created_at) }}</span>
                </div>
              </div>
              <div class="shrink-0 flex items-center gap-1 text-xs font-medium text-brand-600 bg-brand-100 px-3 py-1.5 rounded-lg">
                <i class="ph ph-play text-sm"></i>
                继续
              </div>
            </button>
          </div>
        </div>

        <!-- Page grid for new session -->
        <div>
          <h3 v-if="activeSessions.length > 0" class="text-sm font-medium text-ink-500 mb-3 flex items-center gap-2">
            <i class="ph ph-plus-circle text-ink-400"></i>
            开始新会议
          </h3>

          <div v-if="pages.length === 0" class="text-center text-ink-400 py-8">
            <p>暂无可用页面，请先通过 AI 对话创建一个页面</p>
          </div>

          <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <button
              v-for="page in pages"
              :key="page.id"
              @click="$emit('select', page)"
              class="group text-left p-4 bg-paper border border-stone-200 rounded-xl hover:border-brand-300 hover:shadow-md transition-all"
            >
              <div class="flex items-start gap-3">
                <div class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors"
                  :class="page.status === 'active' ? 'bg-emerald-50 text-emerald-500' : 'bg-stone-100 text-ink-400'"
                >
                  <i class="ph ph-browser text-lg"></i>
                </div>
                <div class="min-w-0 flex-1">
                  <h3 class="font-medium text-ink-900 truncate group-hover:text-brand-700 transition-colors">{{ page.title }}</h3>
                  <p class="text-xs font-mono text-ink-400 mt-0.5">{{ page.route_path }}</p>
                  <div class="flex items-center gap-2 mt-2">
                    <span class="inline-flex items-center gap-1 text-xs text-ink-400">
                      <i class="ph ph-users-three text-xs"></i>
                      {{ sessionCounts[page.id] || 0 }} 次会议
                    </span>
                    <span
                      class="w-1.5 h-1.5 rounded-full"
                      :class="page.status === 'active' ? 'bg-emerald-400' : 'bg-stone-300'"
                    ></span>
                  </div>
                </div>
              </div>
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'

const emit = defineEmits(['select', 'resume'])
const API = ''

const pages = ref([])
const activeSessions = ref([])
const sessionCounts = ref({})
const loading = ref(true)

function formatTime(isoStr) {
  if (!isoStr) return ''
  const d = new Date(isoStr)
  const now = new Date()
  const diffMs = now - d
  if (diffMs < 60000) return '刚刚'
  if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)} 分钟前`
  if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)} 小时前`
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

onMounted(async () => {
  try {
    // 并行加载页面和会话
    const [pagesRes, sessRes] = await Promise.all([
      fetch(`${API}/api/pages`).then(r => r.json()),
      fetch(`${API}/api/cocreate/sessions`).then(r => r.json()),
    ])

    pages.value = pagesRes.data || pagesRes || []

    const allSessions = (sessRes.success && sessRes.data) ? sessRes.data : []

    // 构建页面标题映射
    const pageTitleMap = {}
    for (const p of pages.value) {
      pageTitleMap[p.id] = p.title
    }

    // 统计每个页面的会议次数
    for (const sess of allSessions) {
      sessionCounts.value[sess.page_id] = (sessionCounts.value[sess.page_id] || 0) + 1
    }

    // 筛选活跃会话（未结束的），并补充页面标题
    activeSessions.value = allSessions
      .filter(s => s.status !== 'ended')
      .map(s => ({
        ...s,
        _pageTitle: pageTitleMap[s.page_id] || '未知页面',
      }))

    // 获取每个活跃会话的转录计数
    for (const sess of activeSessions.value) {
      try {
        const trRes = await fetch(`${API}/api/cocreate/sessions/${sess.id}/transcripts`)
        const trData = await trRes.json()
        sess._transcriptCount = trData.data?.length || 0
      } catch {
        sess._transcriptCount = 0
      }
    }
  } catch (err) {
    console.error('Failed to load pages:', err)
  } finally {
    loading.value = false
  }
})
</script>
