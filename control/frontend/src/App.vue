<template>
  <!-- 启动中：先确认登录状态 -->
  <div v-if="authLoading" class="h-dvh flex items-center justify-center bg-bg text-fg-3 text-sm">加载中…</div>

  <!-- 登录页 -->
  <LoginView v-else-if="needLogin" :loading="loginLoading" :error="loginError" :success="loginSuccess" @submit="handleLogin" />

  <!-- 工作台：顶部工作栏 + 左侧主导航 + 页面主体 -->
  <div v-else class="app-shell">
    <header class="topbar">
      <!-- 打开导航的按钮：768px 以下导航是抽屉（见下面的样式），所以到 768px 才隐藏 -->
      <button type="button" class="icon-btn md:hidden" title="打开导航" aria-label="打开导航" @click="navOpen = true">
        <i class="ph ph-list"></i>
      </button>

      <router-link to="/" class="brand" title="DevForge" data-testid="brand-home">
        <BrandLogo :size="28" :wordmark="!isTiny" :wordmark-size="18" />
      </router-link>

      <span class="v-divider mx-2 hidden sm:block"></span>

      <!-- 当前项目与切换 -->
      <div ref="projectMenuRef" class="relative min-w-0">
        <button type="button" class="topbar-item" data-testid="topbar-project"
          :title="currentProject ? `当前项目：${currentProject.name}（点击切换）` : '当前显示全部项目（点击切换）'"
          @click="toggleMenu('project')">
          <i class="ph ph-stack text-[16px] text-fg-2"></i>
          <span class="truncate max-w-[12rem]">{{ currentProject ? currentProject.name : '全部项目' }}</span>
          <i class="ph ph-caret-down text-[11px] text-fg-3"></i>
        </button>
        <div v-if="openMenu === 'project'" class="menu left-0 top-full mt-1.5 w-64 max-h-80 overflow-y-auto" data-testid="topbar-project-menu">
          <div class="menu-label">切换项目</div>
          <button type="button" class="menu-item" @click="chooseProject('')">
            <i class="ph ph-squares-four"></i><span class="flex-1 truncate">全部项目</span>
            <i v-if="!currentProjectId" class="ph ph-check text-accent"></i>
          </button>
          <button v-for="p in projects" :key="p.id" type="button" class="menu-item" @click="chooseProject(p.id)">
            <i class="ph ph-stack"></i><span class="flex-1 truncate">{{ p.name }}</span>
            <i v-if="currentProjectId === p.id" class="ph ph-check text-accent"></i>
          </button>
          <div v-if="!projects.length" class="px-3 py-2 text-xs text-fg-3 leading-relaxed">还没有项目。项目用来把相关的应用和对话归到一起。</div>
          <div class="menu-sep"></div>
          <button type="button" class="menu-item" @click="newProject"><i class="ph ph-plus"></i>新建项目</button>
        </div>
      </div>

      <!-- 当前对象：页面名称，或页面里正在看的项目 / 对话 -->
      <template v-if="crumb && (contextTitle || !isTiny)">
        <span class="mx-1.5 text-fg-3 select-none">/</span>
        <span class="min-w-0 truncate text-[13px] text-fg-2" data-testid="topbar-crumb">{{ crumb }}</span>
      </template>

      <div class="flex-1"></div>

      <div class="topbar-right">
        <!-- DEV：开发环境在独立的浏览器页面里打开 -->
        <div ref="devMenuRef" class="relative hidden md:block">
          <button type="button" class="topbar-item" data-testid="topbar-dev" :title="`开发环境（DEV）：${devLabel}`" @click="toggleMenu('dev')">
            <span class="dot" :class="statusDot(appStatus)"></span><span>DEV</span><i class="ph ph-caret-down text-[11px] text-fg-3"></i>
          </button>
          <div v-if="openMenu === 'dev'" class="menu right-0 top-full mt-1.5 w-72 max-h-80 overflow-y-auto" data-testid="topbar-dev-menu">
            <EnvMenu which="dev" :status="appStatus" :base-url="appBaseUrl" :apps="quickApps" :apps-label="quickAppsLabel" @action="envAction('dev', $event)" />
          </div>
        </div>

        <!-- PROD：生产环境（没有配置访问地址时不显示入口） -->
        <div v-if="appProdBaseUrl" ref="prodMenuRef" class="relative hidden md:block">
          <button type="button" class="topbar-item" data-testid="topbar-prod" :title="`生产环境（PROD）：${prodLabel}`" @click="toggleMenu('prod')">
            <span class="dot" :class="statusDot(prodStatus)"></span><span>PROD</span><i class="ph ph-caret-down text-[11px] text-fg-3"></i>
          </button>
          <div v-if="openMenu === 'prod'" class="menu right-0 top-full mt-1.5 w-72 max-h-80 overflow-y-auto" data-testid="topbar-prod-menu">
            <EnvMenu which="prod" :status="prodStatus" :base-url="appProdBaseUrl" :apps="quickApps" :apps-label="quickAppsLabel" @action="envAction('prod', $event)" />
          </div>
        </div>

        <span class="v-divider mx-1.5 hidden sm:block"></span>

        <!-- 用户与退出登录 -->
        <div ref="userMenuRef" class="relative">
          <button type="button" class="topbar-item" data-testid="topbar-user" :title="loginUser ? `当前账号：${loginUser}` : '控制台账号'" @click="toggleMenu('user')">
            <span class="avatar">{{ userInitial }}</span>
            <span class="hidden lg:inline max-w-[7rem] truncate">{{ loginUser || '控制台' }}</span>
            <i class="ph ph-caret-down text-[11px] text-fg-3"></i>
          </button>
          <div v-if="openMenu === 'user'" class="menu right-0 top-full mt-1.5 w-56" data-testid="topbar-user-menu">
            <div class="px-3 pt-2 pb-1">
              <div class="text-[13px] font-medium text-fg truncate">{{ loginUser || '未记录账号' }}</div>
              <div class="text-[11px] text-fg-3 mt-0.5">控制台账号</div>
            </div>
            <div class="menu-sep"></div>
            <button type="button" class="menu-item" @click="logout"><i class="ph ph-sign-out"></i>退出登录</button>
          </div>
        </div>
      </div>
    </header>

    <div class="app-body">
      <!-- 窄屏：导航抽屉的遮罩 -->
      <div v-if="navOpen" class="fixed inset-0 z-40 bg-black/60 md:hidden" @click="navOpen = false"></div>

      <nav class="sidenav" :class="{ 'is-collapsed': navCollapsed, 'is-open': navOpen }" aria-label="主导航">
        <div class="nav-scroll">
          <router-link
            v-for="item in navItems" :key="item.to" :to="item.to" class="nav-item"
            :class="{ 'is-active': $route.name === item.name }"
            :data-tip="navCollapsed ? item.label : null" :title="navCollapsed ? item.label : null"
            @click="navOpen = false">
            <i :class="item.icon" class="nav-icon"></i>
            <span class="nav-label">{{ item.label }}</span>
            <span v-if="item.name === 'tasks' && activeTaskCount > 0" class="nav-badge" data-testid="active-task-badge">{{ activeTaskCount > 99 ? '99+' : activeTaskCount }}</span>
          </router-link>

          <!-- 窄屏：顶栏放不下 DEV / PROD（768px 以下隐藏），入口放进导航抽屉；内容与顶栏的下拉菜单是同一个组件 -->
          <div class="nav-env">
            <button type="button" class="nav-item" data-testid="drawer-dev" :aria-expanded="drawerEnv === 'dev'"
              @click="drawerEnv = drawerEnv === 'dev' ? '' : 'dev'">
              <i class="ph ph-code nav-icon"></i>
              <span class="nav-label">开发环境</span>
              <span class="dot" :class="statusDot(appStatus)"></span>
              <span class="text-xs text-fg-3">{{ devLabel }}</span>
              <i class="ph ph-caret-down text-xs" :class="{ 'rotate-180': drawerEnv === 'dev' }"></i>
            </button>
            <div v-if="drawerEnv === 'dev'" class="nav-env-body" data-testid="drawer-dev-menu">
              <EnvMenu which="dev" :status="appStatus" :base-url="appBaseUrl" :apps="quickApps" :apps-label="quickAppsLabel" @action="drawerEnvAction('dev', $event)" />
            </div>
            <template v-if="appProdBaseUrl">
              <button type="button" class="nav-item" data-testid="drawer-prod" :aria-expanded="drawerEnv === 'prod'"
                @click="drawerEnv = drawerEnv === 'prod' ? '' : 'prod'">
                <i class="ph ph-rocket-launch nav-icon"></i>
                <span class="nav-label">生产环境</span>
                <span class="dot" :class="statusDot(prodStatus)"></span>
                <span class="text-xs text-fg-3">{{ prodLabel }}</span>
                <i class="ph ph-caret-down text-xs" :class="{ 'rotate-180': drawerEnv === 'prod' }"></i>
              </button>
              <div v-if="drawerEnv === 'prod'" class="nav-env-body" data-testid="drawer-prod-menu">
                <EnvMenu which="prod" :status="prodStatus" :base-url="appProdBaseUrl" :apps="quickApps" :apps-label="quickAppsLabel" @action="drawerEnvAction('prod', $event)" />
              </div>
            </template>
          </div>

          <!-- 低频工具：收在"更多工具"里（源码与功能保持不变） -->
          <div class="nav-group">
            <button v-if="!navCollapsed" type="button" class="nav-group-toggle" @click="moreOpen = !moreOpen">
              <span class="nav-label">更多工具</span>
              <i class="ph ph-caret-down text-xs" :class="{ 'rotate-180': moreOpen }"></i>
            </button>
            <template v-if="navCollapsed || moreOpen">
              <router-link v-for="item in moreItems" :key="item.to" :to="item.to" class="nav-item"
                :class="{ 'is-active': $route.name === item.name }"
                :data-tip="navCollapsed ? item.label : null" :title="navCollapsed ? item.label : null" @click="navOpen = false">
                <i :class="item.icon" class="nav-icon"></i>
                <span class="nav-label">{{ item.label }}</span>
              </router-link>
            </template>
          </div>
        </div>

        <div class="nav-foot">
          <button type="button" class="nav-item w-full" :class="{ 'is-active': showSettings }"
            :data-tip="navCollapsed ? '设置' : null" :title="navCollapsed ? '设置' : null" @click="openSettings">
            <i class="ph ph-gear-six nav-icon"></i>
            <span class="nav-label">设置</span>
          </button>
          <button type="button" class="nav-collapse hidden sm:flex" :title="navCollapsed ? '展开导航' : '折叠导航'" @click="toggleNav">
            <i :class="navCollapsed ? 'ph ph-caret-double-right' : 'ph ph-caret-double-left'" class="text-[17px]"></i>
          </button>
        </div>
      </nav>

      <main class="workspace">
        <router-view />
      </main>
    </div>

    <SettingsModal :visible="showSettings" @close="showSettings = false" />
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import SettingsModal from './components/SettingsModal.vue'
import LoginView from './components/LoginView.vue'
import BrandLogo from './components/brand/BrandLogo.vue'
import EnvMenu from './components/EnvMenu.vue'
import { createReconnectingSocket } from './utils/reconnecting-socket'
import { useLogs } from './composables/useLogs'
import {
  useWorkspace, refresh, startPolling, stopPolling,
  setCurrentProject, setLoginUser, setNavCollapsed, setEnvStatus
} from './composables/useWorkspace'

const router = useRouter()
const API = ''

// ---- 登录 ----
const authLoading = ref(true)
const needLogin = ref(false)
const loginError = ref('')
const loginLoading = ref(false)
const loginSuccess = ref(false)
// 登录成功后让按钮上的"登录成功"停留片刻再进入工作台
const LOGIN_SUCCESS_MS = 380
let enterTimer = null

const workspace = useWorkspace()
const {
  projects, pages, appStatus, prodStatus, appBaseUrl, appProdBaseUrl,
  currentProjectId, currentProject, loginUser, navCollapsed, contextTitle, appsOf
} = workspace

async function checkAuth() {
  try {
    const r = await fetch(`${API}/api/auth/check`)
    const d = await r.json()
    needLogin.value = d.authEnabled && !d.authenticated
  } catch {
    needLogin.value = false
  } finally {
    authLoading.value = false
  }
}

// 进入工作台：读取一遍状态、开始轮询、连上实时连接
function enterWorkspace() {
  refresh({ config: true })
  startPolling()
  connectWs()
  fetchActiveTaskCount()
}

async function handleLogin({ username, password }) {
  loginLoading.value = true
  loginError.value = ''
  loginSuccess.value = false
  try {
    const r = await fetch(`${API}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    })
    const d = await r.json()
    if (d.success) {
      setLoginUser(username)
      loginSuccess.value = true
      clearTimeout(enterTimer)
      enterTimer = setTimeout(() => {
        needLogin.value = false
        loginLoading.value = false
        enterWorkspace()
      }, LOGIN_SUCCESS_MS)
      return
    }
    loginError.value = d.error || '登录失败'
  } catch (e) {
    loginError.value = '网络错误：连不上控制台'
  }
  loginLoading.value = false
}

async function logout() {
  openMenu.value = ''
  try {
    await fetch(`${API}/api/auth/logout`, { method: 'POST' })
  } catch {}
  stopPolling()
  // 退出后断开实时连接；重新登录时再建一条新的
  if (ws) { ws.close(); ws = null }
  loginSuccess.value = false
  needLogin.value = true
}

// 接口返回 401（登录过期）：回到登录页
const _origFetch = window.fetch
window.fetch = async (...args) => {
  const res = await _origFetch(...args)
  if (res.status === 401 && !(args[0] + '').includes('/api/auth/')) {
    needLogin.value = true
  }
  return res
}
watch(needLogin, (value) => {
  if (value) { stopPolling(); loginSuccess.value = false; clearTimeout(enterTimer) }
})

// ---- 顶部工作栏 ----
const navItems = [
  { name: 'collection', to: '/', label: '项目', icon: 'ph ph-squares-four' },
  { name: 'chat', to: '/chat', label: '开发对话', icon: 'ph ph-chat-teardrop-text' },
  { name: 'tasks', to: '/tasks', label: '任务中心', icon: 'ph ph-list-checks' },
  { name: 'files', to: '/files', label: '文件管理', icon: 'ph ph-folder' },
  { name: 'terminal', to: '/terminal', label: '终端与日志', icon: 'ph ph-terminal-window' },
  { name: 'release', to: '/release', label: '发布与版本', icon: 'ph ph-rocket-launch' }
]
const moreItems = [
  { name: 'cocreate', to: '/cocreate', label: '智创', icon: 'ph ph-users-three' },
  { name: 'canvas', to: '/canvas', label: '画板', icon: 'ph ph-frame-corners' }
]
const ROUTE_TITLES = { collection: '项目', chat: '开发对话', tasks: '任务中心', files: '文件管理', terminal: '终端与日志', release: '发布与版本', cocreate: '智创', canvas: '画板', 'visual-edit': '可视化编辑' }

const navOpen = ref(false)
const moreOpen = ref(false)
// 导航抽屉里展开的环境（'' | dev | prod）
const drawerEnv = ref('')
const showSettings = ref(false)
const openMenu = ref('')
const projectMenuRef = ref(null)
const devMenuRef = ref(null)
const prodMenuRef = ref(null)
const userMenuRef = ref(null)

const isTiny = ref(window.innerWidth < 420)
const onResize = () => { isTiny.value = window.innerWidth < 420 }
window.addEventListener('resize', onResize)

const crumb = computed(() => contextTitle.value || ROUTE_TITLES[router.currentRoute.value.name] || '')
const userInitial = computed(() => (loginUser.value ? loginUser.value.trim().charAt(0).toUpperCase() : 'D'))
const quickApps = computed(() => appsOf(currentProjectId.value))
const quickAppsLabel = computed(() => (currentProject.value ? `${currentProject.value.name} 的应用` : '全部应用'))
const devLabel = computed(() => (appStatus.value === 'running' ? '运行中' : appStatus.value === 'restarting' ? '重启中' : '已停止'))
const prodLabel = computed(() => (prodStatus.value === 'running' ? '运行中' : prodStatus.value === 'publishing' ? '发布中' : '已停止'))

const statusDot = (status) => (status === 'running' ? 'bg-ok'
  : status === 'restarting' || status === 'publishing' ? 'bg-warn animate-pulse'
  : 'bg-line-2')

// 启动 / 停止 / 重启环境（原来是"应用与项目"页顶部的一组按钮）。发布到生产环境在"发布与版本"页和项目页里
async function envAction(which, action) {
  openMenu.value = ''
  if (which === 'prod' && !confirm('确定停止生产环境？停止后已发布的应用暂时打不开，重新发布后恢复。')) return
  if (which === 'dev' && action === 'restart') setEnvStatus('dev', 'restarting')
  try {
    await fetch(which === 'dev' ? `/api/app/${action}` : `/api/app-prod/${action}`, { method: 'POST' })
  } catch {}
  setTimeout(refresh, 2000)
}

// 抽屉里的环境操作：与顶栏走同一个函数；发起后收起抽屉，让用户看到状态变化
function drawerEnvAction(which, action) {
  navOpen.value = false
  envAction(which, action)
}
function toggleMenu(name) {
  openMenu.value = openMenu.value === name ? '' : name
}
function chooseProject(id) {
  openMenu.value = ''
  setCurrentProject(id)
}
function newProject() {
  openMenu.value = ''
  router.push('/').then(() => { window.dispatchEvent(new CustomEvent('new-project')) })
}
function openSettings() {
  navOpen.value = false
  showSettings.value = true
}
function toggleNav() {
  setNavCollapsed(!navCollapsed.value)
}
function onDocClick(e) {
  if (!openMenu.value) return
  const refs = { project: projectMenuRef, dev: devMenuRef, prod: prodMenuRef, user: userMenuRef }
  const root = refs[openMenu.value]
  if (!root || root.value === null || !root.value.contains(e.target)) openMenu.value = ''
}

// ---- 任务中心角标：进行中的任务数，来自任务记录（实时事件 task_updated + 定时读取） ----
const activeTaskCount = ref(0)
let taskCountTimer = null
let taskCountRefreshTimer = null
async function fetchActiveTaskCount() {
  try {
    const r = await fetch(`${API}/api/tasks?status=active&limit=1`)
    const d = await r.json()
    if (d.success) activeTaskCount.value = typeof d.total === 'number' ? d.total : 0
  } catch {}
}
// 任务状态变化的事件可能很密（每一步都会发）：合并成每半秒最多读一次
function scheduleTaskCountRefresh() {
  clearTimeout(taskCountRefreshTimer)
  taskCountRefreshTimer = setTimeout(fetchActiveTaskCount, 500)
}
taskCountTimer = setInterval(fetchActiveTaskCount, 15000)

// ---- 日志（"终端与日志"页面读取；这里只负责从实时连接写入） ----
const { appendLog } = useLogs()

// ---- 实时连接 ----
let ws = null
function connectWs() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = import.meta.env.DEV ? 'ws://localhost:3000' : `${protocol}//${location.host}`
  if (!ws) {
    // 断开后自动重连（规则见 utils/reconnecting-socket.js）；重复调用 connectWs 不会产生第二条连接
    ws = createReconnectingSocket(url, (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.type === 'app_logs' && data.logs) {
          appendLog('app', data.logs)
        } else if (data.type === 'control_logs' && data.logs) {
          appendLog('control', data.logs)
        } else if (data.type === 'shell_logs' && data.logs) {
          appendLog('shell', data.logs)
        } else if (data.type === 'task_updated' && data.task) {
          // WebSocket 消息类型 task_updated：任务状态变化，按服务端的总数刷新角标
          scheduleTaskCountRefresh()
        }
      } catch {}
    })
  }
  ws.open()
}

onMounted(async () => {
  await checkAuth()
  if (!needLogin.value) enterWorkspace()
  document.addEventListener('click', onDocClick)
})
onUnmounted(() => {
  if (ws) ws.close()
  stopPolling()
  clearInterval(taskCountTimer)
  clearTimeout(taskCountRefreshTimer)
  clearTimeout(enterTimer)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('click', onDocClick)
})
</script>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  overflow: hidden;
  background: var(--background);
  color: var(--text-primary);
}

/* ---- 顶部工作栏 ---- */
.topbar {
  position: relative;
  z-index: 30;
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--topbar-h);
  padding: 0 10px 0 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.brand { display: inline-flex; align-items: center; margin-right: 4px; text-decoration: none; border-radius: 4px; }
.topbar-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  max-width: 260px;
  padding: 0 10px;
  border-radius: 4px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s;
}
.topbar-item:hover { background: var(--surface-raised); }
.topbar-right { display: flex; align-items: center; gap: 2px; flex: none; }
.avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
}

/* ---- 主体：导航 + 页面 ---- */
.app-body { flex: 1; min-height: 0; display: flex; }
.workspace { position: relative; flex: 1; min-width: 0; overflow: hidden; }

.sidenav {
  flex: none;
  display: flex;
  flex-direction: column;
  width: var(--nav-w);
  background: var(--sidebar);
  border-right: 1px solid var(--border);
  transition: width 0.18s ease;
}
.sidenav.is-collapsed { width: var(--nav-w-collapsed); }
.nav-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 10px 8px; }
.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 36px;
  margin-bottom: 2px;
  padding: 0 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.nav-item:hover { color: var(--text-primary); background: var(--surface-raised); }
.nav-item.is-active { color: var(--accent); background: var(--accent-soft); }
.nav-icon { flex: none; width: 20px; font-size: 18px; text-align: center; }
.nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.nav-badge {
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}
.nav-group { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border-subtle); }
.nav-group-toggle {
  display: flex;
  align-items: center;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  border-radius: 4px;
}
.nav-group-toggle:hover { color: var(--text-secondary); }
.nav-foot { flex: none; display: flex; align-items: center; padding: 8px; border-top: 1px solid var(--border); }
.nav-collapse {
  flex: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.nav-collapse:hover { color: var(--text-primary); background: var(--surface-raised); }
.is-collapsed .nav-item { justify-content: center; padding: 0; }
.is-collapsed .nav-label,
.is-collapsed .nav-badge { display: none; }
/* 折叠后保留“展开导航”按钮（否则收起后没法再展开），与设置按钮上下排在一起 */
.is-collapsed .nav-group-toggle { display: none; }
.is-collapsed .nav-foot { flex-direction: column; padding: 8px; }

/* 抽屉里的 DEV / PROD 入口：只在窄屏的抽屉里显示（要写在下面的窄屏规则之前） */
.nav-env { display: none; }

/* ---- 窄屏：导航变成抽屉 ---- */
@media (max-width: 767px) {
  .sidenav {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 50;
    width: 224px;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }
  .sidenav.is-open { transform: translateX(0); }
  .sidenav .nav-item { justify-content: flex-start; padding: 0 10px; }
  .sidenav .nav-label, .sidenav .nav-badge { display: initial; }
  .sidenav .nav-group-toggle { display: flex; }
  .sidenav .nav-collapse { display: none; }
  .sidenav .nav-foot { flex-direction: row; }
  .nav-env { display: block; margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border-subtle); }
  .nav-env .nav-item { gap: 10px; }
  .nav-env-body {
    margin: 2px 0 4px 9px;
    padding: 4px 0;
    border-left: 1px solid var(--border);
    border-radius: 0 4px 4px 0;
    background: var(--surface-sunken);
  }
  .nav-env-body .menu-label { padding-left: 12px; }
}
</style>
