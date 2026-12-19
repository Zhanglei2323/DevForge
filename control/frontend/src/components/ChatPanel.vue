<template>
  <section class="flex-1 flex flex-col h-full relative bg-paper shadow-[-10px_0_30px_rgba(0,0,0,0.02)] sm:rounded-tl-[2.5rem] overflow-hidden border-l border-stone-100">
    <!-- Header -->
    <header class="h-16 flex items-center px-6 justify-between shrink-0 bg-paper/90 backdrop-blur-sm z-10">
      <div class="flex items-center gap-3 min-w-0">
        <button @click="$emit('toggle-sidebar')" class="sm:hidden p-2 -ml-2 text-ink-500 hover:bg-stone-100 rounded-full transition-colors">
          <i class="ph ph-list text-xl"></i>
        </button>
        <h3 class="font-serif font-medium text-ink-900 text-lg truncate">{{ chatTitle }}</h3>
      </div>
      <!-- 头部操作区（模型配置、置顶、归档等，由对话页提供） -->
      <div class="flex items-center gap-1.5 shrink-0">
        <slot name="header-actions"></slot>
      </div>
    </header>

    <!-- Messages -->
    <div ref="msgsRef" class="flex-1 overflow-y-auto px-4 sm:px-10 py-6 space-y-8 pb-40">
      <!-- Empty: no conversation selected -->
      <div v-if="!conversationId" class="h-full flex flex-col items-center justify-center text-ink-500">
        <div class="w-12 h-12 mb-4 text-brand-500 opacity-80">
          <i class="ph-duotone ph-sparkle text-5xl"></i>
        </div>
        <p class="font-serif text-lg text-ink-800">开始与 Claude Code 协作</p>
        <p class="text-sm mt-2 text-ink-400">描述你想构建的界面或功能</p>
      </div>

      <!-- Empty: conversation selected but no messages -->
      <div v-else-if="!messages.length" class="h-full flex flex-col items-center justify-center text-ink-500">
        <div class="w-12 h-12 mb-4 text-brand-500 opacity-80">
          <i class="ph-duotone ph-sparkle text-5xl"></i>
        </div>
        <p class="font-serif text-lg text-ink-800">描述你想创建的交互页面</p>
        <p class="text-sm mt-2 text-ink-400">例如：创建一个待办事项管理页面</p>
      </div>

      <!-- Messages list -->
      <template v-for="m in messages" :key="m.id">
        <!-- System message -->
        <div v-if="m.role === 'system'" class="flex justify-center my-6 animate-fade-in-up">
          <div class="bg-surface border border-stone-200 text-ink-500 text-xs px-4 py-2 rounded-full flex items-center gap-2 shadow-sm font-mono">
            <i class="ph-duotone ph-file-code"></i>
            {{ m.content }}
          </div>
        </div>

        <!-- User message -->
        <div v-else-if="m.role === 'user'" class="flex justify-end animate-fade-in-up">
          <div class="max-w-[85%] sm:max-w-[70%] bg-surface border text-ink-900 px-6 py-4 rounded-3xl rounded-tr-md shadow-sm"
            :class="queuedMessageIds.includes(m.id) ? 'border-amber-300 bg-amber-50/30' : 'border-stone-200'">
            <!-- Canvas context cards -->
            <div v-if="getCanvasContext(m.attachments).length" class="flex flex-wrap gap-1.5 mb-2">
              <template v-for="(ctx, i) in getCanvasContext(m.attachments)" :key="'ctx-' + i">
                <span v-if="ctx.type === 'canvas_app'"
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium bg-brand-50 text-brand-600 border border-brand-100">
                  <i class="ph ph-browser text-xs"></i>
                  {{ ctx.title || ctx.route }}
                </span>
                <span v-else-if="ctx.type === 'canvas_image'"
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium bg-violet-50 text-violet-600 border border-violet-100">
                  <i class="ph ph-image text-xs"></i>
                  {{ ctx.name }}
                </span>
                <span v-else-if="ctx.type === 'canvas_file'"
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium bg-stone-100 text-ink-600 border border-stone-200">
                  <i class="ph ph-file text-xs"></i>
                  {{ ctx.name }}
                </span>
                <span v-else-if="ctx.type === 'canvas_text'"
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium bg-stone-100 text-ink-500 border border-stone-200">
                  <i class="ph ph-text-aa text-xs"></i>
                  文本片段
                </span>
                <span v-else-if="ctx.type === 'canvas_request'"
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium bg-stone-100 text-ink-500 border border-stone-200">
                  <i class="ph ph-lightning text-xs"></i>
                  {{ (ctx.prompt || '').slice(0, 20) }}...
                </span>
              </template>
            </div>
            <!-- @ 提及的 apps 和 skills -->
            <div v-if="getMentions(m.attachments).length" class="flex flex-wrap gap-1.5 mb-2">
              <span v-for="mention in getMentions(m.attachments)" :key="mention.type + '-' + (mention.id || mention.name)"
                class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium border"
                :class="mention.type === 'mention_skill'
                  ? 'bg-amber-50 text-amber-600 border-amber-100'
                  : mention.type === 'mention_style'
                    ? 'bg-violet-50 text-violet-600 border-violet-100'
                    : 'bg-brand-50 text-brand-600 border-brand-100'">
                <i :class="mention.type === 'mention_skill' ? 'ph ph-lightning' : mention.type === 'mention_style' ? 'ph ph-paint-brush' : 'ph ph-browser'" class="text-xs"></i>
                {{ mention.type === 'mention_skill' ? mention.name : mention.type === 'mention_style' ? mention.name : mention.title }}
              </span>
            </div>
            <!-- Attachments -->
            <div v-if="getFileAttachments(m.attachments).length" class="flex flex-wrap gap-2 mb-2">
              <a v-for="(att, i) in getFileAttachments(m.attachments)" :key="i"
                :href="downloadUrl(att)" :download="att.name"
                class="flex items-center gap-1.5 bg-stone-100 hover:bg-stone-200 rounded-lg px-2.5 py-1.5 text-xs text-ink-600 transition-colors cursor-pointer">
                <i :class="attIcon(att)" class="text-sm"></i>
                <span class="max-w-[150px] truncate">{{ att.name }}</span>
                <i class="ph ph-download-simple text-xs text-ink-300"></i>
              </a>
            </div>
            <!-- Text content -->
            <div v-if="m.content" class="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
              {{ m.content }}
            </div>
            <!-- 排队中标签 + 删除按钮 -->
            <div v-if="queuedMessageIds.includes(m.id)" class="flex items-center justify-between mt-2 pt-2 border-t border-amber-200">
              <span class="inline-flex items-center gap-1.5 text-xs text-amber-600 font-medium">
                <i class="ph ph-clock text-sm"></i>
                排队中
              </span>
              <button @click="emit('remove-queued', m.id)"
                class="inline-flex items-center gap-1 text-xs text-ink-400 hover:text-red-500 hover:bg-red-50 px-2 py-1 rounded-full transition-colors"
                title="移除排队">
                <i class="ph ph-x text-sm"></i>
                移除
              </button>
            </div>
          </div>
        </div>

        <!-- Assistant message -->
        <div v-else class="group/msg flex gap-4 animate-fade-in-up max-w-[90%] sm:max-w-[80%]">
          <div class="relative shrink-0 mt-1">
            <div class="w-8 h-8 rounded-full bg-brand-50 flex items-center justify-center text-brand-600 border border-brand-100">
              <i class="ph-fill ph-sparkle"></i>
            </div>
            <!-- 收藏按钮：hover 时显示在头像右上角 -->
            <button @click="emit('toggle-watch-msg', m.id)"
              class="absolute -top-1.5 -right-1.5 w-5 h-5 flex items-center justify-center rounded-full transition-all duration-200 bg-white shadow-sm"
              :class="watchMsgIds.includes(m.id)
                ? 'text-violet-400 opacity-100'
                : 'text-ink-300 opacity-0 group-hover/msg:opacity-100 hover:text-violet-400'"
              :title="watchMsgIds.includes(m.id) ? '取消待查看' : '标记待查看'">
              <i :class="watchMsgIds.includes(m.id) ? 'ph-fill ph-bookmark-simple' : 'ph ph-bookmark-simple'" class="text-xs"></i>
            </button>
          </div>
          <div class="flex flex-col min-w-0 relative">
            <span class="text-sm font-serif font-semibold text-ink-900 mb-1">Claude</span>
            <div v-if="m.content" class="text-ink-800 text-[15px] leading-relaxed break-words prose-chat" v-html="renderedMsg(m)">
            </div>
            <!-- Raw output collapsible (execution log) -->
            <div v-if="m.raw_output && m.raw_output !== m.content" class="mt-2">
              <button @click="toggleRawOutput(m.id, m)"
                class="flex items-center gap-1.5 text-xs text-ink-400 hover:text-ink-600 transition-colors py-1">
                <i :class="expandedRawOutputs.has(m.id) ? 'ph ph-caret-down' : 'ph ph-caret-right'" class="text-[10px]"></i>
                <i class="ph ph-terminal text-sm"></i>
                <span>执行日志</span>
              </button>
              <div v-if="expandedRawOutputs.has(m.id)"
                class="mt-1.5 bg-stone-950 border border-stone-800 rounded-xl px-4 py-3 text-[13px] leading-relaxed max-h-[500px] overflow-y-auto font-mono">
                <template v-for="(entry, ei) in parsedRaw(m)" :key="ei">
                  <!-- Tool call -->
                  <div v-if="entry.type === 'tool'" class="py-1.5 border-b border-stone-800/50 last:border-0">
                    <div class="flex items-center gap-2">
                      <i class="ph-bold ph-terminal-window text-emerald-400 text-xs"></i>
                      <span class="text-emerald-400 font-semibold text-xs">{{ entry.tool }}</span>
                      <span v-if="entry.isError" class="text-red-400 text-[11px]">失败</span>
                    </div>
                    <div v-if="entry.input" class="mt-1 text-stone-400 text-[12px] pl-5 break-all">{{ entry.input }}</div>
                  </div>
                  <!-- Tool result -->
                  <div v-else-if="entry.type === 'result'" class="py-1 pl-5">
                    <div class="text-stone-500 text-[12px] break-all max-h-24 overflow-hidden" :class="entry.isError ? 'text-red-400/80' : ''">{{ entry.content }}</div>
                  </div>
                  <!-- Text output -->
                  <div v-else-if="entry.type === 'text'" class="py-1.5 text-stone-300 text-[12px] whitespace-pre-wrap break-words border-b border-stone-800/50 last:border-0">{{ entry.content }}</div>
                </template>
              </div>
            </div>
            <!-- File attachments -->
            <div v-if="m.attachments && m.attachments.length" class="mt-3 flex flex-col gap-3">
              <!-- Creation cards (page/skill) -->
              <template v-for="(att, i) in m.attachments" :key="'card-' + i">
                <div v-if="att.type === 'page_created'" class="flex items-start gap-3 bg-blue-50/60 rounded-2xl px-4 py-3 border border-blue-100 max-w-xs">
                  <div class="w-9 h-9 rounded-xl bg-blue-100 flex items-center justify-center text-blue-500 shrink-0 mt-0.5">
                    <i class="ph-duotone ph-browser text-lg"></i>
                  </div>
                  <div class="min-w-0">
                    <div class="text-xs text-blue-500 font-medium mb-0.5">已创建交互页面</div>
                    <div class="text-sm text-ink-900 font-semibold">{{ att.name }}</div>
                    <a :href="appUrl + att.route" target="_blank"
                       class="text-xs text-blue-400 hover:text-blue-600 flex items-center gap-1 mt-1 transition-colors">
                      {{ att.route }}
                      <i class="ph ph-arrow-square-out text-[10px]"></i>
                    </a>
                  </div>
                </div>
                <div v-else-if="att.type === 'skill_created'" class="flex items-start gap-3 bg-amber-50/60 rounded-2xl px-4 py-3 border border-amber-100 max-w-xs">
                  <div class="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center text-amber-500 shrink-0 mt-0.5">
                    <i class="ph-duotone ph-lightning text-lg"></i>
                  </div>
                  <div class="min-w-0">
                    <div class="text-xs text-amber-500 font-medium mb-0.5">已创建 Skill</div>
                    <div class="text-sm text-ink-900 font-semibold">{{ att.name }}</div>
                    <div class="text-xs text-ink-500 mt-1 leading-relaxed">{{ att.description }}</div>
                  </div>
                </div>
                <div v-else-if="att.type === 'auth_created'" class="flex items-start gap-3 bg-emerald-50/60 rounded-2xl px-4 py-3 border border-emerald-100 max-w-xs">
                  <div class="w-9 h-9 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-500 shrink-0 mt-0.5">
                    <i class="ph-duotone ph-key text-lg"></i>
                  </div>
                  <div class="min-w-0">
                    <div class="text-xs text-emerald-500 font-medium mb-0.5">页面鉴权凭据</div>
                    <div class="text-sm text-ink-900 font-semibold">{{ att.route }}</div>
                    <div class="text-xs text-ink-500 mt-1.5 space-y-0.5">
                      <div class="flex items-center gap-1.5">
                        <span class="text-ink-400">用户名:</span>
                        <code class="bg-emerald-100/80 px-1.5 py-0.5 rounded text-ink-700 font-mono">{{ att.username }}</code>
                      </div>
                      <div class="flex items-center gap-1.5">
                        <span class="text-ink-400">密码:</span>
                        <code class="bg-emerald-100/80 px-1.5 py-0.5 rounded text-ink-700 font-mono">{{ att.password }}</code>
                        <button @click.stop="copyToClipboard(att.password)" class="w-5 h-5 flex items-center justify-center text-emerald-400 hover:text-emerald-600 transition-colors" title="复制密码">
                          <i class="ph ph-copy text-xs"></i>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </template>
              <!-- File attachments trigger -->
              <button v-if="getFileAttachments(m.attachments).length"
                @click="openFileDrawer(m.id)"
                class="flex items-center gap-2 bg-stone-50 hover:bg-stone-100 rounded-xl px-3.5 py-2.5 border border-stone-200 hover:border-stone-300 transition-all duration-200 cursor-pointer group/files">
                <i class="ph-duotone ph-files text-lg text-ink-400 group-hover/files:text-brand-500 transition-colors"></i>
                <span class="text-sm text-ink-600 group-hover/files:text-ink-800 transition-colors">{{ getFileAttachments(m.attachments).length }} 个文件</span>
                <i class="ph ph-caret-up text-xs text-ink-300 group-hover/files:text-ink-500 transition-colors"></i>
              </button>
            </div>
          </div>
        </div>
      </template>

      <!-- Streaming output (real-time Claude execution) -->
      <div v-if="isProcessing" class="flex gap-4 animate-fade-in-up max-w-[90%] sm:max-w-[80%]">
        <div class="shrink-0 mt-1">
          <div class="w-8 h-8 rounded-full bg-brand-50 flex items-center justify-center text-brand-600 border border-brand-100">
            <i class="ph-fill ph-sparkle"></i>
          </div>
        </div>
        <div class="flex flex-col min-w-0 flex-1">
          <div class="flex items-center gap-2 mb-1">
            <span class="text-sm font-serif font-semibold text-ink-900">Claude</span>
            <i class="ph-duotone ph-circle-notch animate-spin text-brand-500 text-xs"></i>
            <button @click="emit('cancel')" class="ml-auto w-6 h-6 flex items-center justify-center text-ink-400 hover:text-red-500 hover:bg-red-50 rounded-full transition-colors" title="中断任务">
              <i class="ph-bold ph-stop text-xs"></i>
            </button>
          </div>
          <!-- Flow progress -->
          <div v-if="flowState" class="mb-2 space-y-1">
            <div class="flex items-center gap-2 text-xs">
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 text-violet-600 font-medium border border-violet-100">
                <i class="ph-duotone ph-flow-arrow text-xs"></i>
                {{ flowState.phase === 'planning' ? '规划中' : flowState.phase === 'compiling' ? '编译中' : flowState.phase === 'executing' ? '执行中' : '完成' }}
              </span>
              <span v-if="flowState.steps.length" class="text-ink-400 font-medium">
                {{ flowState.steps.filter(s => s.status === 'completed').length }}/{{ flowState.steps.length }}
              </span>
            </div>
            <div v-if="flowState.steps.length" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span v-for="s in flowState.steps" :key="s.id" class="flex items-center gap-1"
                :class="s.status === 'completed' ? 'text-ink-300' : s.status === 'failed' ? 'text-red-500' : s.status === 'running' ? 'text-ink-600' : 'text-ink-400'">
                <i :class="s.status === 'completed' ? 'ph-fill ph-check-circle text-brand-400'
                  : s.status === 'failed' ? 'ph-fill ph-x-circle text-red-400'
                  : s.status === 'running' ? 'ph ph-circle-notch animate-spin text-violet-500'
                  : 'ph ph-circle-dashed text-ink-300'" class="text-sm"></i>
                <span :class="s.status === 'completed' ? 'line-through' : ''">{{ s.description }}</span>
              </span>
            </div>
          </div>
          <!-- TODO progress -->
          <div v-else-if="todoItems.length" class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span class="text-ink-400 font-medium">进度 {{ todoItems.filter(t => t.done).length }}/{{ todoItems.length }}</span>
            <template v-for="(item, i) in todoItems" :key="i">
              <span class="flex items-center gap-1" :class="item.done ? 'text-ink-300' : 'text-ink-600'">
                <i :class="item.done ? 'ph-fill ph-check-circle text-brand-400' : 'ph ph-circle-dashed text-ink-300 animate-pulse'" class="text-sm"></i>
                <span :class="item.done ? 'line-through' : ''">{{ item.text }}</span>
              </span>
            </template>
          </div>
          <!-- Streaming content -->
          <div v-if="streamingOutput" ref="streamingRef"
            class="text-ink-800 text-[15px] leading-relaxed break-words prose-chat max-h-[400px] overflow-y-auto"
            v-html="renderMd(streamingOutput)">
          </div>
          <div v-else class="flex items-center gap-2 text-ink-400 text-sm">
            <span class="font-serif italic">{{ processingNote || '正在思考' }}</span>
            <div class="flex gap-1">
              <div class="w-1.5 h-1.5 rounded-full bg-brand-300 typing-dot"></div>
              <div class="w-1.5 h-1.5 rounded-full bg-brand-300 typing-dot"></div>
              <div class="w-1.5 h-1.5 rounded-full bg-brand-300 typing-dot"></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Floating Input Area -->
    <div class="absolute bottom-24 left-0 right-0 px-4 sm:px-10 flex justify-center pointer-events-none">
      <div v-if="conversationId" class="w-full max-w-3xl flex items-end gap-2">

        <!-- Paste-as-file zone: 输入/粘贴文本，点击输入框时自动转为文件 -->
        <div
          class="pointer-events-auto shrink-0 w-11 h-11 rounded-2xl border relative transition-all duration-200 cursor-text"
          :class="pasteZoneText
            ? 'bg-brand-50 border-brand-400 text-brand-500 shadow-md'
            : isPasteFocused
              ? 'bg-brand-50 border-brand-300 text-brand-500 shadow-md'
              : 'bg-paper border-stone-200 text-ink-300 hover:text-ink-400 hover:border-stone-300'"
          title="粘贴文本后点击输入框 → 自动生成文件"
          @click="pasteInputRef?.focus()"
        >
          <i class="ph ph-clipboard-text text-lg absolute inset-0 flex items-center justify-center pointer-events-none"></i>
          <div v-if="pasteZoneText" class="absolute -top-1 -right-1 w-3.5 h-3.5 bg-brand-500 rounded-full border-2 border-paper pointer-events-none"></div>
          <textarea
            ref="pasteInputRef"
            v-model="pasteZoneText"
            @focus="isPasteFocused = true"
            @blur="isPasteFocused = false"
            class="absolute inset-0 w-full h-full bg-transparent text-transparent caret-transparent cursor-text resize-none rounded-2xl selection:bg-transparent"
          ></textarea>
        </div>

        <!-- Input container -->
        <div
          class="flex-1 relative bg-paper rounded-3xl border border-stone-200 shadow-float focus-within:border-stone-300 focus-within:shadow-xl transition-all duration-300 pointer-events-auto"
          @dragenter.prevent="dragCounter++; isDragging = true"
          @dragover.prevent
          @dragleave.prevent="dragCounter--; if (dragCounter <= 0) { dragCounter = 0; isDragging = false }"
          @drop.prevent="onDrop">

          <!-- Drag overlay -->
          <div v-if="isDragging" class="absolute inset-0 rounded-3xl bg-brand-50/80 border-2 border-dashed border-brand-300 z-10 flex items-center justify-center pointer-events-none">
            <span class="text-brand-600 text-sm font-medium">释放以添加文件</span>
          </div>

          <!-- Selected apps, skills & styles tags -->
          <div v-if="selectedApps.length || selectedSkills.length || selectedStyles.length" class="flex flex-wrap gap-1.5 px-5 pt-3 pb-1">
            <span v-for="app in selectedApps" :key="app.id"
              class="inline-flex items-center gap-1 bg-brand-50 text-brand-600 rounded-full px-2.5 py-1 text-xs font-medium border border-brand-100">
              <i class="ph ph-browser text-xs"></i>
              {{ app.title }}
              <button @click="removeApp(app.id)" class="text-brand-400 hover:text-red-500 transition-colors ml-0.5">
                <i class="ph ph-x text-[10px]"></i>
              </button>
            </span>
            <span v-for="skill in selectedSkills" :key="skill.name"
              class="inline-flex items-center gap-1 bg-amber-50 text-amber-600 rounded-full px-2.5 py-1 text-xs font-medium border border-amber-100">
              <i class="ph ph-lightning text-xs"></i>
              {{ skill.name }}
              <button @click="removeSkill(skill.name)" class="text-amber-400 hover:text-red-500 transition-colors ml-0.5">
                <i class="ph ph-x text-[10px]"></i>
              </button>
            </span>
            <span v-for="style in selectedStyles" :key="'style-' + style.name"
              class="inline-flex items-center gap-1 bg-violet-50 text-violet-600 rounded-full px-2.5 py-1 text-xs font-medium border border-violet-100">
              <i class="ph ph-paint-brush text-xs"></i>
              {{ style.name }}
              <button @click="removeStyle(style.name)" class="text-violet-400 hover:text-red-500 transition-colors ml-0.5">
                <i class="ph ph-x text-[10px]"></i>
              </button>
            </span>
          </div>

          <!-- Pending files preview -->
          <div v-if="pendingFiles.length" class="flex flex-wrap gap-2 px-5 pt-3 pb-1">
            <div v-for="(f, i) in pendingFiles" :key="i"
              class="flex items-center gap-1.5 bg-stone-100 rounded-xl px-3 py-1.5 text-xs text-ink-700">
              <i :class="fileIcon(f)" class="text-sm text-ink-400"></i>
              <span class="max-w-[120px] truncate">{{ f.name }}</span>
              <span class="text-ink-400">({{ formatSize(f.size) }})</span>
              <button @click="removeFile(i)" class="text-ink-300 hover:text-red-500 transition-colors ml-0.5">
                <i class="ph ph-x text-xs"></i>
              </button>
            </div>
          </div>

          <!-- Hidden file input -->
          <input ref="fileInputRef" type="file" multiple class="hidden" @change="onFilesSelected" />

          <textarea
            ref="inputRef"
            v-model="text"
            @keydown.enter.exact.prevent="showMention && filteredMentionItems.length ? selectMentionItem(filteredMentionItems[mentionIndex]) : send()"
            @keydown="onMentionKeydown"
            @input="onInput"
            @paste="onPaste"
            @focus="onMainInputFocus"
            rows="1"
            class="w-full bg-transparent border-0 outline-none resize-none py-4 pl-14 pr-14 text-ink-900 placeholder-ink-400 max-h-[160px] leading-relaxed"
            :placeholder="isProcessing ? '输入需求加入队列... @ 页面/Skill  @@ UI风格' : '输入需求... @ 页面/Skill  @@ UI风格'"
          ></textarea>

          <!-- @mention dropdown -->
          <div v-if="showMention && filteredMentionItems.length"
            class="absolute left-4 right-4 bottom-full mb-2 bg-paper border border-stone-200 rounded-2xl shadow-xl overflow-hidden z-20 max-h-[240px] overflow-y-auto">
            <div v-for="(item, i) in filteredMentionItems" :key="item._type + '-' + (item.id || item.name)"
              @mousedown.prevent="selectMentionItem(item)"
              class="flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors"
              :class="i === mentionIndex ? 'bg-brand-50 text-brand-700' : 'hover:bg-stone-50 text-ink-700'">
              <i :class="item._type === 'skill'
                ? (i === mentionIndex ? 'ph ph-lightning text-base text-amber-500' : 'ph ph-lightning text-base text-ink-400')
                : (i === mentionIndex ? 'ph ph-browser text-base text-brand-500' : 'ph ph-browser text-base text-ink-400')"></i>
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium truncate">{{ item._type === 'skill' ? item.name : item.title }}</div>
                <div class="text-xs text-ink-400 truncate">{{ item._type === 'skill' ? item.description : item.route_path }}</div>
              </div>
              <span class="text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
                :class="item._type === 'skill' ? 'bg-amber-50 text-amber-500' : 'bg-blue-50 text-blue-500'">
                {{ item._type === 'skill' ? 'Skill' : '页面' }}
              </span>
            </div>
          </div>

          <!-- Attach button -->
          <button @click="fileInputRef?.click()"
            class="absolute left-2 bottom-2 w-10 h-10 flex items-center justify-center text-ink-400 hover:text-brand-500 rounded-full hover:bg-stone-100 transition-colors">
            <i class="ph ph-paperclip text-lg"></i>
          </button>

          <!-- Voice input -->
          <div class="absolute right-24 bottom-2">
            <VoiceInput @transcribed="onVoiceTranscribed" />
          </div>

          <!-- Flow toggle -->
          <button @click="flowEnabled = !flowEnabled" :title="flowEnabled ? 'Flow 模式：开启（多步流程编排）' : 'Flow 模式：关闭（直接调用）'"
            class="absolute right-14 bottom-2 w-10 h-10 flex items-center justify-center rounded-full transition-colors"
            :class="flowEnabled ? 'bg-violet-100 text-violet-600 hover:bg-violet-200' : 'text-ink-300 hover:text-ink-500 hover:bg-stone-100'">
            <i class="ph-duotone ph-flow-arrow text-lg"></i>
          </button>

          <!-- Send button -->
          <button @click="send" :disabled="!text.trim() && !pendingFiles.length"
            class="absolute right-2 bottom-2 w-10 h-10 flex items-center justify-center bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:bg-stone-100 disabled:text-stone-400 transition-colors">
            <i class="ph-bold ph-arrow-up text-lg"></i>
          </button>

        </div>

      </div>
    </div>
    <!-- File Drawer Overlay -->
    <Teleport to="body">
      <Transition name="drawer-overlay">
        <div v-if="fileDrawerMsgId" class="fixed inset-0 bg-black/30 z-50" @click="fileDrawerMsgId = null"></div>
      </Transition>
      <Transition name="drawer-panel">
        <div v-if="fileDrawerMsgId" class="fixed bottom-0 left-0 right-0 z-50 pointer-events-none">
          <div class="w-full bg-paper rounded-t-2xl shadow-2xl border border-stone-200 border-b-0 pointer-events-auto max-h-[60vh] flex flex-col">
            <!-- Drawer header -->
            <div class="flex items-center justify-between px-5 py-4 border-b border-stone-100 shrink-0">
              <div class="flex items-center gap-2">
                <i class="ph-duotone ph-files text-lg text-brand-500"></i>
                <span class="text-sm font-semibold text-ink-800">附件文件</span>
                <span class="text-xs text-ink-400 bg-stone-100 px-2 py-0.5 rounded-full">{{ drawerFiles.length }}</span>
              </div>
              <div class="flex items-center gap-1">
                <button v-if="drawerFiles.length > 1" @click="downloadAllFiles"
                  class="h-8 flex items-center gap-1.5 px-3 text-xs font-medium text-ink-500 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors"
                  title="下载全部">
                  <i class="ph ph-download-simple text-sm"></i>
                  <span>全部下载</span>
                </button>
                <button @click="fileDrawerMsgId = null"
                  class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-600 hover:bg-stone-100 rounded-full transition-colors">
                  <i class="ph ph-x text-base"></i>
                </button>
              </div>
            </div>
            <!-- Drawer file list -->
            <div class="flex-1 overflow-y-auto py-2">
              <div v-for="(att, i) in drawerFiles" :key="i"
                class="flex items-center gap-3 px-5 py-3 hover:bg-stone-50 transition-colors">
                <div class="w-10 h-10 rounded-xl bg-stone-100 flex items-center justify-center shrink-0">
                  <i :class="attIcon(att)" class="text-xl"></i>
                </div>
                <div class="flex-1 min-w-0">
                  <div class="text-sm text-ink-800 truncate">{{ att.name }}</div>
                  <div class="text-xs text-ink-400 mt-0.5">{{ formatSize(att.size) }}</div>
                </div>
                <a :href="downloadUrl(att)" :download="att.name"
                   class="w-9 h-9 flex items-center justify-center text-ink-400 hover:text-brand-500 hover:bg-brand-50 rounded-xl transition-colors shrink-0"
                   title="下载">
                  <i class="ph ph-download-simple text-base"></i>
                </a>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- UI Style Drawer -->
    <Teleport to="body">
      <Transition name="drawer-overlay">
        <div v-if="showStyleDrawer" class="fixed inset-0 bg-black/30 z-50" @click="showStyleDrawer = false"></div>
      </Transition>
      <Transition name="drawer-panel">
        <div v-if="showStyleDrawer" class="fixed bottom-0 left-0 right-0 z-50 pointer-events-none">
          <div class="w-full bg-paper rounded-t-2xl shadow-2xl border border-stone-200 border-b-0 pointer-events-auto max-h-[70vh] flex flex-col">
            <!-- Drawer header -->
            <div class="flex items-center justify-between px-5 py-4 border-b border-stone-100 shrink-0">
              <div class="flex items-center gap-2">
                <i class="ph-duotone ph-paint-brush text-lg text-violet-500"></i>
                <span class="text-sm font-semibold text-ink-800">UI 风格</span>
                <span class="text-xs text-ink-400 bg-stone-100 px-2 py-0.5 rounded-full">{{ filteredStyles.length }}</span>
              </div>
              <button @click="showStyleDrawer = false"
                class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-600 hover:bg-stone-100 rounded-full transition-colors">
                <i class="ph ph-x text-base"></i>
              </button>
            </div>
            <!-- Styles grid -->
            <div class="flex-1 overflow-y-auto p-4">
              <div v-if="!filteredStyles.length" class="text-center py-12 text-ink-400">
                <i class="ph-duotone ph-paint-brush text-4xl mb-3 block opacity-50"></i>
                <p class="text-sm">暂无 UI 风格</p>
                <p class="text-xs mt-1">粘贴截图并输入「保存为风格：名称」来创建</p>
              </div>
              <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div v-for="style in filteredStyles" :key="style.folder"
                  @click="selectStyle(style)"
                  class="cursor-pointer rounded-xl border-2 overflow-hidden transition-all hover:shadow-lg group"
                  :class="selectedStyles.some(s => s.name === style.name)
                    ? 'border-violet-400 shadow-md ring-2 ring-violet-200'
                    : 'border-stone-200 hover:border-violet-300'">
                  <!-- iframe preview -->
                  <div class="w-full h-40 overflow-hidden bg-white relative">
                    <iframe
                      :src="'/api/ui-styles/' + encodeURIComponent(style.folder) + '/preview'"
                      class="w-[200%] h-[200%] origin-top-left scale-50 border-0 pointer-events-none"
                      sandbox="allow-same-origin"
                      tabindex="-1"
                      loading="lazy"
                    ></iframe>
                  </div>
                  <!-- Info -->
                  <div class="px-3 py-2.5 bg-paper">
                    <div class="text-sm font-medium text-ink-800 truncate">{{ style.name }}</div>
                    <div v-if="style.description" class="text-xs text-ink-400 truncate mt-0.5">{{ style.description }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>

<script setup>
import { ref, watch, nextTick, computed } from 'vue'
import VoiceInput from './VoiceInput.vue'
import { renderMd } from '../utils/markdown'

// 解析 stream-json 原始输出为结构化执行日志
function parseRawOutput(raw) {
  if (!raw) return []
  const entries = []
  const lines = raw.split('\n')
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const obj = JSON.parse(trimmed)
      // Skip system init
      if (obj.type === 'system') continue
      // Skip result metadata
      if (obj.type === 'result') continue
      // Assistant message — extract tool_use and text
      if (obj.type === 'assistant' && obj.message?.content) {
        for (const block of obj.message.content) {
          if (block.type === 'text' && block.text?.trim()) {
            entries.push({ type: 'text', content: block.text.trim() })
          } else if (block.type === 'tool_use') {
            const inputStr = formatToolInput(block.name, block.input)
            entries.push({ type: 'tool', tool: block.name, input: inputStr })
          }
        }
      }
      // Tool result (user message with tool_result)
      if (obj.type === 'user' && obj.message?.content) {
        const content = Array.isArray(obj.message.content) ? obj.message.content : [obj.message.content]
        for (const block of content) {
          if (block.type === 'tool_result') {
            const text = typeof block.content === 'string'
              ? block.content.slice(0, 300) + (block.content.length > 300 ? '…' : '')
              : ''
            if (text) entries.push({ type: 'result', content: text, isError: !!block.is_error })
          }
        }
      }
    } catch {
      // Not JSON — skip
    }
  }
  return entries
}

function formatToolInput(tool, input) {
  if (!input) return ''
  if (tool === 'Read') return input.file_path || ''
  if (tool === 'Write') return input.file_path || ''
  if (tool === 'Edit') return input.file_path ? `${input.file_path}` : ''
  if (tool === 'Bash') return input.command || ''
  if (tool === 'Glob') return input.pattern || ''
  if (tool === 'Grep') return `${input.pattern || ''}${input.path ? ' in ' + input.path : ''}`
  if (tool === 'TodoWrite') return ''
  // Generic: show key=value pairs concisely
  const pairs = Object.entries(input).map(([k, v]) => {
    const val = typeof v === 'string' ? v : JSON.stringify(v)
    return `${k}: ${val.length > 80 ? val.slice(0, 80) + '…' : val}`
  })
  return pairs.join(', ')
}

const appUrl = ref(`http://${location.hostname}:5174`)
fetch('/api/config').then(r => r.json()).then(d => {
  if (d.appExternalUrl) appUrl.value = d.appExternalUrl
}).catch(() => {})

const props = defineProps({
  conversationId: String,
  messages: Array,
  isProcessing: Boolean,
  // 处理中气泡里的提示文字（例如收尾阶段的“正在收尾”）；为空时显示“正在思考”
  processingNote: { type: String, default: '' },
  streamingOutput: { type: String, default: '' },
  chatTitle: { type: String, default: '选择一个对话' },
  todoContent: { type: String, default: null },
  watchMsgIds: { type: Array, default: () => [] },
  pages: { type: Array, default: () => [] },
  skills: { type: Array, default: () => [] },
  uiStyles: { type: Array, default: () => [] },
  queuedMessageIds: { type: Array, default: () => [] },
  flowState: { type: Object, default: null }
})
const emit = defineEmits(['send', 'toggle-sidebar', 'cancel', 'toggle-watch-msg', 'remove-queued'])

const text = ref('')
const msgsRef = ref(null)
const streamingRef = ref(null)
const inputRef = ref(null)
const fileInputRef = ref(null)
const pendingFiles = ref([])
const isDragging = ref(false)
const flowEnabled = ref(false)
let dragCounter = 0
const isPasteFocused = ref(false)

function generateId() {
  try { return crypto.randomUUID() }
  catch { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) }
}
const pasteInputRef = ref(null)
const pasteZoneText = ref('')
const fileDrawerMsgId = ref(null)
const expandedRawOutputs = ref(new Set())

// 历史消息的渲染结果缓存。流式输出期间整个组件会反复执行渲染函数，
// 不缓存的话每来一个分片，所有历史消息都要重新解析一遍 Markdown 和原始输出（F7）
const renderedCache = new Map()        // 消息 ID -> { content, html }
const parsedRawCache = new Map()       // 消息 ID -> { raw, entries }
const fullRawOutputs = ref(new Map())  // 消息 ID -> 按需加载的完整原始输出（列表接口只带了开头部分）

function renderedMsg(m) {
  const hit = renderedCache.get(m.id)
  if (hit && hit.content === m.content) return hit.html
  const html = renderMd(m.content)
  renderedCache.set(m.id, { content: m.content, html })
  return html
}

function parsedRaw(m) {
  const raw = fullRawOutputs.value.get(m.id) || m.raw_output || ''
  const hit = parsedRawCache.get(m.id)
  if (hit && hit.raw === raw) return hit.entries
  const entries = parseRawOutput(raw)
  parsedRawCache.set(m.id, { raw, entries })
  return entries
}

async function toggleRawOutput(msgId, message) {
  const s = new Set(expandedRawOutputs.value)
  if (s.has(msgId)) {
    s.delete(msgId)
    expandedRawOutputs.value = s
    return
  }
  // 打开会话时列表接口只带了原始输出的开头部分，展开"执行日志"时再取完整内容（F6）
  if (message && message.raw_truncated && !fullRawOutputs.value.has(msgId)) {
    try {
      const r = await fetch(`/api/messages/${msgId}/raw-output`)
      const d = await r.json()
      if (!r.ok || !d.success) throw new Error(d.error || `HTTP ${r.status}`)
      const next = new Map(fullRawOutputs.value)
      next.set(msgId, d.data.raw_output || '')
      fullRawOutputs.value = next
    } catch (e) {
      console.error('加载执行日志失败:', e)
    }
  }
  s.add(msgId)
  expandedRawOutputs.value = s
}

// @mention 功能
const selectedApps = ref([])
const selectedSkills = ref([])
const showMention = ref(false)
const mentionQuery = ref('')
const mentionIndex = ref(0)
const mentionStartPos = ref(-1)

// @@ui风格 功能
const selectedStyles = ref([])
const showStyleDrawer = ref(false)
const styleSearchQuery = ref('')
const styleDrawerStartPos = ref(-1)

const filteredStyles = computed(() => {
  const q = styleSearchQuery.value.toLowerCase()
  const selectedNames = new Set(selectedStyles.value.map(s => s.name))
  const available = props.uiStyles.filter(s => !selectedNames.has(s.name))
  if (!q) return available
  return available.filter(s =>
    s.name.toLowerCase().includes(q) ||
    (s.description || '').toLowerCase().includes(q)
  )
})

const filteredMentionItems = computed(() => {
  const q = mentionQuery.value.toLowerCase()
  const selectedAppIds = new Set(selectedApps.value.map(a => a.id))
  const selectedSkillNames = new Set(selectedSkills.value.map(s => s.name))
  const items = []

  // 页面
  const availablePages = props.pages.filter(p => !selectedAppIds.has(p.id))
  const matchedPages = q
    ? availablePages.filter(p => (p.title || '').toLowerCase().includes(q) || (p.route_path || '').toLowerCase().includes(q))
    : availablePages
  matchedPages.forEach(p => items.push({ ...p, _type: 'app' }))

  // Skills
  const availableSkills = props.skills.filter(s => !selectedSkillNames.has(s.name))
  const matchedSkills = q
    ? availableSkills.filter(s => (s.name || '').toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q))
    : availableSkills
  matchedSkills.forEach(s => items.push({ ...s, _type: 'skill' }))

  return items
})

const canvasTypes = ['canvas_app', 'canvas_image', 'canvas_file', 'canvas_text', 'canvas_request']
const specialTypes = ['page_created', 'skill_created', 'auth_created', 'mention_app', 'mention_skill', 'mention_style', ...canvasTypes]

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).catch(() => {})
}

function getFileAttachments(attachments) {
  if (!attachments) return []
  return attachments.filter(a => !specialTypes.includes(a.type))
}

function getMentions(attachments) {
  if (!attachments) return []
  return attachments.filter(a => a.type === 'mention_app' || a.type === 'mention_skill' || a.type === 'mention_style')
}

function getCanvasContext(attachments) {
  if (!attachments) return []
  return attachments.filter(a => canvasTypes.includes(a.type))
}

function openFileDrawer(msgId) {
  fileDrawerMsgId.value = msgId
}

const drawerFiles = computed(() => {
  if (!fileDrawerMsgId.value) return []
  const msg = props.messages?.find(m => m.id === fileDrawerMsgId.value)
  return getFileAttachments(msg?.attachments)
})

// 解析 TODO 内容为任务列表，兼容 "- [ ]" 和 "[ ]" 两种格式
const todoItems = computed(() => {
  if (!props.todoContent) return []
  return props.todoContent.split('\n')
    .map(line => line.trim())
    .filter(line => /^(-\s*)?\[[ xX]\]/.test(line))
    .map(line => ({
      done: /^(-\s*)?\[[xX]\]/.test(line),
      text: line.replace(/^(-\s*)?\[[ xX]\]\s*/, '')
    }))
})

function onVoiceTranscribed(transcribedText) {
  text.value = text.value ? text.value + ' ' + transcribedText : transcribedText
  nextTick(() => {
    if (inputRef.value) {
      inputRef.value.style.height = 'auto'
      inputRef.value.style.height = inputRef.value.scrollHeight + 'px'
      inputRef.value.focus()
    }
  })
}

function send() {
  if (!text.value.trim() && !pendingFiles.value.length) return
  emit('send', {
    content: text.value,
    files: [...pendingFiles.value],
    targetApps: selectedApps.value.length > 0 ? selectedApps.value.map(a => ({ id: a.id, title: a.title, route_path: a.route_path })) : undefined,
    targetSkills: selectedSkills.value.length > 0 ? selectedSkills.value.map(s => ({ name: s.name, description: s.description })) : undefined,
    targetStyles: selectedStyles.value.length > 0 ? selectedStyles.value.map(s => ({ name: s.name, folder: s.folder, description: s.description })) : undefined,
    useFlow: flowEnabled.value || undefined
  })
  text.value = ''
  pendingFiles.value = []
  selectedApps.value = []
  selectedSkills.value = []
  selectedStyles.value = []
  showMention.value = false
  showStyleDrawer.value = false
  if (inputRef.value) inputRef.value.style.height = 'auto'
}

function onInput(e) {
  const val = text.value
  const pos = inputRef.value?.selectionStart || 0
  const before = val.slice(0, pos)

  // 优先检测 @@ 触发（UI 风格）
  const doubleAtMatch = before.match(/@@([^\s]*)$/)
  if (doubleAtMatch) {
    styleDrawerStartPos.value = before.lastIndexOf('@@')
    styleSearchQuery.value = doubleAtMatch[1]
    showStyleDrawer.value = true
    showMention.value = false
    return
  }

  showStyleDrawer.value = false

  // 检测 @ 触发
  const atMatch = before.match(/@([^\s@]*)$/)
  if (atMatch) {
    mentionStartPos.value = before.lastIndexOf('@')
    mentionQuery.value = atMatch[1]
    showMention.value = true
    mentionIndex.value = 0
  } else {
    showMention.value = false
  }
}

function selectMentionItem(item) {
  if (item._type === 'skill') {
    selectedSkills.value = [...selectedSkills.value, item]
  } else {
    selectedApps.value = [...selectedApps.value, item]
  }
  // 移除输入框中的 @xxx 文本
  const pos = mentionStartPos.value
  if (pos >= 0) {
    const before = text.value.slice(0, pos)
    const after = text.value.slice(inputRef.value?.selectionStart || text.value.length)
    text.value = before + after
  }
  showMention.value = false
  mentionQuery.value = ''
  nextTick(() => inputRef.value?.focus())
}

function removeApp(appId) {
  selectedApps.value = selectedApps.value.filter(a => a.id !== appId)
}

function removeSkill(name) {
  selectedSkills.value = selectedSkills.value.filter(s => s.name !== name)
}

function selectStyle(style) {
  selectedStyles.value = [...selectedStyles.value, style]
  // 移除输入框中的 @@xxx 文本
  const pos = styleDrawerStartPos.value
  if (pos >= 0) {
    const before = text.value.slice(0, pos)
    const after = text.value.slice(inputRef.value?.selectionStart || text.value.length)
    text.value = before + after
  }
  showStyleDrawer.value = false
  styleSearchQuery.value = ''
  nextTick(() => inputRef.value?.focus())
}

function removeStyle(name) {
  selectedStyles.value = selectedStyles.value.filter(s => s.name !== name)
}

function onMentionKeydown(e) {
  if (!showMention.value || !filteredMentionItems.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value + 1) % filteredMentionItems.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    mentionIndex.value = (mentionIndex.value - 1 + filteredMentionItems.value.length) % filteredMentionItems.value.length
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    if (showMention.value && filteredMentionItems.value.length) {
      e.preventDefault()
      e.stopPropagation()
      selectMentionItem(filteredMentionItems.value[mentionIndex.value])
    }
  } else if (e.key === 'Escape') {
    showMention.value = false
  }
}

function onFilesSelected(e) {
  const files = Array.from(e.target.files || [])
  const remaining = 10 - pendingFiles.value.length
  pendingFiles.value.push(...files.slice(0, remaining))
  if (fileInputRef.value) fileInputRef.value.value = ''
}

function onDrop(e) {
  isDragging.value = false
  dragCounter = 0
  const files = Array.from(e.dataTransfer?.files || [])
  const remaining = 10 - pendingFiles.value.length
  pendingFiles.value.push(...files.slice(0, remaining))
}

function onPaste(e) {
  const items = e.clipboardData?.items
  if (!items) return
  const files = []
  for (const item of items) {
    if (item.kind === 'file') {
      try {
        const blob = item.getAsFile()
        if (!blob) continue
        let name = blob.name
        if (!name || name === 'image.png' || name === 'blob') {
          const ext = (item.type.split('/')[1] || 'bin').replace(/[^a-z0-9]/g, '')
          name = `${generateId()}.${ext}`
        }
        files.push(new File([blob], name, { type: item.type }))
      } catch (err) {
        console.warn('[Paste] Failed to process clipboard item:', err)
      }
    }
  }
  if (files.length) {
    e.preventDefault()
    const remaining = 10 - pendingFiles.value.length
    pendingFiles.value.push(...files.slice(0, remaining))
  }
}

// 点击主输入框时，如果粘贴区有内容，自动转为文件
function onMainInputFocus() {
  if (!pasteZoneText.value) return
  const remaining = 10 - pendingFiles.value.length
  if (remaining <= 0) return
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const file = new File([pasteZoneText.value], `paste-${ts}.txt`, { type: 'text/plain' })
  pendingFiles.value.push(file)
  pasteZoneText.value = ''
}

function removeFile(index) {
  pendingFiles.value.splice(index, 1)
}

function fileIcon(file) {
  if (file.type?.startsWith('image/')) return 'ph ph-image'
  if (file.type?.includes('pdf')) return 'ph ph-file-pdf'
  if (file.type?.includes('text') || file.type?.includes('json') || file.type?.includes('javascript')) return 'ph ph-file-text'
  return 'ph ph-file'
}

function attIcon(att) {
  if (att.type?.startsWith('image/')) return 'ph-duotone ph-image text-blue-500'
  if (att.type?.startsWith('video/')) return 'ph-duotone ph-video-camera text-purple-500'
  if (att.type?.startsWith('audio/')) return 'ph-duotone ph-music-note text-green-500'
  if (att.type?.includes('pdf')) return 'ph-duotone ph-file-pdf text-red-500'
  if (att.type?.includes('zip') || att.type?.includes('rar') || att.type?.includes('tar')) return 'ph-duotone ph-file-zip text-yellow-600'
  if (att.type?.includes('text') || att.type?.includes('json') || att.type?.includes('javascript')) return 'ph-duotone ph-file-text text-ink-500'
  return 'ph-duotone ph-file text-ink-400'
}

function downloadUrl(att) {
  const parts = att.path?.split('/')
  if (parts?.length >= 4 && parts[0] === 'app' && parts[1] === 'temp') {
    const convId = parts[2]
    const fileName = parts.slice(3).join('/')
    return `/api/conversations/${convId}/files/download?name=${encodeURIComponent(fileName)}`
  }
  return ''
}

function downloadAllFiles() {
  const files = drawerFiles.value
  if (!files.length) return
  files.forEach((att, i) => {
    const url = downloadUrl(att)
    if (!url) return
    setTimeout(() => {
      const a = document.createElement('a')
      a.href = url
      a.download = att.name
      a.click()
    }, i * 200)
  })
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + 'B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + 'KB'
  return (bytes / (1024 * 1024)).toFixed(1) + 'MB'
}

// 用户是否停在消息列表底部附近（离开底部说明正在往上翻看历史）
function isNearBottom() {
  const el = msgsRef.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

function scrollToBottom() {
  if (msgsRef.value) msgsRef.value.scrollTop = msgsRef.value.scrollHeight
  if (streamingRef.value) streamingRef.value.scrollTop = streamingRef.value.scrollHeight
}

// 消息列表有了新消息：自己发出的消息跟到底部；其他情况只在用户本来就停在底部附近时才跟随
watch(() => props.messages?.length, () => {
  const last = props.messages?.[props.messages.length - 1]
  const follow = !last || last.role === 'user' || isNearBottom()
  if (follow) nextTick(scrollToBottom)
})

// 流式输出：只在用户停在底部附近时自动跟随，回看历史时不把视图拽回底部（F7）
watch(() => props.streamingOutput, () => {
  if (!isNearBottom()) return
  nextTick(scrollToBottom)
})

watch(text, () => {
  nextTick(() => {
    if (inputRef.value) {
      inputRef.value.style.height = 'auto'
      inputRef.value.style.height = Math.min(inputRef.value.scrollHeight, 160) + 'px'
    }
  })
})
</script>

<style scoped>
.prose-chat :deep(p) { margin: 0.4em 0; }
.prose-chat :deep(p:first-child) { margin-top: 0; }
.prose-chat :deep(p:last-child) { margin-bottom: 0; }
.prose-chat :deep(h1),
.prose-chat :deep(h2),
.prose-chat :deep(h3),
.prose-chat :deep(h4) { font-weight: 600; margin: 0.8em 0 0.3em; line-height: 1.3; }
.prose-chat :deep(h1) { font-size: 1.25em; }
.prose-chat :deep(h2) { font-size: 1.15em; }
.prose-chat :deep(h3) { font-size: 1.05em; }
.prose-chat :deep(ul),
.prose-chat :deep(ol) { padding-left: 1.4em; margin: 0.4em 0; }
.prose-chat :deep(li) { margin: 0.15em 0; }
.prose-chat :deep(code) { font-family: ui-monospace, monospace; font-size: 0.88em; background: var(--color-stone-100, #f5f5f4); padding: 0.15em 0.35em; border-radius: 0.3em; }
.prose-chat :deep(pre) { background: var(--color-stone-100, #f5f5f4); border-radius: 0.6em; padding: 0.8em 1em; overflow-x: auto; margin: 0.5em 0; }
.prose-chat :deep(pre code) { background: none; padding: 0; font-size: 0.85em; }
.prose-chat :deep(blockquote) { border-left: 3px solid var(--color-stone-300, #d6d3d1); padding-left: 0.8em; margin: 0.5em 0; color: var(--color-ink-500, #78716c); }
.prose-chat :deep(a) { color: var(--color-brand-500, #6366f1); text-decoration: underline; }
.prose-chat :deep(hr) { border: none; border-top: 1px solid var(--color-stone-200, #e7e5e4); margin: 0.8em 0; }
/* Drawer transitions */
.drawer-overlay-enter-active, .drawer-overlay-leave-active { transition: opacity 0.25s ease; }
.drawer-overlay-enter-from, .drawer-overlay-leave-to { opacity: 0; }
.drawer-panel-enter-active { transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
.drawer-panel-leave-active { transition: transform 0.2s ease-in; }
.drawer-panel-enter-from, .drawer-panel-leave-to { transform: translateY(100%); }
.prose-chat :deep(table) { border-collapse: collapse; margin: 0.5em 0; font-size: 0.9em; width: 100%; }
.prose-chat :deep(th),
.prose-chat :deep(td) { border: 1px solid var(--color-stone-200, #e7e5e4); padding: 0.35em 0.6em; text-align: left; }
.prose-chat :deep(th) { background: var(--color-stone-50, #fafaf9); font-weight: 600; }
</style>
