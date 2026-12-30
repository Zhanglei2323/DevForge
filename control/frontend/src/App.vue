<template>
  <!-- 启动中：先确认登录状态 -->
  <div v-if="authLoading" class="min-h-screen flex items-center justify-center bg-bg text-fg-3 text-sm">加载中…</div>

  <!-- 读取登录状态失败（网络异常 / 服务器异常 / 数据无法解析）：如实说明并提供重试。
       这时硬进入工作台，各个模块读不到数据，看到的是一片“空”（TASK-11） -->
  <div v-else-if="authError" class="min-h-screen flex items-center justify-center bg-bg px-6" data-testid="auth-error" role="alert">
    <div class="w-full max-w-sm text-center">
      <BrandLogo :size="40" :wordmark="true" :wordmark-size="24" />
      <h1 class="mt-8 text-xl font-bold text-fg">{{ authTitle }}</h1>
      <p class="mt-3 text-[13px] leading-6 text-fg-2 break-words">登录状态没有读到：<span class="text-fg">{{ reasonOf(authError) }}</span>。</p>
      <p class="mt-1 text-xs leading-5 text-fg-3">控制台和里面的数据不受影响。请检查网络后重试。</p>
      <button type="button" class="btn btn-primary mt-6" data-testid="auth-retry" @click="bootstrap">重试</button>
    </div>
  </div>

  <!-- 登录页 -->
  <LoginView v-else-if="needLogin" :loading="loginLoading" :error="loginError" :success="loginSuccess" :notice="loginNotice" @submit="handleLogin" />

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
          <!-- 项目列表还没有读到（或没有读到）时不显示成“还没有项目”（TASK-11） -->
          <div v-if="!projects.length" class="px-3 py-2 text-xs text-fg-3 leading-relaxed" data-testid="topbar-projects-empty">
            <template v-if="projectsState.status === 'ready'">还没有项目。项目用来把相关的应用和对话归到一起。</template>
            <template v-else-if="projectsState.status === 'loading'">项目列表读取中…</template>
            <template v-else>项目列表没有读到：{{ projectsState.error && projectsState.error.label }}。<button type="button" class="text-accent hover:underline" @click="retryWorkspace">重试</button></template>
          </div>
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
            <span class="dot" :class="devDot"></span><span>DEV</span><i class="ph ph-caret-down text-[11px] text-fg-3"></i>
          </button>
          <div v-if="openMenu === 'dev'" class="menu right-0 top-full mt-1.5 w-72 max-h-80 overflow-y-auto" data-testid="topbar-dev-menu">
            <EnvMenu which="dev" :status="appStatus" :base-url="appBaseUrl" :apps="quickApps" :apps-label="quickAppsLabel" @action="envAction('dev', $event)" />
          </div>
        </div>

        <!-- PROD：生产环境（没有配置访问地址时不显示入口） -->
        <div v-if="appProdBaseUrl" ref="prodMenuRef" class="relative hidden md:block">
          <button type="button" class="topbar-item" data-testid="topbar-prod" :title="`生产环境（PROD）：${prodLabel}`" @click="toggleMenu('prod')">
            <span class="dot" :class="prodDot"></span><span>PROD</span><i class="ph ph-caret-down text-[11px] text-fg-3"></i>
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

    <!-- 与控制台的通信出了问题（网络异常、服务器异常、数据无法解析…）：说明是哪一类，正在自动重试；恢复后自动消失（TASK-11） -->
    <div v-if="connectionBanner" class="conn-banner" :data-kind="connectionBanner.kind" data-testid="connection-banner" role="status">
      <i class="ph ph-plug"></i>
      <span class="flex-1 min-w-0 truncate">{{ connectionBanner.text }}</span>
      <button type="button" class="btn btn-sm shrink-0" @click="retryWorkspace">重试</button>
    </div>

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
              <span class="dot" :class="devDot"></span>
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
                <span class="dot" :class="prodDot"></span>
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

    <!-- 没有被任何地方接住的异常、顶栏上没有成功的操作：提示一次，不让一次操作悄悄没有反应（完整错误仍在浏览器控制台里） -->
    <Teleport to="body">
      <div v-if="unexpected" class="unexpected-toast" data-testid="unexpected-toast" role="alert">
        <i class="ph ph-warning-circle"></i>
        <span class="flex-1 min-w-0">{{ unexpected }}</span>
        <button type="button" class="icon-btn icon-btn-sm" title="关闭提示" @click="unexpected = ''"><i class="ph ph-x"></i></button>
      </div>
    </Teleport>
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
import { request, reasonOf } from './utils/api'
import { useLogs } from './composables/useLogs'
import {
  useWorkspace, refresh, startPolling, stopPolling, retryWorkspace,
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
// 回到登录页的原因（“登录已失效，请重新登录”）：登录状态过期时说明一声，主动退出时不显示
const loginNotice = ref('')
// 读取登录状态失败的原因（见 utils/api.js）：网络异常、服务器异常、数据无法解析。为空表示已经确认
const authError = ref(null)
// 登录成功后让按钮上的"登录成功"停留片刻再进入工作台
const LOGIN_SUCCESS_MS = 380
let enterTimer = null

const workspace = useWorkspace()
const {
  projects, pages, appStatus, prodStatus, appBaseUrl, appProdBaseUrl,
  currentProjectId, currentProject, loginUser, navCollapsed, contextTitle, appsOf,
  projectsState, pagesState, devState, prodState, connection
} = workspace

// 读取登录状态。读不到时不猜：原来这里按“已登录”进入工作台，网络不好时看到的就是一片空列表；
// 现在停在说明原因的页面上，可以重试。返回是否确认了登录状态。
//   silent  自动重试时不切换“加载中”，页面不会每隔几秒闪一次
const AUTH_RETRY_MS = 5000
let authRetryTimer = null
async function checkAuth({ silent = false } = {}) {
  clearTimeout(authRetryTimer)
  if (!silent) authLoading.value = true
  const res = await request(`${API}/api/auth/check`, { plain: true })
  if (!res.ok) {
    authError.value = res
    // 没读到就每 5 秒自动再试一次（网络恢复后自己会好，不必守着点“重试”）
    authRetryTimer = setTimeout(() => bootstrap({ silent: true }), AUTH_RETRY_MS)
  } else {
    authError.value = null
    const d = res.data || {}
    needLogin.value = !!(d.authEnabled && !d.authenticated)
  }
  if (!silent) authLoading.value = false
  return res.ok
}
const authTitle = computed(() => (authError.value && (authError.value.kind === 'server' || authError.value.kind === 'parse')
  ? '控制台暂时无法访问'
  : '连不上控制台'))
// 启动：先确认登录状态；已登录才进入工作台（没有读到登录状态时停在说明原因的页面上）
async function bootstrap({ silent = false } = {}) {
  const confirmed = await checkAuth({ silent })
  if (confirmed && !needLogin.value) enterWorkspace()
}
function onOnline() {
  // 浏览器报告网络恢复：还停在“连不上控制台”时立即重试一次（不等下一个 5 秒）。
  // 工作台里的数据由 useWorkspace 在网络恢复时立即重读一遍，实时连接各自会重连
  if (authError.value) bootstrap({ silent: true })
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
  // 登录接口的 401 表示账号或密码不对（不是“登录已失效”）；429 是入口对登录的限速；其余原因见 utils/api.js
  const res = await request(`${API}/api/auth/login`, { method: 'POST', body: { username, password }, login: true })
  if (res.ok) {
    setLoginUser(username)
    loginSuccess.value = true
    loginNotice.value = ''
    clearTimeout(enterTimer)
    enterTimer = setTimeout(() => {
      needLogin.value = false
      loginLoading.value = false
      enterWorkspace()
    }, LOGIN_SUCCESS_MS)
    return
  }
  loginError.value = res.kind === 'network' ? '网络错误：连不上控制台' : (res.error || '登录失败')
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
  loginNotice.value = ''      // 主动退出：不提示“登录已失效”
  needLogin.value = true
}

// 接口返回 401（登录过期）：回到登录页
const _origFetch = window.fetch
window.fetch = async (...args) => {
  // 接口数据一律不进浏览器缓存（同一次会话里、换过网络之后，看到的都是控制台此刻的数据）。
  // utils/api.js 里的请求自己带了这一项；这里兜住各个页面里直接调用 fetch 的地方
  const url = typeof args[0] === 'string' ? args[0] : ''
  const init = args[1]
  if (/^(\.?\/)?api\//.test(url) && (!init || (!init.cache && (!init.method || String(init.method).toUpperCase() === 'GET')))) {
    args[1] = { ...(init || {}), cache: 'no-store' }
  }
  const res = await _origFetch(...args)
  // 登录状态失效（例如控制台重启过、或会话过期）：回到登录页并说明原因，重新登录后进入工作台时数据会重新读一遍
  if (res.status === 401 && !url.includes('/api/auth/')) {
    loginNotice.value = '登录已失效，请重新登录'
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
// 环境状态还没有读到过（第一次读取就失败了）：不能显示成“已停止”，标成“状态未知”；读到过之后的失败保留上一次的状态，
// 由下面的通信异常提示条说明
const envUnknown = (state) => state.status === 'error' && !state.loaded
const devLabel = computed(() => (envUnknown(devState.value) ? '状态未知' : appStatus.value === 'running' ? '运行中' : appStatus.value === 'restarting' ? '重启中' : '已停止'))
const prodLabel = computed(() => (envUnknown(prodState.value) ? '状态未知' : prodStatus.value === 'running' ? '运行中' : prodStatus.value === 'publishing' ? '发布中' : '已停止'))
const devDot = computed(() => (envUnknown(devState.value) ? 'bg-warn' : statusDot(appStatus.value)))
const prodDot = computed(() => (envUnknown(prodState.value) ? 'bg-warn' : statusDot(prodStatus.value)))

// ---- 通信异常提示条：最近一轮刷新里有数据没读到（见 useWorkspace.js 的 connection）----
const CONNECTION_TEXT = {
  network: () => (typeof navigator !== 'undefined' && navigator.onLine === false
    ? '网络已断开：恢复后会自动重新连接并刷新数据。'
    : '网络异常：连不上控制台。正在自动重试，恢复后会自动刷新数据。'),
  server: '控制台出现异常：有数据没有读到。正在自动重试，控制台里的任务不受影响。',
  parse: '控制台返回的数据无法解析：可能经过了代理或安全软件的改写。正在自动重试。',
  forbidden: '控制台拒绝了请求：请用地址栏里显示的正式地址访问，或重新登录。正在自动重试。',
  rate: '请求过于频繁：稍等片刻后会自动重试。'
}
const connectionBanner = computed(() => {
  if (connection.value.status !== 'down' || !connection.value.error) return null
  const { kind } = connection.value.error
  const text = typeof CONNECTION_TEXT[kind] === 'function' ? CONNECTION_TEXT[kind]() : (CONNECTION_TEXT[kind] || `有数据没有读到（${connection.value.error.label}）。正在自动重试。`)
  return { kind, text: connection.value.count > 1 ? `${text}（${connection.value.count} 项）` : text }
})

// ---- 没有被任何地方接住的异常 ----
// 界面上的一次操作如果以未处理的 Promise 拒绝结束，原来不会有任何提示。这里提示一次（同样的内容 10 秒内不重复），
// 完整的错误仍在浏览器控制台里。只显示错误对象自己的说明文字
const unexpected = ref('')
let unexpectedTimer = null
let unexpectedLast = ''
let unexpectedAt = 0
function reportUnexpected(reason) {
  const text = String((reason && reason.message) || reason || '未知错误').replace(/\s+/g, ' ').slice(0, 160)
  if (!text) return
  const now = Date.now()
  if (text === unexpectedLast && now - unexpectedAt < 10000) return
  unexpectedLast = text
  unexpectedAt = now
  unexpected.value = `操作没有完成：${text}`
  clearTimeout(unexpectedTimer)
  unexpectedTimer = setTimeout(() => { unexpected.value = '' }, 8000)
}
const onUnhandled = (e) => reportUnexpected(e && e.reason)
// 顶栏上的操作（启动 / 停止 / 重启环境）没有成功：在同一个位置说明原因
function showActionFailure(text) {
  unexpected.value = text
  clearTimeout(unexpectedTimer)
  unexpectedTimer = setTimeout(() => { unexpected.value = '' }, 8000)
}
// 组件内部（渲染、事件处理、生命周期）的异常由 Vue 统一交给 main.js 里登记的处理函数，再送到这里；
// 不监听 window 的 error 事件：ResizeObserver 之类的良性提示也会走这个事件，会变成误报
window.__devforgeReportError = reportUnexpected
window.addEventListener('online', onOnline)
window.addEventListener('unhandledrejection', onUnhandled)

const statusDot = (status) => (status === 'running' ? 'bg-ok'
  : status === 'restarting' || status === 'publishing' ? 'bg-warn animate-pulse'
  : 'bg-line-2')

// 启动 / 停止 / 重启环境（原来是"应用与项目"页顶部的一组按钮）。发布到生产环境在"发布与版本"页和项目页里
const ENV_ACTION_LABEL = { start: '启动', stop: '停止', restart: '重启' }
async function envAction(which, action) {
  openMenu.value = ''
  if (which === 'prod' && !confirm('确定停止生产环境？停止后已发布的应用暂时打不开，重新发布后恢复。')) return
  if (which === 'dev' && action === 'restart') setEnvStatus('dev', 'restarting')
  // 启动 / 重启要等应用容器起来，可能比较久：这里不设等待上限（与原来的行为一致，由随后的状态读取反映结果）
  const res = await request(which === 'dev' ? `/api/app/${action}` : `/api/app-prod/${action}`, { method: 'POST', timeoutMs: 0 })
  // 没有成功时说明原因：原来失败时没有任何提示，看起来像按钮没反应
  if (!res.ok) showActionFailure(`${ENV_ACTION_LABEL[action] || ''}${which === 'dev' ? '开发环境' : '生产环境'}没有成功：${res.error}`)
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
  await bootstrap()
  document.addEventListener('click', onDocClick)
})
onUnmounted(() => {
  if (ws) ws.close()
  stopPolling()
  clearInterval(taskCountTimer)
  clearTimeout(taskCountRefreshTimer)
  clearTimeout(enterTimer)
  clearTimeout(authRetryTimer)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('online', onOnline)
  window.removeEventListener('unhandledrejection', onUnhandled)
  if (window.__devforgeReportError === reportUnexpected) window.__devforgeReportError = undefined
  clearTimeout(unexpectedTimer)
  document.removeEventListener('click', onDocClick)
})
</script>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  /* 100dvh（Chrome 108 / Firefox 101 起支持）之前的浏览器退回 100vh：否则这一行被忽略，工作台没有高度、布局散掉 */
  height: 100vh;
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

/* ---- 通信异常提示条（TASK-11）：顶栏下方一条，说明原因；恢复后消失 ---- */
.conn-banner {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 14px;
  background: var(--surface-raised);
  border-bottom: 1px solid var(--border-strong);
  color: var(--warning);
  font-size: 12px;
  line-height: 18px;
}
.conn-banner > i { flex: none; font-size: 16px; }
.conn-banner .btn { height: 24px; }

/* ---- 没有被接住的异常：底部提示一次 ---- */
.unexpected-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 200;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: min(560px, calc(100vw - 32px));
  padding: 8px 8px 8px 12px;
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  box-shadow: var(--shadow-lg);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 20px;
}
.unexpected-toast > i { flex: none; font-size: 18px; color: var(--warning); }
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
