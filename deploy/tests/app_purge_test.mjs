#!/usr/bin/env node
/**
 * “彻底删除应用”的集成测试（TASK-12-FINAL）—— 在一次性容器里直接调用 control/server/modules/app-removal.js
 * 的 buildRemovalPlan / purgeApp，用一个现搭的小应用仓库、一个空的数据库把删除走完，核对磁盘、Git、数据库三处的结果。
 *
 * 为什么要有这个测试：app_removal_test.mjs 只测了归属分析（helpers/app-ownership.js），“真去删”的这一段
 * （app-removal.js）此前没有任何自动化测试，只在真实环境里人工验证过。TASK-12 的一个改动让“彻底删除”每次都报
 * “检查要删除的文件时出错（dataFiles is not iterable）”（已知问题第 102 项），直到正式上线后的验收才发现。
 *
 * 用例：
 *   1. 只有前端、页面目录里还有下级目录的应用（与正式环境里删不掉的那个页面同形）：影响范围读得到，删除成功；
 *   2. 带后端接口和业务数据文件的应用：不勾选时不删数据文件，勾选之后连同数据文件一起删，别的应用的数据文件不动；
 *   3. 确认信息不对时什么都不动；
 *   每次成功的删除都核对：只删了这个应用独占的文件、路由与后端登记已改写、控制台里的登记已删除、
 *   代码仓库里多了一个“删除应用”的提交且工作区干净、生产环境在运行时发起了一次重新发布。
 *
 * 只能在一次性容器里运行（由 app_purge_test.sh 启动）：/app/app 与 /app/data 都必须是临时文件系统（tmpfs），
 * 不是就直接拒绝运行 —— 这个测试会删除 /app/app 里的文件，绝不能在正式实例的控制容器里执行。
 *
 * 用法：
 *   bash deploy/tests/app_purge_test.sh [镜像]        默认测试当前安装的控制镜像
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const APP_DIR = '/app/app'                       // app-removal.js 里代码卷的位置
const DATA_DIR = '/app/data'                     // 数据库所在的位置
const MODULE_URL = '/app/control/server/modules/app-removal.js'
const GIT = ['-C', APP_DIR]

// ---------- 安全闸：两个目录都必须是 tmpfs 挂载点 ----------
function mountType(dir) {
  for (const line of fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n')) {
    const f = line.split(' ')
    const dash = f.indexOf('-')
    if (f.length > 5 && f[4] === dir && dash > 0) return f[dash + 1]
  }
  return null
}
for (const dir of [APP_DIR, DATA_DIR]) {
  if (mountType(dir) !== 'tmpfs') {
    console.error(`拒绝运行：${dir} 不是临时文件系统（tmpfs）。这个测试会删除 ${APP_DIR} 里的文件，只能由 deploy/tests/app_purge_test.sh 在一次性容器里运行。`)
    process.exit(3)
  }
}

const removal = await import(MODULE_URL)
const require_ = createRequire(import.meta.url)
const Database = require_('/app/control/server/node_modules/better-sqlite3')

// ---------- 测试用的应用仓库 ----------
// notes：只有前端，页面目录里还有一个下级目录；todo-list：前端 + 自己的后端接口 + 一个数据文件；other：另一个应用
const FILES = {
  'frontend/src/main.js': `import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
createApp(App).use(router).mount('#app')
`,
  'frontend/src/App.vue': `<template><router-view /></template>\n`,
  'frontend/src/views/HomePage.vue': `<template><div>首页</div></template>\n`,
  'frontend/src/views/other/index.vue': `<template><div>另一个应用</div></template>\n`,
  'frontend/src/router/index.js': `import { createRouter, createWebHistory } from 'vue-router'
import HomePage from '../views/HomePage.vue'
import Notes from '../views/notes/index.vue'
import Other from '../views/other/index.vue'

const routes = [
  { path: '/', name: 'home', component: HomePage },
  {
    path: '/notes',
    name: 'notes',
    component: Notes
  },
  { path: '/other-app', name: 'otherApp', component: Other },
  {
    path: '/todo-list',
    name: 'todoList',
    component: () => import('../views/todo-list/index.vue')
  }
]

export default createRouter({ history: createWebHistory(), routes })
`,
  'frontend/src/views/notes/index.vue': `<script setup>
import { useNotes } from './composables/useNotes.js'
const { text } = useNotes()
</script>
<template><main><p>{{ text }}</p></main></template>
`,
  'frontend/src/views/notes/composables/useNotes.js': `import { ref } from 'vue'
export const useNotes = () => ({ text: ref('笔记') })
`,
  'frontend/src/views/todo-list/index.vue': `<script setup>
const tasks = await fetch('/api/todo/tasks').then((r) => r.json())
</script>
<template><ul><li v-for="t in tasks">{{ t }}</li></ul></template>
`,
  'server/routes/pwa.js': `import express from 'express';
const router = express.Router();
router.get('/api/pwa/manifest.json', (req, res) => res.json({}));
export default router;
`,
  'server/index.js': `import express from 'express';
import pwaRoutes from './routes/pwa.js';
import todoRoutes from './routes/todo/index.js';

const app = express();
app.use(pwaRoutes);
app.use(todoRoutes);

app.listen(3001);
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
  'server/data/todos.json': '{"tasks":[]}\n',
  'server/data/keep.json': '{"other":[]}\n'
}
const PAGES = {
  notes: { id: '11111111-1111-4111-8111-000000000001', title: '笔记', route_path: '/notes' },
  todo: { id: '22222222-2222-4222-8222-000000000002', title: '待办事项', route_path: '/todo-list' }
}

/** 每个用例开始前：清空代码目录与登记表，重新搭仓库（一个初始提交）、重新登记两个页面 */
function reset(t) {
  for (const name of fs.readdirSync(APP_DIR)) fs.rmSync(path.join(APP_DIR, name), { recursive: true, force: true })
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(APP_DIR, rel)), { recursive: true })
    fs.writeFileSync(path.join(APP_DIR, rel), content)
  }
  const git = (...args) => execFileSync('git', [...GIT, '-c', 'user.name=DevForge Test', '-c', 'user.email=test@local', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'master')
  git('config', 'user.name', 'DevForge Test'); git('config', 'user.email', 'test@local')     // 删除模块提交时要有的身份
  git('add', '-A')
  git('commit', '-q', '-m', 'chore: 测试用的初始提交')
  const db = new Database(path.join(DATA_DIR, 'local.db'))
  db.prepare('delete from interactive_pages where id in (?, ?)').run(PAGES.notes.id, PAGES.todo.id)
  for (const p of Object.values(PAGES)) {
    db.prepare("insert into interactive_pages (id, title, route_path, status, is_featured, is_public, app_type) values (?, ?, ?, 'inactive', 0, 0, 'vue')").run(p.id, p.title, p.route_path)
  }
  db.close()
  let published = 0
  removal.removalHooks.prodStatus = () => ({ running: true })
  removal.removalHooks.publish = async () => { published += 1 }
  return { git, published: () => published }
}
const abs = (rel) => path.join(APP_DIR, rel)
const exists = (rel) => fs.existsSync(abs(rel))
const read = (rel) => fs.readFileSync(abs(rel), 'utf8')
const registered = (id) => {
  const db = new Database(path.join(DATA_DIR, 'local.db'), { readonly: true })
  try { return db.prepare('select count(*) n from interactive_pages where id = ?').get(id).n } finally { db.close() }
}
const snapshot = () => Object.fromEntries(Object.keys(FILES).map((rel) => [rel, exists(rel) ? fs.readFileSync(abs(rel), 'utf8') : null]))

/** 成功删除之后的三处结果都核对一遍 */
function assertPurged(t, env, page, { gone, kept, dataGone = [], token }) {
  for (const rel of gone) assert.equal(exists(rel), false, `${rel} 应当被删除`)
  for (const rel of kept) assert.equal(exists(rel), true, `${rel} 是别的应用或平台的文件，不能被删`)
  for (const rel of dataGone) assert.equal(exists(rel), false, `${rel} 应当随“同时删除业务数据”一起删除`)
  const router = read('frontend/src/router/index.js')
  assert.equal(router.includes(`'${page.route_path}'`), false, '路由登记里不再有这个应用')
  assert.equal(router.includes("'/other-app'"), true, '别的应用的路由登记还在')
  assert.equal(registered(page.id), 0, '控制台里的登记已删除')
  assert.equal(registered(page.id === PAGES.notes.id ? PAGES.todo.id : PAGES.notes.id), 1, '别的应用的登记还在')
  assert.equal(env.git('status', '--porcelain'), '', '删除之后代码仓库是干净的')
  assert.match(env.git('log', '-1', '--format=%s'), new RegExp('^chore: 删除应用「' + page.title + '」'), '多了一个“删除应用”的提交')
  assert.equal(env.published(), 1, '生产环境在运行：删除之后重新发布了一次')
}

test('影响范围：只有前端、目录里带下级目录的应用（与正式环境里删不掉的那个页面同形）', async (t) => {
  reset(t)
  const plan = await removal.buildRemovalPlan(PAGES.notes.id)
  assert.equal(plan.ok, true, '可以删除：' + JSON.stringify(plan.reasons))
  assert.equal(plan.will.total, 2)
  assert.deepEqual(plan.will.frontendFiles.sort(), ['frontend/src/views/notes/composables/useNotes.js', 'frontend/src/views/notes/index.vue'])
  assert.deepEqual(plan.will.backendFiles, [])
  assert.deepEqual(plan.will.apis, [])
  assert.ok(plan.token, '带着确认信息')
})

test('彻底删除：只有前端的应用删除成功，只删它独占的文件，登记与路由改写，提交进仓库，重新发布', async (t) => {
  const env = reset(t)
  const plan = await removal.buildRemovalPlan(PAGES.notes.id)
  let result
  await assert.doesNotReject(async () => { result = await removal.purgeApp(PAGES.notes.id, plan.token, { deleteData: false }) },
    '彻底删除不应当报错（TASK-12 期间每次都报“dataFiles is not iterable”）')
  assert.equal(result.commit.length, 7)
  assert.deepEqual(result.removed, { frontend: 2, backend: 0, icon: false, data: [] })
  assert.equal(exists('frontend/src/views/notes'), false, '页面目录变空之后一起去掉')
  assert.equal(exists('frontend/src/views/notes/composables'), false)
  assertPurged(t, env, PAGES.notes, {
    gone: ['frontend/src/views/notes/index.vue', 'frontend/src/views/notes/composables/useNotes.js'],
    kept: ['frontend/src/router/index.js', 'frontend/src/views/other/index.vue', 'server/index.js', 'server/routes/todo/index.js', 'server/data/todos.json']
  })
})

test('影响范围：带后端接口和业务数据文件的应用', async (t) => {
  reset(t)
  const plan = await removal.buildRemovalPlan(PAGES.todo.id)
  assert.equal(plan.ok, true, '可以删除：' + JSON.stringify(plan.reasons))
  assert.deepEqual(plan.will.backendFiles.sort(), ['server/routes/todo/data.js', 'server/routes/todo/handlers.js', 'server/routes/todo/index.js'])
  assert.deepEqual(plan.will.apis.sort(), ['GET /api/todo/tasks', 'POST /api/todo/tasks'])
  assert.equal(plan.will.data.length, 1)
  assert.equal(plan.will.data[0].file, 'server/data/todos.json')     // 影响范围里的路径相对于代码目录
  assert.equal(plan.will.data[0].recoverable, true, '数据文件在代码仓库里有记录，删除之后可以回退找回')
})

test('彻底删除：不勾选时不删业务数据；勾选之后连同数据文件一起删，别的数据文件不动', async (t) => {
  const env = reset(t)
  let plan = await removal.buildRemovalPlan(PAGES.todo.id)
  let result = await removal.purgeApp(PAGES.todo.id, plan.token, { deleteData: false })
  assert.deepEqual(result.removed.data, [])
  assert.equal(exists('server/data/todos.json'), true, '没有勾选：业务数据文件保留')
  assert.deepEqual(result.keptData, ['server/data/todos.json'], '结果里如实列出保留下来的数据文件')
  assert.doesNotMatch(read('server/index.js'), /todoRoutes|routes\/todo/, '后端入口里不再挂载这个应用的接口')
  assert.equal(read('server/index.js').includes('pwaRoutes'), true)
  assert.equal(exists('server/routes/todo'), false, '接口目录变空之后一起去掉')
  assert.equal(registered(PAGES.notes.id), 1)
  assert.equal(env.git('status', '--porcelain'), '')
  assert.equal(env.published(), 1)

  // 第二次：勾选“同时删除业务数据”（把应用恢复成删除前的样子，再删一次）
  const env2 = reset(t)
  plan = await removal.buildRemovalPlan(PAGES.todo.id)
  result = await removal.purgeApp(PAGES.todo.id, plan.token, { deleteData: true })
  // 结果里被删掉的数据文件（路径相对于代码目录），与保留下来的 keptData 是同一种写法
  assert.deepEqual(result.removed.data, ['server/data/todos.json'])
  assertPurged(t, env2, PAGES.todo, {
    gone: ['frontend/src/views/todo-list/index.vue', 'server/routes/todo/index.js', 'server/routes/todo/handlers.js', 'server/routes/todo/data.js'],
    dataGone: ['server/data/todos.json'],
    kept: ['frontend/src/views/notes/index.vue', 'frontend/src/views/notes/composables/useNotes.js', 'server/data/keep.json', 'server/routes/pwa.js']
  })
})

test('确认信息不对时什么都不动', async (t) => {
  const env = reset(t)
  const before = snapshot()
  const plan = await removal.buildRemovalPlan(PAGES.notes.id)
  await assert.rejects(removal.purgeApp(PAGES.notes.id, 'not-the-token', { deleteData: true }), (error) => error.status === 409)
  await assert.rejects(removal.purgeApp(PAGES.notes.id, '', { deleteData: true }), (error) => error.status === 400)
  assert.deepEqual(snapshot(), before, '所有文件的内容都没变')
  assert.equal(registered(PAGES.notes.id), 1)
  assert.equal(env.git('status', '--porcelain'), '')
  assert.equal(env.published(), 0)
})
