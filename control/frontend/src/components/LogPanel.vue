<template>
  <div class="relative flex flex-col h-full bg-sunken">
    <!-- 工具栏：应用 / 控制 / Shell，日志与终端切换，以及复制、自动滚动、清空 -->
    <div class="log-toolbar flex items-center justify-between gap-3 h-11 pl-1 pr-2 border-b border-line shrink-0 bg-panel">
      <div class="log-tabs flex items-center shrink-0">
        <button v-for="t in TABS" :key="t.key" type="button" class="log-tab" :class="{ 'is-active': activeTab === t.key }"
          :data-testid="'log-tab-' + t.key" @click="$emit('update:activeTab', t.key)">{{ t.label }}</button>
      </div>
      <div class="log-tools flex items-center gap-1 shrink-0">
        <!-- 应用、控制台：在“日志”和容器内的“终端”之间切换 -->
        <div v-if="activeTab !== 'shell'" class="inline-flex items-center p-0.5 border border-line rounded mr-1">
          <button type="button" class="log-seg" :class="{ 'is-active': subMode === 'log' }" @click="subMode = 'log'"
            title="实时日志"><i class="ph ph-scroll"></i>日志</button>
          <button type="button" class="log-seg" :class="{ 'is-active': subMode === 'terminal' }" @click="subMode = 'terminal'"
            title="在容器里打开终端"><i class="ph ph-terminal"></i>终端</button>
        </div>
        <template v-if="!showTerminal">
          <span class="mono text-fg-3 mr-1.5 tabular-nums">{{ currentLines.length }} 行</span>
          <button type="button" @click="copyLogs" class="icon-btn icon-btn-sm" :class="copied ? 'text-ok' : ''" :title="copied ? '已复制' : '复制日志'">
            <i :class="copied ? 'ph ph-check' : 'ph ph-copy'"></i>
          </button>
          <button v-if="activeTab === 'app'" type="button" @click="showFixConfirm = true" class="icon-btn icon-btn-sm text-warn"
            title="一键修Bug：把最近的应用日志交给 AI 分析" :disabled="!currentLines.length" data-testid="log-fix-bug">
            <i class="ph ph-wrench"></i>
          </button>
          <button type="button" @click="autoScroll = !autoScroll" class="icon-btn icon-btn-sm" :class="autoScroll ? 'icon-btn-active text-accent' : ''"
            :title="autoScroll ? (paused ? '自动滚动：已暂停（你正在看上面的日志，翻回底部后继续跟随）' : '自动滚动：开（点击关闭）') : '自动滚动：关（点击打开）'"
            data-testid="log-autoscroll" :data-state="autoScroll ? (paused ? 'paused' : 'on') : 'off'">
            <i class="ph ph-arrow-line-down"></i>
          </button>
          <button type="button" @click="$emit('clear')" class="icon-btn icon-btn-sm" title="清空当前显示的日志">
            <i class="ph ph-trash"></i>
          </button>
        </template>
      </div>
    </div>

    <!-- 容器内的终端 -->
    <TerminalPanel
      v-if="showTerminal && activeTab === 'app'"
      termType="app"
      :active="showTerminal && activeTab === 'app'"
      class="flex-1 min-h-0"
    />
    <TerminalPanel
      v-if="showTerminal && activeTab === 'control'"
      termType="control"
      :active="showTerminal && activeTab === 'control'"
      class="flex-1 min-h-0"
    />

    <!-- 日志内容 -->
    <div v-if="!showTerminal" ref="logContainer" class="flex-1 overflow-y-auto overflow-x-hidden px-3 py-2 font-mono text-xs leading-5 select-text" data-testid="log-view" @scroll.passive="onScroll">
      <div v-if="!currentLines.length" class="empty h-full">
        <!-- 没有读到日志（网络异常、服务器异常…）：说明原因并可重试，不显示成“暂无日志”（TASK-11） -->
        <template v-if="currentLoad === 'error'">
          <i class="ph ph-plug"></i>
          <p data-testid="log-load-error">日志没有读到：{{ reasonOf(currentError) }}</p>
          <button type="button" class="btn btn-sm mt-3" @click="$emit('retry')">重试</button>
        </template>
        <template v-else-if="currentLoad === 'loading'">
          <i class="ph ph-circle-notch animate-spin"></i>
          <p>读取中…</p>
        </template>
        <template v-else>
          <i class="ph ph-scroll"></i>
          <p>暂无日志</p>
        </template>
      </div>
      <div v-for="(line, i) in currentLines" :key="currentBase + i" class="whitespace-pre-wrap break-all" :class="lineClass(line)">{{ line }}</div>
    </div>

    <!-- 一键修Bug 的确认 -->
    <div v-if="showFixConfirm" class="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-4" @click.self="showFixConfirm = false">
      <div class="modal w-full max-w-sm animate-fade-in-up" data-testid="log-fix-confirm">
        <div class="px-5 pt-5 pb-4">
          <h4 class="text-[15px] font-semibold text-fg flex items-center gap-2.5">
            <span class="inline-flex items-center justify-center w-8 h-8 rounded-md bg-amber-50 text-warn shrink-0"><i class="ph ph-wrench text-lg"></i></span>
            一键修Bug
          </h4>
          <p class="text-[13px] text-fg-2 mt-3 leading-5">会新建一个对话，把当前的应用日志（最近 {{ Math.min(currentLines.length, 100) }} 行）发给 DevForge，请它分析并修复问题。</p>
        </div>
        <div class="grid grid-cols-2 border-t border-line">
          <button type="button" @click="showFixConfirm = false" class="btn btn-ghost rounded-none h-12">取消</button>
          <button type="button" @click="confirmFix" class="btn btn-primary rounded-none h-12 border-l border-line">交给 AI 修复</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import TerminalPanel from './TerminalPanel.vue'
import { reasonOf } from '../utils/api'

const props = defineProps({
  appLines: { type: Array, default: () => [] },
  controlLines: { type: Array, default: () => [] },
  shellLines: { type: Array, default: () => [] },
  // 每个列表前面已经被裁掉的行数：日志超过上限后从开头丢弃，用它保证行的标识稳定（只增删变化的行，不重绘整个列表）
  appBase: { type: Number, default: 0 },
  controlBase: { type: Number, default: 0 },
  shellBase: { type: Number, default: 0 },
  activeTab: { type: String, default: 'app' },
  // 应用、控制台日志最近一次读取的结果与没有读到的原因（见 composables/useLogs.js）
  loadState: { type: Object, default: () => ({}) },
  loadError: { type: Object, default: () => ({}) }
})

const emit = defineEmits(['close', 'clear', 'update:activeTab', 'fix-bug', 'retry'])

const TABS = [
  { key: 'app', label: '应用' },
  { key: 'control', label: '控制台' },
  { key: 'shell', label: 'Shell 调试' }
]

const logContainer = ref(null)
const autoScroll = ref(true)
const copied = ref(false)
const showFixConfirm = ref(false)
const subMode = ref('log') // 'log' | 'terminal'

const showTerminal = computed(() =>
  subMode.value === 'terminal' && (props.activeTab === 'app' || props.activeTab === 'control')
)

const currentLines = computed(() => {
  if (props.activeTab === 'app') return props.appLines
  if (props.activeTab === 'shell') return props.shellLines
  return props.controlLines
})
const currentBase = computed(() => {
  if (props.activeTab === 'app') return props.appBase
  if (props.activeTab === 'shell') return props.shellBase
  return props.controlBase
})

// Shell 调试的输出只来自实时连接，没有“读取”这一步
const currentLoad = computed(() => (props.activeTab === 'shell' ? 'ready' : props.loadState[props.activeTab] || 'ready'))
const currentError = computed(() => props.loadError[props.activeTab] || null)

function lineClass(line) {
  if (/error|Error|ERR!|FATAL/i.test(line)) return 'text-err'
  if (/warn|Warning|WARN/i.test(line)) return 'text-warn'
  if (/\[Vite\]|vite/i.test(line)) return 'text-info'
  if (/\[启动\]|\[初始化\]|\[配置\]|\[检查\]/.test(line)) return 'text-ok'
  if (/={10,}/.test(line)) return 'text-accent font-bold'
  if (/^\s*at\s/.test(line)) return 'text-fg-3'
  return 'text-fg-2'
}

function copyLogs() {
  const text = currentLines.value.join('\n')
  navigator.clipboard.writeText(text).then(() => {
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  }).catch(() => {})
}

function confirmFix() {
  const lines = currentLines.value.slice(-100)
  const logContent = lines.join('\n')
  showFixConfirm.value = false
  emit('fix-bug', { logType: '后端', logContent })
}

// 自动滚动：开关打开时跟随最新一行；用户往上翻看旧日志时暂停跟随（不把页面拽回底部），翻回底部后自动继续
const paused = ref(false)
function isNearBottom() {
  const el = logContainer.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24
}
function scrollToBottom() {
  const el = logContainer.value
  if (!el || !autoScroll.value || paused.value) return
  el.scrollTop = el.scrollHeight
}
function onScroll() {
  const near = isNearBottom()
  if (paused.value && near) paused.value = false        // 翻回底部：继续跟随
  else if (!paused.value && !near && autoScroll.value) paused.value = true
}
watch(autoScroll, (on) => {
  if (on) { paused.value = false; nextTick(scrollToBottom) }
})

watch(() => currentLines.value.length, () => {
  nextTick(scrollToBottom)
})

watch(() => props.activeTab, () => {
  nextTick(() => { if (logContainer.value) logContainer.value.scrollTop = logContainer.value.scrollHeight })
})
</script>

<style scoped>
/* 窄屏：标签页一行放不下，日志/终端切换和工具按钮换到第二行 */
@media (max-width: 639px) {
  .log-toolbar { flex-wrap: wrap; height: auto; row-gap: 0; padding-bottom: 4px; }
  .log-tabs { height: 40px; }
  .log-tools { height: 40px; }
}
.log-tab {
  height: 44px;
  padding: 0 12px;
  border-bottom: 2px solid transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.log-tab:hover { color: var(--text-primary); }
.log-tab.is-active { color: var(--accent); border-bottom-color: var(--accent); }
.log-seg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 3px;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: color 0.12s, background-color 0.12s;
}
.log-seg > i { font-size: 13px; }
.log-seg:hover { color: var(--text-primary); }
.log-seg.is-active { color: var(--accent); background: var(--accent-soft); }
</style>
