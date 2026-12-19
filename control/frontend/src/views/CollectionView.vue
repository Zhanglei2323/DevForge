<template>
  <div class="absolute inset-0 w-full h-full overflow-y-auto pb-32">
    <!-- Elegant Header -->
    <div class="max-w-7xl mx-auto px-6 pt-5 sm:pt-12 pb-8 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-6">
      <div>
        <h1 class="text-3xl font-serif font-semibold tracking-tight text-ink-900">交互集合</h1>
        <p class="text-ink-500 mt-2 font-medium">所有的分身与页面，皆陈列于此。</p>
      </div>

      <!-- Status Pills -->
      <div class="flex items-center gap-2 flex-wrap">
        <!-- Dev Status -->
        <div class="flex items-center gap-1.5 bg-paper px-2 py-1.5 rounded-full border border-stone-200 shadow-subtle">
          <div class="flex items-center gap-2 px-3 py-1 bg-surface rounded-full">
            <div class="w-2 h-2 rounded-full" :class="statusDotClass"></div>
            <span class="text-xs font-medium text-ink-800">DEV {{ statusLabel }}</span>
          </div>
          <div class="flex gap-0.5 px-1">
            <button @click="doAction('start')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-full transition-colors" title="启动开发">
              <i class="ph-fill ph-play text-sm"></i>
            </button>
            <button @click="doAction('stop')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors" title="停止开发">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
            <button @click="doAction('restart')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors" title="重启开发">
              <i class="ph-bold ph-arrows-clockwise text-sm"></i>
            </button>
          </div>
        </div>

        <!-- Prod Status & Publish -->
        <div class="flex items-center gap-1.5 bg-paper px-2 py-1.5 rounded-full border border-stone-200 shadow-subtle">
          <div class="flex items-center gap-2 px-3 py-1 bg-surface rounded-full">
            <div class="w-2 h-2 rounded-full" :class="prodDotClass"></div>
            <span class="text-xs font-medium text-ink-800">PROD {{ prodLabel }}</span>
          </div>
          <div class="flex gap-0.5 px-1">
            <button @click="publishToProd" class="h-7 flex items-center gap-1.5 px-3 text-xs font-medium rounded-full transition-colors" :class="prodStatus === 'publishing' ? 'text-amber-600 bg-amber-50 cursor-wait' : 'text-brand-600 hover:bg-brand-50'" :disabled="prodStatus === 'publishing'" title="构建并发布到生产环境">
              <i class="text-sm" :class="prodStatus === 'publishing' ? 'ph ph-circle-notch animate-spin' : 'ph-bold ph-rocket-launch'"></i>
              <span>{{ prodStatus === 'publishing' ? '发布中...' : '发布' }}</span>
            </button>
            <button @click="doProdAction('stop')" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors" title="停止生产">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Page Cards -->
    <div class="max-w-7xl mx-auto px-6">
      <div v-if="pages.length">
        <!-- View toggle -->
        <div class="flex items-center justify-end mb-3">
          <button @click="forceViewMode = forceViewMode === 'compact' ? 'card' : 'compact'"
            class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-700 hover:bg-stone-100 rounded-full transition-colors"
            :title="isCompact ? '切换卡片视图' : '切换紧凑视图'">
            <i :class="isCompact ? 'ph ph-squares-four' : 'ph ph-list'"></i>
          </button>
        </div>

        <!-- Card View -->
        <div v-if="!isCompact" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          <PageCard v-for="p in pages" :key="p.id" :page="p" :prodAvailable="!!appProdBaseUrl" @open="openPage" @openProd="openProdPage" @delete="deletePage" @preview="previewPage" @cocreate="startCoCreate" @pwaSettings="openPwaSettings" @exportPage="handleExportPage" @shellDebug="openShellDebug" />
        </div>

        <!-- Compact List View -->
        <div v-else class="bg-paper border border-stone-200 rounded-2xl overflow-hidden divide-y divide-stone-100">
          <div v-for="p in pages" :key="p.id"
            @click="previewPage(p)"
            class="flex items-center gap-3 px-4 py-3 hover:bg-surface/60 transition-colors cursor-pointer group">
            <div class="w-2 h-2 rounded-full shrink-0" :class="p.status === 'active' ? 'bg-emerald-500' : p.status === 'building' ? 'bg-brand-500 animate-pulse' : 'bg-stone-300'"></div>
            <span class="font-medium text-sm text-ink-900 truncate flex-1">{{ p.title }}</span>
            <span class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100 shrink-0 hidden sm:inline">{{ p.route_path }}</span>
            <div class="flex gap-0.5 shrink-0">
              <button @click.stop="startCoCreate(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-violet-500 transition-colors" title="智创会议">
                <i class="ph ph-users-three text-sm"></i>
              </button>
              <button @click.stop="openPwaSettings(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-500 transition-colors" title="PWA 设置">
                <i class="ph ph-device-mobile text-sm"></i>
              </button>
              <button @click.stop="openShellDebug(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-purple-500 transition-colors" title="Shell 调试">
                <i class="ph ph-desktop-tower text-sm"></i>
              </button>
              <button @click.stop="handleExportPage(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-blue-500 transition-colors" title="导出为独立容器">
                <i class="ph ph-package text-sm"></i>
              </button>
              <button @click.stop="openPage(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 transition-colors" title="新窗口打开（开发）">
                <i class="ph ph-arrow-up-right text-sm"></i>
              </button>
              <button v-if="appProdBaseUrl" @click.stop="openProdPage(p)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-emerald-600 transition-colors" title="新窗口打开（生产）">
                <i class="ph ph-rocket-launch text-sm"></i>
              </button>
              <button @click.stop="deletePage(p.id)" class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-red-500 transition-colors" title="删除">
                <i class="ph ph-trash text-sm"></i>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Empty State -->
      <div v-else class="flex flex-col items-center justify-center py-32 text-ink-400 text-center">
        <div class="w-20 h-20 bg-stone-100 rounded-full flex items-center justify-center mb-6">
          <i class="ph ph-wind text-4xl text-ink-300"></i>
        </div>
        <h3 class="font-serif text-xl font-medium text-ink-800 mb-2">此处空空如也</h3>
        <p class="text-ink-500">前往对话面板，召唤 AI 替你生成新的页面吧。</p>
      </div>
    </div>

    <!-- Exported Containers -->
    <div v-if="exports.length" class="max-w-7xl mx-auto px-6 mt-12">
      <div class="flex items-center gap-3 mb-4">
        <i class="ph ph-package text-xl text-blue-500"></i>
        <h2 class="font-serif text-xl font-semibold text-ink-900">已导出容器</h2>
        <span class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ exports.length }}</span>
        <button @click="fetchExports" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-ink-700 hover:bg-stone-100 rounded-full transition-colors" title="刷新">
          <i class="ph ph-arrows-clockwise text-sm"></i>
        </button>
      </div>
      <div class="space-y-2">
        <div v-for="exp in exports" :key="exp.id" class="flex items-center gap-4 p-4 bg-paper border border-stone-200 rounded-2xl hover:border-stone-300 transition-colors group">
          <div class="w-2.5 h-2.5 rounded-full shrink-0" :class="exp.status === 'running' ? 'bg-emerald-500' : exp.status === 'building' ? 'bg-amber-500 animate-pulse' : exp.status === 'failed' ? 'bg-red-500' : 'bg-stone-300'"></div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-medium text-sm text-ink-900 truncate">{{ exp.page_title }}</span>
              <span v-if="exp.subdomain && exportDomainCache" class="text-xs font-mono text-blue-500 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">{{ exp.subdomain }}.{{ exportDomainCache }}</span>
              <span v-else class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100">:{{ exp.port }}</span>
              <span v-if="exp.db_type" class="text-[10px] px-1.5 py-0.5 rounded border font-medium" :class="exp.db_type === 'supabase' ? 'text-violet-600 bg-violet-50 border-violet-200' : 'text-stone-500 bg-stone-50 border-stone-200'">{{ exp.db_type === 'supabase' ? 'Supabase' : 'SQLite' }}</span>
              <span v-if="exp.multi_user_auth" class="text-[10px] px-1.5 py-0.5 bg-teal-50 text-teal-600 rounded border border-teal-200 font-medium">多用户</span>
              <span v-if="exp.status === 'building'" class="text-[10px] px-2 py-0.5 bg-amber-50 text-amber-600 rounded-full font-medium">构建中...</span>
              <span v-if="exp.status === 'failed'" class="text-[10px] px-2 py-0.5 bg-red-50 text-red-600 rounded-full font-medium">失败</span>
            </div>
            <p v-if="exp.status === 'running'" class="text-xs text-ink-400 mt-0.5">
              <span class="text-ink-500">凭证:</span> {{ exp.auth_username }} / {{ exp.auth_password }}
            </p>
            <p v-if="exp.error_message" class="text-xs text-red-500 mt-0.5 truncate">{{ exp.error_message }}</p>
          </div>
          <div class="flex gap-1 shrink-0">
            <button v-if="exp.status === 'running' || exp.status === 'stopped'" @click="syncExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-blue-600 hover:bg-blue-50 transition-colors" title="同步更新">
              <i class="ph ph-arrows-clockwise text-sm"></i>
            </button>
            <button v-if="exp.status === 'running'" @click="openExport(exp)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 transition-colors" title="打开">
              <i class="ph ph-arrow-up-right text-sm"></i>
            </button>
            <button v-if="exp.status === 'running'" @click="stopExportContainer(exp.id)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-amber-600 hover:bg-amber-50 transition-colors" title="停止">
              <i class="ph-fill ph-stop text-sm"></i>
            </button>
            <button v-if="exp.status === 'stopped'" @click="startExportContainer(exp.id)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-emerald-600 hover:bg-emerald-50 transition-colors" title="启动">
              <i class="ph-fill ph-play text-sm"></i>
            </button>
            <button v-if="exp.status === 'failed'" @click="retryExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 transition-colors" title="继续导出">
              <i class="ph ph-arrow-clockwise text-sm"></i>
            </button>
            <button @click="deleteExportContainer(exp.id, exp.page_title)" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-400 hover:text-red-500 hover:bg-red-50 transition-colors" title="删除">
              <i class="ph ph-trash text-sm"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- File Editor -->
    <div class="max-w-7xl mx-auto px-6 mt-12 mb-8">
      <div class="flex items-center gap-3 mb-4">
        <i class="ph ph-folder-open text-xl text-ink-500"></i>
        <h2 class="font-serif text-xl font-semibold text-ink-900">文件系统</h2>
      </div>
      <FileEditorPanel />
    </div>

    <!-- Preview Drawer Backdrop -->
    <Teleport to="body">
      <Transition name="drawer-backdrop">
        <div
          v-if="previewVisible"
          class="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100]"
          @click="closePreview"
        ></div>
      </Transition>

      <!-- Preview Drawer -->
      <Transition name="drawer">
        <div
          v-if="previewVisible"
          class="fixed inset-x-0 bottom-0 z-[101] flex flex-col bg-paper rounded-t-2xl shadow-2xl"
          style="height: 85vh; max-height: 85vh;"
        >
          <!-- Drawer Handle -->
          <div class="flex items-center justify-center pt-3 pb-1 cursor-grab" @click="closePreview">
            <div class="w-10 h-1 bg-stone-300 rounded-full"></div>
          </div>

          <!-- Drawer Header -->
          <div class="flex items-center justify-between px-5 pb-3 border-b border-stone-200">
            <div class="flex items-center gap-3 min-w-0">
              <h3 class="font-serif font-semibold text-ink-900 text-lg truncate">{{ previewTitle }}</h3>
              <span class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100 shrink-0">{{ previewRoute }}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0 ml-3">
              <button
                @click="toggleDebug"
                class="w-8 h-8 rounded-full flex items-center justify-center transition-colors"
                :class="debugMode ? 'text-amber-500 bg-amber-50' : 'text-ink-500 hover:text-brand-600 hover:bg-brand-50'"
                title="调试模式"
              >
                <i class="ph ph-bug text-lg"></i>
              </button>
              <button
                @click="openPreviewInNewWindow"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
                title="新窗口打开"
              >
                <i class="ph ph-arrow-up-right text-lg"></i>
              </button>
              <button
                @click="refreshPreview"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-brand-600 hover:bg-brand-50 transition-colors"
                title="刷新"
              >
                <i class="ph ph-arrows-clockwise text-lg"></i>
              </button>
              <button
                @click="closePreview"
                class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-ink-900 hover:bg-stone-100 transition-colors"
                title="关闭"
              >
                <i class="ph ph-x text-lg"></i>
              </button>
            </div>
          </div>

          <!-- Iframe -->
          <div class="flex-1 min-h-0 relative">
            <div v-if="iframeLoading" class="absolute inset-0 flex items-center justify-center bg-surface">
              <div class="flex flex-col items-center gap-3 text-ink-400">
                <i class="ph ph-circle-notch text-3xl animate-spin"></i>
                <span class="text-sm">加载中...</span>
              </div>
            </div>
            <iframe
              v-if="previewUrl"
              ref="iframeRef"
              :src="previewUrl"
              class="w-full h-full border-0"
              @load="iframeLoading = false"
            ></iframe>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- PWA Settings Modal -->
    <Teleport to="body">
      <Transition name="drawer-backdrop">
        <div v-if="pwaModalVisible" class="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100]" @click="pwaModalVisible = false"></div>
      </Transition>
      <Transition name="drawer">
        <div v-if="pwaModalVisible" class="fixed inset-x-0 bottom-0 z-[101] flex flex-col bg-paper rounded-t-2xl shadow-2xl" style="max-height: 80vh;">
          <div class="flex items-center justify-center pt-3 pb-1 cursor-grab" @click="pwaModalVisible = false">
            <div class="w-10 h-1 bg-stone-300 rounded-full"></div>
          </div>
          <div class="flex items-center justify-between px-5 pb-3 border-b border-stone-200">
            <div class="flex items-center gap-2">
              <i class="ph ph-device-mobile text-lg text-brand-600"></i>
              <h3 class="font-serif font-semibold text-ink-900">PWA 设置</h3>
              <span class="text-xs font-mono text-ink-400 bg-surface px-2 py-0.5 rounded border border-stone-100">{{ pwaPage?.route_path }}</span>
            </div>
            <button @click="pwaModalVisible = false" class="w-8 h-8 rounded-full flex items-center justify-center text-ink-500 hover:text-ink-900 hover:bg-stone-100 transition-colors">
              <i class="ph ph-x text-lg"></i>
            </button>
          </div>
          <div class="overflow-y-auto p-5 space-y-6">
            <!-- Icon Upload -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">应用图标</label>
              <div class="flex items-center gap-4">
                <div class="w-16 h-16 rounded-2xl bg-surface border border-stone-200 flex items-center justify-center overflow-hidden shrink-0">
                  <img v-if="pwaForm.iconPreview" :src="pwaForm.iconPreview" class="w-full h-full object-cover" />
                  <i v-else class="ph ph-image text-2xl text-ink-300"></i>
                </div>
                <div class="flex flex-col gap-2">
                  <label class="flex items-center gap-2 px-4 py-2 rounded-full bg-surface border border-stone-200 text-sm font-medium text-ink-700 hover:bg-paper hover:border-stone-300 cursor-pointer transition-colors">
                    <i class="ph ph-upload-simple"></i>
                    <span>上传图标</span>
                    <input type="file" accept="image/*" class="hidden" @change="handlePwaIconUpload" />
                  </label>
                  <p class="text-xs text-ink-400">建议 512x512 正方形 PNG</p>
                </div>
              </div>
            </div>

            <!-- App Name -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">应用名称</label>
              <input v-model="pwaForm.name" type="text" placeholder="安装后显示的名称" class="w-full px-3 py-2 text-sm border border-stone-200 rounded-xl outline-none focus:border-brand-400 transition-colors" />
            </div>

            <!-- Theme Color -->
            <div>
              <label class="text-sm font-medium text-ink-700 mb-2 block">主题色</label>
              <div class="flex items-center gap-3">
                <input v-model="pwaForm.themeColor" type="color" class="w-10 h-10 rounded-xl border border-stone-200 cursor-pointer p-0.5" />
                <input v-model="pwaForm.themeColor" type="text" placeholder="#667eea" class="flex-1 px-3 py-2 text-sm border border-stone-200 rounded-xl outline-none focus:border-brand-400 font-mono transition-colors" />
              </div>
            </div>

            <!-- Save Button -->
            <div class="flex gap-3 pt-2">
              <button @click="savePwaSettings" :disabled="pwaSaving" class="flex-1 py-2.5 bg-ink-900 text-white text-sm font-medium rounded-xl hover:bg-ink-800 transition-colors disabled:opacity-50">
                {{ pwaSaving ? '保存中...' : '保存设置' }}
              </button>
              <button v-if="pwaForm.iconPreview" @click="removePwaIcon" class="px-4 py-2.5 text-sm font-medium text-red-600 bg-red-50 rounded-xl hover:bg-red-100 transition-colors">
                移除图标
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Export Modal -->
    <ExportModal
      :page="exportModalPage"
      :visible="exportModalVisible"
      :exportDomain="exportDomainCache"
      @close="exportModalVisible = false"
      @export="doExport"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import PageCard from '../components/PageCard.vue'
import FileEditorPanel from '../components/FileEditorPanel.vue'
import ExportModal from '../components/ExportModal.vue'

const router = useRouter()
const API = ''
const pages = ref([])
const appStatus = ref('stopped')
const prodStatus = ref('stopped')
const appBaseUrl = ref('')
const appProdBaseUrl = ref('')
const shellDebugBaseUrl = ref('')
const forceViewMode = ref(null) // null = auto, 'card' | 'compact'
let timer = null

const COMPACT_THRESHOLD = 6
const isCompact = computed(() => {
  if (forceViewMode.value) return forceViewMode.value === 'compact'
  return pages.value.length > COMPACT_THRESHOLD
})

const statusDotClass = computed(() => {
  if (appStatus.value === 'running') return 'bg-emerald-500'
  if (appStatus.value === 'restarting') return 'bg-brand-500 animate-pulse'
  return 'bg-ink-300'
})

const statusLabel = computed(() => {
  if (appStatus.value === 'running') return '运行中'
  if (appStatus.value === 'restarting') return '重启中...'
  return '已停止'
})

const prodDotClass = computed(() => {
  if (prodStatus.value === 'running') return 'bg-emerald-500'
  if (prodStatus.value === 'publishing') return 'bg-amber-500 animate-pulse'
  return 'bg-ink-300'
})

const prodLabel = computed(() => {
  if (prodStatus.value === 'running') return '运行中'
  if (prodStatus.value === 'publishing') return '发布中...'
  return '已停止'
})

async function fetchConfig() {
  try {
    const r = await fetch(`${API}/api/config`)
    const d = await r.json()
    appBaseUrl.value = d.appExternalUrl || `http://${location.hostname}:5174`
    appProdBaseUrl.value = d.appProdExternalUrl || ''
  } catch {
    appBaseUrl.value = `http://${location.hostname}:5174`
    appProdBaseUrl.value = ''
  }
  // 获取 shell debug 域名
  try {
    const r = await fetch(`${API}/api/shell/config`)
    const d = await r.json()
    if (d.config?.debugHost) {
      const proto = location.protocol
      shellDebugBaseUrl.value = `${proto}//${d.config.debugHost}`
    }
  } catch {}
}

async function fetchPages() {
  try {
    const r = await fetch(`${API}/api/pages`)
    const d = await r.json()
    if (d.success) pages.value = d.data
  } catch {}
}

async function fetchStatus() {
  try {
    const r = await fetch(`${API}/api/app/status`)
    const d = await r.json()
    if (d.success) appStatus.value = d.data.frontend.running ? 'running' : 'stopped'
  } catch {}
}

async function fetchProdStatus() {
  try {
    const r = await fetch(`${API}/api/app-prod/status`)
    const d = await r.json()
    if (d.success) {
      prodStatus.value = d.data.running ? 'running' : 'stopped'
    }
  } catch {}
}

async function doAction(action) {
  if (action === 'restart') appStatus.value = 'restarting'
  await fetch(`${API}/api/app/${action}`, { method: 'POST' })
  setTimeout(fetchStatus, 2000)
}

async function doProdAction(action) {
  await fetch(`${API}/api/app-prod/${action}`, { method: 'POST' })
  setTimeout(fetchProdStatus, 2000)
}

async function publishToProd() {
  if (prodStatus.value === 'publishing') return
  if (!confirm('确认发布到生产环境？将重新构建前端并重启生产容器。')) return
  prodStatus.value = 'publishing'
  try {
    await fetch(`${API}/api/app-prod/restart`, { method: 'POST' })
    // API 返回说明 docker restart 已完成，直接刷新状态
    prodStatus.value = 'stopped'
    fetchProdStatus()
  } catch {
    prodStatus.value = 'stopped'
  }
}

function openPage(p) {
  window.open(`${appBaseUrl.value}${p.route_path}`, '_blank')
}

function openProdPage(p) {
  if (!appProdBaseUrl.value) {
    alert('生产环境地址未配置 (APP_PROD_EXTERNAL_URL)')
    return
  }
  window.open(`${appProdBaseUrl.value}${p.route_path}`, '_blank')
}

function openShellDebug(p) {
  if (shellDebugBaseUrl.value) {
    window.open(`${shellDebugBaseUrl.value}${p.route_path}`, '_blank')
  } else {
    alert('Shell 调试域名未配置 (SHELL_DEBUG_HOST)')
  }
}

async function deletePage(id) {
  if (!confirm('确定删除？')) return
  await fetch(`${API}/api/pages/${id}`, { method: 'DELETE' })
  fetchPages()
}

function startCoCreate(page) {
  router.push({ path: '/cocreate', query: { pageId: page.id } })
}

// ---- Preview Drawer ----
const previewVisible = ref(false)
const previewUrl = ref('')
const previewTitle = ref('')
const previewRoute = ref('')
const iframeLoading = ref(false)
const iframeRef = ref(null)
const debugMode = ref(false)

function previewPage(p) {
  previewTitle.value = p.title
  previewRoute.value = p.route_path
  let url = `${appBaseUrl.value}${p.route_path}`
  if (debugMode.value) {
    const u = new URL(url)
    u.searchParams.set('debug', '1')
    url = u.toString()
  }
  previewUrl.value = url
  iframeLoading.value = true
  previewVisible.value = true
}

function closePreview() {
  previewVisible.value = false
  previewUrl.value = ''
}

function openPreviewInNewWindow() {
  if (previewUrl.value) {
    window.open(previewUrl.value, '_blank')
  }
}

function refreshPreview() {
  if (iframeRef.value) {
    iframeLoading.value = true
    iframeRef.value.src = previewUrl.value
  }
}

function toggleDebug() {
  debugMode.value = !debugMode.value
  if (!previewUrl.value) return
  const u = new URL(previewUrl.value)
  if (debugMode.value) {
    u.searchParams.set('debug', '1')
  } else {
    u.searchParams.delete('debug')
  }
  previewUrl.value = u.toString()
  if (iframeRef.value) {
    iframeLoading.value = true
    iframeRef.value.src = previewUrl.value
  }
}

// ---- Exported Containers ----
const exports = ref([])
const exportDomainCache = ref('')

async function fetchExports() {
  try {
    const [r, dr] = await Promise.all([
      fetch(`${API}/api/exports`),
      fetch(`${API}/api/settings/export-domain`)
    ])
    const d = await r.json()
    if (d.success) exports.value = d.data
    const dd = await dr.json()
    if (dd.success) exportDomainCache.value = dd.data.domain || ''
  } catch {}
}

// ---- Export Modal ----
const exportModalVisible = ref(false)
const exportModalPage = ref(null)

function handleExportPage(page) {
  exportModalPage.value = page
  exportModalVisible.value = true
}

async function doExport(config) {
  try {
    const r = await fetch(`${API}/api/pages/${exportModalPage.value.id}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config)
    })
    const d = await r.json()
    if (d.success) {
      exportModalVisible.value = false
      fetchExports()
    } else {
      alert(`导出失败: ${d.error}`)
    }
  } catch (e) {
    alert('导出请求失败')
  }
}

function openExport(exp) {
  if (exp.subdomain) {
    // 尝试通过子域名访问
    window.open(`https://${exp.subdomain}.${exportDomainCache.value}`, '_blank')
  } else {
    window.open(`http://${location.hostname}:${exp.port}`, '_blank')
  }
}

async function syncExportContainer(id, title) {
  if (!confirm(`确定将「${title}」与主系统最新代码同步？\n\n将调用 Claude Code 增量更新代码并重新构建容器。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/sync`, { method: 'POST' })
    const d = await r.json()
    if (d.success) {
      fetchExports()
    } else {
      alert(`同步失败: ${d.error}`)
    }
  } catch { alert('同步请求失败') }
}

async function stopExportContainer(id) {
  try {
    await fetch(`${API}/api/exports/${id}/stop`, { method: 'POST' })
    fetchExports()
  } catch {}
}

async function startExportContainer(id) {
  try {
    await fetch(`${API}/api/exports/${id}/start`, { method: 'POST' })
    fetchExports()
  } catch {}
}

async function retryExportContainer(id, title) {
  if (!confirm(`继续导出「${title}」？将复用已有代码重试。`)) return
  try {
    const r = await fetch(`${API}/api/exports/${id}/retry`, { method: 'POST' })
    const d = await r.json()
    if (d.success) {
      fetchExports()
    } else {
      alert(`继续导出失败: ${d.error}`)
    }
  } catch { alert('继续导出请求失败') }
}

async function deleteExportContainer(id, title) {
  if (!confirm(`确定删除「${title}」的导出容器？将同时删除镜像和构建文件。`)) return
  try {
    await fetch(`${API}/api/exports/${id}`, { method: 'DELETE' })
    fetchExports()
  } catch {}
}

// ---- PWA Settings ----
const pwaModalVisible = ref(false)
const pwaPage = ref(null)
const pwaSaving = ref(false)
const pwaForm = ref({ name: '', themeColor: '#667eea', iconPreview: '' })
const pwaIconFile = ref(null)

async function openPwaSettings(page) {
  pwaPage.value = page
  pwaForm.value = {
    name: page.pwa_name || page.title || '',
    themeColor: page.pwa_theme_color || '#667eea',
    iconPreview: page.pwa_icon ? `${appBaseUrl.value}${page.pwa_icon}` : ''
  }
  pwaIconFile.value = null
  pwaModalVisible.value = true
}

function handlePwaIconUpload(e) {
  const file = e.target.files?.[0]
  if (!file) return
  pwaIconFile.value = file
  pwaForm.value.iconPreview = URL.createObjectURL(file)
  e.target.value = ''
}

async function savePwaSettings() {
  if (!pwaPage.value) return
  pwaSaving.value = true
  try {
    // 上传图标
    if (pwaIconFile.value) {
      const form = new FormData()
      form.append('icon', pwaIconFile.value)
      const iconRes = await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa-icon`, { method: 'POST', body: form })
      const iconData = await iconRes.json().catch(() => ({}))
      if (!iconRes.ok || !iconData.success) {
        // 上传没有成功（例如图片格式不支持、页面已不存在）：留在弹窗里并说明原因，不继续保存其余设置
        alert(`图标上传失败：${iconData.error || `HTTP ${iconRes.status}`}`)
        return
      }
      pwaIconFile.value = null
    }

    // 保存名称和主题色
    await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pwa_name: pwaForm.value.name,
        pwa_theme_color: pwaForm.value.themeColor
      })
    })

    pwaModalVisible.value = false
    fetchPages()
  } catch {
    alert('保存失败')
  } finally {
    pwaSaving.value = false
  }
}

async function removePwaIcon() {
  if (!pwaPage.value) return
  try {
    await fetch(`${API}/api/pages/${pwaPage.value.id}/pwa-icon`, { method: 'DELETE' })
    pwaForm.value.iconPreview = ''
    pwaIconFile.value = null
    fetchPages()
  } catch {
    alert('移除失败')
  }
}

onMounted(async () => {
  await fetchConfig()
  fetchPages(); fetchStatus(); fetchProdStatus(); fetchExports()
  timer = setInterval(() => { fetchPages(); fetchStatus(); fetchProdStatus(); fetchExports() }, 10000)
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<style scoped>
/* Drawer slide-up animation */
.drawer-enter-active {
  transition: transform 0.35s cubic-bezier(0.16, 1, 0.3, 1);
}
.drawer-leave-active {
  transition: transform 0.25s cubic-bezier(0.4, 0, 1, 1);
}
.drawer-enter-from,
.drawer-leave-to {
  transform: translateY(100%);
}

/* Backdrop fade */
.drawer-backdrop-enter-active {
  transition: opacity 0.3s ease;
}
.drawer-backdrop-leave-active {
  transition: opacity 0.2s ease;
}
.drawer-backdrop-enter-from,
.drawer-backdrop-leave-to {
  opacity: 0;
}
</style>
