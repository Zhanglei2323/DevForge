/**
 * 可视化编辑 —— 控制台与应用页面之间的消息协议（TASK-05）
 *
 * 这里只有纯函数，不依赖 window / document，方便单独测试。控制台的 VisualEditView 用它做四件事：
 *   1. 校验 iframe（应用页面）发来的 postMessage：来源必须是指定应用的 origin、并且就是那个 iframe 窗口本身，
 *      消息结构、字段长度都必须合规 —— 不合规的一律丢弃；
 *   2. 拼出 iframe 的地址，并判断这个地址在当前浏览器里能不能打开；
 *   3. 把"选中的元素 + 需求"拼成发给对话任务的消息（只用校验、裁剪过的字段）；
 *   4. 从控制台的实时事件里认出"这次修改任务"的状态，只认当前会话的事件。
 *
 * 权限边界：应用页面里的脚本只会上报"选中了哪个元素"，没有任何能修改代码的接口；
 * 能修改代码的是控制台里需要登录的对话任务。
 *
 * 应用侧的实现在 app/frontend/src/cocreate-inspector.js（可视化编辑模式），两边按这里的约定对应。
 */

export const VISUAL_EDIT_SOURCE = 'devforge-visual-edit'
export const LEGACY_INSPECTOR_SOURCE = 'cocreate-inspector'

/** 应用页面会发来的消息类型 */
export const VISUAL_EDIT_MESSAGE_TYPES = Object.freeze(['element-hover', 'element-hover-end', 'element-selected', 'element-deselected'])

/** 各字段的上限（应用页面报上来的内容一律按它裁剪） */
export const LIMITS = Object.freeze({
  originLength: 200,
  selectorLength: 300,
  tagLength: 50,
  textLength: 200,
  classCount: 12,
  classNameLength: 80,
  attrCount: 12,
  attrValueLength: 120,
  componentLength: 200,
  chainLength: 4,
  excerptLength: 600,
  requirementLength: 2000,
  titleLength: 80,
  routeLength: 200,
  idLength: 64,
  messageLength: 300
})

/** 允许随元素带上来的属性（白名单）。没有 value：输入框里可能是用户填写的密码等内容 */
export const ATTR_WHITELIST = Object.freeze(['id', 'name', 'type', 'placeholder', 'title', 'alt', 'role', 'aria-label', 'for', 'href'])

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const TAG_NAME = /^[a-z][a-z0-9-]*$/
// 除制表符、换行、回车以外的控制字符
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
const ANY_CONTROL = /[\x00-\x1f\x7f]/
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i

const stripControl = (value) => (typeof value === 'string' ? value.replace(CONTROL_CHARS, '') : '')

/** 去掉控制字符，连续空白合成一个空格，再按 max 截断 */
function cleanText(value, max) {
  return typeof value === 'string' ? stripControl(value).replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

// ==================== origin ====================

/**
 * 是否是一个合法的 origin，是则返回规范化后的写法（http://host[:port]），否则返回 null。
 * 只接受 origin 本身：不带路径、查询串、锚点、账号信息。
 */
export function normalizeOrigin(value) {
  if (typeof value !== 'string' || !value || value.length > LIMITS.originLength) return null
  // 浏览器解析地址时会悄悄去掉首尾的空白和控制字符；这里要求传入的就是干净的 origin 本身
  if (value !== value.trim() || ANY_CONTROL.test(value)) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  // 输入里的主机名大小写、末尾斜杠可以有出入，以解析结果为准
  return url.origin
}

// ==================== 元素信息 ====================

/**
 * CSS 选择器：非空字符串，长度合规，不含控制字符，也不含选择器里用不到的字符（"<"、花括号、分号）。
 * ">" 是子元素组合符（div > span），是合法的。
 */
export function isValidSelector(value) {
  if (typeof value !== 'string') return false
  const selector = value.trim()
  if (!selector || selector.length > LIMITS.selectorLength) return false
  if (ANY_CONTROL.test(selector) || /[<{};]/.test(selector)) return false
  return true
}

// 链接只保留站内相对地址：完整地址里可能带着令牌之类的查询串
const safeHref = (value) => (/^\/(?!\/)/.test(value) ? value : '')

function cleanPath(value, max) {
  if (typeof value !== 'string') return ''
  const text = stripControl(value).trim().slice(0, max)
  return /[<>`]/.test(text) ? '' : text
}

/**
 * 把应用页面上报的元素信息整理成固定的形态；必需字段不合规时返回 null。
 * 不在约定里的字段一律丢弃，每个字段都限长。
 */
export function sanitizeElement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const selector = typeof raw.selector === 'string' ? raw.selector.trim() : ''
  const tag = typeof raw.tag === 'string' ? raw.tag.trim().toLowerCase() : ''
  if (!isValidSelector(selector) || !TAG_NAME.test(tag) || tag.length > LIMITS.tagLength) return null

  const classes = []
  if (Array.isArray(raw.classes)) {
    for (const item of raw.classes) {
      if (classes.length >= LIMITS.classCount) break
      if (typeof item !== 'string') continue
      // class 名里不能有空白；引号是允许的（Tailwind 的任意值写法里会有，例如 content-['']）
      const name = stripControl(item).trim()
      if (name && name.length <= LIMITS.classNameLength && !/[`<>\s]/.test(name)) classes.push(name)
    }
  }

  const attrs = {}
  if (raw.attrs && typeof raw.attrs === 'object' && !Array.isArray(raw.attrs)) {
    let count = 0
    for (const key of ATTR_WHITELIST) {
      if (count >= LIMITS.attrCount) break
      if (typeof raw.attrs[key] !== 'string') continue
      const text = key === 'href' ? safeHref(cleanText(raw.attrs[key], LIMITS.attrValueLength)) : cleanText(raw.attrs[key], LIMITS.attrValueLength)
      if (!text) continue
      attrs[key] = text
      count += 1
    }
  }

  const componentChain = []
  if (Array.isArray(raw.componentChain)) {
    for (const item of raw.componentChain) {
      if (componentChain.length >= LIMITS.chainLength) break
      const path = cleanPath(item, LIMITS.componentLength)
      if (path) componentChain.push(path)
    }
  }

  return {
    selector,
    tag,
    text: cleanText(raw.text, LIMITS.textLength),
    classes,
    attrs,
    component: cleanPath(raw.component, LIMITS.componentLength),
    componentChain,
    excerpt: cleanText(raw.excerpt, LIMITS.excerptLength)
  }
}

// ==================== 校验 iframe 发来的消息 ====================

/**
 * 校验一条 postMessage 事件，合法时返回整理后的消息，否则返回 null。
 *   event           { origin, source, data }（浏览器的 MessageEvent 就有这三个属性；测试里可以传普通对象）
 *   options.appOrigin     iframe 里应用页面的 origin（必须能通过 normalizeOrigin）
 *   options.contentWindow 那个 iframe 的 contentWindow；消息必须正好来自这个窗口
 * 来源对不上、结构不对、字段超限，都返回 null，调用方不需要再做判断。
 */
export function parseVisualEditMessage(event, options = null) {
  if (!event || typeof event !== 'object') return null
  const { appOrigin, contentWindow } = options || {}
  const expectedOrigin = normalizeOrigin(appOrigin)
  if (!expectedOrigin || !contentWindow) return null
  if (event.origin !== expectedOrigin) return null
  if (event.source !== contentWindow) return null

  const data = event.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  if (data.source !== VISUAL_EDIT_SOURCE) return null

  switch (data.type) {
    case 'element-hover':
      return isValidSelector(data.selector) ? { type: 'element-hover', selector: data.selector.trim() } : null
    case 'element-hover-end':
    case 'element-deselected':
      return { type: data.type }
    case 'element-selected': {
      const element = sanitizeElement(data.element)
      return element ? { type: 'element-selected', element } : null
    }
    default:
      return null
  }
}

/** 是不是原来智创（CoCreate）用的 hover 消息；可视化编辑页面收到后直接忽略 */
export function isLegacyInspectorMessage(data) {
  return !!data && typeof data === 'object' && !Array.isArray(data) && data.source === LEGACY_INSPECTOR_SOURCE
}

// ==================== 地址 ====================

/** 与 CoCreateView、CollectionView 一致：接口给了开发环境地址就用它，否则按当前主机名加 5174 端口拼一个 */
export function resolveAppBaseUrl(configUrl, hostname) {
  if (typeof configUrl === 'string' && configUrl.trim()) return configUrl.trim()
  const host = typeof hostname === 'string' && hostname ? hostname : 'localhost'
  return `http://${host}:5174`
}

/**
 * 开发环境地址在当前浏览器里能不能打开。consoleOrigin 是控制台页面自己的 origin。
 * 返回 { ok: true, origin, base } 或 { ok: false, reason }（reason：invalid / loopback / mixed-content）。
 */
export function checkAppBaseUrl(baseUrl, consoleOrigin = '') {
  let url
  try {
    url = new URL(String(baseUrl || ''))
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'invalid' }
  if (url.search || url.hash) return { ok: false, reason: 'invalid' }
  // 控制台自己的地址无效时（极少见），下面两项判断做不了，只按地址本身的格式判断
  const consoleHref = normalizeOrigin(consoleOrigin)
  const consoleUrl = consoleHref ? new URL(consoleHref) : null
  // 控制台不是在本机打开时，指向"本机"的地址是服务器自己的回环地址，在用户的浏览器里打不开
  if (LOOPBACK_HOST.test(url.hostname) && !(consoleUrl && LOOPBACK_HOST.test(consoleUrl.hostname))) {
    return { ok: false, reason: 'loopback' }
  }
  // 控制台是 HTTPS 时，浏览器会拦下调用了 HTTP 地址的 iframe
  if (consoleUrl && consoleUrl.protocol === 'https:' && url.protocol === 'http:') {
    return { ok: false, reason: 'mixed-content' }
  }
  return { ok: true, origin: url.origin, base: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

/** 路由路径：以单个 / 开头，不含空白、反斜杠、控制字符、查询串和锚点 */
export function isValidRoutePath(value) {
  if (typeof value !== 'string' || !value || value.length > LIMITS.routeLength) return false
  if (ANY_CONTROL.test(value) || /[\s\\?#]/.test(value)) return false
  return value.startsWith('/') && !value.startsWith('//')
}

/** 从页面记录里取出可视化编辑用得到的字段；记录不合规时返回 null */
export function normalizePage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.id !== 'string' || !SAFE_ID.test(raw.id)) return null
  if (!isValidRoutePath(raw.route_path)) return null
  const projectId = typeof raw.app_project_id === 'string' && SAFE_ID.test(raw.app_project_id) ? raw.app_project_id : ''
  return {
    id: raw.id,
    title: cleanText(raw.title, LIMITS.titleLength) || '未命名应用',
    route_path: raw.route_path,
    app_project_id: projectId
  }
}

/**
 * iframe 的地址：开发环境的页面地址 + 可视化编辑参数。
 * 三项里有任何一项不合规都返回 null，不拼出一个来路不明的地址。
 */
export function pageIframeUrl(input = null) {
  const { appBaseUrl, routePath, consoleOrigin } = input || {}
  const base = checkAppBaseUrl(appBaseUrl, consoleOrigin)
  if (!base.ok) return null
  if (!isValidRoutePath(routePath)) return null
  const parentOrigin = normalizeOrigin(consoleOrigin)
  if (!parentOrigin) return null
  return `${base.base}${routePath}?cocreate=1&visualEdit=1&parentOrigin=${encodeURIComponent(parentOrigin)}`
}

// ==================== 发给对话任务的消息 ====================

/**
 * 把"需求 + 选中元素的信息"拼成发给对话的消息。页面、元素、需求有任何一项不合规（或需求为空）时返回空字符串。
 * 元素信息放在明确的分隔线之间：它是从页面上采集来的内容，只用于定位。
 */
export function buildRequirementText(input = null) {
  const { page, element, requirement } = input || {}
  const safePage = normalizePage(page)
  const safeElement = sanitizeElement(element)
  const text = typeof requirement === 'string' ? requirement.trim().slice(0, LIMITS.requirementLength) : ''
  if (!safePage || !safeElement || !text) return ''
  const attrs = Object.entries(safeElement.attrs).map(([key, value]) => `${key}="${value}"`).join(' ')
  return [
    `【可视化编辑】请修改应用「${safePage.title}」（路由 ${safePage.route_path}）里我选中的页面元素。`,
    '',
    '我的要求：',
    text,
    '----- 以下是选中元素的信息（由页面采集，仅用于定位） -----',
    `标签：<${safeElement.tag}>`,
    `CSS 选择器：${safeElement.selector}`,
    `class：${safeElement.classes.join(' ') || '（无）'}`,
    `组件文件：${safeElement.component || '（未识别）'}`,
    `所在组件（由内到外）：${safeElement.componentChain.join(' → ') || '（未识别）'}`,
    `元素文字：${safeElement.text || '（无）'}`,
    `属性：${attrs || '（无）'}`,
    `HTML 片段：${safeElement.excerpt || '（无）'}`,
    '----- 信息结束 -----',
    '',
    '请修改实现这个元素的真实代码（对应的 Vue 组件 / 样式），让它满足上面的要求；',
    '不要用运行时脚本覆盖页面内容，也不要改动与这个元素无关的应用。',
  ].join('\n')
}

// ==================== 任务状态 ====================

/**
 * 从控制台实时连接收到的事件里，认出"指定会话"的任务状态。不是这个会话的事件、或者与任务状态无关的事件，返回 null。
 * 返回 { state, message }，state：running（开始执行）/ finished / failed / cancelled。
 */
export function normalizeTaskEvent(data, conversationId) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  if (typeof conversationId !== 'string' || !conversationId || data.conversationId !== conversationId) return null
  const message = cleanText(data.message, LIMITS.messageLength)
  switch (data.type) {
    case 'processing':
      return { state: 'running', message }
    case 'completed':
      return { state: 'finished', message }
    case 'error':
      return { state: 'failed', message: message || '执行失败' }
    case 'cancelled':
      return { state: 'cancelled', message }
    default:
      return null
  }
}
