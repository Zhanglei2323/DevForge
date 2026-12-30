import { ref } from 'vue'
import { request } from '../utils/api'

/**
 * 应用、控制台、Shell 的日志（页面级共享状态）。
 * 日志行由 App.vue 的实时连接写入（appendLog），“终端与日志”页面读取；
 * 以前这份状态放在 App.vue 里、只在侧栏日志面板打开时才读取，现在页面随时挂载，所以挪到这里共用。
 */
const MAX_LOG_LINES = 500

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\].*?\x07/g
export function stripAnsi(str) {
  return str.replace(ANSI_RE, '')
}

const appLogLines = ref([])
const controlLogLines = ref([])
const shellLogLines = ref([])
// 每个列表前面已经被裁掉的行数。列表只保留最近的一些行，旧的从开头丢掉；
// 界面上用“被裁掉的行数 + 下标”作为每一行的标识，这样新日志到来时只增加末尾的行，不用重绘整个列表
const appLogBase = ref(0)
const controlLogBase = ref(0)
const shellLogBase = ref(0)

function splitLines(text) {
  return stripAnsi(text).split('\n').filter(l => l.trim())
}

function setLines(list, base, lines) {
  const kept = lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : lines
  base.value += lines.length - kept.length
  list.value = kept
}

/** 实时连接推来一段日志：追加到对应的列表（target = app | control | shell） */
export function appendLog(target, text) {
  if (!text) return
  const map = { app: [appLogLines, appLogBase], control: [controlLogLines, controlLogBase], shell: [shellLogLines, shellLogBase] }
  const entry = map[target]
  if (!entry) return
  const newLines = splitLines(text)
  if (!newLines.length) return
  setLines(entry[0], entry[1], entry[0].value.concat(newLines))
}

// 最近一次读取的结果（TASK-11）：idle 还没读 | loading 读取中 | ready 读到过 | error 没有读到（原因见 logLoadError）。
// 界面据此说明原因并提供重试，不把没读到显示成“暂无日志”
const logLoad = ref({ app: 'idle', control: 'idle' })
const logLoadError = ref({ app: null, control: null })
let initialLoaded = false
let inflight = null

async function loadInitial() {
  const keys = ['app', 'control']
  logLoad.value = { ...logLoad.value, app: 'loading', control: 'loading' }
  const results = await Promise.all(keys.map(key => request(key === 'app' ? '/api/app/logs?tail=200' : '/api/control/logs?tail=200')))
  const state = {}, error = {}
  results.forEach((res, i) => {
    const key = keys[i]
    if (res.ok) {
      state[key] = 'ready'
      error[key] = null
      if (typeof res.data === 'string') setLines(key === 'app' ? appLogLines : controlLogLines, key === 'app' ? appLogBase : controlLogBase, splitLines(res.data))
    } else {
      state[key] = 'error'
      error[key] = res
    }
  })
  logLoad.value = state
  logLoadError.value = error
  // 两份都读到之后不再重复读取（之后只靠实时连接追加，重复打开页面不会把已经收到的日志冲掉）；
  // 有没读到的：下次打开页面或点“重试”时只补读那一份
  initialLoaded = state.app === 'ready' && state.control === 'ready'
}

/** 第一次打开日志页面时读取最近的日志；之后只靠实时连接追加 */
export function fetchInitialLogs() {
  if (initialLoaded) return Promise.resolve()
  if (!inflight) inflight = loadInitial().finally(() => { inflight = null })
  return inflight
}

export function clearLogs(tab) {
  if (tab === 'app') { appLogLines.value = []; appLogBase.value = 0 }
  else if (tab === 'shell') { shellLogLines.value = []; shellLogBase.value = 0 }
  else { controlLogLines.value = []; controlLogBase.value = 0 }
}

export function useLogs() {
  return { appLogLines, controlLogLines, shellLogLines, appLogBase, controlLogBase, shellLogBase, appendLog, fetchInitialLogs, clearLogs, logLoad, logLoadError }
}
