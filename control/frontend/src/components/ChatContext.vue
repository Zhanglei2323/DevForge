<template>
  <!-- 会话上下文：只展示有真实数据的部分；没有数据的小节不渲染 -->
  <aside class="ctx" aria-label="会话上下文">
    <div class="ctx-head">
      <h2 class="text-sm font-semibold text-fg">会话上下文</h2>
    </div>
    <div class="flex-1 min-h-0 overflow-y-auto px-4 pb-6">
      <div v-if="!conversation" class="text-xs text-fg-3 leading-5 pt-2">选择一个对话后，这里显示它的项目、模型、任务状态和引用。</div>

      <!-- 当前项目 -->
      <section v-if="conversation" class="ctx-sec">
        <h3 class="ctx-label">当前项目</h3>
        <template v-if="project">
          <div class="flex items-center gap-2 min-w-0">
            <i class="ph ph-stack text-accent text-base shrink-0"></i>
            <span class="text-[13px] font-medium text-fg truncate" :title="project.name">{{ project.name }}</span>
          </div>
          <div class="mt-1 pl-6 text-xs leading-5 text-fg-3 tabular-nums">{{ projectApps.length }} 个应用 · {{ project.conversation_count || 0 }} 个对话</div>
          <div v-if="projectApps.length" class="mt-2 pl-6 flex flex-col gap-0.5">
            <a v-for="app in projectApps.slice(0, 6)" :key="app.id" class="ctx-link" :href="envUrl('dev', devBaseUrl, app.route_path)" target="_blank" rel="noopener" :title="`在开发环境打开 ${app.route_path}`">
              <span class="dot shrink-0" :class="app.status === 'active' ? 'bg-ok' : 'bg-line-2'"></span>
              <span class="truncate">{{ app.title }}</span>
            </a>
          </div>
        </template>
        <template v-else>
          <p class="text-[13px] text-fg-3 leading-5">这个对话还没有归入项目。在对话标题右侧的"更多"里可以移到项目。</p>
        </template>
      </section>

      <!-- 当前模型 -->
      <section v-if="conversation" class="ctx-sec">
        <h3 class="ctx-label">当前模型</h3>
        <div class="flex items-center gap-2 min-w-0">
          <i class="ph ph-cpu text-fg-2 text-base shrink-0"></i>
          <span class="text-[13px] font-medium text-fg truncate" :title="modelLabel">{{ modelLabel }}</span>
        </div>
        <p class="mt-1 pl-6 text-xs leading-5 text-fg-3">{{ modelNote }}</p>
      </section>

      <!-- 任务状态 -->
      <section v-if="conversation" class="ctx-sec">
        <h3 class="ctx-label">任务状态</h3>
        <div class="status" :class="statusClass"><span class="dot" :class="statusDot"></span>{{ statusText }}</div>
        <p v-if="queuedCount" class="mt-1 text-xs text-fg-3 leading-5 tabular-nums">还有 {{ queuedCount }} 条消息在排队</p>
      </section>

      <!-- 对话里引用的应用 -->
      <section v-if="mentionedApps.length" class="ctx-sec">
        <h3 class="ctx-label">引用的应用</h3>
        <div class="flex flex-col gap-0.5">
          <a v-for="app in mentionedApps" :key="app.id" class="ctx-link" :href="envUrl('dev', devBaseUrl, app.route_path)" target="_blank" rel="noopener" :title="`在开发环境打开 ${app.route_path}`">
            <i class="ph ph-browser text-fg-2 shrink-0"></i>
            <span class="truncate">{{ app.title }}</span>
            <code class="mono text-fg-3 truncate max-w-[7rem] ml-auto">{{ app.route_path }}</code>
          </a>
        </div>
      </section>

      <!-- 对话里引用的 Skill、UI 风格与附件 -->
      <section v-if="refs.skills.length || refs.styles.length || refs.files.length" class="ctx-sec">
        <h3 class="ctx-label">引用与附件</h3>
        <div class="flex flex-col gap-0.5">
          <div v-for="s in refs.skills" :key="'skill-' + s" class="ctx-line"><i class="ph ph-lightning text-warn shrink-0"></i><span class="truncate">{{ s }}</span></div>
          <div v-for="s in refs.styles" :key="'style-' + s" class="ctx-line"><i class="ph ph-palette text-violet-400 shrink-0"></i><span class="truncate">{{ s }}</span></div>
          <button v-for="f in refs.files" :key="'file-' + f.name" type="button" class="ctx-line text-left" :title="`下载 ${f.name}`" @click="download(f)">
            <i class="ph ph-file-text text-fg-2 shrink-0"></i><span class="truncate">{{ f.name }}</span>
          </button>
          <div v-if="refs.moreFiles" class="ctx-line text-fg-3"><i class="ph ph-dots-three shrink-0"></i><span>另有 {{ refs.moreFiles }} 个附件</span></div>
        </div>
      </section>
    </div>
  </aside>
</template>

<script setup>
import { computed } from 'vue'
import { envUrl } from '../composables/useWorkspace.js'

const props = defineProps({
  conversation: { type: Object, default: null },
  project: { type: Object, default: null },
  projectApps: { type: Array, default: () => [] },
  messages: { type: Array, default: () => [] },
  modelLabel: { type: String, default: '' },
  modelNote: { type: String, default: '' },
  // running | finishing | queued | idle
  status: { type: String, default: 'idle' },
  queuedCount: { type: Number, default: 0 },
  devBaseUrl: { type: String, default: '' }
})

// 对话里出现过的引用（@ 应用、Skill、UI 风格）与附件：都来自真实消息
const mentionedApps = computed(() => {
  const seen = new Map()
  for (const m of props.messages || []) {
    for (const a of m.attachments || []) {
      if ((a.type === 'mention_app' || a.type === 'page_created') && a.id && !seen.has(a.id)) {
        seen.set(a.id, { id: a.id, title: a.title || a.name, route_path: a.route_path || a.route })
      }
    }
  }
  return [...seen.values()]
})
const SPECIAL = ['page_created', 'skill_created', 'auth_created', 'mention_app', 'mention_skill', 'mention_style', 'canvas_app', 'canvas_image', 'canvas_file', 'canvas_text', 'canvas_request']
const refs = computed(() => {
  const skills = new Set(), styles = new Set(), files = []
  for (const m of props.messages || []) {
    for (const a of m.attachments || []) {
      if (a.type === 'mention_skill') skills.add(a.name)
      else if (a.type === 'mention_style') styles.add(a.name)
      else if (!SPECIAL.includes(a.type)) files.push(a)
    }
  }
  return { skills: [...skills], styles: [...styles], files: files.slice(0, 6), moreFiles: Math.max(0, files.length - 6) }
})

const statusText = computed(() => ({
  running: '任务执行中', finishing: '正在收尾', queued: '有消息排队中', idle: '没有进行中的任务'
}[props.status] || '没有进行中的任务'))
const statusClass = computed(() => (props.status === 'running' || props.status === 'finishing' ? 'status-warn' : props.status === 'queued' ? 'status-warn' : 'status-muted'))
const statusDot = computed(() => (props.status === 'running' || props.status === 'finishing' ? 'bg-warn animate-pulse' : props.status === 'queued' ? 'bg-warn' : 'bg-line-2'))

function download(att) {
  const parts = att.path?.split('/')
  if (!(parts?.length >= 4 && parts[0] === 'app' && parts[1] === 'temp')) return
  const a = document.createElement('a')
  a.href = `/api/conversations/${parts[2]}/files/download?name=${encodeURIComponent(parts.slice(3).join('/'))}`
  a.download = att.name
  a.click()
}
</script>

<style scoped>
.ctx {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 280px;
  height: 100%;
  background: var(--surface);
  border-left: 1px solid var(--border);
}
.ctx-head {
  display: flex;
  align-items: center;
  flex: none;
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
}
.ctx-sec { padding: 16px 0 4px; }
.ctx-sec + .ctx-sec { border-top: 1px solid var(--border-subtle); }
.ctx-label {
  margin-bottom: 8px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.ctx-link,
.ctx-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 2px 6px;
  margin-left: -6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  text-decoration: none;
  cursor: pointer;
  transition: background-color 0.12s, color 0.12s;
}
.ctx-link { padding-left: 0; margin-left: 0; border-radius: 0 4px 4px 0; }
.ctx-link:hover, .ctx-line:hover { color: var(--text-primary); background: var(--surface-raised); }
.ctx-link > i { width: 18px; text-align: center; }

@media (max-width: 1279px) {
  .ctx { position: fixed; top: 0; right: 0; bottom: 0; z-index: 55; box-shadow: -12px 0 28px rgba(0, 0, 0, 0.45); }
}
</style>
