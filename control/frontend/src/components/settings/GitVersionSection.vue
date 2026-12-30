<template>
  <div class="space-y-4">
    <!-- 回退结果 -->
    <div v-if="gitMessage" data-testid="git-message" class="notice" :class="gitMessageError ? 'notice-err' : 'notice-ok'">
      <i :class="gitMessageError ? 'ph ph-x-circle' : 'ph ph-check-circle'"></i>
      <span>{{ gitMessage }}</span>
    </div>

    <!-- ==================== 当前版本 ==================== -->
    <section class="panel">
      <div class="panel-head">
        <h3 class="panel-title">当前版本</h3>
        <button data-testid="refresh" @click="refreshAll" title="刷新" class="icon-btn icon-btn-sm" :disabled="refreshing">
          <i class="ph ph-arrows-clockwise" :class="{ 'animate-spin': refreshing }"></i>
        </button>
      </div>
      <div class="p-4">
        <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <!-- DEV：直接运行工作区代码 -->
          <div data-testid="dev-version" class="version-card">
            <div class="flex items-center gap-2 mb-3">
              <span class="env-tag env-tag-dev">DEV</span>
              <span class="text-xs text-fg-3">开发环境</span>
            </div>
            <template v-if="versions.dev">
              <div class="flex items-center gap-2 min-w-0">
                <code class="mono text-accent">{{ versions.dev.shortCommit }}</code>
                <span v-if="versions.dev.branch" class="text-xs text-fg-3 truncate">{{ versions.dev.branch }}</span>
              </div>
              <p class="text-[13px] text-fg mt-2 break-words">{{ versions.dev.message }}</p>
              <p class="text-xs text-fg-3 mt-1">{{ formatDate(versions.dev.date) }}</p>
              <p class="text-xs mt-2" :class="versions.dev.dirtyCount > 0 ? 'text-warn' : 'text-fg-3'">
                <i :class="versions.dev.dirtyCount > 0 ? 'ph ph-warning' : 'ph ph-check-circle'" class="mr-1"></i>
                <span data-testid="dev-dirty">{{ versions.dev.dirtyCount > 0 ? `工作区有 ${versions.dev.dirtyCount} 处未提交的改动` : '工作区没有未提交的改动' }}</span>
              </p>
              <p class="text-xs text-fg-3 mt-2 pt-2 border-t border-line-0">来源：{{ versions.dev.source }}</p>
            </template>
            <p v-else class="text-[13px] text-fg-3 py-2">{{ versionsLoading ? '读取中…' : '无法取得 DEV 的版本（代码仓库还没有提交，或暂时不可用）' }}</p>
          </div>

          <!-- PROD：来自发布记录；取不到时不显示猜测值 -->
          <div data-testid="prod-version" class="version-card" :class="prodCardClass">
            <div class="flex items-center gap-2 mb-3">
              <span class="env-tag" :class="versions.prod.reliable ? 'env-tag-prod' : 'bg-line text-fg-2'">PROD</span>
              <span class="text-xs text-fg-3">生产环境</span>
              <span v-if="prodRunning === false" class="text-xs text-err ml-auto">容器未运行</span>
            </div>
            <template v-if="versions.prod.reliable">
              <div class="flex items-center gap-2 flex-wrap">
                <code class="mono text-accent">{{ versions.prod.shortCommit }}</code>
                <span v-if="versions.prod.publishStatus === 'degraded'" class="chip border-red-200 bg-red-50 text-err">该次发布构建失败</span>
              </div>
              <p class="text-[13px] text-fg mt-2 break-words">{{ versions.prod.message }}</p>
              <p v-if="versions.prod.date || versions.prod.publishedAt" class="text-xs text-fg-3 mt-1">
                <span v-if="versions.prod.date">提交于 {{ formatDate(versions.prod.date) }} · </span><span v-if="versions.prod.publishedAt">发布于 {{ formatDate(versions.prod.publishedAt) }}</span>
              </p>
              <p v-if="versions.prod.dirtyCount > 0" class="text-xs text-warn mt-1">
                <i class="ph ph-warning mr-1"></i>发布时工作区有 {{ versions.prod.dirtyCount }} 处未提交的改动
              </p>
              <p class="text-xs text-fg-3 mt-2 pt-2 border-t border-line-0">来源：{{ versions.prod.source }}</p>
            </template>
            <template v-else>
              <p class="text-[13px] font-medium text-fg-2" data-testid="prod-unknown">无法可靠取得 PROD 正在运行的版本</p>
              <p class="text-xs text-fg-3 mt-1">{{ versions.prod.reason }}</p>
            </template>
          </div>
        </div>
        <p class="text-xs text-fg-3 mt-3"><i class="ph ph-info mr-1"></i>{{ versionHint }}</p>
      </div>
    </section>

    <!-- ==================== 发布到生产环境 ==================== -->
    <section class="panel">
      <div class="panel-head">
        <div class="min-w-0">
          <h3 class="panel-title">发布到生产环境</h3>
          <p class="text-xs text-fg-3 mt-0.5">重新构建前端并重启生产容器，通常一分钟左右。结果以生产容器的日志为准，构建失败会显示原因。</p>
        </div>
        <button data-testid="publish-button" @click="askPublish" :disabled="publishBusy"
          class="btn btn-primary panel-head-side">
          <i v-if="publishBusy" class="ph ph-circle-notch animate-spin"></i>
          {{ publishStarting ? '正在发起…' : publishing ? '发布中…' : '发布到生产环境' }}
        </button>
      </div>
      <div class="p-4 space-y-3">
        <p v-if="publishError" data-testid="publish-error" class="notice notice-err"><i class="ph ph-warning-circle"></i><span>{{ publishError }}</span></p>
        <p v-if="publishStatusError" data-testid="publish-status-error" class="notice notice-warn"><i class="ph ph-warning"></i><span>读取发布状态失败：{{ publishStatusError }}</span></p>

        <!-- 发布记录：最新一条来自实时状态，其余来自记录接口 -->
        <div>
          <div class="flex items-center justify-between mb-2 gap-3">
            <h4 class="text-[13px] font-semibold text-fg">发布记录</h4>
            <span class="text-xs text-fg-3">{{ recordsTotal }} 条</span>
          </div>

          <div v-if="displayRecords.length" data-testid="publish-records" class="border border-line rounded-md overflow-hidden">
            <div v-for="rec in displayRecords" :key="rec.id" data-testid="publish-record" :data-status="rec.status" :data-id="rec.id"
              class="flex items-start gap-3 px-3.5 py-2.5 border-b border-line-0 last:border-b-0"
              :class="rec.status === 'building' ? 'bg-amber-50/40' : 'bg-panel'">
              <i class="text-base mt-0.5 shrink-0" :class="[PUBLISH_ICON[rec.status] || PUBLISH_ICON.unknown, PUBLISH_ICON_TONE[rec.status] || PUBLISH_ICON_TONE.unknown]"></i>
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="chip" :class="PUBLISH_TONE[rec.status] || PUBLISH_TONE.unknown">{{ publishStatusLabel(rec) }}</span>
                  <span class="text-xs text-fg-3 tabular-nums">{{ formatDate(rec.startedAt) }}</span>
                  <span v-if="typeof rec.durationMs === 'number'" class="text-xs text-fg-3">耗时 {{ formatDuration(rec.durationMs) }}</span>
                  <code v-if="rec.shortCommit" class="mono text-fg-3">{{ rec.shortCommit }}</code>
                </div>
                <p v-if="rec.commitMessage" class="text-[13px] text-fg-2 mt-1.5 break-words">{{ rec.commitMessage }}</p>
                <p v-if="rec.reason" class="text-xs mt-1 break-words" :class="needsAttention(rec) ? 'text-err' : 'text-fg-3'">{{ rec.reason }}</p>
                <p v-if="rec.detail" class="text-xs text-fg-3 mt-0.5 break-words">{{ rec.detail }}</p>
                <p v-if="rec.dirtyLabel" class="text-xs text-warn mt-0.5">{{ rec.dirtyLabel }}</p>
                <button v-if="rec.status === 'timeout' || rec.status === 'unknown'" data-testid="publish-recheck" :data-id="rec.id"
                  @click="recheckRecord(rec)" :disabled="recheckingId === rec.id" class="btn btn-sm mt-2">
                  {{ recheckingId === rec.id ? '检查中…' : '重新检查' }}
                </button>
              </div>
            </div>
          </div>
          <p v-else-if="recordsLoading" class="text-xs text-fg-3 py-3 text-center">读取中…</p>
          <!-- 没有读到发布记录：说明原因并可重试，不显示成“还没有发布记录”（TASK-11） -->
          <p v-else-if="recordsError && !records.length" class="text-xs text-err py-3 text-center" data-testid="publish-records-error" role="alert">
            发布记录没有读到：{{ reasonOf(recordsError) }}
            <button type="button" class="ml-1 text-accent hover:underline" @click="fetchRecords()">重试</button>
          </p>
          <p v-else class="text-xs text-fg-3 py-3 text-center">还没有发布记录</p>

          <button v-if="recordsTotal > records.length" data-testid="records-more" @click="fetchRecords(true)" :disabled="recordsLoading"
            class="btn btn-sm btn-ghost w-full mt-2">
            {{ recordsLoading ? '读取中…' : '加载更早的记录' }}
          </button>
        </div>
      </div>
    </section>

    <!-- ==================== 提交历史 ==================== -->
    <section class="panel">
      <div class="panel-head">
        <h3 class="panel-title">提交历史</h3>
        <span class="text-xs text-fg-3 shrink-0">{{ commitsQ ? `匹配 ${commitsTotal} 条` : `共 ${commitsTotal} 条` }}</span>
      </div>
      <div class="p-4">
        <div class="search-box mb-3">
          <i class="ph ph-magnifying-glass"></i>
          <input data-testid="commit-search" v-model="searchInput" placeholder="按提交说明搜索" class="input" />
          <button v-if="searchInput" data-testid="commit-search-clear" @click="searchInput = ''" title="清除搜索"
            class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2"><i class="ph ph-x"></i></button>
        </div>

        <div v-if="commits.length" class="border border-line rounded-md overflow-hidden">
          <div v-for="c in commits" :key="c.commit || c.hash" data-testid="commit-row" :data-hash="c.hash"
            class="group flex items-center gap-3 px-3.5 py-2.5 border-b border-line-0 last:border-b-0 transition-colors"
            :class="c.current ? 'bg-accent-tint' : 'hover:bg-stone-50'">
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2">
                <code class="mono" :class="c.current ? 'text-accent' : 'text-fg-2'">{{ c.hash }}</code>
                <span v-if="c.current" class="chip border-accent-soft bg-accent-soft text-accent">当前</span>
              </div>
              <p class="text-[13px] text-fg mt-1 break-words">{{ c.message }}</p>
              <p class="text-xs text-fg-3 mt-0.5">{{ formatDate(c.date) }}<template v-if="c.author"> · {{ c.author }}</template></p>
            </div>
            <button v-if="!c.current" data-testid="rollback-button" :data-hash="c.hash" @click="askCheckout(c)" :disabled="gitLoading"
              class="btn btn-sm shrink-0 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100">
              整体回退
            </button>
          </div>
        </div>
        <div v-else-if="!gitLoading" class="empty">
          <i class="ph ph-git-commit"></i>
          <p class="empty-title">{{ commitsError ? '读取提交历史失败' : commitsQ ? `没有匹配"${commitsQ}"的提交` : '暂无提交记录' }}</p>
          <p>{{ commitsError ? commitsError : commitsQ ? '换一个关键词试试' : '通过对话创建页面后会自动记录代码版本' }}</p>
        </div>

        <div v-if="commitsTotal > commitsLimit" class="flex items-center justify-between mt-3 text-xs text-fg-2">
          <button data-testid="commits-prev" @click="changeCommitsPage(-1)" :disabled="commitsOffset === 0 || gitLoading" class="btn btn-sm">上一页</button>
          <span data-testid="commits-page" class="tabular-nums">第 {{ commitsPage }} / {{ commitsPages }} 页</span>
          <button data-testid="commits-next" @click="changeCommitsPage(1)" :disabled="commitsOffset + commitsLimit >= commitsTotal || gitLoading" class="btn btn-sm">下一页</button>
        </div>

        <p class="text-xs text-fg-3 mt-3">
          <i class="ph ph-info mr-1"></i>所有应用共用同一个代码仓库：回退是整体回退，会影响全部应用，不支持只回退单个项目。回退只改变 DEV 的代码，PROD 要重新发布后才会变化。
        </p>
      </div>
    </section>

    <!-- ==================== 整体回退的双重确认 ==================== -->
    <Teleport to="body">
      <div v-if="rollback.step" data-testid="rollback-dialog" :data-step="rollback.step" class="fixed inset-0 z-[110] flex items-center justify-center p-4">
        <!-- 遮罩放在确认框同一个容器里，不能用 .modal-backdrop（它带 z-[100]）：那会盖在确认框上面，按钮点不到 ——
             点“继续”“确认整体回退”都落在了遮罩上，确认框直接被关掉（TASK-12 在真实浏览器里用鼠标点过才发现；
             与设置、删除应用、新建项目的对话框写法一致：遮罩不带层级，确认框排在它后面） -->
        <div class="absolute inset-0 bg-black/60" @click="closeRollback"></div>
        <div class="modal w-full max-w-md animate-fade-in-up">
          <!-- 第一步：说明影响范围 -->
          <template v-if="rollback.step === 1">
            <div class="px-5 pt-5 pb-4">
              <div class="flex items-center gap-2.5 mb-3">
                <span class="inline-flex items-center justify-center w-8 h-8 rounded-md bg-amber-50 text-warn shrink-0"><i class="ph ph-warning text-lg"></i></span>
                <h4 class="text-[15px] font-semibold text-fg">整体回退到 {{ rollback.hash }}？</h4>
              </div>
              <p class="text-[13px] text-fg-2 break-words">{{ rollback.message }}</p>

              <!-- 这次回退的影响范围：打开时先算出来给用户看；确认时把它带的 token 一起提交（TASK-12） -->
              <p v-if="rollback.planLoading" class="text-xs text-fg-3 mt-3" data-testid="rollback-plan-loading">正在计算这次回退的影响范围…</p>
              <div v-else-if="rollback.planError" class="notice notice-err mt-2 !text-[12px]" data-testid="rollback-plan-error">
                <i class="ph ph-warning-circle"></i><span>影响范围没有读到：{{ rollback.planError }}</span>
                <button type="button" class="btn btn-sm ml-2 shrink-0" @click="loadRollbackPlan">重试</button>
              </div>
              <div v-else-if="rollback.plan && !rollback.plan.ok" class="notice notice-warn mt-2 !text-[12px]" data-testid="rollback-plan-blocked">
                <i class="ph ph-warning"></i><span>现在不能回退到这个版本：{{ (rollback.plan.reasons || []).join('；') }}</span>
              </div>
              <ul v-else-if="rollback.plan" class="mt-3 space-y-1.5 text-xs text-fg-2 list-disc pl-4 leading-5" data-testid="rollback-plan">
                <li data-testid="rollback-plan-files">还原 {{ rollback.plan.will.restoreCount }} 个文件，移除这个版本之后新增的 {{ rollback.plan.will.removeCount }} 个受版本管理的文件。
                  <span v-if="rollback.plan.will.restore.length || rollback.plan.will.remove.length" class="text-fg-3 break-all">{{ planExamples([...rollback.plan.will.restore, ...rollback.plan.will.remove]) }}</span></li>
                <li v-if="rollback.plan.will.unregister.length" data-testid="rollback-plan-unregister">控制台里撤销 {{ rollback.plan.will.unregister.length }} 个应用的登记（这个版本的代码里已经没有它们）：{{ planTitles(rollback.plan.will.unregister) }}。</li>
                <li v-if="rollback.plan.will.restorePages.length" data-testid="rollback-plan-restore-pages">补回 {{ rollback.plan.will.restorePages.length }} 个应用的登记（这个版本的代码里有、控制台里没有）：{{ planTitles(rollback.plan.will.restorePages) }}。</li>
                <li v-if="rollback.plan.keep.keptStale && rollback.plan.keep.keptStale.length">这些应用的代码在这个版本里已经找不到，但仍有智创会话依赖，登记保留不动：{{ planTitles(rollback.plan.keep.keptStale) }}。</li>
                <li v-if="rollback.plan.keep.protectedCount || rollback.plan.keep.ignoredCount" data-testid="rollback-plan-keep">保持现状、不参与回退的文件 {{ rollback.plan.keep.protectedCount + rollback.plan.keep.ignoredCount }} 个（业务数据、上传文件、密钥、环境配置等）。
                  <span class="text-fg-3 break-all">{{ planExamples([...rollback.plan.keep.protected.map(p => p.path), ...rollback.plan.keep.ignored]) }}</span></li>
                <li v-for="w in rollback.plan.warnings" :key="w" data-testid="rollback-plan-warning">{{ w }}</li>
              </ul>

              <ul class="mt-3 space-y-1.5 text-xs text-fg-2 list-disc pl-4 leading-5">
                <li>所有应用共用同一个代码仓库，这是<b class="text-fg">整体回退</b>，会影响全部应用（不支持只回退单个项目）。</li>
                <li>只回退 DEV 的代码，开发环境会自动重启；PROD 不变，要重新发布后才会变化。</li>
                <li>回退前的代码会先自动保存成一个提交，并另记一个恢复点；已有的历史版本不会被删除。</li>
                <li>这个版本里已有的文件会还原成当时的内容；这个版本之后新增的、受版本管理的文件会被移除。业务数据、上传文件、密钥和配置保持现状。</li>
              </ul>
            </div>
            <div class="grid grid-cols-2 border-t border-line">
              <button data-testid="rollback-cancel" @click="closeRollback" class="btn btn-ghost rounded-none h-12">取消</button>
              <button data-testid="rollback-next" @click="rollback.step = 2" :disabled="!canContinue" class="btn rounded-none h-12 text-warn border-l border-line bg-amber-50/60 hover:bg-amber-50">继续</button>
            </div>
          </template>

          <!-- 第二步：再次确认 -->
          <template v-else>
            <div class="px-5 pt-5 pb-4">
              <div class="flex items-center gap-2.5 mb-3">
                <span class="inline-flex items-center justify-center w-8 h-8 rounded-md bg-red-50 text-err shrink-0"><i class="ph ph-warning-circle text-lg"></i></span>
                <h4 class="text-[15px] font-semibold text-fg">再次确认</h4>
              </div>
              <p class="text-[13px] text-fg-2">即将把<b class="text-fg">全部应用</b>的代码回退到 <code class="mono text-accent">{{ rollback.hash }}</code>：</p>
              <p class="text-[13px] text-fg-2 mt-1 break-words">{{ rollback.message }}</p>
              <p class="text-xs text-fg-3 mt-3">这个操作会影响所有应用，并且只对 DEV 生效。确定要继续吗？</p>
            </div>
            <div class="grid grid-cols-2 border-t border-line">
              <button data-testid="rollback-cancel" @click="closeRollback" class="btn btn-ghost rounded-none h-12">取消</button>
              <button data-testid="rollback-confirm" @click="confirmRollback" :disabled="gitLoading"
                class="btn btn-danger rounded-none h-12 border-l border-line hover:bg-red-50 hover:border-red-200">
                {{ gitLoading ? '回退中…' : '确认整体回退' }}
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
import { stamp } from '../../utils/datetime'
import { request, reasonOf } from '../../utils/api'

const props = defineProps({ visible: Boolean })
const API = ''

// ---- 发布状态：与项目页的"发布"按钮共用同一份数据、同一条实时连接 ----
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
  if (!prod.reliable) return 'border-line'
  return prod.publishStatus === 'degraded' ? 'border-red-200' : 'border-line'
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
// plan 是服务端算出来的这次回退的影响范围（GET /api/git/rollback-plan），带着一个 token：确认时提交回去，
// 服务端重新计算一遍，和用户刚才看到的不一致就拒绝。planError：影响范围没有读到的原因
const rollback = ref({ step: 0, hash: '', commit: '', message: '', plan: null, planLoading: false, planError: '' })

// 影响范围里最多列出几个文件名；其余只给数量
const planExamples = (list) => {
  const names = (list || []).filter(Boolean)
  if (!names.length) return ''
  const shown = names.slice(0, 4).map((p) => p.split('/').pop()).join('、')
  return names.length > 4 ? `${shown} 等 ${names.length} 个` : shown
}
const planTitles = (items) => (items || []).map((x) => x.title || x.route || x.id).join('、')

// 影响范围读到、并且现在可以回退，才能进入下一步
const canContinue = computed(() => !rollback.value.planLoading && !rollback.value.planError && !!rollback.value.plan && rollback.value.plan.ok === true && !!rollback.value.token)

function askCheckout(c) {
  rollback.value = { step: 1, hash: c.hash, commit: c.commit || c.hash, message: c.message, plan: null, planLoading: true, planError: '', token: '' }
  loadRollbackPlan()
}

/** 读取这次回退的影响范围。对话框已经关掉时不再写入 */
async function loadRollbackPlan() {
  const target = rollback.value
  if (!target.commit || !target.step) return
  rollback.value = { ...target, planLoading: true, planError: '' }
  try {
    const r = await fetch(`${API}/api/git/rollback-plan?hash=${encodeURIComponent(target.commit)}`)
    const d = await r.json().catch(() => ({}))
    if (!r.ok || !d.success || !d.data) throw new Error((d && d.error) || `请求失败（HTTP ${r.status}）`)
    if (!rollback.value.step || rollback.value.commit !== target.commit) return
    rollback.value = { ...rollback.value, plan: d.data, token: d.data.token || '', planLoading: false }
  } catch (e) {
    if (!rollback.value.step || rollback.value.commit !== target.commit) return
    rollback.value = { ...rollback.value, planLoading: false, planError: (e && e.message) || '网络错误' }
  }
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
    // token：用户刚看到的影响范围里带的那个。这期间代码或应用登记有了变化的话，服务端会拒绝并说明原因
    const r = await fetch(`${API}/api/git/checkout`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: target.commit, token: target.token })
    })
    const d = await r.json()
    if (d.success && d.data && d.data.success !== false) {
      const done = []
      const regs = d.data.registrations || {}
      if (regs.unregistered || regs.restored) done.push(`应用登记撤销 ${regs.unregistered || 0} 个、补回 ${regs.restored || 0} 个`)
      const restore = d.data.restorePoint && d.data.restorePoint.commit ? `，恢复点 ${d.data.restorePoint.commit}` : ''
      // 预览容器重启没有成功时如实说明：预览里可能还是回退之前的代码，依赖清单有变化时也没有重新安装
      const dev = d.data.devRestart === 'failed' ? 'DEV 预览服务没有自动重启成功，请手动重启' : 'DEV 应用正在重启'
      gitMessage.value = `已整体回退到 ${target.hash}（新提交 ${d.data.commitHash || ''}${restore}）${done.length ? `，${done.join('；')}` : ''}。${dev}；PROD 没有变化，需要重新发布。`
      gitMessageError.value = false
    } else {
      // 回退中途失败时，服务端会带回“有没有恢复到回退之前”：如实显示
      let after = ''
      if (d.rolledBack === false) after = `。没有完全恢复到回退之前的状态${d.rollbackNote ? `：${d.rollbackNote}` : ''}`
      else if (d.rolledBack === true) after = '。已经恢复到回退之前的状态，代码和登记都没有变化'
      gitMessage.value = `回退失败: ${(d.data && d.data.error) || d.error || '未知错误'}${after}`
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
// 最近一次没有读到发布记录的原因（见 utils/api.js）：界面上说明原因并可重试，不显示成“还没有发布记录”（TASK-11）
const recordsError = ref(null)
const recheckingId = ref('')
let recordsSeq = 0

async function fetchRecords(more = false) {
  const seq = ++recordsSeq
  const offset = more ? records.value.length : 0
  recordsLoading.value = true
  const params = new URLSearchParams({ limit: String(recordsLimit), offset: String(offset) })
  const res = await request(`${API}/api/publish/records?${params.toString()}`)
  if (seq !== recordsSeq) return
  recordsLoading.value = false
  if (!res.ok) { recordsError.value = res; return }
  recordsError.value = null
  const page = Array.isArray(res.data) ? res.data : []
  // 翻页时按 id 去重，避免与已经加载的记录重复
  records.value = more ? [...records.value, ...page.filter(x => !records.value.some(y => y.id === x.id))] : page
  recordsTotal.value = typeof res.raw.total === 'number' ? res.raw.total : records.value.length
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
  // 页面不可见时不轮询发布状态；变为可见时读取一次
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
  return stamp(d)
}

onUnmounted(() => {
  clearTimeout(searchTimer)
  searchTimer = null
  closePublish()
})
</script>
