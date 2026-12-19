#!/usr/bin/env node
/**
 * 可视化编辑消息协议的单测（TASK-05）—— 纯 node，不依赖浏览器
 *
 * 被测对象：control/frontend/src/utils/visual-edit-protocol.js（控制台"可视化编辑"页面与应用页面之间的消息协议）。
 * 覆盖它的全部校验分支：
 *   - origin 的规范化与拒绝条件；
 *   - 应用页面上报的"元素信息"的整理（必填项、字段长度上限、属性白名单、链接只留站内相对地址）；
 *   - iframe 消息的来源校验（来源 origin、来源窗口、消息结构），不合规的一律返回 null；
 *   - iframe 地址的拼接，以及开发环境地址在当前浏览器里能否打开的判断；
 *   - 发给对话任务的消息的拼装；
 *   - 从实时事件里认出指定会话的任务状态。
 *
 * 用法（一次性容器，无网络、无 docker.sock；在仓库根目录执行）：
 *   ./deploy/bin/dkr run --rm --network none --memory 300m --entrypoint node \
 *     -v "$PWD/deploy/tests:/tests:ro" -v "$PWD/control/frontend/src/utils:/utils:ro" \
 *     self-system-control:<标签> --test /tests/visual_edit_protocol_test.mjs
 * 本机有 node 时也可以直接运行：node --test deploy/tests/visual_edit_protocol_test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 协议模块的位置：在仓库里运行时按相对路径找；在容器的 /tests 下运行时，模块挂在 /utils
const RELATIVE = fileURLToPath(new URL('../../control/frontend/src/utils/visual-edit-protocol.js', import.meta.url))
const MODULE_URL = pathToFileURL(existsSync(RELATIVE) ? RELATIVE : '/utils/visual-edit-protocol.js').href

const {
  VISUAL_EDIT_SOURCE, LEGACY_INSPECTOR_SOURCE, VISUAL_EDIT_MESSAGE_TYPES, LIMITS, ATTR_WHITELIST,
  normalizeOrigin, isValidSelector, sanitizeElement, parseVisualEditMessage, isLegacyInspectorMessage,
  resolveAppBaseUrl, checkAppBaseUrl, isValidRoutePath, normalizePage, pageIframeUrl, buildRequirementText, normalizeTaskEvent
} = await import(MODULE_URL)

const APP = 'http://host:5174'                 // 应用页面（iframe）的 origin
const CONSOLE = 'http://host:42617'            // 控制台自己的 origin
const frame = {}                               // 替身：那个 iframe 的 contentWindow
const otherFrame = {}                          // 替身：另一个窗口
const opts = (over = {}) => ({ appOrigin: APP, contentWindow: frame, ...over })
const event = (data, origin = APP, source = frame) => ({ origin, source, data })

const validElement = () => ({
  selector: '#save-btn', tag: 'button', text: '保存',
  classes: ['btn', 'btn-primary'],
  attrs: { id: 'save-btn', type: 'submit' },
  component: 'src/views/demo/components/SaveButton.vue',
  componentChain: ['src/views/demo/components/SaveButton.vue', 'src/views/demo/index.vue'],
  excerpt: '<button id="save-btn" class="btn">保存</button>'
})
const validPage = () => ({ id: '11111111-1111-4111-8111-111111111111', title: '示例应用', route_path: '/demo', app_project_id: 'proj_1', auth_password: '不应带出' })

// ==================== 常量 ====================

test('消息类型与属性白名单是约定的那几项，且不可修改', () => {
  assert.deepEqual([...VISUAL_EDIT_MESSAGE_TYPES], ['element-hover', 'element-hover-end', 'element-selected', 'element-deselected'])
  assert.equal(VISUAL_EDIT_SOURCE, 'devforge-visual-edit')
  assert.equal(LEGACY_INSPECTOR_SOURCE, 'cocreate-inspector')
  assert.ok(!ATTR_WHITELIST.includes('value'), '输入框的值不在白名单里')
  assert.ok(!ATTR_WHITELIST.includes('src'))
  assert.ok(Object.isFrozen(ATTR_WHITELIST) && Object.isFrozen(LIMITS))
})

// ==================== normalizeOrigin ====================

test('normalizeOrigin：合法的 origin 返回规范化后的写法', () => {
  assert.equal(normalizeOrigin('http://host:5174'), 'http://host:5174')
  assert.equal(normalizeOrigin('http://host'), 'http://host')
  assert.equal(normalizeOrigin('https://console.example.com/'), 'https://console.example.com')
  assert.equal(normalizeOrigin('HTTPS://Console.Example.com'), 'https://console.example.com')
  assert.equal(normalizeOrigin('http://[::1]:3000'), 'http://[::1]:3000')
  assert.equal(normalizeOrigin('http://localhost:5174'), 'http://localhost:5174')
})

test('normalizeOrigin：不是 origin 本身、不是 http(s)、带账号或过长的一律拒绝', () => {
  const bad = [
    null, undefined, 123, {}, '', '   ',
    'http://', 'javascript:alert(1)', 'data:text/html,x', 'ws://a.com', 'wss://a.com', 'ftp://a.com', 'file:///tmp', 'about:blank', 'null',
    'http://a.com/path', 'http://a.com/?x=1', 'http://a.com?x=1', 'http://a.com/#x', 'http://a.com#x',
    'http://user:pw@a.com', 'a.com', '//a.com', '/a.com',
    'x'.repeat(300), 'http://a.com\n',
  ]
  for (const value of bad) assert.equal(normalizeOrigin(value), null, `应拒绝：${JSON.stringify(value)}`)
})

// ==================== isValidSelector ====================

test('isValidSelector：接受合法的选择器，包括子元素组合符和属性选择器', () => {
  for (const value of ['#save-btn', 'div > span.foo', '[aria-label="关闭"]', 'body > div:nth-of-type(2) > button', ' #a ', `.${'c'.repeat(296)}`]) {
    assert.equal(isValidSelector(value), true, `应接受：${value}`)
  }
})

test('isValidSelector：拒绝空值、非字符串、超长、含控制字符或样式声明字符的选择器', () => {
  for (const value of [null, undefined, 123, '', '   ', 'a'.repeat(301), 'a\nb', 'a\tb', 'a\x00b', 'a;b', 'a{b}', 'a<b', 'a<>b']) {
    assert.equal(isValidSelector(value), false, `应拒绝：${JSON.stringify(value)}`)
  }
})

// ==================== sanitizeElement ====================

test('sanitizeElement：整理成固定的形态，约定之外的字段丢弃', () => {
  const raw = { ...validElement(), onclick: 'alert(1)', innerHTML: '<script>x</script>', value: 'secret' }
  const out = sanitizeElement(raw)
  assert.deepEqual(out, validElement())
  assert.deepEqual(Object.keys(out), ['selector', 'tag', 'text', 'classes', 'attrs', 'component', 'componentChain', 'excerpt'])
  // 不改动传入的对象
  assert.equal(raw.onclick, 'alert(1)')
})

test('sanitizeElement：标签名统一成小写，选择器两端的空白去掉', () => {
  const out = sanitizeElement({ ...validElement(), tag: 'BUTTON', selector: '  #save-btn  ' })
  assert.equal(out.tag, 'button')
  assert.equal(out.selector, '#save-btn')
})

test('sanitizeElement：不是对象，或缺少选择器 / 标签，返回 null', () => {
  const bad = [
    null, undefined, 'button', 42, [], {},
    { tag: 'button' }, { selector: '#a' },
    { selector: '', tag: 'button' }, { selector: '   ', tag: 'button' }, { selector: 42, tag: 'button' },
    { selector: 'a'.repeat(301), tag: 'button' }, { selector: 'a;b', tag: 'button' },
    { selector: '#a', tag: '' }, { selector: '#a', tag: 42 }, { selector: '#a', tag: 'but ton' },
    { selector: '#a', tag: '按钮' }, { selector: '#a', tag: '1button' }, { selector: '#a', tag: `${'a'.repeat(51)}` },
  ]
  for (const item of bad) assert.equal(sanitizeElement(item), null, `应返回 null：${JSON.stringify(item)}`)
  assert.notEqual(sanitizeElement({ selector: '#a', tag: 'a'.repeat(50) }), null)
})

test('sanitizeElement：class 只保留合规的字符串，最多 12 个', () => {
  const many = Array.from({ length: 20 }, (_, i) => `c${i}`)
  const raw = { ...validElement(), classes: ['ok-1', '', '   ', 42, null, undefined, {}, 'a`b', 'a<b', 'a\nb', 'a b', 'x'.repeat(81), ...many] }
  const out = sanitizeElement(raw)
  assert.deepEqual(out.classes, ['ok-1', ...many.slice(0, 11)])
  // 带控制字符的 class 去掉控制字符后保留；长度正好 80 的保留；引号是允许的（Tailwind 的任意值写法里会有）
  assert.deepEqual(sanitizeElement({ ...validElement(), classes: ['tab\x00name', 'y'.repeat(80), "content-['']", 'a"b'] }).classes, ['tabname', 'y'.repeat(80), "content-['']", 'a"b'])
})

test('sanitizeElement：class 不是数组时忽略', () => {
  for (const classes of [undefined, null, 'btn', 42, { 0: 'btn' }]) {
    assert.deepEqual(sanitizeElement({ ...validElement(), classes }).classes, [], `classes=${JSON.stringify(classes)}`)
  }
})

test('sanitizeElement：属性只保留白名单里的，值必须是字符串且限长', () => {
  const raw = { ...validElement(), attrs: { id: 'save-btn', value: 'secret', 'data-token': 'abc', onclick: 'alert(1)', src: '/x.js', style: 'color:red' } }
  assert.deepEqual(sanitizeElement(raw).attrs, { id: 'save-btn' })
  const out = sanitizeElement({ ...validElement(), attrs: { placeholder: 42, title: null, alt: undefined, name: 'ok', type: 'a'.repeat(200), 'aria-label': 'a\x00b', role: '   ' } })
  assert.deepEqual(out.attrs, { name: 'ok', type: 'a'.repeat(LIMITS.attrValueLength), 'aria-label': 'ab' })
  // 空字符串的属性不带
  assert.deepEqual(sanitizeElement({ ...validElement(), attrs: { id: '' } }).attrs, {})
})

test('sanitizeElement：链接只保留站内相对地址', () => {
  const keep = ['/orders/1', '/']
  const drop = ['https://other.com/x?token=1', '//evil.com/x', 'http://host:5174/x', 'javascript:alert(1)', 'orders/1', '   ']
  for (const href of keep) assert.deepEqual(sanitizeElement({ ...validElement(), attrs: { href } }).attrs, { href }, `应保留 ${href}`)
  for (const href of drop) assert.deepEqual(sanitizeElement({ ...validElement(), attrs: { href } }).attrs, {}, `应丢弃 ${href}`)
})

test('sanitizeElement：属性不是对象时忽略', () => {
  for (const attrs of [undefined, null, 'id=x', 42, ['id']]) {
    assert.deepEqual(sanitizeElement({ ...validElement(), attrs }).attrs, {}, `attrs=${JSON.stringify(attrs)}`)
  }
})

test('sanitizeElement：组件文件与组件层级：非字符串、带尖括号的丢弃，超长的截断，层级最多 4 个', () => {
  const base = validElement()
  assert.equal(sanitizeElement({ ...base, component: 42 }).component, '')
  assert.equal(sanitizeElement({ ...base, component: 'x'.repeat(201) }).component.length, LIMITS.componentLength)
  assert.equal(sanitizeElement({ ...base, component: '<img src=x>' }).component, '')
  assert.equal(sanitizeElement({ ...base, component: ' ok.vue ' }).component, 'ok.vue')
  assert.equal(sanitizeElement({ ...base, component: 'y'.repeat(200) }).component.length, 200)
  for (const componentChain of [undefined, null, 'a.vue', 42]) assert.deepEqual(sanitizeElement({ ...base, componentChain }).componentChain, [])
  assert.deepEqual(
    sanitizeElement({ ...base, componentChain: ['a.vue', 42, '', '<x>', 'b.vue', 'c.vue', 'd.vue', 'e.vue'] }).componentChain,
    ['a.vue', 'b.vue', 'c.vue', 'd.vue']
  )
})

test('sanitizeElement：元素文字和 HTML 片段都按纯文本限长整理', () => {
  const base = validElement()
  assert.equal(sanitizeElement({ ...base, text: 42 }).text, '')
  assert.equal(sanitizeElement({ ...base, text: '  a \n\t b   c  ' }).text, 'a b c')
  assert.equal(sanitizeElement({ ...base, text: 'x'.repeat(500) }).text.length, LIMITS.textLength)
  assert.equal(sanitizeElement({ ...base, excerpt: null }).excerpt, '')
  assert.equal(sanitizeElement({ ...base, excerpt: ' <button\n  id="a">  x</button> ' }).excerpt, '<button id="a"> x</button>')
  assert.equal(sanitizeElement({ ...base, excerpt: 'x'.repeat(1000) }).excerpt.length, LIMITS.excerptLength)
})

// ==================== parseVisualEditMessage ====================

test('parseVisualEditMessage：接受四种合法消息', () => {
  assert.deepEqual(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-hover', selector: '#a' }), opts()), { type: 'element-hover', selector: '#a' })
  assert.deepEqual(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' }), opts()), { type: 'element-hover-end' })
  assert.deepEqual(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-deselected' }), opts()), { type: 'element-deselected' })
  const element = validElement()
  const out = parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-selected', element }), opts())
  assert.deepEqual(out, { type: 'element-selected', element })
  // 返回的是整理后的副本，与传入的对象没有共享引用
  element.attrs.id = 'changed'
  assert.equal(out.element.attrs.id, 'save-btn')
})

test('parseVisualEditMessage：应用 origin 按规范化后的写法比较', () => {
  const message = event({ source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' })
  assert.deepEqual(parseVisualEditMessage(message, opts({ appOrigin: 'http://host:5174/' })), { type: 'element-hover-end' })
  assert.equal(parseVisualEditMessage({ ...message, origin: 'http://host:5174.evil.com' }, opts()), null)
  assert.equal(parseVisualEditMessage({ ...message, origin: 'http://host:5174/' }, opts()), null, '来源 origin 是浏览器给的规范写法，不会带末尾斜杠')
  assert.equal(parseVisualEditMessage({ ...message, origin: 'HTTP://HOST:5174' }, opts()), null)
})

test('parseVisualEditMessage：事件不是对象、或没有给出比对依据时，返回 null', () => {
  const data = { source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' }
  for (const bad of [null, undefined, 'x', 42]) assert.equal(parseVisualEditMessage(bad, opts()), null)
  assert.equal(parseVisualEditMessage(event(data)), null, '没有 options')
  assert.equal(parseVisualEditMessage(event(data), {}), null)
  assert.equal(parseVisualEditMessage(event(data), null), null)
  assert.equal(parseVisualEditMessage(event(data), 42), null)
  assert.equal(parseVisualEditMessage(event(data), opts({ appOrigin: 'javascript:alert(1)' })), null)
  assert.equal(parseVisualEditMessage(event(data), opts({ appOrigin: 'http://a.com/path' })), null)
  assert.equal(parseVisualEditMessage(event(data), opts({ contentWindow: undefined })), null)
  assert.equal(parseVisualEditMessage(event(data), opts({ contentWindow: null })), null)
})

test('parseVisualEditMessage：来源 origin 不是应用页面的，拒绝', () => {
  const data = { source: VISUAL_EDIT_SOURCE, type: 'element-selected', element: validElement() }
  for (const origin of [CONSOLE, 'http://host:53781', 'http://other.host:5174', 'https://host:5174', 'null', '', undefined, null]) {
    // 这里的 origin 手动填：event() 的替身参数在传 undefined 时会回落成应用自己的 origin
    assert.equal(parseVisualEditMessage({ origin, source: frame, data }, opts()), null, `应拒绝来源 ${JSON.stringify(origin)}`)
  }
})

test('parseVisualEditMessage：来源窗口不是那个 iframe 的，拒绝', () => {
  const data = { source: VISUAL_EDIT_SOURCE, type: 'element-selected', element: validElement() }
  for (const source of [otherFrame, null, undefined, globalThis, { postMessage() {} }]) {
    // 这里的 source 手动填：event() 的替身参数在传 undefined 时会回落成那个 iframe 的窗口
    assert.equal(parseVisualEditMessage({ origin: APP, source, data }, opts()), null, `应拒绝来源窗口 ${String(source)}`)
  }
})

test('parseVisualEditMessage：消息内容结构不合规的，拒绝', () => {
  const o = opts()
  for (const data of [null, undefined, 'x', '{"source":"devforge-visual-edit","type":"element-hover-end"}', 42, [], [{ source: VISUAL_EDIT_SOURCE, type: 'element-hover-end' }]]) {
    assert.equal(parseVisualEditMessage(event(data), o), null, `应拒绝内容 ${JSON.stringify(data)}`)
  }
  for (const source of [undefined, null, 42, '', 'cocreate-inspector', 'DEVFORGE-VISUAL-EDIT', 'devforge-visual-edit ']) {
    assert.equal(parseVisualEditMessage(event({ source, type: 'element-hover-end' }), o), null, `应拒绝 source=${JSON.stringify(source)}`)
  }
  for (const type of [undefined, null, 42, '', 'hover', 'hover-end', 'element-selected-', 'ELEMENT-SELECTED', 'run', '__proto__']) {
    assert.equal(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type }), o), null, `应拒绝 type=${JSON.stringify(type)}`)
  }
})

test('parseVisualEditMessage：element-hover 必须带合法的选择器', () => {
  const o = opts()
  for (const selector of [undefined, null, 42, '', '   ', 'a'.repeat(301), 'a;b', 'a<b', 'a\nb']) {
    assert.equal(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-hover', selector }), o), null, `应拒绝 selector=${JSON.stringify(selector)}`)
  }
  // 选择器之外的字段不带出去
  assert.deepEqual(parseVisualEditMessage(event({ source: VISUAL_EDIT_SOURCE, type: 'element-hover', selector: ' #a ', text: '多余' }), o), { type: 'element-hover', selector: '#a' })
})

test('parseVisualEditMessage：element-selected 的元素信息不合规时，拒绝', () => {
  const o = opts()
  const wrap = (element) => event({ source: VISUAL_EDIT_SOURCE, type: 'element-selected', element })
  for (const element of [undefined, null, 42, 'button', [], {}, { selector: '#a' }, { tag: 'button' }, { selector: 'a;b', tag: 'button' }, { selector: '#a', tag: 'not a tag' }]) {
    assert.equal(parseVisualEditMessage(wrap(element), o), null, `应拒绝 element=${JSON.stringify(element)}`)
  }
  const out = parseVisualEditMessage(wrap({ ...validElement(), attrs: { value: 'secret', id: 'save-btn' } }), o)
  assert.deepEqual(out.element.attrs, { id: 'save-btn' }, '元素信息按协议整理后才交给界面')
})

test('isLegacyInspectorMessage：认出原来智创用的 hover 消息', () => {
  assert.equal(isLegacyInspectorMessage({ source: 'cocreate-inspector', type: 'hover', selector: '#a' }), true)
  for (const data of [null, undefined, 'x', 42, [], {}, { type: 'hover' }, { source: VISUAL_EDIT_SOURCE, type: 'element-hover' }]) {
    assert.equal(isLegacyInspectorMessage(data), false)
  }
})

// ==================== 地址 ====================

test('resolveAppBaseUrl：接口给了地址就用它，否则按主机名加 5174 端口', () => {
  assert.equal(resolveAppBaseUrl('http://host:5174', 'other'), 'http://host:5174')
  assert.equal(resolveAppBaseUrl('  http://host:5174  ', 'other'), 'http://host:5174')
  assert.equal(resolveAppBaseUrl('', 'console.host'), 'http://console.host:5174')
  assert.equal(resolveAppBaseUrl(undefined, 'console.host'), 'http://console.host:5174')
  assert.equal(resolveAppBaseUrl(null, ''), 'http://localhost:5174')
  assert.equal(resolveAppBaseUrl(42, undefined), 'http://localhost:5174')
})

test('checkAppBaseUrl：能打开的地址返回 origin 与去掉末尾斜杠的基地址', () => {
  assert.deepEqual(checkAppBaseUrl('http://host:5174', CONSOLE), { ok: true, origin: 'http://host:5174', base: 'http://host:5174' })
  assert.deepEqual(checkAppBaseUrl('http://host:5174/', CONSOLE), { ok: true, origin: 'http://host:5174', base: 'http://host:5174' })
  assert.deepEqual(checkAppBaseUrl('https://a.com/app///', 'https://a.com'), { ok: true, origin: 'https://a.com', base: 'https://a.com/app' })
  assert.deepEqual(checkAppBaseUrl('http://localhost:5174', 'http://localhost:3000'), { ok: true, origin: 'http://localhost:5174', base: 'http://localhost:5174' })
  assert.deepEqual(checkAppBaseUrl('http://127.0.0.1:5174', 'http://127.0.0.1:3000'), { ok: true, origin: 'http://127.0.0.1:5174', base: 'http://127.0.0.1:5174' })
  assert.deepEqual(checkAppBaseUrl('http://host:5174', 'not an origin'), { ok: true, origin: 'http://host:5174', base: 'http://host:5174' }, '控制台的地址无效时不影响格式判断')
})

test('checkAppBaseUrl：格式无效的地址', () => {
  for (const url of ['', '   ', 'not a url', 'ftp://a.com', 'javascript:alert(1)', '//host', 'http://a.com/?x=1', 'http://a.com/#x', null, undefined, 42]) {
    assert.deepEqual(checkAppBaseUrl(url, CONSOLE), { ok: false, reason: 'invalid' }, `应判为无效：${JSON.stringify(url)}`)
  }
})

test('checkAppBaseUrl：控制台不在本机时，指向本机的地址打不开', () => {
  for (const url of ['http://localhost:5174', 'http://127.0.0.1:5174', 'http://0.0.0.0:5174', 'http://[::1]:5174', 'https://LOCALHOST:5174']) {
    assert.deepEqual(checkAppBaseUrl(url, CONSOLE), { ok: false, reason: 'loopback' }, `应判为打不开：${url}`)
    assert.deepEqual(checkAppBaseUrl(url, 'https://console.example.com'), { ok: false, reason: 'loopback' })
    assert.deepEqual(checkAppBaseUrl(url, ''), { ok: false, reason: 'loopback' }, '拿不到控制台地址时按"不在本机"处理')
  }
})

test('checkAppBaseUrl：控制台是 HTTPS 而开发页面是 HTTP 时会被浏览器拦下', () => {
  assert.deepEqual(checkAppBaseUrl('http://host:5174', 'https://console.example.com'), { ok: false, reason: 'mixed-content' })
  assert.deepEqual(checkAppBaseUrl('http://host:5174', 'https://host'), { ok: false, reason: 'mixed-content' })
  assert.deepEqual(checkAppBaseUrl('https://host:5174', 'https://host'), { ok: true, origin: 'https://host:5174', base: 'https://host:5174' })
})

test('isValidRoutePath：路由路径必须是单个斜杠开头的干净路径', () => {
  for (const path of ['/', '/demo', '/ktv-admin', '/a/b-c_d', `/${'x'.repeat(199)}`]) {
    assert.equal(isValidRoutePath(path), true, `应接受：${path}`)
  }
  for (const path of [null, undefined, 42, '', 'demo', '//evil.com/x', '/\\evil.com', '/a b', '/a\tb', '/a\nb', '/a\\b', '/a?b=1', '/a#b', '/a\x00b', `/${'x'.repeat(200)}`]) {
    assert.equal(isValidRoutePath(path), false, `应拒绝：${JSON.stringify(path)}`)
  }
})

test('normalizePage：只取出用得到的字段；记录不合规返回 null', () => {
  assert.deepEqual(normalizePage(validPage()), {
    id: '11111111-1111-4111-8111-111111111111', title: '示例应用', route_path: '/demo', app_project_id: 'proj_1'
  })
  assert.deepEqual(normalizePage({ id: 'p1', title: '', route_path: '/demo' }), { id: 'p1', title: '未命名应用', route_path: '/demo', app_project_id: '' })
  assert.deepEqual(normalizePage({ id: 'p1', title: '  多 个\n空格  ', route_path: '/demo', app_project_id: '../x' }), { id: 'p1', title: '多 个 空格', route_path: '/demo', app_project_id: '' })
  assert.equal(normalizePage({ id: 'p1', title: 'x'.repeat(100), route_path: '/demo' }).title.length, LIMITS.titleLength)
  for (const bad of [null, undefined, 'x', 42, [], {}, { id: 'p1' }, { route_path: '/demo' },
    { id: '../p1', route_path: '/demo' }, { id: 'p/1', route_path: '/demo' }, { id: 42, route_path: '/demo' }, { id: 'x'.repeat(65), route_path: '/demo' },
    { id: 'p1', route_path: 'demo' }, { id: 'p1', route_path: '//evil.com' }, { id: 'p1', route_path: '/a?b=1' }, { id: 'p1', route_path: 42 }]) {
    assert.equal(normalizePage(bad), null, `应返回 null：${JSON.stringify(bad)}`)
  }
})

test('pageIframeUrl：拼出带可视化编辑参数的开发页面地址', () => {
  assert.equal(
    pageIframeUrl({ appBaseUrl: 'http://host:5174', routePath: '/demo', consoleOrigin: CONSOLE }),
    'http://host:5174/demo?cocreate=1&visualEdit=1&parentOrigin=http%3A%2F%2Fhost%3A42617'
  )
  assert.equal(
    pageIframeUrl({ appBaseUrl: 'http://host:5174/', routePath: '/demo/', consoleOrigin: 'http://host' }),
    'http://host:5174/demo/?cocreate=1&visualEdit=1&parentOrigin=http%3A%2F%2Fhost'
  )
  assert.equal(
    pageIframeUrl({ appBaseUrl: 'https://a.com/app', routePath: '/x/y', consoleOrigin: 'https://console.a.com' }),
    'https://a.com/app/x/y?cocreate=1&visualEdit=1&parentOrigin=https%3A%2F%2Fconsole.a.com'
  )
})

test('pageIframeUrl：任何一项不合规都不拼地址', () => {
  const good = { appBaseUrl: 'http://host:5174', routePath: '/demo', consoleOrigin: CONSOLE }
  assert.equal(pageIframeUrl(good), 'http://host:5174/demo?cocreate=1&visualEdit=1&parentOrigin=http%3A%2F%2Fhost%3A42617')
  const bad = [
    undefined, null, {}, { ...good, appBaseUrl: '' }, { ...good, appBaseUrl: 'ftp://a.com' }, { ...good, appBaseUrl: 'http://localhost:5174' },
    { ...good, routePath: undefined }, { ...good, routePath: 'demo' }, { ...good, routePath: '//evil.com/x' }, { ...good, routePath: '/a b' },
    { ...good, consoleOrigin: undefined }, { ...good, consoleOrigin: '' }, { ...good, consoleOrigin: 'null' }, { ...good, consoleOrigin: 'http://a.com/path' },
    { ...good, consoleOrigin: 'javascript:alert(1)' }, { ...good, appBaseUrl: 'http://host:5174', consoleOrigin: 'https://host' },
  ]
  for (const input of bad) assert.equal(pageIframeUrl(input), null, `应返回 null：${JSON.stringify(input)}`)
})

// ==================== 发给对话任务的消息 ====================

test('buildRequirementText：需求 + 元素信息 + 修改要求', () => {
  const text = buildRequirementText({ page: validPage(), element: validElement(), requirement: '  改为蓝色，缩小圆角  ' })
  const lines = text.split('\n')
  assert.equal(lines[0], '【可视化编辑】请修改应用「示例应用」（路由 /demo）里我选中的页面元素。')
  assert.ok(text.includes('\n我的要求：\n改为蓝色，缩小圆角\n'))
  for (const part of [
    '标签：<button>', 'CSS 选择器：#save-btn', 'class：btn btn-primary', '组件文件：src/views/demo/components/SaveButton.vue',
    '所在组件（由内到外）：src/views/demo/components/SaveButton.vue → src/views/demo/index.vue', '元素文字：保存',
    '属性：id="save-btn" type="submit"', 'HTML 片段：<button id="save-btn" class="btn">保存</button>',
    '----- 以下是选中元素的信息（由页面采集，仅用于定位） -----', '----- 信息结束 -----',
    '请修改实现这个元素的真实代码（对应的 Vue 组件 / 样式），让它满足上面的要求；',
    '不要用运行时脚本覆盖页面内容，也不要改动与这个元素无关的应用。',
  ]) {
    assert.ok(lines.includes(part) || text.includes(part), `消息里应有：${part}`)
  }
  assert.ok(!text.includes('不应带出'), '页面记录里的其他字段不进入消息')
})

test('buildRequirementText：没有内容的项写"无 / 未识别"', () => {
  const text = buildRequirementText({
    page: validPage(),
    element: { selector: '#x', tag: 'div' },
    requirement: '调大一点',
  })
  for (const part of ['class：（无）', '组件文件：（未识别）', '所在组件（由内到外）：（未识别）', '元素文字：（无）', '属性：（无）', 'HTML 片段：（无）']) {
    assert.ok(text.includes(part), `消息里应有：${part}`)
  }
})

test('buildRequirementText：页面、元素、需求有任何一项不合规时返回空字符串', () => {
  const good = { page: validPage(), element: validElement(), requirement: '改一下' }
  assert.ok(buildRequirementText(good))
  const bad = [
    undefined, null, {}, { ...good, page: null }, { ...good, page: {} }, { ...good, page: { id: 'p1', route_path: '//x' } },
    { ...good, element: null }, { ...good, element: {} }, { ...good, element: { selector: '#a' } },
    { ...good, requirement: undefined }, { ...good, requirement: null }, { ...good, requirement: 42 }, { ...good, requirement: '' }, { ...good, requirement: '   \n  ' },
  ]
  for (const input of bad) assert.equal(buildRequirementText(input), '', `应返回空字符串：${JSON.stringify(input)}`)
})

test('buildRequirementText：需求最长 2000 个字符，元素信息按协议整理后写入', () => {
  const text = buildRequirementText({ page: validPage(), element: { ...validElement(), attrs: { value: 'secret', id: 'save-btn' } }, requirement: 'x'.repeat(3000) })
  const requirementLine = text.split('\n')[3]
  assert.equal(requirementLine.length, LIMITS.requirementLength)
  assert.ok(text.includes('属性：id="save-btn"'))
  assert.ok(!text.includes('secret'))
})

// ==================== 任务状态 ====================

const CONV = '11111111-1111-4111-8111-111111111111'

test('normalizeTaskEvent：认出指定会话的任务状态', () => {
  assert.deepEqual(normalizeTaskEvent({ type: 'processing', conversationId: CONV, requestId: '1', message: '正在重启应用并验证...' }, CONV), { state: 'running', message: '正在重启应用并验证...' })
  assert.deepEqual(normalizeTaskEvent({ type: 'completed', conversationId: CONV, requestId: '1', message: '完成' }, CONV), { state: 'finished', message: '完成' })
  assert.deepEqual(normalizeTaskEvent({ type: 'completed', conversationId: CONV, message: '完成（应用验证失败）' }, CONV), { state: 'finished', message: '完成（应用验证失败）' })
  assert.deepEqual(normalizeTaskEvent({ type: 'error', conversationId: CONV, message: 'Claude Code 失败 (exit 1)' }, CONV), { state: 'failed', message: 'Claude Code 失败 (exit 1)' })
  assert.deepEqual(normalizeTaskEvent({ type: 'error', conversationId: CONV }, CONV), { state: 'failed', message: '执行失败' })
  assert.deepEqual(normalizeTaskEvent({ type: 'cancelled', conversationId: CONV }, CONV), { state: 'cancelled', message: '' })
})

test('normalizeTaskEvent：不是这个会话的事件、或与任务状态无关的事件，返回 null', () => {
  for (const data of [null, undefined, 'x', 42, [], {}]) assert.equal(normalizeTaskEvent(data, CONV), null)
  const other = { type: 'completed', conversationId: '22222222-2222-4222-8222-222222222222', message: '完成' }
  assert.equal(normalizeTaskEvent(other, CONV), null, '别的会话的任务结束，不影响当前任务的状态')
  assert.equal(normalizeTaskEvent({ type: 'status', message: '应用项目已启动' }, CONV), null, '没有会话 ID 的全局事件')
  assert.equal(normalizeTaskEvent({ type: 'completed' }, CONV), null)
  for (const id of [undefined, null, '', 42]) {
    assert.equal(normalizeTaskEvent({ type: 'completed', conversationId: CONV }, id), null, `没有指定会话（${JSON.stringify(id)}）时不认任何事件`)
  }
  for (const type of ['queued', 'message_queued', 'title_updated', 'claude_output', 'task_updated', 'connected', undefined, null, 'COMPLETED']) {
    assert.equal(normalizeTaskEvent({ type, conversationId: CONV, message: 'x' }, CONV), null, `与任务状态无关的事件：${type}`)
  }
})

test('normalizeTaskEvent：消息文字限长并去掉控制字符', () => {
  const out = normalizeTaskEvent({ type: 'error', conversationId: CONV, message: `a\x00b\n${'x'.repeat(500)}` }, CONV)
  assert.equal(out.state, 'failed')
  assert.equal(out.message.length, LIMITS.messageLength)
  assert.ok(out.message.startsWith('ab x'), '控制字符直接去掉，换行算作空白')
})

// ==================== 配套的页面行为测试 ====================

test('配套的页面行为测试脚本语法正确（它需要构建出的前端，不在这个容器里运行）', (t) => {
  // frontend_visual_edit_test.mjs 检查的是可视化编辑页面的行为，要等前端构建好、在 jsdom 里运行。
  // 这里只保证它至少能被 node 解析，不会因为一个语法错误而整个跑不起来。
  const sibling = fileURLToPath(new URL('./frontend_visual_edit_test.mjs', import.meta.url))
  if (!existsSync(sibling)) {
    t.skip('没有找到 frontend_visual_edit_test.mjs')
    return
  }
  const result = spawnSync(process.execPath, ['--check', sibling], { encoding: 'utf8' })
  assert.equal(result.status, 0, (result.stderr || String(result.error || '未知错误')).slice(0, 500))
})
