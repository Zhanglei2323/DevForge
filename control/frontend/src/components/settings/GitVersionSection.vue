<template>
  <div class="space-y-5">
    <!-- 标题 -->
    <div class="flex items-start justify-between gap-3">
      <div>
        <h3 class="font-medium text-ink-900">Git 版本管理</h3>
        <p class="text-xs text-ink-500 mt-0.5">DEV 与 PROD 各自运行的版本、提交历史、整体回退和生产发布</p>
      </div>
      <button data-testid="refresh" @click="refreshAll" title="刷新"
        class="w-8 h-8 shrink-0 flex items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-stone-100 rounded-full transition-colors">
        <i class="ph ph-arrows-clockwise text-sm" :class="{ 'animate-spin': refreshing }"></i>
      </button>
    </div>

    <!-- 回退结果 -->
    <div v-if="gitMessage" data-testid="git-message" class="p-3 rounded-lg text-xs font-medium"
      :class="gitMessageError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'">
      {{ gitMessage }}
    </div>

    <!-- ==================== 当前版本 ==================== -->
    <div>
      <h4 class="text-sm font-medium text-ink-900 mb-2">当前版本</h4>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <!-- DEV：直接运行工作区代码 -->
        <div data-testid="dev-version" class="p-3 rounded-xl border bg-surface border-stone-200">
          <div class="flex items-center gap-2 mb-2">
            <span class="text-[10px] px-2 py-0.5 rounded-full font-medium bg-brand-500 text-white">DEV</span>
            <span class="text-[11px] text-ink-400">开发环境</span>
          </div>
          <template v-if="versions.dev">
            <div class="flex items-center gap-2 min-w-0">
              <code class="text-xs font-mono text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">{{ versions.dev.shortCommit }}</code>
              <span v-if="versions.dev.branch" class="text-[11px] text-ink-400 truncate">{{ versions.dev.branch }}</span>
            </div>
            <p class="text-sm text-ink-700 mt-1.5 break-words">{{ versions.dev.message }}</p>
            <p class="text-[11px] text-ink-400 mt-1">{{ formatDate(versions.dev.date) }}</p>
            <p class="text-[11px] mt-1.5" :class="versions.dev.dirtyCount > 0 ? 'text-amber-600' : 'text-ink-400'">
              <i :class="versions.dev.dirtyCount > 0 ? 'ph-fill ph-warning' : 'ph-fill ph-check-circle'" class="mr-0.5"></i>
              <span data-testid="dev-dirty">{{ versions.dev.dirtyCount > 0 ? `工作区有 ${versions.dev.dirtyCount} 处未提交的改动` : '工作区没有未提交的改动' }}</span>
            </p>
            <p class="text-[11px] text-ink-400 mt-1.5 pt-1.5 border-t border-stone-200">来源：{{ versions.dev.source }}</p>
          </template>
          <p v-else class="text-sm text-ink-400 py-2">{{ versionsLoading ? '读取中...' : '无法取得 DEV 的版本（代码仓库还没有提交，或暂时不可用）' }}</p>
        </div>

        <!-- PROD：来自发布记录；取不到时不显示猜测值 -->
        <div data-testid="prod-version" class="p-3 rounded-xl border bg-surface" :class="prodCardClass">
          <div class="flex items-center gap-2 mb-2">
            <span class="text-[10px] px-2 py-0.5 rounded-full font-medium"
              :class="versions.prod.reliable ? 'bg-ink-900 text-white' : 'bg-stone-200 text-ink-600'">PROD</span>
            <span class="text-[11px] text-ink-400">生产环境</span>
            <span v-if="prodRunning === false" class="text-[11px] text-red-600 ml-auto">容器未运行</span>
          </div>
          <template v-if="versions.prod.reliable">
            <div class="flex items-center gap-2 flex-wrap">
              <code class="text-xs font-mono text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">{{ versions.prod.shortCommit }}</code>
              <span v-if="versions.prod.publishStatus === 'degraded'"
                class="text-[10px] px-2 py-0.5 bg-red-50 text-red-600 border border-red-200 rounded-full font-medium">该次发布构建失败</span>
            </div>
            <p class="text-sm text-ink-700 mt-1.5 break-words">{{ versions.prod.message }}</p>
            <p v-if="versions.prod.date || versions.prod.publishedAt" class="text-[11px] text-ink-400 mt-1">
              <span v-if="versions.prod.date">提交于 {{ formatDate(versions.prod.date) }} · </span><span v-if="versions.prod.publishedAt">发布于 {{ formatDate(versions.prod.publishedAt) }}</span>
            </p>
            <p v-if="versions.prod.dirtyCount > 0" class="text-[11px] text-amber-600 mt-1">
              <i class="ph-fill ph-warning mr-0.5"></i>发布时工作区有 {{ versions.prod.dirtyCount }} 处未提交的改动
            </p>
            <p class="text-[11px] text-ink-400 mt-1.5 pt-1.5 border-t border-stone-200">来源：{{ versions.prod.source }}</p>
          </template>
          <template v-else>
            <p class="text-sm font-medium text-ink-700" data-testid="prod-unknown">无法可靠取得 PROD 正在运行的版本</p>
            <p class="text-xs text-ink-500 mt-1">{{ versions.prod.reason }}</p>
          </template>
        </div>
      </div>
      <p class="text-[11px] text-ink-400 mt-2"><i class="ph ph-info mr-0.5"></i>{{ versionHint }}</p>
    </div>

    <!-- ==================== 发布到生产环境 ==================== -->
    <div class="p-3 rounded-xl border bg-surface border-stone-200 space-y-3">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h4 class="text-sm font-medium text-ink-900">发布到生产环境</h4>
          <p class="text-[11px] text-ink-500 mt-0.5">重新构建前端并重启生产容器，通常一分钟左右。结果以生产容器的日志为准，构建失败会显示原因。</p>
        </div>
        <button data-testid="publish-button" @click="askPublish" :disabled="publishBusy"
          class="shrink-0 text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          <i v-if="publishBusy" class="ph ph-circle-notch animate-spin mr-1"></i>
          {{ publishStarting ? '正在发起...' : publishing ? '发布中...' : '发布到生产环境' }}
        </button>
      </div>

      <p v-if="publishError" data-testid="publish-error" class="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{{ publishError }}</p>
      <p v-if="publishStatusError" data-testid="publish-status-error" class="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">读取发布状态失败：{{ publishStatusError }}</p>

      <!-- 发布记录：最新一条来自实时状态，其余来自记录接口 -->
      <div>
        <div class="flex items-center justify-between mb-2 gap-3">
          <h4 class="text-sm font-medium text-ink-900">发布记录</h4>
          <span class="text-[11px] text-ink-400">{{ recordsTotal }} 条</span>
        </div>

        <div v-if="displayRecords.length" data-testid="publish-records" class="space-y-1.5">
          <div v-for="rec in displayRecords" :key="rec.id" data-testid="publish-record" :data-status="rec.status" :data-id="rec.id"
            class="p-2.5 rounded-xl border transition-colors"
            :class="rec.status === 'building' ? 'bg-amber-50/40 border-amber-200' : 'bg-paper border-stone-200'">
            <div class="flex items-start gap-2.5">
              <i class="text-base mt-0.5 shrink-0" :class="[PUBLISH_ICON[rec.status] || PUBLISH_ICON.unknown, PUBLISH_ICON_TONE[rec.status] || PUBLISH_ICON_TONE.unknown]"></i>
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-xs font-medium px-2 py-0.5 rounded-full border" :class="PUBLISH_TONE[rec.status] || PUBLISH_TONE.unknown">{{ publishStatusLabel(rec) }}</span>
                  <span class="text-[11px] text-ink-400">{{ formatDate(rec.startedAt) }}</span>
                  <span v-if="typeof rec.durationMs === 'number'" class="text-[11px] text-ink-400">耗时 {{ formatDuration(rec.durationMs) }}</span>
                  <code v-if="rec.shortCommit" class="text-[11px] font-mono text-ink-500">{{ rec.shortCommit }}</code>
                </div>
                <p v-if="rec.commitMessage" class="text-xs text-ink-700 mt-1 break-words">{{ rec.commitMessage }}</p>
                <p v-if="rec.reason" class="text-xs mt-1 break-words" :class="needsAttention(rec) ? 'text-red-600' : 'text-ink-600'">{{ rec.reason }}</p>
                <p v-if="rec.detail" class="text-[11px] text-ink-500 mt-0.5 break-words">{{ rec.detail }}</p>
                <p v-if="rec.dirtyLabel" class="text-[11px] text-amber-600 mt-0.5">{{ rec.dirtyLabel }}</p>
                <button v-if="rec.status === 'timeout' || rec.status === 'unknown'" data-testid="publish-recheck" :data-id="rec.id"
                  @click="recheckRecord(rec)" :disabled="recheckingId === rec.id"
                  class="mt-2 text-xs font-medium px-3 py-1 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 disabled:opacity-40 transition-colors">
                  {{ recheckingId === rec.id ? '检查中...' : '重新检查' }}
                </button>
              </div>
            </div>
          </div>
        </div>
        <p v-else class="text-xs text-ink-400 py-3 text-center">{{ recordsLoading ? '读取中...' : '还没有发布记录' }}</p>

        <button v-if="recordsTotal > records.length" data-testid="records-more" @click="fetchRecords(true)" :disabled="recordsLoading"
          class="mt-2 w-full text-xs font-medium py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 disabled:opacity-40 transition-colors">
          {{ recordsLoading ? '读取中...' : '加载更早的记录' }}
        </button>
      </div>
    </div>

    <!-- ==================== 提交历史 ==================== -->
    <div>
      <div class="flex items-center justify-between mb-2 gap-3">
        <h4 class="text-sm font-medium text-ink-900">提交历史</h4>
        <span class="text-[11px] text-ink-400 shrink-0">{{ commitsQ ? `匹配 ${commitsTotal} 条` : `共 ${commitsTotal} 条` }}</span>
      </div>

      <div class="relative mb-2">
        <i class="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-ink-300 text-sm"></i>
        <input data-testid="commit-search" v-model="searchInput" placeholder="按提交说明搜索"
          class="w-full pl-8 pr-8 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors" />
        <button v-if="searchInput" data-testid="commit-search-clear" @click="searchInput = ''" title="清除搜索"
          class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center text-ink-300 hover:text-ink-700 transition-colors">
          <i class="ph ph-x text-xs"></i>
        </button>
      </div>

      <div v-if="commits.length" class="space-y-1.5">
        <div v-for="c in commits" :key="c.commit || c.hash" data-testid="commit-row" :data-hash="c.hash"
          class="group flex items-center gap-3 p-3 rounded-xl border transition-colors"
          :class="c.current ? 'bg-brand-50/50 border-brand-200' : 'bg-surface border-stone-200 hover:border-stone-300'">
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <code class="text-xs font-mono text-brand-600 bg-brand-50 px-1.5 py-0.5 rounded">{{ c.hash }}</code>
              <span v-if="c.current" class="text-[10px] px-2 py-0.5 bg-brand-500 text-white rounded-full font-medium">当前</span>
            </div>
            <p class="text-sm text-ink-700 mt-1 break-words">{{ c.message }}</p>
            <p class="text-[11px] text-ink-400 mt-0.5">{{ formatDate(c.date) }}<template v-if="c.author"> · {{ c.author }}</template></p>
          </div>
          <button v-if="!c.current" data-testid="rollback-button" :data-hash="c.hash" @click="askCheckout(c)" :disabled="gitLoading"
            class="shrink-0 text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-amber-50 hover:border-amber-300 hover:text-amber-700 transition-all disabled:opacity-40 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100">
            整体回退
          </button>
        </div>
      </div>
      <div v-else-if="!gitLoading" class="text-center py-8 text-ink-400">
        <p class="text-sm font-medium text-ink-700">{{ commitsError ? '读取提交历史失败' : commitsQ ? `没有匹配"${commitsQ}"的提交` : '暂无提交记录' }}</p>
        <p class="text-xs mt-1">{{ commitsError ? commitsError : commitsQ ? '换一个关键词试试' : '通过对话创建页面后会自动记录代码版本' }}</p>
      </div>

      <div v-if="commitsTotal > commitsLimit" class="flex items-center justify-between mt-2 text-xs text-ink-500">
        <button data-testid="commits-prev" @click="changeCommitsPage(-1)" :disabled="commitsOffset === 0 || gitLoading"
          class="px-3 py-1.5 rounded-full border border-stone-200 hover:bg-stone-50 disabled:opacity-40 transition-colors">上一页</button>
        <span data-testid="commits-page">第 {{ commitsPage }} / {{ commitsPages }} 页</span>
        <button data-testid="commits-next" @click="changeCommitsPage(1)" :disabled="commitsOffset + commitsLimit >= commitsTotal || gitLoading"
          class="px-3 py-1.5 rounded-full border border-stone-200 hover:bg-stone-50 disabled:opacity-40 transition-colors">下一页</button>
      </div>

      <p class="text-[11px] text-ink-400 mt-2">
        <i class="ph ph-info mr-0.5"></i>所有应用共用同一个代码仓库：回退是整体回退，会影响全部应用，不支持只回退单个项目。回退只改变 DEV 的代码，PROD 要重新发布后才会变化。
      </p>
    </div>

    <!-- ==================== 整体回退的双重确认 ==================== -->
    <Teleport to="body">
      <div v-if="rollback.step" data-testid="rollback-dialog" :data-step="rollback.step" class="fixed inset-0 z-[110] flex items-center justify-center p-4">
        <div class="absolute inset-0 bg-ink-900/30 backdrop-blur-[3px]" @click="closeRollback"></div>
        <div class="relative bg-paper rounded-2xl shadow-float border border-stone-200 w-full max-w-md overflow-hidden animate-fade-in-up">
          <!-- 第一步：说明影响范围 -->
          <template v-if="rollback.step === 1">
            <div class="px-6 pt-5 pb-3">
              <div class="flex items-center gap-2 mb-3">
                <div class="w-9 h-9 rounded-full bg-amber-50 flex items-center justify-center text-amber-500 shrink-0">
                  <i class="ph-duotone ph-warning text-lg"></i>
                </div>
                <h4 class="font-serif font-medium text-ink-900">整体回退到 {{ rollback.hash }}？</h4>
              </div>
              <p class="text-sm text-ink-700 break-words">{{ rollback.message }}</p>
              <ul class="mt-3 space-y-1.5 text-xs text-ink-600 list-disc pl-4">
                <li>所有应用共用同一个代码仓库，这是<b>整体回退</b>，会影响全部应用（不支持只回退单个项目）。</li>
                <li>只回退 DEV 的代码，开发环境会自动重启；PROD 不变，要重新发布后才会变化。</li>
                <li>回退前的代码会先自动保存成一个提交，已有的历史版本不会被删除。</li>
                <li>这个版本里已有的文件会还原成当时的内容；这个版本之后新建的文件不会被删除。</li>
              </ul>
            </div>
            <div class="flex border-t border-stone-100">
              <button data-testid="rollback-cancel" @click="closeRollback"
                class="flex-1 py-3.5 text-sm text-ink-500 hover:bg-stone-50 transition-colors font-medium">取消</button>
              <button data-testid="rollback-next" @click="rollback.step = 2"
                class="flex-1 py-3.5 text-sm text-amber-700 hover:bg-amber-50 transition-colors font-medium border-l border-stone-100">继续</button>
            </div>
          </template>

          <!-- 第二步：再次确认 -->
          <template v-else>
            <div class="px-6 pt-5 pb-3">
              <div class="flex items-center gap-2 mb-3">
                <div class="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center text-red-500 shrink-0">
                  <i class="ph-fill ph-warning-circle text-lg"></i>
                </div>
                <h4 class="font-serif font-medium text-ink-900">再次确认</h4>
              </div>
              <p class="text-sm text-ink-700">即将把<b>全部应用</b>的代码回退到 <code class="font-mono text-brand-600">{{ rollback.hash }}</code>：</p>
              <p class="text-sm text-ink-700 mt-1 break-words">{{ rollback.message }}</p>
              <p class="text-xs text-ink-500 mt-3">这个操作会影响所有应用，并且只对 DEV 生效。确定要继续吗？</p>
            </div>
            <div class="flex border-t border-stone-100">
              <button data-testid="rollback-cancel" @click="closeRollback"
                class="flex-1 py-3.5 text-sm text-ink-500 hover:bg-stone-50 transition-colors font-medium">取消</button>
              <button data-testid="rollback-confirm" @click="confirmRollback" :disabled="gitLoading"
                class="flex-1 py-3.5 text-sm text-red-600 hover:bg-red-50 transition-colors font-medium border-l border-stone-100 disabled:opacity-40">
                {{ gitLoading ? '回退中...' : '确认整体回退' }}
              </button>
            </div>
          </template>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import {
  usePublish, PUBLISH_TONE, PUBLISH_ICON, PUBLISH_ICON_TONE, publishStatusLabel, formatDuration
} from '../../composables/usePublish'

const props = defineProps({ visible: Boolean })
const API = ''

// ---- 发布状态：与页面集合的"发布"按钮共用同一份数据、同一条实时连接 ----
const {
  latest: latestPublish, publishing, starting: publishStarting, busy: publishBusy,
  error: publishError, statusError: publishStatusError, prodRunning, lastFinished: lastFinishedPublish,
  refresh: refreshPublishStatus, start: startPublish, recheck: recheckPublish,
  setActive: setPublishActive, close: closePublish
} = usePublish()

// ==================== 当前版本 ====================

const EMPTY_PROD = { reliable: false, reason: '' }
const versions = ref({ dev: null, prod: EMPTY_PROD })
const versionsLoading = ref(false)

async function fetchVersions() {
  versionsLoading.value = true
  try {
    const r = await fetch(`${API}/api/git/versions`)
    const d = await r.json()
    if (d.success && d.data) {
      versions.value = { dev: d.data.dev || null, prod: d.data.prod && d.data.prod.reliable ? d.data.prod : { reliable: false, reason: (d.data.prod && d.data.prod.reason) || '' } }
    }
  } catch {} finally {
    versionsLoading.value = false
  }
}

const prodCardClass = computed(() => {
  const prod = versions.value.prod
  if (!prod.reliable) return 'border-stone-200'
  return prod.publishStatus === 'degraded' ? 'border-red-200' : 'border-stone-200'
})

const versionHint = computed(() => {
  const dev = versions.value.dev
  const prod = versions.value.prod
  if (!dev || !prod.reliable || !dev.commit || !prod.commit) {
    return 'DEV 直接运行工作区代码；PROD 在每次发布时重新构建，发布之后才会更新。'
  }
  return dev.commit === prod.commit
    ? 'DEV 与 PROD 当前是同一个版本。'
    : 'DEV 与 PROD 当前不是同一个版本：发布后 PROD 才会更新到 DEV 现在的代码。'
})

// ==================== 提交历史（搜索 + 分页） ====================

const commits = ref([])
const commitsTotal = ref(0)
const commitsLimit = 20
const commitsOffset = ref(0)
const searchInput = ref('')     // 输入框里的文字
const commitsQ = ref('')        // 当前生效的搜索词
const commitsError = ref('')
const gitLoading = ref(false)   // 读取提交历史 / 回退执行中
let commitsSeq = 0              // 请求序号：只采纳最后一次请求的结果
let searchTimer = null

const commitsPage = computed(() => Math.floor(commitsOffset.value / commitsLimit) + 1)
const commitsPages = computed(() => Math.max(1, Math.ceil(commitsTotal.value / commitsLimit)))

async function fetchCommits() {
  const seq = ++commitsSeq
  gitLoading.value = true
  try {
    const params = new URLSearchParams({ limit: String(commitsLimit), offset: String(commitsOffset.value) })
    if (commitsQ.value) params.set('q', commitsQ.value)
    const r = await fetch(`${API}/api/git/commits?${params.toString()}`)
    const d = await r.json()
    if (seq !== commitsSeq) return   // 之后又发出了新的请求，丢弃这一次的结果
    if (d.success) {
      commits.value = d.data || []
      commitsTotal.value = typeof d.total === 'number' ? d.total : commits.value.length
      commitsError.value = ''
    } else {
      commits.value = []
      commitsTotal.value = 0
      commitsError.value = d.error || '请稍后重试'
    }
  } catch (e) {
    if (seq !== commitsSeq) return
    commits.value = []
    commitsTotal.value = 0
    commitsError.value = (e && e.message) || '请稍后重试'
  } finally {
    if (seq === commitsSeq) gitLoading.value = false
  }
  // 当前页已经超出范围（例如回退后提交变少）：回到第一页
  if (seq === commitsSeq && !commits.value.length && commitsTotal.value > 0 && commitsOffset.value > 0) {
    commitsOffset.value = 0
    fetchCommits()
  }
}

function changeCommitsPage(delta) {
  const next = commitsOffset.value + delta * commitsLimit
  if (next < 0 || next >= commitsTotal.value || gitLoading.value) return
  commitsOffset.value = next
  fetchCommits()
}

// 搜索：停止输入 300 毫秒后再发请求，从第一页开始
watch(searchInput, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    const q = value.trim()
    if (q === commitsQ.value) return
    commitsQ.value = q
    commitsOffset.value = 0
    fetchCommits()
  }, 300)
})

// ==================== 整体回退（双重确认） ====================

const gitMessage = ref('')
const gitMessageError = ref(false)
// step：0 = 没有打开；1 = 说明影响范围；2 = 再次确认
const rollback = ref({ step: 0, hash: '', commit: '', message: '' })

function askCheckout(c) {
  rollback.value = { step: 1, hash: c.hash, commit: c.commit || c.hash, message: c.message }
}

function closeRollback() {
  if (gitLoading.value) return   // 回退已经在执行，让它做完
  rollback.value = { ...rollback.value, step: 0 }
}

async function confirmRollback() {
  const target = rollback.value
  gitLoading.value = true
  gitMessage.value = ''
  try {
    const r = await fetch(`${API}/api/git/checkout`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: target.commit })
    })
    const d = await r.json()
    if (d.success && d.data && d.data.success !== false) {
      gitMessage.value = `已整体回退到 ${target.hash}（新提交 ${d.data.commitHash || ''}）。DEV 应用正在重启；PROD 没有变化，需要重新发布。`
      gitMessageError.value = false
    } else {
      gitMessage.value = `回退失败: ${(d.data && d.data.error) || d.error || '未知错误'}`
      gitMessageError.value = true
    }
  } catch (e) {
    gitMessage.value = `回退失败: ${(e && e.message) || '网络错误'}`
    gitMessageError.value = true
  } finally {
    gitLoading.value = false
    rollback.value = { ...rollback.value, step: 0 }
    fetchCommits()
    fetchVersions()
  }
}

// ==================== 发布记录 ====================

const records = ref([])
const recordsTotal = ref(0)
const recordsLimit = 10
const recordsLoading = ref(false)
const recheckingId = ref('')
let recordsSeq = 0

async function fetchRecords(more = false) {
  const seq = ++recordsSeq
  const offset = more ? records.value.length : 0
  recordsLoading.value = true
  try {
    const params = new URLSearchParams({ limit: String(recordsLimit), offset: String(offset) })
    const r = await fetch(`${API}/api/publish/records?${params.toString()}`)
    const d = await r.json()
    if (seq !== recordsSeq) return
    if (d.success) {
      const page = d.data || []
      // 翻页时按 id 去重，避免与已经加载的记录重复
      records.value = more ? [...records.value, ...page.filter(x => !records.value.some(y => y.id === x.id))] : page
      recordsTotal.value = typeof d.total === 'number' ? d.total : records.value.length
    }
  } catch {} finally {
    if (seq === recordsSeq) recordsLoading.value = false
  }
}

// 最新的一条来自实时状态（发布进行中时它的状态会随时更新），其余来自记录接口
const displayRecords = computed(() => {
  const live = latestPublish.value
  if (!live || !live.id) return records.value
  return [live, ...records.value.filter(r => r.id !== live.id)]
})

const needsAttention = (rec) => ['degraded', 'failed', 'timeout', 'unknown'].includes(rec.status)

async function recheckRecord(rec) {
  recheckingId.value = rec.id
  try {
    await recheckPublish(rec.id)
  } finally {
    recheckingId.value = ''
  }
  fetchRecords()
  fetchVersions()
}

function askPublish() {
  if (publishBusy.value) return
  if (!confirm('确认发布到生产环境？将重新构建前端并重启生产容器，期间生产环境短暂不可用。')) return
  startPublish()
}

// 新的一次发布开始（也可能是在别的地方发起的）：同步记录列表
watch(latestPublish, (now, before) => {
  if (!now || !now.id || (before && before.id === now.id)) return
  // 第一次拿到状态时，记录列表已经在读取（或已经读到了），不重复请求
  if (!before && (recordsLoading.value || records.value.length)) return
  fetchRecords()
})

// 一次发布刚刚结束：PROD 运行的版本可能变了
watch(lastFinishedPublish, (rec) => {
  if (rec && rec.id) {
    fetchVersions()
    fetchRecords()
  }
})

// ==================== 刷新与可见性 ====================

const refreshing = ref(false)

async function refreshAll() {
  refreshing.value = true
  try {
    await Promise.all([fetchVersions(), fetchCommits(), fetchRecords(), refreshPublishStatus()])
  } finally {
    refreshing.value = false
  }
}

watch(() => props.visible, (v) => {
  // 面板不可见时不轮询发布状态；变为可见时读取一次
  setPublishActive(v)
  if (v) {
    fetchVersions()
    fetchCommits()
    fetchRecords()
  }
}, { immediate: true })

function formatDate(s) {
  if (!s) return ''
  const d = new Date(s)
  if (isNaN(d.getTime())) return String(s)
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

onUnmounted(() => {
  clearTimeout(searchTimer)
  searchTimer = null
  closePublish()
})
</script>
