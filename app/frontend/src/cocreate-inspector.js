/**
 * CoCreate DOM Inspector
 *
 * Activated when the page is loaded with ?cocreate=1.
 * Tracks mouse hover over DOM elements and sends selector info
 * to the parent (CoCreateView) via postMessage.
 *
 * ------
 * 可视化编辑（TASK-05）
 *
 * 页面地址在 ?cocreate=1 之外再带上 visualEdit=1&parentOrigin=<控制台的 origin> 时，进入"点击选中"模式
 * （只有开发构建才有：生产构建里 import.meta.env.DEV 为 false，这一段不会生效）：
 *   - 鼠标移动仍然高亮候选元素（与原来相同的选择器计算）；
 *   - 单击选中元素：页面自己的点击、拖动、表单提交都不会触发；
 *   - 选中后把元素的位置信息（选择器、标签、文字、class、少量属性、所在组件文件、HTML 片段）发给控制台，
 *     控制台据此发起一个普通的对话任务，由 Claude Code 修改真实代码，再通过热更新显示出来。
 *
 * 权限边界：这个脚本只做"选中元素、上报位置信息"，不提供任何能修改代码的能力。能修改代码的是控制台里
 * 需要登录的对话任务。原有的 hover 消息（发给任意来源的父页面）保持不变。
 */

// ==================== @medv/finder (MIT, Anton Medvedev) ====================
// Source: https://github.com/antonmedv/finder — inlined to avoid npm dependency

const acceptedAttrNames = new Set(['role', 'name', 'aria-label', 'rel', 'href']);
function _attr(name, value) {
  let nameIsOk = acceptedAttrNames.has(name);
  nameIsOk ||= name.startsWith('data-') && _wordLike(name);
  let valueIsOk = _wordLike(value) && value.length < 100;
  valueIsOk ||= value.startsWith('#') && _wordLike(value.slice(1));
  return nameIsOk && valueIsOk;
}
function _wordLike(name) {
  if (/^[a-z\-]{3,}$/i.test(name)) {
    const words = name.split(/-|[A-Z]/);
    for (const word of words) {
      if (word.length <= 2) return false;
      if (/[^aeiou]{4,}/i.test(word)) return false;
    }
    return true;
  }
  return false;
}
function _idName(name) { return _wordLike(name); }
function _className(name) { return _wordLike(name); }
function _indexOf(input, tagName) {
  const parent = input.parentNode;
  if (!parent) return undefined;
  let child = parent.firstChild, i = 0;
  while (child) {
    if (child.nodeType === Node.ELEMENT_NODE && (tagName === undefined || child.tagName.toLowerCase() === tagName)) i++;
    if (child === input) break;
    child = child.nextSibling;
  }
  return i;
}
function _nthChild(tagName, index) { return tagName === 'html' ? 'html' : `${tagName}:nth-child(${index})`; }
function _nthOfType(tagName, index) { return tagName === 'html' ? 'html' : `${tagName}:nth-of-type(${index})`; }
function _tie(element, config) {
  const level = [];
  const elementId = element.getAttribute('id');
  if (elementId && config.idName(elementId)) level.push({ name: '#' + CSS.escape(elementId), penalty: 0 });
  for (let i = 0; i < element.classList.length; i++) {
    const name = element.classList[i];
    if (config.className(name)) level.push({ name: '.' + CSS.escape(name), penalty: 1 });
  }
  for (let i = 0; i < element.attributes.length; i++) {
    const a = element.attributes[i];
    if (config.attr(a.name, a.value)) level.push({ name: `[${CSS.escape(a.name)}="${CSS.escape(a.value)}"]`, penalty: 2 });
  }
  const tag = element.tagName.toLowerCase();
  if (config.tagName(tag)) {
    level.push({ name: tag, penalty: 5 });
    const idx = _indexOf(element, tag);
    if (idx !== undefined) level.push({ name: _nthOfType(tag, idx), penalty: 10 });
  }
  const nth = _indexOf(element);
  if (nth !== undefined) level.push({ name: _nthChild(tag, nth), penalty: 50 });
  return level;
}
function _selector(path) {
  let node = path[0], query = node.name;
  for (let i = 1; i < path.length; i++) {
    const level = path[i].level || 0;
    query = node.level === level - 1 ? `${path[i].name} > ${query}` : `${path[i].name} ${query}`;
    node = path[i];
  }
  return query;
}
function _penalty(path) { return path.reduce((acc, n) => acc + n.penalty, 0); }
function _byPenalty(a, b) { return _penalty(a) - _penalty(b); }
function* _combinations(stack, path = []) {
  if (stack.length > 0) {
    for (let node of stack[0]) yield* _combinations(stack.slice(1), path.concat(node));
  } else yield path;
}
function _unique(path, rootDoc) {
  const css = _selector(path);
  return rootDoc.querySelectorAll(css).length === 1;
}
function _fallback(input, rootDoc) {
  let i = 0, current = input; const path = [];
  while (current && current !== rootDoc) {
    const tag = current.tagName.toLowerCase();
    const idx = _indexOf(current, tag);
    if (idx === undefined) return;
    path.push({ name: _nthOfType(tag, idx), penalty: NaN, level: i });
    current = current.parentElement; i++;
  }
  if (_unique(path, rootDoc)) return path;
}
function* _search(input, config, rootDoc) {
  const stack = []; let paths = [], current = input, i = 0;
  while (current && current !== rootDoc) {
    const level = _tie(current, config);
    for (const n of level) n.level = i;
    stack.push(level); current = current.parentElement; i++;
    paths.push(..._combinations(stack));
    if (i >= config.seedMinLength) {
      paths.sort(_byPenalty);
      for (const c of paths) yield c;
      paths = [];
    }
  }
  paths.sort(_byPenalty);
  for (const c of paths) yield c;
}
function* _optimize(path, input, config, rootDoc, startTime) {
  if (path.length > 2 && path.length > config.optimizedMinLength) {
    for (let i = 1; i < path.length - 1; i++) {
      if (new Date() - startTime > config.timeoutMs) return;
      const np = [...path]; np.splice(i, 1);
      if (_unique(np, rootDoc) && rootDoc.querySelector(_selector(np)) === input) {
        yield np; yield* _optimize(np, input, config, rootDoc, startTime);
      }
    }
  }
}
function finder(input, options = {}) {
  if (input.nodeType !== Node.ELEMENT_NODE) throw new Error('Not an element');
  if (input.tagName.toLowerCase() === 'html') return 'html';
  const config = {
    root: document.body, idName: _idName, className: _className,
    tagName: () => true, attr: _attr, timeoutMs: 500,
    seedMinLength: 3, optimizedMinLength: 2, maxNumberOfPathChecks: Infinity,
    ...options,
  };
  const rootDoc = config.root.nodeType === Node.DOCUMENT_NODE ? config.root : config.root.ownerDocument;
  const startTime = new Date();
  let foundPath, count = 0;
  for (const candidate of _search(input, config, rootDoc)) {
    if (new Date() - startTime > config.timeoutMs || count >= config.maxNumberOfPathChecks) {
      const fp = _fallback(input, rootDoc);
      if (!fp) throw new Error('Timeout');
      return _selector(fp);
    }
    count++;
    if (_unique(candidate, rootDoc)) { foundPath = candidate; break; }
  }
  if (!foundPath) throw new Error('Selector not found');
  const optimized = [..._optimize(foundPath, input, config, rootDoc, startTime)];
  optimized.sort(_byPenalty);
  return optimized.length > 0 ? _selector(optimized[0]) : _selector(foundPath);
}

// ==================== Inspector ====================

let overlay = null
let lastSelector = null
let throttleTimer = null
const THROTTLE_MS = 100
// 可视化编辑模式的配置 { parentOrigin }；页面地址没有要求这个模式时为 null，原有行为完全不变
let visualEdit = null

function createOverlay() {
  const el = document.createElement('div')
  el.id = 'cocreate-inspector-overlay'
  el.style.cssText = `
    position: fixed;
    pointer-events: none;
    z-index: 99999;
    background: rgba(168, 61, 30, 0.08);
    border: 1px solid rgba(168, 61, 30, 0.3);
    border-radius: 3px;
    transition: all 0.15s ease;
    display: none;
  `
  document.body.appendChild(el)
  return el
}

function placeOverlay(box, el) {
  if (!box) return
  const rect = el.getBoundingClientRect()
  box.style.top = `${rect.top}px`
  box.style.left = `${rect.left}px`
  box.style.width = `${rect.width}px`
  box.style.height = `${rect.height}px`
  box.style.display = 'block'
}

function positionOverlay(el) {
  placeOverlay(overlay, el)
}

function hideOverlay() {
  if (overlay) overlay.style.display = 'none'
}

function onMouseMove(e) {
  if (throttleTimer) return
  throttleTimer = setTimeout(() => { throttleTimer = null }, THROTTLE_MS)

  const target = document.elementFromPoint(e.clientX, e.clientY)
  if (!target || target === overlay || target === document.body || target === document.documentElement) {
    hideOverlay()
    if (visualEdit && lastSelector) {
      // 可视化编辑模式：鼠标移到了页面空白处，告诉控制台"当前没有指向任何元素"
      lastSelector = null
      postToConsole({ source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' })
    }
    return
  }

  let selector
  try {
    selector = finder(target, { timeoutMs: 200 })
  } catch {
    return
  }

  if (selector === lastSelector) return
  lastSelector = selector

  positionOverlay(target)

  if (visualEdit) {
    // 可视化编辑模式：只把选择器发给控制台指定的 origin，不发给任意来源
    postToConsole({ source: VISUAL_EDIT_SOURCE, type: 'element-hover', selector })
    return
  }

  window.parent.postMessage({
    source: 'cocreate-inspector',
    type: 'hover',
    selector,
  }, '*')
}

function onMouseLeave() {
  hideOverlay()
  lastSelector = null
  if (visualEdit) {
    postToConsole({ source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' })
    return
  }
  window.parent.postMessage({ source: 'cocreate-inspector', type: 'hover-end' }, '*')
}

export function initInspector() {
  overlay = createOverlay()
  document.addEventListener('mousemove', onMouseMove, { passive: true })
  document.addEventListener('mouseleave', onMouseLeave)
  console.log('[CoCreate Inspector] Activated')
  visualEdit = readVisualEditConfig()
  if (visualEdit) startVisualEdit()
}

export function destroyInspector() {
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseleave', onMouseLeave)
  if (overlay) { overlay.remove(); overlay = null }
  lastSelector = null
  if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null }
  if (visualEdit) stopVisualEdit()
}

// ==================== 可视化编辑（点击选中） ====================

const VISUAL_EDIT_SOURCE = 'devforge-visual-edit'
const HINT_TEXT = '可视化编辑：点击页面元素以选中 · Esc 取消'
// 挑选元素期间，这些页面自身的交互一律不触发（点击在拦截的同时用来选中元素）
const BLOCKED_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'submit']
// 随元素上报的属性（白名单）。不带 value：输入框里可能是用户填写的密码等内容
const ATTR_WHITELIST = ['id', 'name', 'type', 'placeholder', 'title', 'alt', 'role', 'aria-label', 'for', 'href']
const TEXT_LIMIT = 200        // 元素文字最多带上的字符数
const EXCERPT_LIMIT = 400     // HTML 片段最多带上的字符数
const CLASS_LIMIT = 12
const CHAIN_LIMIT = 4         // 最多向上追溯几个组件文件
const BIG_ELEMENT = 300       // 子元素超过这个数时，HTML 片段只保留元素本身，不展开子元素

let selectionOverlay = null   // 选中元素的高亮框
let hintBar = null            // 页面顶部的提示条
let selectedEl = null
let staleWatcher = null

/** 只接受 origin 本身：http(s) 协议，不带路径、查询串、锚点、账号信息。合法时返回规范化后的 origin */
function normalizeOrigin(value) {
  if (typeof value !== 'string' || !value || value.length > 200) return null
  // 浏览器解析地址时会悄悄去掉首尾的空白和控制字符；这里要求传入的就是干净的 origin 本身
  if (value !== value.trim() || /[\x00-\x1f\x7f]/.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  return url.origin
}

/**
 * 页面地址是否要求进入可视化编辑模式，以及控制台的 origin 是什么。
 * 三个条件缺一不可：开发构建、地址里明确写了 visualEdit=1、parentOrigin 是合法的 origin；页面被直接打开（没有父页面）时也不启用。
 */
function readVisualEditConfig() {
  // 生产构建里这个条件恒为 false：可视化编辑的代码不会被打进生产页面
  if (!import.meta.env.DEV) return null
  let params
  try { params = new URLSearchParams(window.location.search) } catch { return null }
  if (params.get('cocreate') !== '1' || params.get('visualEdit') !== '1') return null
  if (window.parent === window) return null
  const parentOrigin = normalizeOrigin(params.get('parentOrigin'))
  return parentOrigin ? { parentOrigin } : null
}

/** 发给控制台。目标 origin 是控制台在地址里指定的那一个（不用 '*'，别的页面收不到） */
function postToConsole(message) {
  if (!visualEdit || window.parent === window) return
  try {
    window.parent.postMessage(message, visualEdit.parentOrigin)
  } catch {}
}

function createSelectionOverlay() {
  const el = document.createElement('div')
  el.id = 'devforge-visual-edit-selection'
  el.style.cssText = `
    all: initial;
    position: fixed;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    pointer-events: none;
    z-index: 99998;
    box-sizing: border-box;
    border: 2px solid rgb(37, 99, 235);
    background: rgba(37, 99, 235, 0.1);
    border-radius: 3px;
    display: none;
  `
  document.body.appendChild(el)
  return el
}

function createHintBar() {
  const el = document.createElement('div')
  el.id = 'devforge-visual-edit-hint'
  el.setAttribute('role', 'status')
  el.textContent = HINT_TEXT
  // 样式全部内联，并且不响应鼠标：不依赖应用自己的样式，也不挡住页面上的任何操作
  el.style.cssText = `
    all: initial;
    position: fixed;
    top: 8px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 100000;
    pointer-events: none;
    max-width: calc(100vw - 24px);
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(28, 25, 23, 0.82);
    color: #fff;
    font: 12px/18px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
  `
  document.body.appendChild(el)
  return el
}

function startVisualEdit() {
  selectionOverlay = createSelectionOverlay()
  hintBar = createHintBar()
  for (const type of BLOCKED_EVENTS) document.addEventListener(type, onInteract, { capture: true, passive: false })
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('scroll', repositionSelection, { capture: true, passive: true })
  window.addEventListener('resize', repositionSelection)
  // 选中的元素被页面自己移除（例如热更新）时，撤掉选中状态
  if (typeof MutationObserver === 'function' && document.body) {
    staleWatcher = new MutationObserver(dropStaleSelection)
    staleWatcher.observe(document.body, { childList: true, subtree: true })
  }
  console.log('[CoCreate Inspector] 可视化编辑模式已启用')
}

function stopVisualEdit() {
  for (const type of BLOCKED_EVENTS) document.removeEventListener(type, onInteract, { capture: true })
  document.removeEventListener('keydown', onKeyDown, true)
  document.removeEventListener('scroll', repositionSelection, { capture: true })
  window.removeEventListener('resize', repositionSelection)
  if (staleWatcher) { staleWatcher.disconnect(); staleWatcher = null }
  if (selectionOverlay) { selectionOverlay.remove(); selectionOverlay = null }
  if (hintBar) { hintBar.remove(); hintBar = null }
  selectedEl = null
  visualEdit = null
}

function eventElement(e) {
  const target = e.target
  if (!target) return null
  const el = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement
  if (!el || el === document.body || el === document.documentElement) return null
  return el
}

/** 挑选元素期间页面自身的交互一律不触发；点击用来选中元素 */
function onInteract(e) {
  e.preventDefault()
  e.stopPropagation()
  if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation()
  if (e.type !== 'click') return
  const el = eventElement(e)
  if (el) selectElement(el)
}

function onKeyDown(e) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  clearSelection(true)
}

/** 定位不到唯一元素时的兜底：从 body 往下按"第几个同类标签"逐级写出来 */
function fallbackSelector(el) {
  const parts = []
  let current = el
  let guard = 0
  while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body && guard++ < 40) {
    const tag = current.tagName.toLowerCase()
    const index = _indexOf(current, tag)
    parts.unshift(index === undefined ? tag : _nthOfType(tag, index))
    current = current.parentElement
  }
  return parts.length ? `body > ${parts.join(' > ')}` : ''
}

// 组件文件路径统一成相对 src/ 的写法（开发服务器给出的是磁盘上的绝对路径）
function relativeSourcePath(file) {
  const at = file.lastIndexOf('/src/')
  return at >= 0 ? file.slice(at + 1) : file
}

/** 这个元素所在的组件文件，由内到外，最多 CHAIN_LIMIT 个（开发模式下 Vue 才会把组件实例挂在元素上） */
function componentChain(el) {
  const files = []
  let instance = el.__vueParentComponent
  let guard = 0
  while (instance && guard++ < 16 && files.length < CHAIN_LIMIT) {
    const file = instance.type && instance.type.__file
    if (typeof file === 'string' && file.length < 300 && files[files.length - 1] !== relativeSourcePath(file)) {
      files.push(relativeSourcePath(file))
    }
    instance = instance.parent
  }
  return files
}

/** HTML 片段：用副本生成，输入框的值不带走；子元素很多时只保留元素本身 */
function excerptOf(el) {
  let clone
  try {
    const shallow = el.querySelectorAll('*').length > BIG_ELEMENT
    clone = el.cloneNode(!shallow)
  } catch {
    return ''
  }
  try {
    const fields = [clone, ...clone.querySelectorAll('input, textarea, select, option')]
    for (const field of fields) {
      field.removeAttribute('value')
      if (field.tagName === 'TEXTAREA') field.textContent = ''
    }
  } catch {}
  let html = ''
  try { html = clone.outerHTML } catch { return '' }
  return html.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT)
}

/** 采集元素的位置信息。每项都限长，只带白名单里的属性 */
function describeElement(el, selector) {
  const classes = []
  for (let i = 0; i < el.classList.length && classes.length < CLASS_LIMIT; i++) {
    const name = el.classList[i]
    if (name && name.length <= 80) classes.push(name)
  }
  const attrs = {}
  for (const name of ATTR_WHITELIST) {
    const value = el.getAttribute(name)
    if (value === null || value === '' || value.length > 160) continue
    // 链接只带站内相对地址：完整地址里可能有带令牌的查询串
    if (name === 'href' && !/^\/(?!\/)/.test(value)) continue
    attrs[name] = value
  }
  const chain = componentChain(el)
  return {
    selector: selector.slice(0, 300),
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT),
    classes,
    attrs,
    component: chain[0] || '',
    componentChain: chain,
    excerpt: excerptOf(el),
  }
}

function selectElement(el) {
  let selector = ''
  try {
    selector = finder(el, { timeoutMs: 300 })
  } catch {
    selector = fallbackSelector(el)
  }
  if (!selector) return
  selectedEl = el
  placeOverlay(selectionOverlay, el)
  postToConsole({ source: VISUAL_EDIT_SOURCE, type: 'element-selected', element: describeElement(el, selector) })
}

function clearSelection(notify) {
  const had = !!selectedEl
  selectedEl = null
  if (selectionOverlay) selectionOverlay.style.display = 'none'
  if (notify && had) postToConsole({ source: VISUAL_EDIT_SOURCE, type: 'element-deselected' })
}

function dropStaleSelection() {
  if (selectedEl && !selectedEl.isConnected) clearSelection(true)
}

function repositionSelection() {
  dropStaleSelection()
  if (selectedEl) placeOverlay(selectionOverlay, selectedEl)
}
