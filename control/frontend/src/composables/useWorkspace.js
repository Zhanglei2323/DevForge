import { ref, computed } from 'vue'

/**
 * 工作台的共享状态（TASK-06）：顶栏、左侧导航和各个页面都从这里读同一份数据。
 *
 *   projects / pages        项目与应用（应用按 app_project_id 归属到项目）
 *   appStatus / prodStatus  开发环境、生产环境是否在运行
 *   appBaseUrl / appProdBaseUrl  两个环境的访问地址（独立浏览器页面打开）
 *   currentProjectId        当前项目（'' = 全部项目），保存在浏览器里，顶栏切换
 *   contextTitle            顶栏里"/"后面显示的当前对象（对话标题、应用名…），由各页面设置
 *   navCollapsed            左侧导航是否折叠
 *
 * 轮询只在这里做一次（登录后由 App.vue 启动），各个页面不再各自定时读取。
 */
const API = ''
const KEY_PROJECT = 'devforge.currentProject'
const KEY_USER = 'devforge.loginUser'
const KEY_NAV = 'devforge.navCollapsed'
const POLL_MS = 10000

const read = (key) => { try { return localStorage.getItem(key) || '' } catch { return '' } }
const write = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch {} }

const projects = ref([])
const pages = ref([])
const appStatus = ref('stopped')       // running | restarting | stopped
const prodStatus = ref('stopped')      // running | publishing | stopped
const appBaseUrl = ref('')
const appProdBaseUrl = ref('')
const currentProjectId = ref(read(KEY_PROJECT))
const loginUser = ref(read(KEY_USER))
const navCollapsed = ref(read(KEY_NAV) === '1')
const contextTitle = ref('')

let timer = null

async function get(path) {
  try {
    const r = await fetch(`${API}${path}`)
    const d = await r.json()
    return d && d.success ? d : null
  } catch {
    return null
  }
}

export async function fetchProjects() {
  const d = await get('/api/app-projects')
  if (d) projects.value = Array.isArray(d.data) ? d.data : []
  return projects.value
}

export async function fetchPages() {
  const d = await get('/api/pages')
  if (d) pages.value = Array.isArray(d.data) ? d.data : []
  return pages.value
}

export async function fetchStatus() {
  const d = await get('/api/app/status')
  if (d && d.data) appStatus.value = d.data.frontend?.running ? 'running' : 'stopped'
}

export async function fetchProdStatus() {
  const d = await get('/api/app-prod/status')
  if (d && d.data) prodStatus.value = d.data.running ? 'running' : 'stopped'
}

/** 两个环境的访问地址。/api/config 直接返回 { appExternalUrl, appProdExternalUrl }（不带 success 字段） */
export async function fetchConfig() {
  try {
    const r = await fetch(`${API}/api/config`)
    const d = await r.json()
    if (!d || typeof d !== 'object') throw new Error('config')
    appBaseUrl.value = d.appExternalUrl || `http://${location.hostname}:5174`
    appProdBaseUrl.value = d.appProdExternalUrl || ''
  } catch {
    // 读不到配置时：开发环境按默认端口访问，生产环境没有入口
    appBaseUrl.value = `http://${location.hostname}:5174`
    appProdBaseUrl.value = ''
  }
}

/** 读取一遍全部状态；withConfig = 同时读取访问地址 */
export async function refresh({ config = false } = {}) {
  const jobs = [fetchProjects(), fetchPages(), fetchStatus(), fetchProdStatus()]
  if (config) jobs.push(fetchConfig())
  await Promise.all(jobs)
}

export function startPolling() {
  stopPolling()
  timer = setInterval(() => { refresh() }, POLL_MS)
}
export function stopPolling() {
  if (timer) { clearInterval(timer); timer = null }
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
/** 没有归入项目的应用（所属的项目已经不存在时也算） */
export const standalonePages = computed(() => pages.value.filter(p => !p.app_project_id || !projects.value.some(pr => pr.id === p.app_project_id)))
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
    fetchProjects, fetchPages, fetchStatus, fetchProdStatus, fetchConfig, refresh,
    setCurrentProject, setLoginUser, setNavCollapsed, setContextTitle, setEnvStatus
  }
}
