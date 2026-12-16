<template>
  <div class="bg-paper border border-stone-200 rounded-2xl overflow-hidden flex flex-col" style="height: 600px;">
    <!-- Toolbar -->
    <div class="flex items-center justify-between px-4 py-2 border-b border-stone-200 bg-surface shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <span v-if="selectedFilePath" class="text-xs font-mono text-ink-600 truncate">{{ selectedFilePath }}</span>
        <span v-else class="text-xs text-ink-400">选择文件以编辑</span>
        <span v-if="isDirty" class="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="未保存"></span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button
          v-if="isDirty"
          @click="saveFile"
          :disabled="saving"
          class="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors"
          :class="saving ? 'text-ink-400 bg-stone-100' : 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200'"
        >
          <i :class="saving ? 'ph ph-circle-notch animate-spin' : 'ph ph-floppy-disk'" class="text-sm"></i>
          <span>{{ saving ? '保存中...' : '保存' }}</span>
        </button>
        <button
          v-if="selectedFilePath && isTextSelected"
          @click="downloadFile(selectedFilePath)"
          class="w-7 h-7 rounded-full flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 transition-colors"
          title="下载"
        >
          <i class="ph ph-download-simple text-sm"></i>
        </button>
        <label class="flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface border border-stone-200 text-xs font-medium text-ink-600 hover:bg-paper hover:border-stone-300 cursor-pointer transition-colors">
          <i class="ph ph-upload-simple text-sm"></i>
          <span>上传</span>
          <input type="file" class="hidden" @change="uploadFile" />
        </label>
      </div>
    </div>

    <!-- Split Pane -->
    <div class="flex flex-1 min-h-0">
      <!-- Left: Directory Tree -->
      <div
        class="shrink-0 border-r border-stone-200 overflow-y-auto overflow-x-hidden"
        :style="{ width: treeWidth + 'px' }"
      >
        <div v-if="treeLoading" class="flex items-center justify-center py-8 text-ink-400">
          <i class="ph ph-circle-notch text-lg animate-spin mr-2"></i>
          <span class="text-xs">加载中...</span>
        </div>
        <div v-else class="py-1">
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
      </div>

      <!-- Resize Handle -->
      <div
        class="w-1 shrink-0 cursor-col-resize bg-stone-200/60 hover:bg-brand-300 transition-colors"
        @mousedown="startResize"
      />

      <!-- Right: Editor / Binary Info / Empty -->
      <div class="flex-1 min-w-0 relative">
        <!-- Loading -->
        <div v-if="fileLoading" class="absolute inset-0 flex items-center justify-center bg-surface/80 z-10">
          <i class="ph ph-circle-notch text-2xl animate-spin text-ink-400"></i>
        </div>

        <!-- CodeMirror Editor -->
        <div v-if="selectedFilePath && isTextSelected" ref="editorContainer" class="w-full h-full" />

        <!-- Binary File Info -->
        <div v-else-if="selectedFilePath && !isTextSelected" class="flex flex-col items-center justify-center h-full gap-4 text-ink-400">
          <div class="w-20 h-20 bg-stone-100 rounded-2xl flex items-center justify-center">
            <i class="text-4xl" :class="fileIcon(selectedFile?.name || '')"></i>
          </div>
          <div class="text-center">
            <p class="text-sm font-medium text-ink-800">{{ selectedFile?.name }}</p>
            <p class="text-xs text-ink-400 mt-1">{{ formatSize(selectedFile?.size || 0) }}</p>
            <p class="text-xs text-ink-400 mt-0.5">二进制文件，无法编辑</p>
          </div>
          <button
            @click="downloadFile(selectedFilePath)"
            class="flex items-center gap-2 px-5 py-2 bg-ink-900 text-white text-sm font-medium rounded-full hover:bg-ink-800 transition-colors"
          >
            <i class="ph ph-download-simple"></i>
            <span>下载文件</span>
          </button>
        </div>

        <!-- Empty State -->
        <div v-else class="flex flex-col items-center justify-center h-full gap-3 text-ink-400">
          <i class="ph ph-cursor-click text-4xl text-ink-300"></i>
          <p class="text-sm">点击左侧文件以查看或编辑</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, onUnmounted, nextTick } from 'vue'
import DirectoryTreeNode from './DirectoryTreeNode.vue'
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
const treeWidth = ref(256)
let resizing = false
let resizeStartX = 0
let resizeStartWidth = 0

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

function fileIcon(name) {
  const ext = name.split('.').pop()?.toLowerCase()
  if (['js', 'mjs', 'cjs'].includes(ext)) return 'ph ph-file-js text-yellow-600'
  if (['vue'].includes(ext)) return 'ph ph-file-vue text-emerald-600'
  if (['json'].includes(ext)) return 'ph ph-file-code text-blue-500'
  if (['css', 'scss'].includes(ext)) return 'ph ph-file-css text-purple-500'
  if (['html'].includes(ext)) return 'ph ph-file-html text-orange-500'
  if (['md'].includes(ext)) return 'ph ph-file-text text-ink-500'
  if (['ts', 'tsx'].includes(ext)) return 'ph ph-file-ts text-blue-600'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return 'ph ph-file-image text-pink-500'
  return 'ph ph-file text-ink-400'
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

// ---- Tree Operations ----
async function fetchDir(dirPath) {
  try {
    const r = await fetch(`${API}/api/app/files?path=${encodeURIComponent(dirPath)}`)
    const d = await r.json()
    if (!d.success) return []
    return d.data.map(item => ({
      ...item,
      path: (dirPath === '/' ? '/' : dirPath + '/') + item.name,
    }))
  } catch {
    return []
  }
}

async function loadRoot() {
  treeLoading.value = true
  const items = await fetchDir('/')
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
  treeLoading.value = false
}

async function onToggleDir(path) {
  const node = treeNodes.get(path)
  if (!node) return

  if (!node.loaded) {
    node.loading = true
    const items = await fetchDir(path)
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
      EditorView.theme({
        '&': { height: '100%' },
        '.cm-scroller': { overflow: 'auto' },
        '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace', fontSize: '13px' },
        '.cm-gutters': { background: '#fafaf9', borderRight: '1px solid #e7e5e4' }
      })
    ]
  })

  editorView = new EditorView({
    state,
    parent: editorContainer.value
  })
}

function destroyEditor() {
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
  treeWidth.value = Math.max(150, Math.min(500, resizeStartWidth + delta))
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
  window.addEventListener('beforeunload', handleBeforeUnload)
})

onUnmounted(() => {
  destroyEditor()
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>
