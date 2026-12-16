/**
 * CoCreate DOM Inspector
 *
 * Activated when the page is loaded with ?cocreate=1.
 * Tracks mouse hover over DOM elements and sends selector info
 * to the parent (CoCreateView) via postMessage.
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

function positionOverlay(el) {
  if (!overlay) return
  const rect = el.getBoundingClientRect()
  overlay.style.top = `${rect.top}px`
  overlay.style.left = `${rect.left}px`
  overlay.style.width = `${rect.width}px`
  overlay.style.height = `${rect.height}px`
  overlay.style.display = 'block'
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

  window.parent.postMessage({
    source: 'cocreate-inspector',
    type: 'hover',
    selector,
  }, '*')
}

function onMouseLeave() {
  hideOverlay()
  lastSelector = null
  window.parent.postMessage({ source: 'cocreate-inspector', type: 'hover-end' }, '*')
}

export function initInspector() {
  overlay = createOverlay()
  document.addEventListener('mousemove', onMouseMove, { passive: true })
  document.addEventListener('mouseleave', onMouseLeave)
  console.log('[CoCreate Inspector] Activated')
}

export function destroyInspector() {
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseleave', onMouseLeave)
  if (overlay) { overlay.remove(); overlay = null }
  lastSelector = null
  if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null }
}
