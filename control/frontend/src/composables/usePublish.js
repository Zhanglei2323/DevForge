/**
 * 生产环境发布的状态（TASK-05：版本与发布）。
 *
 * "发布" = 重新构建前端并重启生产容器，通常一分钟左右。服务端在发布过程中会广播真实结果
 * （WebSocket 消息 publish_updated），并把每次发布记成一条记录。这里把它们整理成界面可以直接用的状态。
 *
 * 页面上所有用到发布状态的地方（页面集合的"发布"按钮、设置里的版本面板）共用同一份数据、
 * 一条实时连接和一个轮询定时器 —— 多个组件同时使用不会各自建立连接、各自轮询。
 *
 * 何时轮询、何时保持实时连接：只在有发布进行中、并且至少有一个使用方当前可见时；
 * 发布结束、或者使用方都不可见 / 都卸载之后立即停止。
 * 状态只来自服务端（接口应答与实时事件），界面不推测进度。
 *
 * 用法：
 *   const publish = usePublish()
 *   publish.setActive(true)                 // 界面变为可见时调用：读取一次状态；长时间不可见时传 false
 *   await publish.start()                   // 发起到生产环境的发布（默认 POST /api/publish）
 *   publish.onFinished(record => { ... })   // 一次发布结束时（从"进行中"变成最终结果）
 *   组件卸载时自动释放（onScopeDispose）；在组件之外使用时请自己调用 close()
 */
import { ref, computed, getCurrentScope, onScopeDispose } from 'vue'
import { createReconnectingSocket } from '../utils/reconnecting-socket'

const API = ''
// 与服务端检查生产容器日志的间隔（4 秒）一致
const POLL_MS = 4000

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
}

const isBuilding = (record) => !!record && record.status === 'building'
const startedAtOf = (record) => String((record && record.startedAt) || '')

// ---------- 页面级共享状态 ----------

const latest = ref(null)            // 最近一条发布记录（任何状态）
const publishing = ref(false)       // 服务端报告：有发布正在进行
const starting = ref(false)         // 发起发布的请求还没有返回
const prodRunning = ref(null)       // 生产容器是否在运行：true / false / null（取不到）
const error = ref('')               // 最近一次操作（发起发布、重新检查）没有成功的说明
const statusError = ref('')         // 最近一次读取发布状态失败的说明
const lastFinished = ref(null)      // 使用期间刚刚结束的那一次发布（由"进行中"变成最终结果）
const busy = computed(() => publishing.value || starting.value)

const consumers = new Set()         // 每个使用方：{ active: 是否当前可见, finished: 结束时的回调 }
let timer = null                    // 轮询定时器
let socket = null                   // 实时连接（只在有发布进行中时保持）
let inFlight = null                 // 正在进行的那次状态读取（多个使用方共用）

/**
 * 用一条发布记录更新状态。返回这条记录是否被采纳。
 * 实时事件与轮询应答到达的先后不保证：只接受同一次或更新的发布，不让迟到的旧记录把新状态盖掉。
 */
function applyRecord(record) {
  if (!record || !record.id) return false
  const prev = latest.value
  if (prev && prev.id !== record.id && startedAtOf(prev) > startedAtOf(record)) return false
  const wasRunning = !!prev && prev.id === record.id && isBuilding(prev)
  latest.value = record
  if (wasRunning && !isBuilding(record)) {
    // 这一次发布刚刚结束
    lastFinished.value = record
    for (const consumer of consumers) {
      for (const callback of consumer.finished) {
        try { callback(record) } catch {}
      }
    }
  }
  return true
}

function applyStatus(data) {
  if (!data) return
  prodRunning.value = typeof data.prodRunning === 'boolean' ? data.prodRunning : null
  applyRecord(data.latest)
  publishing.value = !!data.publishing
}

const trackingWanted = () => busy.value && [...consumers].some(c => c.active)

/** 按当前需要，启动或停止轮询与实时连接（可重复调用） */
function sync() {
  const need = trackingWanted()
  if (need && !timer) timer = setInterval(() => { refresh() }, POLL_MS)
  if (!need && timer) {
    clearInterval(timer)
    timer = null
  }
  if (need && !socket) {
    socket = createReconnectingSocket(socketUrl(), (e) => {
      let data = null
      try { data = JSON.parse(e.data) } catch { return }
      // 新增的 WebSocket 消息类型：{ type: 'publish_updated', record }
      if (!data || data.type !== 'publish_updated' || !data.record) return
      if (!applyRecord(data.record)) return
      publishing.value = isBuilding(data.record)
      sync()
      // 收到最终结果后再读一次状态，确认没有别的发布紧接着开始
      if (!isBuilding(data.record)) refresh()
    })
    socket.open()
  }
  if (!need && socket) {
    socket.close()
    socket = null
  }
}

/** 读取一次发布状态。同时发起的多次读取合并为一次请求 */
function refresh() {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const r = await fetch(`${API}/api/publish/status`)
      const d = await r.json()
      if (!d.success) throw new Error(d.error || '读取发布状态失败')
      statusError.value = ''
      applyStatus(d.data)
    } catch (e) {
      statusError.value = (e && e.message) || '读取发布状态失败'
    } finally {
      inFlight = null
    }
    sync()
  })()
  return inFlight
}

/**
 * 发起到生产环境的发布。没有成功时把原因写入 error 并返回 null（包括"已有发布在进行"）。
 * endpoint 默认是 /api/publish；页面集合原来的"发布"按钮走 /api/app-prod/restart，两个接口都接入了发布跟踪。
 */
async function start({ endpoint = '/api/publish' } = {}) {
  if (busy.value) {
    error.value = '已有一次发布正在进行，请等它结束'
    return null
  }
  error.value = ''
  starting.value = true
  sync()   // 立刻开始跟踪：服务端在重启容器之前就会广播"构建中"
  try {
    const r = await fetch(`${API}${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    })
    let d = null
    try { d = await r.json() } catch {}
    if (!r.ok || !d || d.success === false) {
      const failure = new Error((d && d.error) || `发布没有成功（HTTP ${r.status}）`)
      failure.status = r.status
      throw failure
    }
    if (d.data && d.data.id) applyRecord(d.data)
    // 以服务端登记的状态为准
    await refresh()
    return latest.value
  } catch (e) {
    error.value = (e && e.message) || '发布没有成功'
    // 例如别处已经在发布（409）：按服务端的实际状态显示
    await refresh()
    return null
  } finally {
    starting.value = false
    sync()
  }
}

/** 对一条"结果未确认"的记录立刻重新判断一次。没有成功时把原因写入 error 并返回 null */
async function recheck(id) {
  error.value = ''
  try {
    const r = await fetch(`${API}/api/publish/recheck`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(id ? { id } : {})
    })
    const d = await r.json()
    if (!r.ok || !d.success) throw new Error(d.error || `重新检查没有成功（HTTP ${r.status}）`)
    applyRecord(d.data)
    await refresh()
    return d.data || null
  } catch (e) {
    error.value = (e && e.message) || '重新检查没有成功'
    return null
  }
}

/**
 * 使用发布状态。返回的 ref 都是页面级共享的。
 * 在组件的 setup 里调用时，组件卸载会自动释放；在组件之外使用时请自己调用 close()。
 * 使用方默认视为"当前可见"（参与轮询）；长时间不可见时用 setActive(false) 暂停。
 */
export function usePublish() {
  const consumer = { active: true, finished: new Set() }
  consumers.add(consumer)

  const close = () => {
    if (!consumers.delete(consumer)) return
    // 已经没有任何使用方：清掉只对当时有意义的提示
    if (consumers.size === 0) {
      error.value = ''
      statusError.value = ''
    }
    sync()
  }
  if (getCurrentScope()) onScopeDispose(close)

  return {
    /** 最近一条发布记录（任何状态）；没有记录时为 null */
    latest,
    /** 服务端报告有发布正在进行 */
    publishing,
    /** 发起发布的请求还没有返回 */
    starting,
    /** publishing 或 starting：界面据此禁用"发布"按钮 */
    busy,
    /** 生产容器是否在运行：true / false；取不到时为 null */
    prodRunning,
    /** 最近一次操作（发起发布、重新检查）没有成功的说明；成功或开始新操作时清空 */
    error,
    /** 最近一次读取发布状态失败的说明 */
    statusError,
    /** 使用期间刚刚结束的那一次发布；没有则为 null */
    lastFinished,
    /** 读取一次状态，返回的 Promise 在读取结束后完成（失败不抛出，写入 statusError） */
    refresh,
    /** 发起到生产环境的发布；返回最近的发布记录，没有成功时返回 null */
    start,
    /** 重新检查一条"结果未确认"的记录；返回这条记录，没有成功时返回 null */
    recheck,
    /** 告知这个使用方当前是否可见（默认可见）。变为可见时读取一次状态；所有使用方都不可见时不轮询 */
    setActive(value) {
      consumer.active = !!value
      if (consumer.active) refresh()
      sync()
    },
    /** 登记一次发布结束时的回调，返回取消登记的函数 */
    onFinished(callback) {
      if (typeof callback === 'function') consumer.finished.add(callback)
      return () => consumer.finished.delete(callback)
    },
    /** 不再使用：这个使用方不可见、不再参与轮询。全部使用方都释放后停止轮询并关闭实时连接 */
    close
  }
}

// ---------- 给提示条、状态徽标用的展示辅助 ----------

/** 状态徽标的配色（未知状态按"未确认"显示） */
export const PUBLISH_TONE = {
  building: 'bg-amber-50 text-amber-700 border-amber-200',
  success: 'bg-emerald-50 text-emerald-600 border-emerald-200',
  degraded: 'bg-red-50 text-red-600 border-red-200',
  failed: 'bg-red-50 text-red-600 border-red-200',
  timeout: 'bg-stone-100 text-ink-600 border-stone-200',
  unknown: 'bg-stone-100 text-ink-600 border-stone-200'
}

/** 状态图标 */
export const PUBLISH_ICON = {
  building: 'ph-duotone ph-circle-notch animate-spin',
  success: 'ph-fill ph-check-circle',
  degraded: 'ph-fill ph-warning',
  failed: 'ph-fill ph-x-circle',
  timeout: 'ph ph-question',
  unknown: 'ph ph-question'
}

/** 状态图标的颜色 */
export const PUBLISH_ICON_TONE = {
  building: 'text-amber-500',
  success: 'text-emerald-500',
  degraded: 'text-red-500',
  failed: 'text-red-500',
  timeout: 'text-ink-400',
  unknown: 'text-ink-400'
}

const FALLBACK_LABEL = {
  building: '构建中', success: '发布成功', degraded: '构建失败，已回退到开发模式',
  failed: '启动失败', timeout: '结果未确认', unknown: '结果未确认'
}

/** 状态的中文名称（服务端给了 statusLabel 就用它） */
export function publishStatusLabel(record) {
  if (!record) return ''
  return record.statusLabel || FALLBACK_LABEL[record.status] || '状态未知'
}

/** 发布结束时的一句话结论：成功只说成功；其余带上原因（原因由服务端给出，这里不编） */
export function publishOutcomeText(record) {
  if (!record) return ''
  if (record.status === 'success') return '发布成功'
  return [publishStatusLabel(record), record.reason].filter(Boolean).join('：')
}

/** 耗时：不足一分钟显示"N 秒"，否则显示"M 分 S 秒"；没有耗时时显示"—" */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return '不足 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
}
