<template>
  <div class="app-shell">
    <!-- Loading -->
    <div v-if="authLoading" class="auth-center">
      <p class="auth-hint">加载中...</p>
    </div>

    <!-- 登录（可选的应用级登录：只在设置了 APP_AUTH_USERNAME / APP_AUTH_PASSWORD 时出现；打开页面不再需要控制台密码） -->
    <div v-else-if="needLogin" class="auth-center">
      <form @submit.prevent="handleLogin" class="auth-form">
        <h1 class="auth-title">DevForge</h1>
        <div class="auth-field">
          <label>用户名</label>
          <input v-model="loginForm.username" type="text" autocomplete="username" />
        </div>
        <div class="auth-field">
          <label>密码</label>
          <input v-model="loginForm.password" type="password" autocomplete="current-password" />
        </div>
        <p v-if="loginError" class="auth-error">{{ loginError }}</p>
        <button type="submit" :disabled="loginLoading" class="auth-btn">
          {{ loginLoading ? '登录中...' : '登录' }}
        </button>
      </form>
    </div>

    <!-- 页面访问密码（在控制台给这个应用单独设置了访问密码时出现） -->
    <div v-else-if="accessGate && accessGate.unavailable" class="auth-center">
      <form class="auth-form" @submit.prevent="checkPageAccess">
        <h1 class="auth-title">暂时无法打开</h1>
        <p class="auth-hint">访问策略暂时不可用，请稍后重试。</p>
        <button type="submit" class="auth-btn">重试</button>
      </form>
    </div>
    <div v-else-if="accessGate" class="auth-center">
      <form @submit.prevent="handleAccess" class="auth-form">
        <h1 class="auth-title">需要访问密码</h1>
        <p class="auth-hint access-route">{{ accessGate.route }}</p>
        <template v-if="!accessGate.locked">
          <div class="auth-field">
            <label>访问密码</label>
            <input v-model="accessForm.password" type="password" autocomplete="current-password" />
          </div>
          <button type="submit" :disabled="accessLoading" class="auth-btn">
            {{ accessLoading ? '验证中...' : '进入' }}
          </button>
        </template>
        <p v-else class="auth-hint">这个应用升级前依靠控制台登录保护。请先在 DevForge 控制台为它设置访问密码，或关闭保护。</p>
        <p v-if="accessError" class="auth-error">{{ accessError }}</p>
      </form>
    </div>

    <!-- App content -->
    <router-view v-else />

    <!-- 入口授权已失效：公网入口上受保护的页面，数据请求被拒绝，自动回控制台重新授权没有做成时出现 -->
    <div v-if="entryExpired" class="entry-expired" role="alert">
      <span>页面的数据请求被拒绝：入口的授权可能已经失效。请从 DevForge 控制台重新打开这个页面。</span>
      <a v-if="entryExpiredUrl" :href="entryExpiredUrl">回控制台重新授权</a>
    </div>

    <!-- Debug Console (visible when ?debug=1) -->
    <button v-if="isDebug && debugMinimized" class="debug-fab" @click="debugMinimized = false">
      Console ({{ debugLogs.length }})
    </button>
    <div v-if="isDebug && !debugMinimized" class="debug-panel">
      <div class="debug-header">
        <span class="debug-title">Console <span class="debug-count">{{ debugLogs.length }}</span></span>
        <div class="debug-btns">
          <button @click="clearDebugLogs">Clear</button>
          <button @click="debugMinimized = true">−</button>
        </div>
      </div>
      <div ref="debugBody" class="debug-body">
        <div v-if="!debugLogs.length" class="debug-empty">暂无日志</div>
        <div v-for="(log, i) in debugLogs" :key="i" class="debug-line" :class="'debug-' + log.type">
          <span class="debug-time">{{ log.time }}</span>
          <pre class="debug-msg">{{ log.msg }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, nextTick, watch } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()

// 动态 PWA Manifest：根据路由切换 manifest，使每个页面可以有独立的 PWA 图标和名称
let manifestSeq = 0
function updateManifest(routePath) {
  const link = document.getElementById('pwa-manifest')
  if (link) {
    link.href = `/api/pwa/manifest.json?route=${encodeURIComponent(routePath)}`
  }
  // 同步更新 apple-touch-icon。
  // 页面刚打开、连续切换页面时，会有几次清单请求同时在路上，应答的先后顺序没有保证：
  // 早先那一次（比如路由初始化前的根路径）的应答如果后到，会把应用自己的图标和主题色又覆盖成默认的。
  // 所以只采用最后一次请求的结果，之前的应答直接丢弃
  const seq = ++manifestSeq
  fetch(`/api/pwa/manifest.json?route=${encodeURIComponent(routePath)}`)
    .then(r => r.json())
    .then(manifest => {
      if (seq !== manifestSeq) return
      const icon = manifest.icons?.[0]?.src || ''
      // 应用自己上传的图标在 /pwa-icons/ 下；下面这几个是 DevForge 的默认品牌图标
      const own = !!icon && !/^\/pwa-(192x192|512x512|maskable-512x512)\.png$/.test(icon)
      const appleIcon = document.querySelector('link[rel="apple-touch-icon"]')
      if (appleIcon) {
        appleIcon.href = own ? icon : '/apple-touch-icon.png'
      }
      // 应用自己设置了图标时，标签页上的 favicon 也用它的；没有设置时用 DevForge 的默认图标
      const favicon = document.querySelector('link[rel="icon"][data-default]')
      if (favicon) {
        favicon.type = own ? (/\.svg(\?|$)/i.test(icon) ? 'image/svg+xml' : 'image/png') : 'image/svg+xml'
        favicon.href = own ? icon : (import.meta.env.DEV ? '/favicon-dev.svg' : '/favicon-prod.svg')
      }
      const themeColor = document.querySelector('meta[name="theme-color"]')
      if (themeColor && manifest.theme_color) {
        themeColor.content = manifest.theme_color
      }
    })
    .catch(() => {})
}

watch(() => route.path, (newPath) => {
  updateManifest(newPath)
}, { immediate: true })
const authLoading = ref(true)
const needLogin = ref(false)
// 应用自己是否开了登录（设置了 APP_AUTH_USERNAME / APP_AUTH_PASSWORD）。没有开的时候，接口的 401 不是“应用要登录”
const authEnabled = ref(false)
const loginForm = ref({ username: '', password: '' })
const loginError = ref('')
const loginLoading = ref(false)

async function checkAuth() {
  try {
    const r = await fetch('/api/auth/check')
    const d = await r.json()
    authEnabled.value = d.authEnabled === true
    needLogin.value = d.authEnabled && !d.authenticated
  } catch {
    needLogin.value = false
  } finally {
    authLoading.value = false
  }
}
const authReady = checkAuth()

async function handleLogin() {
  loginLoading.value = true
  loginError.value = ''
  try {
    const r = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(loginForm.value)
    })
    const d = await r.json()
    if (d.success) {
      needLogin.value = false
    } else {
      loginError.value = d.error || '登录失败'
    }
  } catch {
    loginError.value = '网络错误'
  } finally {
    loginLoading.value = false
  }
}

// ---- 401 的统一处理 ----
// 这些接口的 401 不是“应用要登录”：应用自己的登录与访问密码接口（访问密码不正确时 /api/page-access/verify 也返回 401），
// 以及经应用后端 / 开发代理转给控制端的几个接口（首页的应用列表、心跳、清单、重新授权地址）—— 控制端没放行时它们也会返回 401
const NOT_LOGIN_PATHS = ['/api/auth/', '/api/page-access/', '/api/console/', '/api/pages/', '/api/heartbeat', '/api/pwa/']
const requestUrl = (target) => {
  try { return new URL(target instanceof Request ? target.url : String(target), location.href) } catch { return null }
}
// 这个请求是不是“应用自己的接口”（同源的 /api/…，不属于上面那几类）；是的话返回它的路径，否则返回空串
function ownApiPath(target) {
  const u = requestUrl(target)
  if (!u || u.origin !== location.origin || !u.pathname.startsWith('/api/')) return ''
  return NOT_LOGIN_PATHS.some((p) => u.pathname.startsWith(p)) ? '' : u.pathname
}
const _origFetch = window.fetch
window.fetch = async (...args) => {
  const res = await _origFetch(...args)
  const raw = args[0] instanceof Request ? args[0].url : String(args[0])
  if (res.status === 401) {
    if (authEnabled.value) {
      // 应用自己开了登录：接口返回 401 说明没有登录或登录已失效
      if (!raw.includes('/api/auth/') && !raw.includes('/api/page-access/')) needLogin.value = true
    } else if (ownApiPath(args[0])) {
      // 应用自己没有开登录，它的接口却被拒绝：公网入口不再放行这个页面（受保护页面的授权过期了）。
      // 页面是从浏览器缓存里打开时不会经过入口的授权跳转，所以由这里补上（见下面的 reauthorizeEntry）
      reauthorizeEntry()
    }
  } else if (res.ok && ownApiPath(args[0])) {
    entryExpired.value = false
  }
  return res
}

// ---- 入口授权失效时，回控制台的入口重新走一遍授权（TASK-11-CLOSE）----
// 受保护的页面在公网入口上靠一个有时效的授权 Cookie。生产环境的页面会被浏览器（Service Worker）缓存，
// 下次从缓存打开时不再经过入口的跳转，页面能显示，数据请求却被拒绝（401）。
// 这里让页面回到控制台的入口：已登录时入口会重新签发授权并跳回来（感觉上像刷新了一次）；没登录时会停在控制台的登录页。
// 同一个标签页 30 秒内只自动跳一次：回来之后还是被拒绝就不再跳，改为提示，避免来回打转
// 跳走之前先注销页面的缓存机制（见 releaseServiceWorker）：否则授权流程里“回到应用主机名”的那一步会被它拦下来
const REAUTH_KEY = 'devforge_reauth_at'
const REAUTH_MIN_GAP_MS = 30000
const entryExpired = ref(false)
const entryExpiredUrl = ref('')
let reauthorizing = false
const readReauthTime = () => { try { return Number(sessionStorage.getItem(REAUTH_KEY) || 0) } catch { return 0 } }

/**
 * 跳走之前先注销页面的缓存机制（Service Worker）。它会拦下这个主机名上的所有页面跳转，包括授权流程里“回到应用主机名”
 * 的那一步（/__devforge/auth/…）：那一步被它用缓存里的页面应答，到不了服务器，授权就发不下来，页面会停在那个地址上
 * （在真实浏览器里看到的就是这样）。注销只影响之后的跳转；回来之后应用外壳会重新注册它（每次加载都会注册），缓存照常重建
 */
async function releaseServiceWorker() {
  try {
    if (!navigator.serviceWorker || typeof navigator.serviceWorker.getRegistrations !== 'function') return
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map((registration) => registration.unregister()))
  } catch {
    // 注销不了也照样跳：至少不会被挡在半路
  }
}

async function reauthorizeEntry() {
  if (reauthorizing) return
  reauthorizing = true
  try {
    await authReady
    if (authEnabled.value) return
    // 地址由应用后端给出（控制台在授权握手时把自己的公开地址记在了这个主机名上）；只认规范的入口地址
    const r = await fetch(`/api/console/reauthorize?route=${encodeURIComponent(route.path)}`)
    const d = await r.json().catch(() => ({}))
    const url = r.ok && d && typeof d.url === 'string' && /^https?:\/\/[a-z0-9.-]+(:[0-9]+)?\/__devforge\/entry-(dev|prod)\//i.test(d.url) ? d.url : ''
    if (url && Date.now() - readReauthTime() >= REAUTH_MIN_GAP_MS) {
      try { sessionStorage.setItem(REAUTH_KEY, String(Date.now())) } catch {}
      await releaseServiceWorker()
      location.replace(url)
      return
    }
    entryExpiredUrl.value = url
    entryExpired.value = true
  } catch {
    entryExpired.value = true
  } finally {
    reauthorizing = false
  }
}

// ---- 页面访问密码（DEV / PROD 独立访问）----
// 控制台可以给某个应用（页面路由）单独设置访问密码。这里在打开页面前问一下后端：需要密码就先显示输入框
const accessGate = ref(null)          // null = 不需要；{ route, locked } = 需要访问密码；{ unavailable: true } = 访问策略暂不可用
const accessForm = ref({ password: '' })
const accessError = ref('')
const accessLoading = ref(false)

async function checkPageAccess() {
  try {
    const r = await fetch(`/api/page-access/status?route=${encodeURIComponent(route.path)}`)
    if (!r.ok) throw new Error(String(r.status))
    const d = await r.json()
    if (d.connected && !d.available) accessGate.value = { unavailable: true }
    else if (d.protected && !d.authenticated) accessGate.value = { route: d.route, locked: !!d.locked }
    else accessGate.value = null
  } catch {
    // 后端暂时没有响应（开发模式下改动后端代码时会短暂重启）：不拦，稍后路由变化时会再判断。
    // 生产环境下后端自己也会拦截（routes/page-access.js），不依赖这里
    accessGate.value = null
  }
}

async function handleAccess() {
  if (!accessGate.value) return
  accessLoading.value = true
  accessError.value = ''
  try {
    const r = await fetch('/api/page-access/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ route: accessGate.value.route, password: accessForm.value.password })
    })
    const d = await r.json()
    if (d.success) {
      accessForm.value.password = ''
      accessGate.value = null
    } else {
      accessError.value = d.error || '访问密码不正确'
    }
  } catch {
    accessError.value = '网络错误'
  } finally {
    accessLoading.value = false
  }
}

// 页面内跳转（例如从一个应用进入另一个受保护的应用）时重新判断
watch(() => route.path, () => {
  if (authLoading.value) return
  accessError.value = ''
  checkPageAccess()
})

onMounted(async () => {
  await authReady
  checkPageAccess()

  // 智创模式: ?cocreate=1 时激活 DOM Inspector
  const params = new URLSearchParams(window.location.search)
  if (params.get('cocreate') === '1') {
    import('./cocreate-inspector.js').then(m => m.initInspector())
  }
})

// ---- Debug Console (when ?debug=1) ----
const isDebug = ref(false)
const debugMinimized = ref(false)
const debugLogs = ref([])
const debugBody = ref(null)

function clearDebugLogs() {
  debugLogs.value = []
}

function formatDebugArg(a) {
  if (a === null) return 'null'
  if (a === undefined) return 'undefined'
  if (typeof a === 'string') return a
  if (a instanceof Error) return `${a.message}\n${a.stack || ''}`
  try { return JSON.stringify(a, null, 2) } catch { return String(a) }
}

function initDebug() {
  const params = new URLSearchParams(window.location.search)
  if (params.get('debug') !== '1') return
  isDebug.value = true

  const origLog = console.log
  const origWarn = console.warn
  const origError = console.error

  function addLog(type, args) {
    const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    debugLogs.value.push({ type, time, msg: Array.from(args).map(formatDebugArg).join(' ') })
    if (debugLogs.value.length > 500) debugLogs.value = debugLogs.value.slice(-300)
    nextTick(() => {
      if (debugBody.value) debugBody.value.scrollTop = debugBody.value.scrollHeight
    })
  }

  console.log = (...args) => { origLog.apply(console, args); addLog('log', args) }
  console.warn = (...args) => { origWarn.apply(console, args); addLog('warn', args) }
  console.error = (...args) => { origError.apply(console, args); addLog('error', args) }

  window.addEventListener('error', e => {
    addLog('error', [`[Uncaught] ${e.message} at ${e.filename}:${e.lineno}:${e.colno}`])
  })
  window.addEventListener('unhandledrejection', e => {
    addLog('error', [`[UnhandledRejection] ${e.reason}`])
  })
}
initDebug()
</script>

<style>
body { font-family: 'Inter', sans-serif; background: #fafafa; color: #1a1a1a; }
.app-shell { min-height: 100vh; }
.auth-center { display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }
.auth-hint { color: #999; font-size: 14px; }
/* 入口授权失效的提示：贴在页面底部，不挡住页面内容 */
.entry-expired { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 90; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; max-width: min(92vw, 760px); box-sizing: border-box; padding: 10px 16px; border-radius: 8px; background: #3b2f13; color: #f5e6c4; font-size: 13px; line-height: 1.5; box-shadow: 0 6px 20px rgba(0, 0, 0, .25); }
.entry-expired a { color: #ffd479; font-weight: 600; white-space: nowrap; }
.auth-route { text-align: center; word-break: break-all; }
.auth-form { width: 100%; max-width: 360px; }
.auth-title { text-align: center; font-size: 22px; font-weight: 700; margin-bottom: 32px; }
.auth-field { margin-bottom: 16px; }
.auth-field label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; color: #555; }
.auth-field input { width: 100%; padding: 10px 12px; font-size: 14px; border: 1.5px solid #ddd; border-radius: 8px; outline: none; transition: border-color 0.2s; }
.auth-field input:focus { border-color: #333; }
.auth-error { color: #dc2626; font-size: 13px; margin-bottom: 12px; padding: 8px 12px; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; }
.auth-btn { width: 100%; padding: 11px; background: #1a1a1a; color: #fff; font-size: 14px; font-weight: 600; border: none; border-radius: 8px; cursor: pointer; transition: background 0.2s; }
.auth-btn:hover { background: #333; }
.auth-btn:disabled { opacity: 0.5; cursor: not-allowed; }
</style>

<style scoped>
.debug-fab {
  position: fixed;
  bottom: 16px;
  right: 16px;
  z-index: 99999;
  background: #1a1a2e;
  color: #a5b4fc;
  border: 1px solid rgba(255,255,255,0.15);
  border-radius: 20px;
  padding: 8px 16px;
  font-size: 12px;
  font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(0,0,0,0.3);
}
.debug-fab:hover { background: #242450; }
.debug-panel {
  position: fixed;
  right: 0;
  top: 0;
  bottom: 0;
  width: 350px;
  max-width: 90vw;
  background: #1a1a2e;
  color: #d4d4d4;
  font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  z-index: 99999;
  box-shadow: -2px 0 16px rgba(0,0,0,0.4);
}
.debug-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: #16162a;
  border-bottom: 1px solid rgba(255,255,255,0.08);
  min-height: 38px;
}
.debug-title { font-weight: 600; font-size: 12px; color: #a5b4fc; }
.debug-count {
  background: rgba(255,255,255,0.1);
  padding: 1px 6px;
  border-radius: 8px;
  font-size: 10px;
  margin-left: 6px;
  color: #999;
}
.debug-btns { display: flex; gap: 6px; align-items: center; }
.debug-btns button {
  background: none;
  border: 1px solid rgba(255,255,255,0.1);
  color: #999;
  cursor: pointer;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  font-family: inherit;
}
.debug-btns button:hover { color: #fff; border-color: rgba(255,255,255,0.2); }
.debug-body {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.debug-empty {
  color: #555;
  text-align: center;
  padding: 40px 0;
  font-size: 12px;
}
.debug-line {
  display: flex;
  gap: 8px;
  padding: 3px 10px;
  border-bottom: 1px solid rgba(255,255,255,0.02);
  line-height: 1.5;
}
.debug-time { color: #555; flex-shrink: 0; }
.debug-msg {
  white-space: pre-wrap;
  word-break: break-all;
  margin: 0;
  font-family: inherit;
  font-size: inherit;
}
.debug-log { color: #d4d4d4; }
.debug-warn { color: #e5c07b; background: rgba(229,192,123,0.05); }
.debug-error { color: #e06c75; background: rgba(224,108,117,0.05); }
</style>
