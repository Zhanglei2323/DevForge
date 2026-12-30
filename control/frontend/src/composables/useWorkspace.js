import { ref, computed } from 'vue'
import { request } from '../utils/api'
import { needsEntry, consoleHasEntry, appHasEntry } from '../utils/env-links.js'

/**
 * 工作台的共享状态（TASK-06）：顶栏、左侧导航和各个页面都从这里读同一份数据。
 *
 *   projects / pages        项目与应用（应用按 app_project_id 归属到项目）
 *   appStatus / prodStatus  开发环境、生产环境是否在运行
 *   appBaseUrl / appProdBaseUrl  两个环境的访问地址（独立浏览器页面打开）
 *   envUrl(kind, 地址, 路由)     从控制台打开这两个环境里的页面时实际该用的地址：两边不在同一个主机名上、入口又走得通时
 *                                改走控制台的入口（TASK-11-CLOSE，见 utils/env-links.js）；其余情况就是“地址 + 路由”
 *   currentProjectId        当前项目（'' = 全部项目），保存在浏览器里，顶栏切换
 *   contextTitle            顶栏里"/"后面显示的当前对象（对话标题、应用名…），由各页面设置
 *   navCollapsed            左侧导航是否折叠
 *
 * 轮询只在这里做一次（登录后由 App.vue 启动），各个页面不再各自定时读取。
 *
 * TASK-11（跨设备）：
 *   - 每份数据都带着读取状态（*State）：没有读到时如实报告原因，界面不会把它当成“没有数据”；
 *   - 当前项目以服务端的项目列表为准：浏览器里记着的项目已经不存在时（例如在另一台设备上被删除），
 *     自动回到“全部项目”，不再按一个看不见的项目筛选；
 *   - 一轮刷新里有没有读到的数据时记在 connection 里（顶栏提示用），恢复后广播 RECONNECTED，各页面据此补拉数据。
 */
const KEY_PROJECT = 'devforge.currentProject'
const KEY_USER = 'devforge.loginUser'
const KEY_NAV = 'devforge.navCollapsed'
const POLL_MS = 10000

/** 网络恢复、或连续几轮读取失败之后重新读到数据：需要实时数据的页面据此补拉一次 */
export const RECONNECTED = 'devforge:reconnected'

const read = (key) => { try { return localStorage.getItem(key) || '' } catch { return '' } }
const write = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch {} }

const projects = ref([])
const pages = ref([])
const appStatus = ref('stopped')       // running | restarting | stopped
const prodStatus = ref('stopped')      // running | publishing | stopped
const appBaseUrl = ref('')
const appProdBaseUrl = ref('')
// 两个环境的链接要不要改走控制台的入口：读到访问地址之后真的试过才知道，试通了才改（见 utils/env-links.js）
const entryReady = ref({ dev: false, prod: false })
const currentProjectId = ref(read(KEY_PROJECT))
const loginUser = ref(read(KEY_USER))
const navCollapsed = ref(read(KEY_NAV) === '1')
const contextTitle = ref('')

// ---- 读取状态 ----
// status：idle（还没读）| loading | ready | error；loaded：至少成功读到过一次；error：最近一次失败的原因（见 utils/api.js）
const initial = () => ({ status: 'idle', loaded: false, error: null })
const projectsState = ref(initial())
const pagesState = ref(initial())
const devState = ref(initial())
const prodState = ref(initial())
const configState = ref(initial())
const counter = { projects: 0, pages: 0, dev: 0, prod: 0, config: 0 }
const set = (state, patch) => { state.value = { ...state.value, ...patch } }

/** 读一份数据并记录结果。返回是否读到；只用最后一次请求的结果（前一次还没返回时又被刷新了一次的话）。 */
async function load(name, state, path, apply, options) {
  const seq = ++counter[name]
  set(state, { status: 'loading' })
  const res = await request(path, options)
  if (seq !== counter[name]) return false
  if (!res.ok) {
    set(state, { status: 'error', error: res })
    return false
  }
  apply(res)
  set(state, { status: 'ready', loaded: true, error: null })
  return true
}

export async function fetchProjects() {
  await load('projects', projectsState, '/api/app-projects', (res) => {
    projects.value = Array.isArray(res.data) ? res.data : []
    reconcileCurrentProject()
  })
  return projects.value
}

export async function fetchPages() {
  await load('pages', pagesState, '/api/pages', (res) => {
    pages.value = Array.isArray(res.data) ? res.data : []
  })
  return pages.value
}

export async function fetchStatus() {
  await load('dev', devState, '/api/app/status', (res) => {
    const d = res.data
    if (d) appStatus.value = d.frontend?.running ? 'running' : 'stopped'
  })
}

export async function fetchProdStatus() {
  await load('prod', prodState, '/api/app-prod/status', (res) => {
    const d = res.data
    if (d) prodStatus.value = d.running ? 'running' : 'stopped'
  })
}

/** 两个环境的访问地址。/api/config 直接返回 { appExternalUrl, appProdExternalUrl }（不带 success 字段） */
export async function fetchConfig() {
  await load('config', configState, '/api/config', (res) => {
    const d = res.data
    const dev = d.appExternalUrl || `http://${location.hostname}:5174`
    const prod = d.appProdExternalUrl || ''
    // 访问地址变了：之前试出来的结论作废
    if (dev !== appBaseUrl.value || prod !== appProdBaseUrl.value) entryReady.value = { dev: false, prod: false }
    appBaseUrl.value = dev
    appProdBaseUrl.value = prod
  }, { plain: true })
  if (configState.value.status === 'error') {
    // 读不到配置时：开发环境按默认端口访问，生产环境没有入口
    if (appBaseUrl.value !== `http://${location.hostname}:5174` || appProdBaseUrl.value !== '') entryReady.value = { dev: false, prod: false }
    appBaseUrl.value = `http://${location.hostname}:5174`
    appProdBaseUrl.value = ''
  }
  probeEntries()
}

/** 从控制台打开开发 / 生产环境里的页面时实际该用的地址（kind = dev | prod；见 utils/env-links.js） */
export function envUrl(kind, base, routePath = '') {
  // 走入口：首页是 /__devforge/entry-…/（公网入口只认带斜杠的写法）。不走入口：和原来一模一样（“地址 + 路由”，首页就是地址本身）
  if (base && entryReady.value[kind] === true) return `/__devforge/entry-${kind}${routePath || '/'}`
  return base + routePath
}

let probing = false
/** 试一试两个环境的入口能不能走通：只在控制台和应用不是同一个主机名时才试，试通了才把链接改成走入口；试过一个环境之后就不再重复试 */
async function probeEntries() {
  if (probing) return
  probing = true
  try {
    for (const [kind, base] of [['dev', appBaseUrl.value], ['prod', appProdBaseUrl.value]]) {
      if (!base || entryReady.value[kind] || !needsEntry(base, location.hostname)) continue
      let origin = ''
      try { origin = new URL(base).origin } catch { continue }
      const ok = await consoleHasEntry(kind, (url, options) => fetch(url, options)) && await appHasEntry(origin, window.Image)
      // 试的这段时间里地址没有变，才采用这个结论
      if (ok && base === (kind === 'prod' ? appProdBaseUrl.value : appBaseUrl.value)) entryReady.value = { ...entryReady.value, [kind]: true }
    }
  } finally {
    probing = false
  }
}

// ---- 最近一轮刷新的整体结果 ----
// ok   = 这一轮全部读到
// down = 有没读到的：error 是代表性原因，count 是没读到的项数（登录失效不算：界面会回到登录页）
const connection = ref({ status: 'ok', error: null, count: 0 })

function notifyReconnected() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  window.dispatchEvent(new CustomEvent(RECONNECTED))
}

/** 读取一遍全部状态；withConfig = 同时读取访问地址 */
export async function refresh({ config = false } = {}) {
  const jobs = [fetchProjects(), fetchPages(), fetchStatus(), fetchProdStatus()]
  const states = [projectsState, pagesState, devState, prodState]
  if (config) { jobs.push(fetchConfig()); states.push(configState) }
  await Promise.all(jobs)

  const failed = states.filter(s => s.value.status === 'error' && s.value.error && s.value.error.kind !== 'unauthorized').map(s => s.value.error)
  const wasDown = connection.value.status === 'down'
  if (failed.length) {
    // 网络异常同时解释了其余几项；否则取第一项的原因
    const error = failed.find(e => e.kind === 'network') || failed[0]
    connection.value = { status: 'down', error, count: failed.length }
  } else {
    connection.value = { status: 'ok', error: null, count: 0 }
    if (wasDown && timer) notifyReconnected()
  }
}

/** 立即重读一遍（提示条上的“重试”） */
export function retryWorkspace() {
  return refresh({ config: true })
}

let timer = null
export function startPolling() {
  stopPolling()
  timer = setInterval(() => { refresh() }, POLL_MS)
}
export function stopPolling() {
  if (timer) { clearInterval(timer); timer = null }
}
// 浏览器报告网络断开 / 恢复：不等下一个轮询周期，马上重读一遍（断开时提示条立刻出现；恢复后读到数据会广播 RECONNECTED）
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => { if (timer) refresh() })
  window.addEventListener('offline', () => { if (timer) refresh() })
}

/**
 * 当前项目是否还在服务端的项目列表里。这个值保存在每台浏览器自己的存储里，
 * 项目可能在别的设备（或别的窗口）上被删除：对不上时回到“全部项目”，并清掉记住的旧 ID。
 */
function reconcileCurrentProject() {
  const id = currentProjectId.value
  if (id && !projects.value.some(p => p.id === id)) setCurrentProject('')
}

export function setCurrentProject(id) {
  const value = id && projects.value.some(p => p.id === id) ? id : ''
  currentProjectId.value = value
  write(KEY_PROJECT, value)
}
export function setLoginUser(name) {
  loginUser.value = name || ''
  write(KEY_USER, loginUser.value)
}
export function setNavCollapsed(value) {
  navCollapsed.value = !!value
  write(KEY_NAV, navCollapsed.value ? '1' : '')
}
export function setContextTitle(title) {
  contextTitle.value = title || ''
}

export const currentProject = computed(() => projects.value.find(p => p.id === currentProjectId.value) || null)
/** 没有归入项目的应用（所属的项目已经不存在时也算）。
 *  项目列表还没有读到时判断不了归属：这时不给结论（空），免得把所有应用都列成“未归属”（TASK-11） */
export const standalonePages = computed(() => (projectsState.value.loaded
  ? pages.value.filter(p => !p.app_project_id || !projects.value.some(pr => pr.id === p.app_project_id))
  : []))
/** 某个项目里的应用；不传 projectId 时是全部应用 */
export const appsOf = (projectId) => projectId
  ? pages.value.filter(p => p.app_project_id === projectId)
  : pages.value
/** 修改开发 / 生产环境的运行状态（本地的临时状态，例如"重启中"；下一次轮询会以服务端为准） */
export function setEnvStatus(which, value) {
  if (which === 'prod') prodStatus.value = value
  else appStatus.value = value
}
export const projectOf = (page) => (page && page.app_project_id ? projects.value.find(p => p.id === page.app_project_id) || null : null)

export function useWorkspace() {
  return {
    projects, pages, appStatus, prodStatus, appBaseUrl, appProdBaseUrl,
    currentProjectId, currentProject, standalonePages, appsOf, projectOf,
    loginUser, navCollapsed, contextTitle,
    projectsState, pagesState, devState, prodState, configState, connection,
    fetchProjects, fetchPages, fetchStatus, fetchProdStatus, fetchConfig, refresh, retryWorkspace,
    setCurrentProject, setLoginUser, setNavCollapsed, setContextTitle, setEnvStatus
  }
}
