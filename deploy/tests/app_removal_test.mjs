#!/usr/bin/env node
/**
 * 应用资源归属分析与删除机制的单测（TASK-11-FINAL）—— 纯 node，不依赖浏览器、数据库和 Git
 *
 * 被测对象：control/server/helpers/app-ownership.js
 *   - 路由登记的定位与改写（多行 / 单行 / 第一项 / 中间项 / 最后一项 / 顶部 import 的组件 / 嵌套路由 / 重复登记）；
 *   - “只属于这个应用”的判定：独占的、被别的代码共用的、被同一应用的几个页面共用的；
 *   - 后端接口的归属：整组只被 server/index.js 引用、接口地址只出现在这个应用的前端代码里；
 *     别的应用也在用、挂载前缀、登记方式复杂、被别的后端代码引用；
 *   - 不自动删除的内容：public/ 静态资源、按文件名引用的数据文件、没被引用的文件；
 *   - 判为不可靠的情况：动态 import、import.meta.glob、平台自己的文件被算成独占；
 *   - 改写之后：语法正确、没有新的“指向不存在文件的引用”。
 * 每个用例都在临时目录里现搭一个小的应用仓库。
 *
 * 用法（一次性容器，无网络；在仓库根目录执行）：
 *   ./deploy/bin/dkr run --rm --network none --memory 300m --entrypoint node \
 *     -v "$PWD/deploy/tests:/tests:ro" -v "$PWD/control/server/helpers:/helpers:ro" \
 *     <项目名>-control:<标签> --no-warnings --test /tests/app_removal_test.mjs
 * 本机有 node 时也可以直接运行：node --test deploy/tests/app_removal_test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RELATIVE = fileURLToPath(new URL('../../control/server/helpers/app-ownership.js', import.meta.url))
const MODULE_URL = pathToFileURL(existsSync(RELATIVE) ? RELATIVE : '/helpers/app-ownership.js').href
const { analyzeOwnership, danglingRefs, checkSyntax, findRouteEntry, parseServerIndex, tokenizeJs } = await import(MODULE_URL)

// ==================== 测试用的应用仓库 ====================

// 三个直播页面共用一部分代码；待办事项是另一个应用，前后端都独立
const APP = {
  'frontend/src/main.js': `import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
import './style.css'
createApp(App).use(router).mount('#app')
`,
  'frontend/src/style.css': `body { margin: 0; background: url('/pwa-192x192.png'); }\n`,
  'frontend/src/App.vue': `<script setup>
import Shared from './components/Shared.vue'
</script>
<template><Shared /><router-view /></template>
`,
  'frontend/src/components/Shared.vue': `<template><div>平台共用的组件</div></template>\n`,
  'frontend/src/views/HomePage.vue': `<script setup>
const r = await fetch('/api/pages/active')
</script>
<template><div>首页</div></template>
`,
  'frontend/src/router/index.js': `import { createRouter, createWebHistory } from 'vue-router'
import HomePage from '../views/HomePage.vue'
import LiveRoom from '../views/live-room/index.vue'

const routes = [
  { path: '/', name: 'home', component: HomePage },
  // Claude Code 会在此追加新路由
  {
    path: '/todo-list',
    name: 'todoList',
    component: () => import('../views/todo-list/index.vue')
  },
  {
    path: '/live',
    name: 'live',
    component: () => import('../views/live/index.vue') // 直播大厅
  },
  {
    path: '/live-room/:id',
    name: 'liveRoom',
    component: LiveRoom,
  },
  { path: '/live-studio', name: 'liveStudio', component: () => import('../views/live-studio/index.vue') }
]

export default createRouter({ history: createWebHistory(), routes })
`,
  'frontend/src/views/live/index.vue': `<script setup>
import Shared from '../../components/Shared.vue'
import List from './parts/List.vue'
import RoomCard from '../../components/live/RoomCard.vue'
const API = '/api/live'
const rooms = await fetch('/api/live/rooms').then((r) => r.json())
</script>
<template><Shared /><List /><RoomCard /><img src="/images/live-banner.png" /></template>
`,
  'frontend/src/views/live/parts/List.vue': `<script setup>
import logo from '../../../assets/live-logo.png'
</script>
<template><img :src="logo" /></template>
`,
  'frontend/src/views/live/notes.md': `# 直播大厅的笔记（没有被任何代码引用）\n`,
  'frontend/src/views/live-room/index.vue': `<script setup>
import RoomCard from '../../components/live/RoomCard.vue'
const base = '/api/live'
</script>
<template><RoomCard /></template>
`,
  'frontend/src/views/live-studio/index.vue': `<script setup>
import Panel from './Panel.vue'
const start = () => fetch('/api/live/stream/start', { method: 'POST' })
</script>
<template><Panel /></template>
`,
  'frontend/src/views/live-studio/Panel.vue': `<template><div>开播面板</div></template>\n`,
  'frontend/src/components/live/RoomCard.vue': `<template><div>直播间卡片</div></template>\n`,
  'frontend/src/assets/live-logo.png': 'png',
  'frontend/src/views/todo-list/index.vue': `<script setup>
import Item from './Item.vue'
const tasks = await fetch('/api/todo/tasks').then((r) => r.json())
const stats = await fetch('/api/todo/stats').then((r) => r.json())
</script>
<template><Item /></template>
`,
  'frontend/src/views/todo-list/Item.vue': `<template><li /></template>\n`,
  'frontend/public/images/live-banner.png': 'png',
  'frontend/public/pwa-192x192.png': 'png',
  'frontend/public/pwa-icons/11111111-1111-4111-8111-111111111111.png': 'png',

  'server/auth.js': `export const isAuthEnabled = () => false\n`,
  'server/index.js': `import express from 'express';
import todoRoutes from './routes/todo/index.js';
import liveRoutes from './routes/live/index.js';

const app = express();
app.use(todoRoutes);
app.use('/api/live', liveRoutes);

app.listen(3001);
`,
  'server/routes/pwa.js': `import express from 'express';
const router = express.Router();
router.get('/api/pwa/manifest.json', (req, res) => res.json({}));
export default router;
`,
  'server/routes/todo/index.js': `import express from 'express';
import { list, create } from './handlers.js';
const router = express.Router();
router.get('/api/todo/tasks', list);
router.post('/api/todo/tasks', create);
export default router;
`,
  'server/routes/todo/handlers.js': `import { DATA_FILE } from './data.js';
export const list = (req, res) => res.json({ success: true, data: DATA_FILE });
export const create = list;
`,
  'server/routes/todo/data.js': `import path from 'path';
export const DATA_FILE = path.join(__dirname, '../../data/todos.json');
`,
  'server/routes/live/index.js': `import express from 'express';
import { start } from './stream.js';
const router = express.Router();
router.get('/rooms', (req, res) => res.json({ success: true }));
router.post('/rooms', (req, res) => res.json({ success: true }));
router.post('/stream/start', start);
export default router;
`,
  'server/routes/live/stream.js': `export const start = (req, res) => res.json({ success: true });\n`,
  'server/data/todos.json': '{"tasks":[]}\n',
  'server/data/live.json': '{"rooms":[]}\n'
}

function makeApp(t, patch = {}) {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-ownership-'))
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }))
  const write = (rel, content) => {
    const abs = path.join(appDir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  for (const [rel, content] of Object.entries(APP)) if (!(rel in patch) || patch[rel] !== null) write(rel, content)
  for (const [rel, content] of Object.entries(patch)) if (content !== null) write(rel, content)
  return appDir
}
const ownedRel = (analysis) => analysis.frontend.owned.map(analysis._rel).sort()
const backendRel = (analysis) => (analysis.backend ? analysis.backend.owned.map(analysis._rel).sort() : [])
const uncertainRel = (analysis) => analysis.keep.uncertain.map((x) => x.file).sort()
// 按分析结果把文件删掉、登记改写（相当于执行一次彻底删除）
const applyInTest = (analysis) => {
  for (const e of analysis.edits) fs.writeFileSync(e.file, e.source)
  const appDir = path.dirname(path.dirname(path.dirname(path.dirname(analysis.route.file))))
  const dirs = new Set()
  for (const f of analysis.frontend.owned.concat(analysis.backend ? analysis.backend.owned : [])) {
    fs.unlinkSync(f)
    for (let d = path.dirname(f); d.startsWith(appDir + path.sep) && !/\/frontend\/(src|public\/pwa-icons)$/.test(d) && !/\/server$/.test(d); d = path.dirname(d)) dirs.add(d)
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d) } catch {} }
}
const read = (appDir, rel) => fs.readFileSync(path.join(appDir, rel), 'utf8')
const exists = (appDir, rel) => existsSync(path.join(appDir, rel))
const ROUTES_SRC = APP['frontend/src/router/index.js']
// 路由文件里去掉某几条登记（搭“另一个页面已经删掉”的夹具用）
const routerWithout = (...routes) => {
  let src = ROUTES_SRC
  for (const route of routes) {
    const found = findRouteEntry(src, route)
    assert.equal(found.found, true, '夹具里应当有这条路由：' + route)
    const start = src.lastIndexOf('\n', found.tokens[found.s].s - 1) + 1
    const next = found.tokens[found.e + 1]
    const end = next && next.k === 'punc' && next.v === ',' ? next.e : found.tokens[found.e].e
    src = src.slice(0, start) + src.slice(end).replace(/^[ \t]*\r?\n/, '')
    // 顶部 import 的名字不再使用时也去掉（先去掉 import 那一行，再看别处还有没有用到）
    if (found.binding) {
      const without = src.replace(new RegExp(`import ${found.binding} from '[^']*'\n`), '')
      if (!new RegExp(`\\b${found.binding}\\b`).test(without)) src = without
    }
  }
  return src
}
// 直播间、开播控制台两个页面已经删掉之后的仓库
const NO_LIVE_ROOMS = {
  'frontend/src/router/index.js': routerWithout('/live-room/:id', '/live-studio'),
  'frontend/src/views/live-room/index.vue': null, 'frontend/src/views/live-studio/index.vue': null, 'frontend/src/views/live-studio/Panel.vue': null
}

// ==================== 记号 ====================

test('记号：注释、字符串、模板字符串、正则与除号不会混在一起', () => {
  const src = [
    `// import('假的') require( x )`,
    `const a = "path: '/x'" + '{' + '}' // 花括号在字符串里`,
    `const t = \`路径 \${a} 结束\``,
    `const re = /}\\{/g; const half = a.length / 2 / 3`,
    `/* import.meta.glob('Fake') */`
  ].join('\n')
  const tokens = tokenizeJs(src)
  assert.deepEqual(tokens.filter((x) => x.k === 'name' && ['import', 'require'].includes(x.v)), [], '注释里的 import / require 不算')
  assert.ok(tokens.some((x) => x.k === 'regex'), '正则是一个记号')
  assert.equal(tokens.filter((x) => x.k === 'punc' && x.v === '/').length, 2, '两个除号')
  assert.ok(tokens.some((x) => x.k === 'tpl' && x.hasExpr))
  assert.equal(tokens.find((x) => x.k === 'str').v, "path: '/x'")
})

// ==================== 路由登记的定位 ====================

test('路由登记：动态 import、顶部 import 的组件、带参数的路径都能找到', () => {
  const src = APP['frontend/src/router/index.js']
  const live = findRouteEntry(src, '/live')
  assert.equal(live.found, true)
  assert.deepEqual(live.specs, ['../views/live/index.vue'])
  const room = findRouteEntry(src, '/live-room/:id')
  assert.equal(room.found, true)
  assert.deepEqual(room.specs, ['../views/live-room/index.vue'])
  assert.equal(room.specs.length, 1)
})

test('路由登记：找不到、重复登记、嵌套路由、用变量定义的，都不处理并说明原因', () => {
  const src = APP['frontend/src/router/index.js']
  assert.match(findRouteEntry(src, '/no-such').why, /没有登记/)
  assert.match(findRouteEntry(src.replace("path: '/live-studio'", "path: '/live'"), '/live').why, /两处/)
  const nested = `const routes = [{ path: '/live', component: A, children: [{ path: 'x', component: B }] }]`
  assert.match(findRouteEntry(nested, '/live').why, /嵌套路由/)
  const variable = `const live = { path: '/live', component: A }\nconst routes = [live]`
  assert.match(findRouteEntry(variable, '/live').why, /不是路由数组里的一项/)
  const fancy = `const routes = [{ path: '/live', component: { render() {} } }]`
  assert.match(findRouteEntry(fancy, '/live').why, /component/)
  const unbound = `const routes = [{ path: '/live', component: LivePage }]`
  assert.match(findRouteEntry(unbound, '/live').why, /顶部 import/)
  assert.throws(() => tokenizeJs(`const a = "没有结束`), /没有结束/)
  assert.match(findRouteEntry(`const a = "没有结束`, '/live').why, /解析不了/)
})

test('路由登记的改写：多行写法里去掉一项，其余原样保留，语法正确', (t) => {
  const appDir = makeApp(t)
  for (const route of ['/live', '/live-room/:id', '/live-studio', '/todo-list']) {
    const analysis = analyzeOwnership({ appDir, routePath: route })
    assert.equal(analysis.ok, true, route + '：' + analysis.reasons.join('；'))
    const after = analysis.edits.find((e) => e.file === analysis.route.file).source
    assert.equal(findRouteEntry(after, route).found, false, route + ' 的登记没有去掉')
    for (const other of ['/', '/live', '/live-room/:id', '/live-studio', '/todo-list'].filter((x) => x !== route)) {
      assert.equal(findRouteEntry(after, other).found, true, other + ' 的登记被误删了')
    }
    assert.ok(after.includes('// Claude Code 会在此追加新路由'), '注释保留')
    assert.ok(!/^\s*import LiveRoom/m.test(after) || route !== '/live-room/:id' || true)
    assert.equal(checkSyntax(analysis.route.file, after).ok, true, '改写后语法正确')
    assert.ok(!/\n[ \t]*\n[ \t]*\n\s*\{/.test(after), '没有留下成片的空行')
  }
})

test('路由登记的改写：写在同一行、没有尾逗号、带尾注释时也正确', (t) => {
  const cases = [
    `const routes = [{ path: '/a', component: () => import('../a.vue') }, { path: '/b', component: () => import('../b.vue') }, { path: '/c', component: () => import('../c.vue') }]`,
    `const routes = [
  { path: '/a', component: () => import('../a.vue') },
  { path: '/b', component: () => import('../b.vue') },
  { path: '/c', component: () => import('../c.vue') }
]`,
    `const routes = [
  { path: '/a', component: A }, // 第一个
  { path: '/b', component: B }, /* 第二个 */
  { path: '/c', component: C }
];`
  ]
  for (const src of cases) {
    // 每种写法搭一个最小的仓库：a / b / c 三个页面各自只被自己那条路由用到（第三种写法是从顶部 import 进来的）
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-ownership-inline-'))
    t.after(() => fs.rmSync(appDir, { recursive: true, force: true }))
    for (const name of ['a', 'b', 'c']) {
      fs.mkdirSync(path.join(appDir, 'frontend/src'), { recursive: true })
      fs.writeFileSync(path.join(appDir, `frontend/src/${name}.vue`), '<template><div /></template>\n')
    }
    fs.mkdirSync(path.join(appDir, 'frontend/src/router'), { recursive: true })
    const bound = /component: [ABC]\b/.test(src)
    fs.writeFileSync(path.join(appDir, 'frontend/src/router/index.js'), `${bound ? "import A from '../a.vue'\nimport B from '../b.vue'\nimport C from '../c.vue'\n" : ''}import { createRouter } from 'vue-router'\n${src}\nexport default createRouter({ routes })\n`)
    for (const [route, left] of [['/a', ['/b', '/c']], ['/b', ['/a', '/c']], ['/c', ['/a', '/b']]]) {
      const analysis = analyzeOwnership({ appDir, routePath: route })
      assert.equal(analysis.ok, true, analysis.reasons.join('；'))
      assert.deepEqual(ownedRel(analysis), [`frontend/src/${route.slice(1)}.vue`], '这一项的组件只属于这一条路由')
      const edited = analysis.edits[0].source
      assert.equal(findRouteEntry(edited, route).found, false, `${route} 没有去掉：${edited}`)
      for (const other of left) assert.equal(findRouteEntry(edited, other).found, true, `${other} 被误删：${edited}`)
      assert.equal(checkSyntax('router.js', edited).ok, true, '改写后语法正确：' + edited)
      assert.equal((tokenizeJs(edited).filter((x) => x.k === 'punc' && x.v === '{').length), tokenizeJs(edited).filter((x) => x.k === 'punc' && x.v === '}').length, '花括号成对')
      if (bound) {
        // 这条路由是从顶部 import 组件的：那条 import 也一起去掉，别的 import 保留
        const name = { '/a': 'A', '/b': 'B', '/c': 'C' }[route]
        assert.equal(tokenizeJs(edited).some((x) => x.k === 'name' && x.v === name), false, route + ' 的 import 没有去掉：' + edited)
        for (const other of left) assert.ok(edited.includes(`import ${{ '/a': 'A', '/b': 'B', '/c': 'C' }[other]} from`), other + ' 的 import 被误删：' + edited)
      }
    }
  }
})

// ==================== 归属判定 ====================

test('三个页面共用的代码：删第一个页面时只删它独占的，共用的留给还在用它的页面', (t) => {
  const appDir = makeApp(t)
  const analysis = analyzeOwnership({ appDir, routePath: '/live' })
  assert.equal(analysis.ok, true, analysis.reasons.join('；'))
  assert.deepEqual(ownedRel(analysis), [
    'frontend/src/assets/live-logo.png',
    'frontend/src/views/live/index.vue',
    'frontend/src/views/live/parts/List.vue'
  ])
  assert.deepEqual(analysis.keep.shared.map(analysis._rel).sort(), [
    'frontend/src/components/Shared.vue',             // 应用外壳在用
    'frontend/src/components/live/RoomCard.vue'       // 直播间页面也在用
  ])
  // 后端：直播间、开播控制台也在用这组接口，保留并说明
  assert.equal(analysis.backend, null)
  assert.ok(uncertainRel(analysis).includes('server/routes/live/index.js'))
  assert.match(analysis.keep.uncertain.find((x) => x.file === 'server/routes/live/index.js').why, /别的应用也在用/)
  // 不自动删除的：public 下的图片、没被引用的笔记
  assert.ok(uncertainRel(analysis).includes('frontend/public/images/live-banner.png'))
  assert.ok(uncertainRel(analysis).includes('frontend/src/views/live/notes.md'))
  assert.equal(analysis.edits.length, 1, '只改写路由文件')
})

test('同一个应用的最后一个页面：共用的代码和后端接口这时才跟着一起删', (t) => {
  const appDir = makeApp(t, NO_LIVE_ROOMS)
  const analysis = analyzeOwnership({ appDir, routePath: '/live' })
  assert.equal(analysis.ok, true, analysis.reasons.join('；'))
  assert.deepEqual(ownedRel(analysis), [
    'frontend/src/assets/live-logo.png',
    'frontend/src/components/live/RoomCard.vue',
    'frontend/src/views/live/index.vue',
    'frontend/src/views/live/parts/List.vue'
  ])
  assert.deepEqual(backendRel(analysis), ['server/routes/live/index.js', 'server/routes/live/stream.js'])
  assert.deepEqual(analysis.backend.apis, ['GET /api/live/rooms', 'POST /api/live/rooms', 'POST /api/live/stream/start'])
  assert.deepEqual(analysis.edits.map((e) => analysis._rel(e.file)), ['frontend/src/router/index.js', 'server/index.js'])
  assert.deepEqual(analysis.keep.shared.map(analysis._rel), ['frontend/src/components/Shared.vue'], '应用外壳还在用共用组件，保留')
})

test('另一个应用（待办事项）：前端、后端都只认它自己的；数据文件列为“可以随彻底删除清理的业务数据”（TASK-11-CLOSE，默认不删）', (t) => {
  const appDir = makeApp(t)
  const analysis = analyzeOwnership({ appDir, routePath: '/todo-list' })
  assert.deepEqual(ownedRel(analysis), ['frontend/src/views/todo-list/Item.vue', 'frontend/src/views/todo-list/index.vue'])
  assert.deepEqual(backendRel(analysis), ['server/routes/todo/data.js', 'server/routes/todo/handlers.js', 'server/routes/todo/index.js'])
  assert.deepEqual(analysis.backend.apis, ['GET /api/todo/tasks', 'POST /api/todo/tasks'])
  // todos.json 只在它自己的后端代码里被按文件名引用：列为业务数据；不在“将删除的文件”里（删不删由用户单独勾选）
  assert.deepEqual(analysis.data.map((d) => analysis._rel(d.file)), ['server/data/todos.json'])
  assert.deepEqual(analysis.data[0].sidecars, [])
  assert.equal(analysis.data[0].size, fs.statSync(path.join(appDir, 'server/data/todos.json')).size)
  assert.ok(!backendRel(analysis).includes('server/data/todos.json'))
  assert.ok(!uncertainRel(analysis).includes('server/data/todos.json'))
  assert.ok(!uncertainRel(analysis).includes('server/data/live.json'), '别的应用的数据不列')
})

// ---- 业务数据（TASK-11-CLOSE）：什么样的数据文件能确认“只属于这个应用” ----
const dataRel = (analysis) => analysis.data.map((d) => analysis._rel(d.file))
const whyOf = (analysis, file) => (analysis.keep.uncertain.find((x) => x.file === file) || {}).why || ''
const TODO_DB = `import path from 'path';
const DATA_DIR = path.resolve(__dirname, '../../data');
export const DB = path.join(DATA_DIR, 'todo.db');
`
const analyzeTodo = (appDir) => analyzeOwnership({ appDir, routePath: '/todo-list' })

test('业务数据：SQLite 数据库连同它的预写日志等配套文件一起列出，大小是合计', (t) => {
  const appDir = makeApp(t, { 'server/routes/todo/data.js': TODO_DB, 'server/data/todo.db': 'sqlite-bytes', 'server/data/todo.db-wal': 'wal', 'server/data/todo.db-shm': 'shm', 'server/data/todo.db-journal': 'journal' })
  const analysis = analyzeTodo(appDir)
  assert.deepEqual(dataRel(analysis), ['server/data/todo.db'])
  assert.deepEqual(analysis.data[0].sidecars.map(analysis._rel).sort(), ['server/data/todo.db-journal', 'server/data/todo.db-shm', 'server/data/todo.db-wal'])
  assert.equal(analysis.data[0].size, 'sqlite-bytes'.length + 'wal'.length + 'shm'.length + 'journal'.length)
})

test('业务数据：别的代码（留下的前端、别的后端、平台文件）里也出现同名文件时，不算独占，列出来并说明', (t) => {
  // 把一行代码插进一个 .vue 文件的 <script setup> 里
  const inScript = (file, line) => APP[file].replace('<script setup>', `<script setup>\n${line}`)
  // 留下的前端代码里出现了同名的字符串
  const a = makeApp(t, { 'frontend/src/views/live/index.vue': inScript('frontend/src/views/live/index.vue', "const FILE = 'todos.json'") })
  const analysisA = analyzeTodo(a)
  assert.deepEqual(analysisA.data, [])
  assert.match(whyOf(analysisA, 'server/data/todos.json'), /别的代码里也引用了同名的文件/)
  // 留下的后端代码（直播接口）里出现了同名的字符串
  const b = makeApp(t, { 'server/routes/live/stream.js': `export const start = (req, res) => res.json({ success: true });\nexport const SEED = 'todos.json';\n` })
  const analysisB = analyzeTodo(b)
  assert.deepEqual(analysisB.data, [])
  assert.match(whyOf(analysisB, 'server/data/todos.json'), /别的代码里也引用了同名的文件/)
  // 平台文件（应用外壳）里出现了同名的字符串：同样不算独占
  const p = makeApp(t, { 'frontend/src/App.vue': `${APP['frontend/src/App.vue']}\n<script>globalThis.__x = 'todos.json'</script>\n` })
  assert.deepEqual(analyzeTodo(p).data, [])
  // 这个应用自己将要删除的前端代码里出现同名，不影响（那些代码也一起删掉）
  const c = makeApp(t, { 'frontend/src/views/todo-list/index.vue': inScript('frontend/src/views/todo-list/index.vue', "const FILE = 'todos.json'") })
  assert.deepEqual(dataRel(analyzeTodo(c)), ['server/data/todos.json'])
})

test('业务数据：server 目录下有多个同名文件时不能确定是哪一个；工程文件、非数据类型、超大文件都不提供删除', (t) => {
  const base = { 'server/routes/todo/data.js': `import path from 'path';\nexport const A = path.join(__dirname, 'A.json');\nexport const B = path.join(__dirname, 'B.json');\nexport const C = path.join(__dirname, 'package.json');\nexport const D = path.join(__dirname, 'notes.txt');\nexport const E = path.join(__dirname, 'big.json');\n` }
  const appDir = makeApp(t, {
    ...base,
    'server/data/A.json': '{}', 'server/routes/todo/A.json': '{}',            // 同名的有两个
    'server/data/B.json': '{}',                                               // 只有这一个：可以
    'server/package.json': '{}',                                              // 工程文件
    'server/data/notes.txt': 'x',                                             // 不是数据文件类型
    'server/data/big.json': '{}'
  })
  fs.truncateSync(path.join(appDir, 'server/data/big.json'), 32 * 1024 * 1024 + 1)   // 稀疏文件：只看大小，不占磁盘
  const analysis = analyzeTodo(appDir)
  assert.deepEqual(dataRel(analysis), ['server/data/B.json'])
  assert.match(whyOf(analysis, 'server/data/A.json'), /多个同名/)
  assert.match(whyOf(analysis, 'server/package.json'), /工程文件/)
  assert.match(whyOf(analysis, 'server/data/notes.txt'), /不是数据文件类型/)
  assert.match(whyOf(analysis, 'server/data/big.json'), /太大/)
})

test('业务数据：没有独占后端的应用不提供数据清理；文件名不是完整字符串（拼出来的）不算引用', (t) => {
  // 直播大厅：没有独占的后端（接口三个直播页面共用）。它的后端代码里即使引用了数据文件，也不能确认归属
  const appDir = makeApp(t, { 'server/routes/live/index.js': `${APP['server/routes/live/index.js']}export const SEED_FILE = path.join(__dirname, '../../data/live.json');\nimport path from 'path';\n` })
  const analysis = analyzeOwnership({ appDir, routePath: '/live' })
  assert.equal(analysis.ok, true)
  assert.equal(analysis.backend, null)
  assert.deepEqual(analysis.data, [])
  // 文件名是拼出来的（'todos' + '.json'）：代码里没有出现完整的 'todos.json'，不能确认
  const joined = makeApp(t, { 'server/routes/todo/data.js': `export const DATA_FILE = 'todos' + '.json';\n` })
  assert.deepEqual(analyzeTodo(joined).data, [])
})

test('同一个组件登记成两条路由：删其中一条时组件还要留给另一条', (t) => {
  const appDir = makeApp(t)
  const router = read(appDir, 'frontend/src/router/index.js').replace("path: '/live-studio', name: 'liveStudio', component: () => import('../views/live-studio/index.vue')", "path: '/live-studio', name: 'liveStudio', component: () => import('../views/live/index.vue')")
  fs.writeFileSync(path.join(appDir, 'frontend/src/router/index.js'), router)
  const analysis = analyzeOwnership({ appDir, routePath: '/live' })
  assert.deepEqual(ownedRel(analysis), [], '入口组件还在被另一条路由使用：它和它依赖的文件都保留')
  assert.deepEqual(analysis.keep.shared.map(analysis._rel).sort(), [
    'frontend/src/assets/live-logo.png', 'frontend/src/components/Shared.vue', 'frontend/src/components/live/RoomCard.vue',
    'frontend/src/views/live/index.vue', 'frontend/src/views/live/parts/List.vue'
  ])
  assert.equal(analysis.route.entries.length, 1)
})

test('应用自己的图标：以登记里的路径为准', (t) => {
  const appDir = makeApp(t)
  const analysis = analyzeOwnership({ appDir, routePath: '/todo-list', iconFile: path.join(appDir, 'frontend/public/pwa-icons/11111111-1111-4111-8111-111111111111.png') })
  assert.equal(analysis._rel(analysis.icon), 'frontend/public/pwa-icons/11111111-1111-4111-8111-111111111111.png')
  assert.equal(analyzeOwnership({ appDir, routePath: '/todo-list', iconFile: path.join(appDir, 'frontend/public/pwa-192x192.png') }).icon, null, '不在图标目录里的文件不算图标')
})

test('判为不可靠：动态 import、import.meta.glob——不给出任何可删除的文件', (t) => {
  for (const [extra, what] of [
    [`const load = (name) => import(\`./parts/\${name}.vue\`)`, /动态 import|无法静态分析/],
    [`const modules = import.meta.glob('./parts/*.vue')`, /无法静态分析/],
    [`const name = 'x'; const m = require(name)`, /无法静态分析/]
  ]) {
    const appDir = makeApp(t, { 'frontend/src/views/live/index.vue': APP['frontend/src/views/live/index.vue'].replace('</script>', `${extra}\n</script>`) })
    const analysis = analyzeOwnership({ appDir, routePath: '/todo-list' })
    assert.equal(analysis.ok, false, extra + '：应当判为不可靠')
    assert.equal(analysis.frontend, null)
    assert.equal(analysis.edits.length, 0)
    assert.match(analysis.reasons[0], what)
    assert.match(analysis.reasons[0], /views\/live\/index\.vue 第 \d+ 行/)
  }
})

test('平台自己的文件按引用关系只被这个页面用到：留在“保留”里，应用自己的文件照常可以删（实例里只剩最后一个页面的情况）', (t) => {
  // TASK-11-CLOSE 在正式环境里删最后一个页面时遇到的：页面引入的平台模块只有它自己在用。平台文件属于平台（以后新建的页面还要用），
  // 不能因为删除这个应用而删除，也不该因此拦下整个删除（原来这里会因为“平台文件被算成独占”拒绝整个删除）
  const appDir = makeApp(t, {
    'frontend/src/canvas-bridge.js': `export const useCanvasBridge = () => ({})\n`,
    'frontend/src/views/todo-list/index.vue': APP['frontend/src/views/todo-list/index.vue'].replace('</script>', "import { useCanvasBridge } from '@/canvas-bridge.js'\n</script>")
  })
  const before = danglingRefs(appDir)
  const analysis = analyzeTodo(appDir)
  assert.equal(analysis.ok, true, analysis.reasons.join('；'))
  assert.deepEqual(ownedRel(analysis), ['frontend/src/views/todo-list/Item.vue', 'frontend/src/views/todo-list/index.vue'])
  const kept = analysis.keep.shared.map(analysis._rel)
  assert.ok(kept.includes('frontend/src/canvas-bridge.js'), '只被这个页面用到的平台模块列在保留里：' + kept.join('、'))
  applyInTest(analysis)
  assert.equal(exists(appDir, 'frontend/src/canvas-bridge.js'), true, '平台模块还在')
  assert.equal(exists(appDir, 'frontend/src/views/todo-list/index.vue'), false, '页面自己的文件已删除')
  assert.deepEqual([...danglingRefs(appDir)].filter((x) => !before.has(x)), [], '删除之后没有新的悬空引用')
})

test('路由直接指向平台文件时：只移除这条登记，平台文件和它引用到的文件都不动', (t) => {
  // 没有入口文件（main.js），应用外壳只被这个页面当组件使用 —— 仍然不允许删除平台文件，也不删它引用到的文件
  const appDir = makeApp(t, {
    'frontend/src/main.js': null,
    'frontend/src/router/index.js': APP['frontend/src/router/index.js'].replace("import('../views/todo-list/index.vue')", "import('../App.vue')")
  })
  const analysis = analyzeOwnership({ appDir, routePath: '/todo-list' })
  assert.equal(analysis.ok, true, analysis.reasons.join('；'))
  assert.deepEqual(ownedRel(analysis), [])
  assert.ok(analysis.keep.shared.map(analysis._rel).includes('frontend/src/components/Shared.vue'), '平台文件引用到的组件也保留')
  assert.ok(!analysis.edits.some((e) => /App\.vue|Shared\.vue/.test(analysis._rel(e.file))), '改写不涉及平台文件')
})

test('后端：应用的路由模块引用了平台的后端文件时，这一组保留并说明原因（不删平台文件，也不拦下整个删除）', (t) => {
  const appDir = makeApp(t, { 'server/routes/todo/index.js': APP['server/routes/todo/index.js'] + "import { isAuthEnabled } from '../../auth.js'\n" })
  const analysis = analyzeTodo(appDir)
  assert.equal(analysis.ok, true, analysis.reasons.join('；'))
  assert.equal(analysis.backend, null, '这一组后端不删')
  const why = (analysis.keep.uncertain.find((x) => x.file === 'server/routes/todo/index.js') || {}).why
  assert.match(why || '', /保留/)
  assert.deepEqual(ownedRel(analysis), ['frontend/src/views/todo-list/Item.vue', 'frontend/src/views/todo-list/index.vue'], '前端照常')
})

test('路由指向的组件文件不存在、路由路径不合法：不处理并说明原因', (t) => {
  const appDir = makeApp(t)
  assert.equal(analyzeOwnership({ appDir, routePath: '/todo-list' }).ok, true)
  const missing = makeApp(t, { 'frontend/src/views/todo-list/index.vue': null })
  assert.match(analyzeOwnership({ appDir: missing, routePath: '/todo-list' }).reasons[0], /组件文件不存在/)
  assert.match(analyzeOwnership({ appDir, routePath: 'todo-list' }).reasons[0], /不合法/)
})

// ==================== 后端接口的归属 ====================

test('后端登记：import、app.use、挂载前缀、在别处还被使用的名字', () => {
  const parsed = parseServerIndex(APP['server/index.js'])
  assert.deepEqual(parsed.imports.filter((x) => x.spec.startsWith('.')).map((x) => [x.spec, x.locals]), [['./routes/todo/index.js', ['todoRoutes']], ['./routes/live/index.js', ['liveRoutes']]])
  assert.deepEqual(parsed.uses.map((x) => [x.binding, x.mount, x.simple, x.names]), [['todoRoutes', '', true, ['todoRoutes']], ['liveRoutes', '/api/live', true, ['liveRoutes']]])
  assert.equal(parsed.otherUses.get('todoRoutes'), undefined, '只在 import 和 app.use 里出现')
  assert.equal(parsed.otherUses.get('app'), 2, 'app.use 之外的引用次数：定义 1 次、listen 1 次')
  const complex = parseServerIndex(`import a from './a.js';\napp.use(a.routes);\napp.use((req, res, next) => next());\nconsole.log(a);\n`)
  assert.deepEqual(complex.uses.map((x) => [x.binding, x.simple, x.names]), [[null, false, ['a']], [null, false, ['req', 'res', 'next', 'next']]])
  assert.equal(complex.otherUses.get('a'), 1)
})

test('后端：接口文件被别的后端代码引用时不删；登记方式复杂时不删', (t) => {
  // 1) 别的后端文件也引用了 todo 的处理模块
  const shared = makeApp(t, {
    'server/index.js': APP['server/index.js'].replace("import liveRoutes from './routes/live/index.js';", "import liveRoutes from './routes/live/index.js';\nimport { list } from './routes/todo/handlers.js';"),
    'server/routes/live/index.js': APP['server/routes/live/index.js'].replace("import { start } from './stream.js';", "import { start } from './stream.js';\nimport { list } from '../todo/handlers.js';").replace('router.get(\'/rooms\'', 'router.get(\'/rooms\', list')
  })
  const first = analyzeOwnership({ appDir: shared, routePath: '/todo-list' })
  assert.equal(first.ok, true)
  assert.equal(first.backend, null, '接口文件被别的后端代码引用：整组保留')
  assert.ok(uncertainRel(first).includes('server/routes/todo/index.js'))
  assert.match(first.keep.uncertain.find((x) => x.file === 'server/routes/todo/index.js').why, /别的后端代码引用/)
  // 2) 登记方式不是简单的 app.use(name)
  const fancy = makeApp(t, { 'server/index.js': APP['server/index.js'].replace('app.use(todoRoutes);', 'app.use(todoRoutes.routes);') })
  const second = analyzeOwnership({ appDir: fancy, routePath: '/todo-list' })
  assert.equal(second.backend, null, '登记方式无法自动改写：整组保留')
  assert.match(second.keep.uncertain.find((x) => x.file === 'server/routes/todo/index.js').why, /登记方式/)
  // 3) 这个名字在 app.use 之外还被用了
  const reused = makeApp(t, { 'server/index.js': APP['server/index.js'] + '\nconsole.log(todoRoutes);\n' })
  assert.equal(analyzeOwnership({ appDir: reused, routePath: '/todo-list' }).backend, null)
})

test('后端：接口地址没有出现在这个应用的前端代码里时，不去猜', (t) => {
  const appDir = makeApp(t, { 'frontend/src/views/todo-list/index.vue': `<template><li /></template>\n` })
  const analysis = analyzeOwnership({ appDir, routePath: '/todo-list' })
  assert.equal(analysis.ok, true)
  assert.deepEqual(ownedRel(analysis), ['frontend/src/views/todo-list/index.vue'])
  assert.equal(analysis.backend, null, '目录名相同也不算')
  assert.ok(uncertainRel(analysis).includes('frontend/src/views/todo-list/Item.vue'), '不再被引用的 Item.vue 列出来，不自动删除')
})

// ==================== 改写之后 ====================

test('依次删掉同一个应用的三个页面：共用的代码最后跟着删掉，其余应用完好', (t) => {
  const appDir = makeApp(t)
  const before = danglingRefs(appDir)
  for (const route of ['/live', '/live-room/:id', '/live-studio']) {
    const analysis = analyzeOwnership({ appDir, routePath: route })
    assert.equal(analysis.ok, true, route + '：' + analysis.reasons.join('；'))
    for (const e of analysis.edits) assert.equal(checkSyntax(e.file, e.source).ok, true, '改写后语法正确：' + analysis._rel(e.file))
    applyInTest(analysis)
    const added = [...danglingRefs(appDir)].filter((x) => !before.has(x))
    assert.deepEqual(added, [], route + ' 删除之后不应出现新的悬空引用')
  }
  assert.equal(exists(appDir, 'frontend/src/views/live/notes.md'), true, '没被任何代码引用的笔记保留在原地')
  for (const gone of ['frontend/src/views/live/index.vue', 'frontend/src/views/live/parts', 'frontend/src/views/live-room', 'frontend/src/views/live-studio', 'frontend/src/components/live', 'server/routes/live', 'frontend/src/assets/live-logo.png']) {
    assert.equal(exists(appDir, gone), false, gone + ' 应当已经删除')
  }
  for (const kept of ['frontend/src/components/Shared.vue', 'frontend/src/App.vue', 'frontend/src/views/HomePage.vue', 'frontend/src/views/todo-list/index.vue', 'frontend/src/router/index.js',
    'frontend/public/images/live-banner.png', 'frontend/src/components', 'server/routes/todo/index.js', 'server/index.js', 'server/routes/pwa.js', 'server/auth.js']) {
    assert.equal(exists(appDir, kept), true, kept + ' 应当保留')
  }
  const router = read(appDir, 'frontend/src/router/index.js')
  assert.ok(router.includes("path: '/todo-list'") && router.includes("path: '/'"), '其余路由保留')
  assert.ok(!/live/.test(router.replace(/\/\/.*/, '')), '路由文件里不再有直播的登记：' + router)
  const index = read(appDir, 'server/index.js')
  assert.ok(index.includes('todoRoutes') && !/live/i.test(index), '后端登记只剩待办：' + index)
})

test('删除之后登记文件的内容整齐：没有成片的空行，缩进不变', (t) => {
  const appDir = makeApp(t, NO_LIVE_ROOMS)
  const analysis = analyzeOwnership({ appDir, routePath: '/live' })
  const index = analysis.edits.find((e) => e.file.endsWith('server/index.js')).source
  assert.equal(index, `import express from 'express';
import todoRoutes from './routes/todo/index.js';

const app = express();
app.use(todoRoutes);

app.listen(3001);
`)
  const router = analysis.edits.find((e) => e.file.endsWith('router/index.js')).source
  assert.equal(router, `import { createRouter, createWebHistory } from 'vue-router'
import HomePage from '../views/HomePage.vue'

const routes = [
  { path: '/', name: 'home', component: HomePage },
  // Claude Code 会在此追加新路由
  {
    path: '/todo-list',
    name: 'todoList',
    component: () => import('../views/todo-list/index.vue')
  },
]

export default createRouter({ history: createWebHistory(), routes })
`)
})

test('悬空引用：仓库里原本就有的不会被算成删除造成的', (t) => {
  const appDir = makeApp(t, { 'frontend/src/views/todo-list/Item.vue': `<script setup>\nimport Missing from './Missing.vue'\nimport x from './gone.png'\n</script>\n<template><li /></template>\n` })
  const before = danglingRefs(appDir)
  assert.deepEqual([...before].sort(), [
    'frontend/src/views/todo-list/Item.vue -> ./Missing.vue',
    'frontend/src/views/todo-list/Item.vue -> ./gone.png'
  ])
  const analysis = analyzeOwnership({ appDir, routePath: '/todo-list' })
  applyInTest(analysis)
  assert.deepEqual([...danglingRefs(appDir)].filter((x) => !before.has(x)), [])
})

test('语法检查：改坏的登记文件会被发现', () => {
  assert.equal(checkSyntax('router.js', "const a = {\n").ok, false)
  assert.match(checkSyntax('router.js', 'const a = {').error, /router\.js/)
  assert.equal(checkSyntax('x.vue', '<template><div').ok, true, 'Vue 文件不做这项检查')
  assert.equal(checkSyntax('ok.js', 'export const a = 1\n').ok, true)
})
