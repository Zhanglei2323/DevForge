<template>
  <div class="panel overflow-hidden flex flex-col h-full min-h-0" data-testid="file-editor">
    <!-- 工具栏 -->
    <div class="flex items-center justify-between gap-3 h-11 px-3 border-b border-line shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <!-- 窄屏：目录树和编辑器各占满整个区域，用这个按钮切换（768px 以下才显示） -->
        <button type="button" class="fe-tree-toggle icon-btn icon-btn-sm" :class="{ 'icon-btn-active': treeOnMobile }" data-testid="file-tree-toggle"
          :title="treeOnMobile ? '收起文件列表，回到编辑器' : '打开文件列表'" @click="mobileTreeOpen = !mobileTreeOpen">
          <i class="ph ph-sidebar-simple"></i>
        </button>
        <i class="ph ph-file-text text-fg-3 shrink-0"></i>
        <span v-if="selectedFilePath" class="mono text-fg truncate">{{ selectedFilePath }}</span>
        <span v-else class="text-xs text-fg-3"><span class="sm:hidden">选择</span><span class="hidden sm:inline">在左侧选择</span>一个文件查看或编辑</span>
        <span v-if="isDirty" class="dot bg-warn shrink-0" title="有未保存的修改"></span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button
          v-if="isDirty"
          type="button"
          @click="saveFile"
          :disabled="saving"
          class="btn btn-sm btn-primary"
        >
          <i :class="saving ? 'ph ph-circle-notch animate-spin' : 'ph ph-floppy-disk'"></i>
          <span>{{ saving ? '保存中...' : '保存' }}</span>
        </button>
        <button
          v-if="selectedFilePath && isTextSelected"
          type="button"
          @click="downloadFile(selectedFilePath)"
          class="icon-btn icon-btn-sm"
          title="下载"
        >
          <i class="ph ph-download-simple"></i>
        </button>
        <label class="btn btn-sm cursor-pointer" title="上传到当前选中的目录（没有选中时上传到根目录）">
          <i class="ph ph-upload-simple"></i>
          <span>上传</span>
          <input type="file" class="hidden" @change="uploadFile" />
        </label>
      </div>
    </div>

    <div class="flex flex-1 min-h-0">
      <!-- 左：目录树 -->
      <div
        class="fe-tree shrink-0 border-r border-line overflow-y-auto overflow-x-hidden bg-sidebar py-1"
        :class="{ 'is-mobile-shown': treeOnMobile }"
        :style="{ width: treeWidth + 'px' }"
        data-testid="file-tree"
      >
        <div v-if="treeLoading" class="flex items-center justify-center py-8 text-fg-3">
          <i class="ph ph-circle-notch text-lg animate-spin mr-2"></i>
          <span class="text-xs">加载中...</span>
        </div>
        <!-- 目录没有读到（网络异常、服务器异常…）：说明原因并可重试，不显示成空目录；已有内容时保留原有内容（TASK-11） -->
        <div v-else-if="treeError" class="px-3 py-3 text-xs leading-5 border-b border-line-0" data-testid="file-tree-error" role="alert">
          <template v-if="treeErrorPath === '/' && rootChildren.length">
            <p class="text-warn">文件列表没有刷新</p>
          </template>
          <p v-else class="font-medium text-fg">{{ treeErrorPath === '/' ? '文件列表没有读到' : `「${treeErrorPath}」的内容没有读到` }}</p>
          <p class="mt-0.5 text-fg-3 break-all">{{ reasonOf(treeError) }}</p>
          <button type="button" class="btn btn-sm mt-2" @click="retryTree">重试</button>
        </div>
        <DirectoryTreeNode
          v-for="childPath in rootChildren"
          :key="childPath"
          :item="treeNodes.get(childPath)"
          :depth="0"
          :selected-path="selectedFilePath"
          :tree-nodes="treeNodes"
          @select="onFileSelect"
          @toggle="onToggleDir"
        />
      </div>

      <!-- 拖动调整目录树宽度 -->
      <div
        class="fe-resize w-1 shrink-0 cursor-col-resize hover:bg-accent/60 transition-colors"
        title="拖动调整宽度"
        @mousedown="startResize"
      />

      <!-- 右：编辑器 / 二进制文件信息 / 空状态 -->
      <div class="fe-main flex-1 min-w-0 relative bg-sunken" :class="{ 'is-mobile-shown': editorOnMobile }">
        <div v-if="fileLoading" class="absolute inset-0 flex items-center justify-center bg-sunken/80 z-10">
          <i class="ph ph-circle-notch text-2xl animate-spin text-fg-3"></i>
        </div>

        <div v-if="selectedFilePath && isTextSelected" ref="editorContainer" class="w-full h-full"></div>

        <div v-else-if="selectedFilePath && !isTextSelected" class="flex flex-col items-center justify-center h-full gap-3 text-fg-3">
          <span class="inline-flex items-center justify-center w-14 h-14 rounded-md bg-raised border border-line">
            <i class="text-2xl" :class="fileIcon(selectedFile?.name || '')"></i>
          </span>
          <div class="text-center">
            <p class="text-sm font-medium text-fg break-all">{{ selectedFile?.name }}</p>
            <p class="text-xs text-fg-3 mt-1">{{ formatSize(selectedFile?.size || 0) }} · 二进制文件，无法在这里编辑</p>
          </div>
          <button type="button" @click="downloadFile(selectedFilePath)" class="btn">
            <i class="ph ph-download-simple"></i>
            <span>下载文件</span>
          </button>
        </div>

        <div v-else class="empty h-full">
          <i class="ph ph-cursor-click"></i>
          <p>点击左侧的文件以查看或编辑</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import DirectoryTreeNode from './DirectoryTreeNode.vue'
import { request, reasonOf } from '../utils/api'
import { EditorView, basicSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'

const API = ''

// ---- Tree State ----
const treeNodes = reactive(new Map())
const rootChildren = ref([])
const treeLoading = ref(false)
// 最近一次没有读到的目录及原因（见 utils/api.js）：界面上说明原因并可重试，不把没读到显示成空目录（TASK-11）
const treeError = ref(null)
const treeErrorPath = ref('')

// ---- Editor State ----
const editorContainer = ref(null)
let editorView = null
const selectedFilePath = ref('')
const selectedFile = ref(null)
const isTextSelected = ref(false)
const isDirty = ref(false)
const saving = ref(false)
const fileLoading = ref(false)
let originalContent = ''

// ---- Resize State ----
const treeWidth = ref(248)
let resizing = false
let resizeStartX = 0
let resizeStartWidth = 0

// ---- 窄屏（768px 以下）：目录树和编辑器并排放不下，改成各占满整个区域，用工具栏上的按钮切换 ----
const narrowQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 767px)') : null
const isNarrow = ref(!!(narrowQuery && narrowQuery.matches))
const onNarrowChange = (e) => { isNarrow.value = e.matches }
// 没有打开文件时默认显示目录树；打开文件后显示编辑器
const mobileTreeOpen = ref(false)
const treeOnMobile = computed(() => isNarrow.value && (mobileTreeOpen.value || !selectedFilePath.value))
const editorOnMobile = computed(() => isNarrow.value && !mobileTreeOpen.value && !!selectedFilePath.value)
// 编辑器从隐藏变为显示后重新量一遍尺寸（隐藏期间量不到）
watch(editorOnMobile, (shown) => { if (shown && editorView) editorView.requestMeasure() })

const TEXT_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'json', 'css', 'scss', 'less',
  'html', 'htm', 'xml', 'svg', 'md', 'txt', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'conf', 'env', 'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'py', 'rb',
  'go', 'java', 'kt', 'rs', 'c', 'cpp', 'h', 'hpp', 'cs', 'php', 'sql', 'graphql',
  'dockerfile', 'makefile', 'gitignore', 'editorconfig', 'eslintrc', 'prettierrc',
  'lock', 'log', 'csv', 'tsv'
])

function isTextFile(name) {
  const lower = name.toLowerCase()
  if (!lower.includes('.')) {
    return ['dockerfile', 'makefile', 'readme', 'license', 'changelog', '.gitignore', '.env'].includes(lower)
  }
  return TEXT_EXTS.has(lower.split('.').pop())
}

function getLanguageExtension(filename) {
  const ext = filename.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'js': case 'mjs': case 'cjs': return javascript()
    case 'ts': return javascript({ typescript: true })
    case 'tsx': return javascript({ typescript: true, jsx: true })
    case 'jsx': return javascript({ jsx: true })
    case 'html': case 'htm': case 'vue': return html()
    case 'css': case 'scss': case 'less': return css()
    case 'json': return json()
    case 'md': case 'markdown': return markdown()
    default: return []
  }
}

// 图标用文件类型的颜色区分（只影响外观）
const FILE_ICON_COLORS = {
  js: 'text-warn', vue: 'text-ok', json: 'text-info', css: 'text-[#C9A6F0]', html: 'text-accent', ts: 'text-blue-400'
}
function fileIcon(name) {
  const ext = name.split('.').pop()?.toLowerCase()
  if (['js', 'mjs', 'cjs'].includes(ext)) return 'ph ph-file-js ' + FILE_ICON_COLORS.js
  if (['vue'].includes(ext)) return 'ph ph-file-vue ' + FILE_ICON_COLORS.vue
  if (['json'].includes(ext)) return 'ph ph-file-code ' + FILE_ICON_COLORS.json
  if (['css', 'scss'].includes(ext)) return 'ph ph-file-css ' + FILE_ICON_COLORS.css
  if (['html'].includes(ext)) return 'ph ph-file-html ' + FILE_ICON_COLORS.html
  if (['md'].includes(ext)) return 'ph ph-file-text text-fg-2'
  if (['ts', 'tsx'].includes(ext)) return 'ph ph-file-ts ' + FILE_ICON_COLORS.ts
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return 'ph ph-file-image text-pink-400'
  return 'ph ph-file text-fg-3'
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

// ---- Tree Operations ----
/** 读取一个目录。没有读到时返回 error（见 utils/api.js），调用方据此在界面上说明，而不是当成空目录 */
async function fetchDir(dirPath) {
  const res = await request(`${API}/api/app/files?path=${encodeURIComponent(dirPath)}`)
  if (!res.ok) return { items: [], error: res }
  const items = Array.isArray(res.data) ? res.data : []
  return { items: items.map(item => ({
    ...item,
    path: (dirPath === '/' ? '/' : dirPath + '/') + item.name,
  })), error: null }
}

async function loadRoot() {
  treeLoading.value = true
  const { items, error } = await fetchDir('/')
  treeLoading.value = false
  if (error) {
    // 已经有内容时保留原有内容，只在上面说明这次没有刷新
    treeError.value = error
    treeErrorPath.value = '/'
    return
  }
  treeError.value = null
  const children = []
  for (const item of items) {
    treeNodes.set(item.path, {
      ...item,
      expanded: false,
      loaded: false,
      loading: false,
      children: []
    })
    children.push(item.path)
  }
  rootChildren.value = children
}

// 提示条上的“重试”：重新读取没有读到的那个目录
function retryTree() {
  if (treeErrorPath.value === '/') loadRoot()
  else if (treeErrorPath.value) onToggleDir(treeErrorPath.value)
}

async function onToggleDir(path) {
  const node = treeNodes.get(path)
  if (!node) return

  if (!node.loaded) {
    node.loading = true
    const { items, error } = await fetchDir(path)
    node.loading = false
    if (error) {
      // 没有读到：不展开、不记为“已加载”（否则这个文件夹看起来像是空的），原因显示在文件列表上方
      treeError.value = error
      treeErrorPath.value = path
      return
    }
    treeError.value = null
    const children = []
    for (const item of items) {
      treeNodes.set(item.path, {
        ...item,
        expanded: false,
        loaded: false,
        loading: false,
        children: []
      })
      children.push(item.path)
    }
    node.children = children
    node.loaded = true
    node.loading = false
    node.expanded = true
  } else {
    node.expanded = !node.expanded
  }
}

async function onFileSelect(path) {
  if (path === selectedFilePath.value) return
  if (isDirty.value && !confirm('有未保存的更改，确定切换文件？')) return

  const node = treeNodes.get(path)
  if (!node) return

  selectedFilePath.value = path
  selectedFile.value = node
  mobileTreeOpen.value = false

  if (isTextFile(node.name)) {
    isTextSelected.value = true
    await loadFileContent(path, node.name)
  } else {
    isTextSelected.value = false
    destroyEditor()
  }
}

async function loadFileContent(path, filename) {
  fileLoading.value = true
  try {
    const r = await fetch(`${API}/api/app/files/content?path=${encodeURIComponent(path)}`)
    const d = await r.json()
    if (d.success) {
      await nextTick()
      initEditor(d.data.content, filename)
    } else {
      alert(d.error || '读取失败')
    }
  } catch {
    alert('读取失败')
  } finally {
    fileLoading.value = false
  }
}

// ---- CodeMirror ----
// 编辑器配色跟随 Forge Dark（只改外观）
const CM_THEME = {
  '&': { height: '100%', backgroundColor: '#0C0D0F', color: '#E9EBEC' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace', fontSize: '13px', lineHeight: '1.65' },
  '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace', fontSize: '13px' },
  '.cm-gutters': { backgroundColor: '#101213', color: '#6F7682', borderRight: '1px solid #26282C' },
  '.cm-activeLine': { backgroundColor: '#16181C' },
  '.cm-activeLineGutter': { backgroundColor: '#16181C' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#FEAD59', borderLeftWidth: '2px' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#35393F' },
  '.cm-selectionMatch': { backgroundColor: '#2A211A' },
  '.cm-searchMatch': { backgroundColor: '#4D4428' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: '#8A6238' },
  '.cm-matchingBracket': { backgroundColor: '#35393F', outline: 'none' },
  '.cm-foldPlaceholder': { backgroundColor: '#101213', color: '#9DA3AD', border: '1px solid #303236' },
  '.cm-panels': { backgroundColor: '#181A1E', color: '#E9EBEC' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid #303236' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid #303236' },
  '.cm-textfield': { backgroundColor: '#0C0D0F', color: '#E9EBEC', border: '1px solid #303236' },
  '.cm-button': { backgroundColor: '#1F2227', backgroundImage: 'none', color: '#E9EBEC', border: '1px solid #3E4147' },
  '.cm-tooltip': { backgroundColor: '#1F2227', color: '#E9EBEC', border: '1px solid #3E4147' }
}

// codemirror 自带的代码高亮是给浅色背景配的色（关键字、字符串等颜色偏深），放到深色背景上看不清。
// 不新增依赖的做法：高亮片段画出来之后读出它的颜色，太暗的按原来的色相提亮，写成一条样式规则；
// 每种高亮只处理一次，之后的编辑、滚动、切换文件都直接用已有的规则。
const tokenColors = (() => {
  const lifted = new Map()        // 高亮类名 -> 提亮后的颜色
  let sheet = null
  function lift(rgb) {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(rgb)
    if (!m) return ''
    const r = +m[1] / 255, g = +m[2] / 255, b = +m[3] / 255
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    const l = (max + min) / 2
    if (l >= 0.6) return ''                      // 本来就够亮
    const d = max - min
    const s = d === 0 ? 0 : Math.min(d / (1 - Math.abs(2 * l - 1)), 0.7)
    let h = 0
    if (d !== 0) {
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
      else if (max === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h = Math.round(h * 60)
    }
    return `hsl(${h} ${Math.round(s * 100)}% 76%)`
  }
  return function apply(root) {
    const spans = root.querySelectorAll('.cm-content span[class]')
    for (const span of spans) {
      const cls = span.getAttribute('class')
      if (lifted.has(cls)) continue
      const color = lift(getComputedStyle(span).color)
      lifted.set(cls, color)
      if (!color) continue
      if (!sheet) {
        const el = document.createElement('style')
        el.setAttribute('data-forge-editor', '')
        document.head.appendChild(el)
        sheet = el.sheet
      }
      try { sheet.insertRule(`.cm-editor .cm-content .${cls}{color:${color}}`, sheet.cssRules.length) } catch {}
    }
  }
})()

let tokenObserver = null
function watchTokenColors(root) {
  if (tokenObserver) tokenObserver.disconnect()
  if (typeof MutationObserver !== 'function') return
  // 只在看得到的那一部分里找新的高亮片段（编辑器按可视区域渲染，滚动时会补画）
  tokenObserver = new MutationObserver(() => { tokenColors(root) })
  tokenObserver.observe(root, { childList: true, subtree: true })
}

function initEditor(content, filename) {
  destroyEditor()
  originalContent = content
  isDirty.value = false

  const lang = getLanguageExtension(filename)

  const state = EditorState.create({
    doc: content,
    extensions: [
      basicSetup,
      ...(Array.isArray(lang) ? lang : [lang]),
      keymap.of([
        indentWithTab,
        { key: 'Mod-s', run: () => { saveFile(); return true } }
      ]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) {
          isDirty.value = editorView.state.doc.toString() !== originalContent
        }
      }),
      EditorView.theme(CM_THEME)
    ]
  })

  editorView = new EditorView({
    state,
    parent: editorContainer.value
  })
  watchTokenColors(editorContainer.value)
  tokenColors(editorContainer.value)
}

function destroyEditor() {
  if (tokenObserver) { tokenObserver.disconnect(); tokenObserver = null }
  if (editorView) {
    editorView.destroy()
    editorView = null
  }
  isDirty.value = false
}

// ---- File Operations ----
async function saveFile() {
  if (!selectedFilePath.value || !editorView || saving.value) return
  saving.value = true
  try {
    const content = editorView.state.doc.toString()
    const r = await fetch(`${API}/api/app/files/content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selectedFilePath.value, content })
    })
    const d = await r.json()
    if (d.success) {
      originalContent = content
      isDirty.value = false
    } else {
      alert(d.error || '保存失败')
    }
  } catch {
    alert('保存失败')
  } finally {
    saving.value = false
  }
}

function downloadFile(path) {
  const url = `${API}/api/app/files/download?path=${encodeURIComponent(path)}`
  const a = document.createElement('a')
  a.href = url
  a.download = path.split('/').pop()
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

async function uploadFile(e) {
  const file = e.target.files?.[0]
  if (!file) return

  // 上传到当前选中目录（如果选中的是文件则上传到其所在目录）
  let targetDir = '/'
  if (selectedFilePath.value) {
    const node = treeNodes.get(selectedFilePath.value)
    if (node?.type === 'directory') {
      targetDir = selectedFilePath.value
    } else {
      targetDir = selectedFilePath.value.substring(0, selectedFilePath.value.lastIndexOf('/')) || '/'
    }
  }

  const form = new FormData()
  form.append('file', file)
  form.append('path', targetDir)
  try {
    const r = await fetch(`${API}/api/app/files/upload`, { method: 'POST', body: form })
    const d = await r.json()
    if (d.success) {
      // 刷新目标目录
      const parentNode = treeNodes.get(targetDir)
      if (parentNode) {
        parentNode.loaded = false
        parentNode.expanded = false
        await onToggleDir(targetDir)
      } else {
        await loadRoot()
      }
    } else {
      alert(d.error || '上传失败')
    }
  } catch {
    alert('上传失败')
  }
  e.target.value = ''
}

// ---- Resize ----
function startResize(e) {
  resizing = true
  resizeStartX = e.clientX
  resizeStartWidth = treeWidth.value
  document.addEventListener('mousemove', onResize)
  document.addEventListener('mouseup', stopResize)
  e.preventDefault()
}

function onResize(e) {
  if (!resizing) return
  const delta = e.clientX - resizeStartX
  treeWidth.value = Math.max(180, Math.min(480, resizeStartWidth + delta))
}

function stopResize() {
  resizing = false
  document.removeEventListener('mousemove', onResize)
  document.removeEventListener('mouseup', stopResize)
}

// ---- Lifecycle ----
function handleBeforeUnload(e) {
  if (isDirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}

onMounted(() => {
  loadRoot()
  if (narrowQuery) narrowQuery.addEventListener('change', onNarrowChange)
  window.addEventListener('beforeunload', handleBeforeUnload)
})

onUnmounted(() => {
  destroyEditor()
  if (narrowQuery) narrowQuery.removeEventListener('change', onNarrowChange)
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>

<style scoped>
/* 切换目录树的按钮：只在窄屏显示 */
.fe-tree-toggle { display: none; }

/* 窄屏：目录树和编辑器各占满整个区域（同一时间只显示一个） */
@media (max-width: 767px) {
  .fe-tree-toggle { display: inline-flex; }
  .fe-resize { display: none; }
  .fe-tree, .fe-main { display: none; }
  .fe-tree.is-mobile-shown { display: block; width: 100% !important; border-right: 0; }
  .fe-main.is-mobile-shown { display: block; }
}
</style>
