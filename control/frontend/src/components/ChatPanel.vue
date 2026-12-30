<template>
  <section class="flex-1 flex flex-col h-full min-h-0 min-w-0 bg-bg">
    <!-- 头部：会话标题，右侧是模型配置、置顶、归档和面板开关 -->
    <header class="chat-head">
      <button type="button" class="icon-btn icon-btn-sm md:hidden" @click="$emit('toggle-sidebar')" title="会话列表"><i class="ph ph-list"></i></button>
      <button type="button" class="icon-btn icon-btn-sm hidden md:inline-flex" @click="$emit('toggle-sidebar')"
        :title="listCollapsed ? '展开会话列表' : '收起会话列表'" data-testid="toggle-list"><i class="ph ph-sidebar-simple"></i></button>
      <i class="ph ph-chat-teardrop-text text-fg-3 text-base shrink-0 ml-1 hidden sm:block"></i>
      <h3 class="chat-title" data-testid="chat-title" :title="chatTitle">{{ chatTitle }}</h3>
      <div class="ml-auto flex items-center gap-0.5 shrink-0">
        <slot name="header-actions"></slot>
        <span class="v-divider mx-1 hidden lg:block" style="height: 18px"></span>
        <button type="button" class="icon-btn icon-btn-sm hidden lg:inline-flex" :class="{ 'icon-btn-active': contextOpen }"
          @click="$emit('toggle-context')" :title="contextOpen ? '收起会话上下文' : '展开会话上下文'" data-testid="toggle-context">
          <i class="ph ph-sidebar"></i>
        </button>
      </div>
    </header>

    <!-- 消息 -->
    <div ref="msgsRef" class="thread overflow-y-auto" data-testid="chat-thread">
      <div class="thread-inner">
        <!-- 还没有选择对话 -->
        <div v-if="!conversationId" class="thread-empty">
          <BrandMark :size="44" />
          <p class="empty-title mt-4">开始与 DevForge 协作</p>
          <p class="mt-1">在左侧选择一个对话，或新建一个对话，描述你想构建的界面或功能</p>
        </div>

        <!-- 对话里还没有消息 -->
        <div v-else-if="!messages.length && !isProcessing" class="thread-empty">
          <BrandMark :size="44" />
          <p class="empty-title mt-4">描述你想创建的交互页面</p>
          <p class="mt-1">例如：创建一个待办事项管理页面</p>
        </div>

        <template v-for="m in messages" :key="m.id">
          <!-- 系统提示：没有被接收的消息、出错的原因 -->
          <div v-if="m.role === 'system'" class="flex justify-center my-2">
            <div class="sys-note" :class="{ 'is-error': String(m.id).startsWith('err-') || /^(出错|消息没有被接收)/.test(m.content || '') }">
              <i class="ph ph-info"></i><span>{{ m.content }}</span>
            </div>
          </div>

          <!-- 用户消息：略高于背景的矩形区域 -->
          <div v-else-if="m.role === 'user'" class="msg-user" :class="{ 'is-queued': queuedMessageIds.includes(m.id) }">
            <div class="who">
              <span class="avatar-user">{{ userInitial }}</span>
              <span class="who-name">{{ userLabel }}</span>
              <span class="who-time">{{ fmtTime(m.created_at) }}</span>
            </div>
            <div v-if="getCanvasContext(m.attachments).length" class="flex flex-wrap gap-1.5 mt-2">
              <template v-for="(ctx, i) in getCanvasContext(m.attachments)" :key="'ctx-' + i">
                <span v-if="ctx.type === 'canvas_app'" class="chip border-brand-300 bg-accent-tint text-accent"><i class="ph ph-browser"></i>{{ ctx.title || ctx.route }}</span>
                <span v-else-if="ctx.type === 'canvas_image'" class="chip border-violet-200 bg-violet-50 text-violet-400"><i class="ph ph-image"></i>{{ ctx.name }}</span>
                <span v-else-if="ctx.type === 'canvas_file'" class="chip"><i class="ph ph-file"></i>{{ ctx.name }}</span>
                <span v-else-if="ctx.type === 'canvas_text'" class="chip"><i class="ph ph-text-aa"></i>文本片段</span>
                <span v-else-if="ctx.type === 'canvas_request'" class="chip"><i class="ph ph-lightning"></i>{{ (ctx.prompt || '').slice(0, 20) }}…</span>
              </template>
            </div>
            <!-- @ 引用的页面、Skill 和 UI 风格 -->
            <div v-if="getMentions(m.attachments).length" class="flex flex-wrap gap-1.5 mt-2">
              <span v-for="mention in getMentions(m.attachments)" :key="mention.type + '-' + (mention.id || mention.name)" class="chip"
                :class="mention.type === 'mention_skill' ? 'border-amber-200 bg-amber-50 text-warn' : mention.type === 'mention_style' ? 'border-violet-200 bg-violet-50 text-violet-400' : 'border-brand-300 bg-accent-tint text-accent'">
                <i :class="mention.type === 'mention_skill' ? 'ph ph-lightning' : mention.type === 'mention_style' ? 'ph ph-palette' : 'ph ph-browser'"></i>
                {{ mention.type === 'mention_skill' ? mention.name : mention.type === 'mention_style' ? mention.name : mention.title }}
              </span>
            </div>
            <div v-if="getFileAttachments(m.attachments).length" class="flex flex-wrap gap-1.5 mt-2">
              <a v-for="(att, i) in getFileAttachments(m.attachments)" :key="i" :href="downloadUrl(att)" :download="att.name" class="file-chip">
                <i :class="attIcon(att)" class="text-base"></i><span class="truncate max-w-[180px]">{{ att.name }}</span>
              </a>
            </div>
            <div v-if="m.content" class="msg-body mt-2">{{ m.content }}</div>
            <!-- 排队中：可以移除 -->
            <div v-if="queuedMessageIds.includes(m.id)" class="flex items-center justify-between mt-3 pt-2.5 border-t border-amber-200/60">
              <span class="inline-flex items-center gap-1.5 text-xs text-warn font-medium"><i class="ph ph-clock text-sm"></i>排队中</span>
              <button type="button" @click="emit('remove-queued', m.id)" class="btn btn-sm btn-ghost" title="移除排队"><i class="ph ph-x"></i>移除</button>
            </div>
          </div>

          <!-- AI 回复：自然文档排版，工具调用默认折叠 -->
          <div v-else class="msg-ai">
            <!-- 头像直接写成一段 SVG（与 BrandMark 同一条 Logo 路径）：历史消息里每条回复都有一个，
                 用组件的话长对话一打开就要创建几百个组件实例 -->
            <div class="ai-avatar" aria-hidden="true">
              <svg :width="AI_AVATAR_LOGO" :height="AI_AVATAR_LOGO" :viewBox="LOGO_VIEWBOX" :fill="BRAND_ACCENT"><path :d="LOGO_PATH" /></svg>
            </div>
            <div class="flex flex-col min-w-0 flex-1">
              <div class="who">
                <span class="who-name">DevForge</span>
                <span class="who-time">{{ fmtTime(m.created_at) }}</span>
              </div>
              <div v-if="m.content" class="msg-body prose-chat mt-1.5" v-html="renderedMsg(m)"></div>

              <!-- 执行日志（原始输出）：默认折叠，展开时才解析、才取完整内容 -->
              <div v-if="m.raw_output && m.raw_output !== m.content" class="mt-3">
                <button type="button" @click="toggleRawOutput(m.id, m)" class="log-toggle" :data-open="expandedRawOutputs.has(m.id) ? '1' : '0'">
                  <i :class="expandedRawOutputs.has(m.id) ? 'ph ph-caret-down' : 'ph ph-caret-right'" class="text-xs"></i>
                  <i class="ph ph-terminal-window text-base"></i>
                  <span>执行日志</span>
                  <span class="text-fg-3 font-normal">工具调用与原始输出</span>
                </button>
                <div v-if="expandedRawOutputs.has(m.id)" class="log-panel">
                  <template v-for="(entry, ei) in parsedRaw(m)" :key="ei">
                    <div v-if="entry.type === 'tool'" class="log-tool">
                      <div class="flex items-center gap-2">
                        <i class="ph ph-terminal-window text-ok text-sm"></i>
                        <span class="text-ok font-semibold text-xs">{{ entry.tool }}</span>
                        <span v-if="entry.isError" class="text-err text-[11px]">失败</span>
                      </div>
                      <div v-if="entry.input" class="mt-0.5 pl-[22px] text-fg-2 text-xs break-all">{{ entry.input }}</div>
                    </div>
                    <div v-else-if="entry.type === 'result'" class="py-1 pl-[22px]">
                      <div class="text-fg-3 text-xs break-all max-h-24 overflow-hidden" :class="entry.isError ? 'text-err' : ''">{{ entry.content }}</div>
                    </div>
                    <div v-else-if="entry.type === 'text'" class="py-1.5 text-fg-2 text-xs whitespace-pre-wrap break-words border-b border-line-0 last:border-0">{{ entry.content }}</div>
                  </template>
                  <div v-if="!parsedRaw(m).length" class="text-fg-3 text-xs py-1">原始输出里没有工具调用记录</div>
                </div>
              </div>

              <!-- 这次回复产生的页面、Skill、凭据 -->
              <template v-for="(att, i) in createdAttachments(m.attachments)" :key="'card-' + i">
                <a v-if="att.type === 'page_created'" :href="appUrl + att.route" target="_blank" rel="noopener" class="result-item">
                  <i class="ph ph-browser text-accent"></i><span class="text-fg-2">已创建页面</span>
                  <span class="text-fg font-medium">{{ att.name }}</span><code class="mono text-fg-3">{{ att.route }}</code><i class="ph ph-arrow-square-out text-xs text-fg-3"></i>
                </a>
                <div v-else-if="att.type === 'skill_created'" class="result-item">
                  <i class="ph ph-lightning text-warn"></i><span class="text-fg-2">已创建 Skill</span>
                  <span class="text-fg font-medium">{{ att.name }}</span><span v-if="att.description" class="text-fg-3 truncate max-w-[24rem]">{{ att.description }}</span>
                </div>
                <div v-else-if="att.type === 'auth_created'" class="result-item">
                  <i class="ph ph-key text-ok"></i><span class="text-fg-2">页面鉴权凭据</span><code class="mono text-fg-3">{{ att.route }}</code>
                  <span class="text-fg-3">账号 <code class="mono text-fg">{{ att.username }}</code></span>
                  <button type="button" class="text-fg-2 hover:text-fg inline-flex items-center gap-1 cursor-pointer" @click.stop="copyText(att.password, '密码已复制')" title="复制密码">
                    密码 <code class="mono text-fg">{{ att.password }}</code><i class="ph ph-copy text-xs"></i>
                  </button>
                </div>
              </template>
              <button v-if="getFileAttachments(m.attachments).length" type="button" class="result-item" @click="openFileDrawer(m.id)" title="查看这条回复附带的文件">
                <i class="ph ph-files text-info"></i><span class="text-fg-2">附件</span><span class="text-fg font-medium">{{ getFileAttachments(m.attachments).length }} 个文件</span>
              </button>

              <!-- 回复下方的操作：复制、标记待查看 -->
              <div v-if="m.content" class="msg-actions">
                <button type="button" class="icon-btn icon-btn-sm" :class="{ 'text-ok': copiedId === m.id }" :title="copiedId === m.id ? '已复制' : '复制这条回复'" @click="copyText(m.content, '', m.id)">
                  <i :class="copiedId === m.id ? 'ph ph-check' : 'ph ph-copy'" class="text-base"></i>
                </button>
                <button type="button" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': watchMsgIds.includes(m.id) }" @click="emit('toggle-watch-msg', m.id)"
                  :title="watchMsgIds.includes(m.id) ? '取消待查看' : '标记为待查看'">
                  <i :class="watchMsgIds.includes(m.id) ? 'ph ph-bookmark-simple' : 'ph ph-bookmark-simple'" class="text-base"></i>
                </button>
              </div>
            </div>
          </div>
        </template>

        <!-- 任务进行中：真实的任务状态与实时输出 -->
        <div v-if="isProcessing" class="msg-ai">
          <div class="ai-avatar"><BrandMark :size="26" /></div>
          <div class="flex flex-col min-w-0 flex-1">
            <div class="who">
              <span class="who-name">DevForge</span>
              <i class="ph ph-circle-notch animate-spin text-accent text-sm ml-1"></i>
              <span v-if="processingNote" class="text-xs text-warn">{{ processingNote }}</span>
              <button type="button" @click="emit('cancel')" class="btn btn-sm ml-auto" title="中断任务"><i class="ph ph-stop"></i>停止</button>
            </div>
            <!-- Flow 模式的步骤（只显示任务实际报告的步骤和状态） -->
            <div v-if="flowState" class="mt-3 space-y-1.5">
              <div class="flex items-center gap-2 text-xs">
                <span class="chip" :class="flowState.phase === 'done' ? 'border-emerald-200 bg-emerald-50 text-ok' : 'border-brand-300 bg-accent-tint text-accent'">
                  <i class="ph ph-flow-arrow"></i>{{ flowState.phase === 'planning' ? '规划中' : flowState.phase === 'compiling' ? '编译中' : flowState.phase === 'executing' ? '执行中' : '完成' }}
                </span>
                <span v-if="flowState.steps.length" class="text-fg-3 font-medium tabular-nums">{{ flowState.steps.filter(s => s.status === 'completed').length }}/{{ flowState.steps.length }}</span>
              </div>
              <div v-if="flowState.steps.length" class="flex flex-col gap-0.5 text-[13px]">
                <span v-for="s in flowState.steps" :key="s.id" class="flex items-center gap-2 leading-5"
                  :class="s.status === 'completed' ? 'text-fg-3' : s.status === 'failed' ? 'text-err' : s.status === 'running' ? 'text-fg' : 'text-fg-2'">
                  <i :class="s.status === 'completed' ? 'ph ph-check-circle text-ok' : s.status === 'failed' ? 'ph ph-x-circle text-err' : s.status === 'running' ? 'ph ph-circle-notch animate-spin text-accent' : 'ph ph-circle-dashed text-fg-3'" class="text-sm"></i>
                  <span :class="s.status === 'completed' ? 'line-through' : ''">{{ s.description }}</span>
                </span>
              </div>
            </div>
            <!-- 任务清单里的进度（来自任务自己的待办清单，不是推测的百分比） -->
            <div v-else-if="todoItems.length" class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span class="text-fg-3 font-medium tabular-nums">进度 {{ todoItems.filter(t => t.done).length }}/{{ todoItems.length }}</span>
              <template v-for="(item, i) in todoItems" :key="i">
                <span class="flex items-center gap-1" :class="item.done ? 'text-fg-3' : 'text-fg-2'">
                  <i :class="item.done ? 'ph ph-check-circle text-ok' : 'ph ph-circle-dashed text-fg-3 animate-pulse'" class="text-sm"></i>
                  <span :class="item.done ? 'line-through' : ''">{{ item.text }}</span>
                </span>
              </template>
            </div>
            <!-- 实时输出单独成一个组件：每来一片只更新这里，上面的历史消息不跟着重新渲染（F7） -->
            <ChatStreamBody ref="streamingRef" :processing-note="processingNote" />
          </div>
        </div>
      </div>
    </div>

    <!-- 输入区 -->
    <div v-if="conversationId" class="composer-wrap">
      <div class="composer panel" @dragenter.prevent="dragCounter++; isDragging = true" @dragover.prevent
        @dragleave.prevent="dragCounter--; if (dragCounter <= 0) { dragCounter = 0; isDragging = false }" @drop.prevent="onDrop">
        <div v-if="isDragging" class="drag-overlay"><i class="ph ph-upload-simple text-lg"></i><span>释放以添加文件</span></div>

        <!-- 已选择的页面、Skill、UI 风格 -->
        <div v-if="selectedApps.length || selectedSkills.length || selectedStyles.length" class="flex flex-wrap gap-1.5 px-3 pt-3">
          <span v-for="app in selectedApps" :key="app.id" class="chip border-brand-300 bg-accent-tint text-accent">
            <i class="ph ph-browser"></i>{{ app.title }}
            <button type="button" @click="removeApp(app.id)" class="cursor-pointer hover:text-fg" title="移除"><i class="ph ph-x"></i></button>
          </span>
          <span v-for="skill in selectedSkills" :key="skill.name" class="chip border-amber-200 bg-amber-50 text-warn">
            <i class="ph ph-lightning"></i>{{ skill.name }}
            <button type="button" @click="removeSkill(skill.name)" class="cursor-pointer hover:text-fg" title="移除"><i class="ph ph-x"></i></button>
          </span>
          <span v-for="style in selectedStyles" :key="'style-' + style.name" class="chip border-violet-200 bg-violet-50 text-violet-400">
            <i class="ph ph-palette"></i>{{ style.name }}
            <button type="button" @click="removeStyle(style.name)" class="cursor-pointer hover:text-fg" title="移除"><i class="ph ph-x"></i></button>
          </span>
        </div>

        <!-- 待发送的文件 -->
        <div v-if="pendingFiles.length" class="flex flex-wrap gap-1.5 px-3 pt-3">
          <span v-for="(f, i) in pendingFiles" :key="i" class="chip max-w-full">
            <i :class="fileIcon(f)" class="text-base"></i><span class="truncate max-w-[160px]">{{ f.name }}</span><span class="text-fg-3">{{ formatSize(f.size) }}</span>
            <button type="button" @click="removeFile(i)" class="cursor-pointer hover:text-fg" title="移除"><i class="ph ph-x"></i></button>
          </span>
        </div>

        <input ref="fileInputRef" type="file" multiple class="hidden" @change="onFilesSelected" />

        <textarea
          ref="inputRef"
          v-model="text"
          @keydown.enter.exact.prevent="showMention && filteredMentionItems.length ? selectMentionItem(filteredMentionItems[mentionIndex]) : send()"
          @keydown="onMentionKeydown"
          @input="onInput"
          @paste="onPaste"
          @focus="onMainInputFocus"
          rows="2"
          class="composer-input"
          :placeholder="isProcessing ? '输入需求加入队列… @ 页面 / Skill，@@ UI 风格' : '输入需求… @ 页面 / Skill，@@ UI 风格'"
        ></textarea>

        <!-- @ 引用的候选 -->
        <div v-if="showMention && (filteredMentionItems.length || mentionErrorText)" class="mention-popover">
          <template v-if="filteredMentionItems.length">
            <div v-for="(item, i) in filteredMentionItems" :key="item._type + '-' + (item.id || item.name)"
              class="mention-item" :class="{ 'is-active': i === mentionIndex }" @mousedown.prevent="selectMentionItem(item)">
              <i class="text-base shrink-0" :class="[item._type === 'skill' ? 'ph ph-lightning text-warn' : 'ph ph-browser text-accent']"></i>
              <div class="min-w-0 flex-1">
                <div class="text-[13px] font-medium truncate">{{ item._type === 'skill' ? item.name : item.title }}</div>
                <div class="text-xs text-fg-3 truncate">{{ item._type === 'skill' ? item.description : item.route_path }}</div>
              </div>
              <span class="chip">{{ item._type === 'skill' ? 'Skill' : '页面' }}</span>
            </div>
          </template>
          <!-- 页面与 Skills 没有读到：说明原因并提供重试，不悄悄略过（原来没有候选时面板不出现，看起来像“没有可引用的页面”） -->
          <div v-else class="empty py-6 px-4" data-testid="mention-load-error">
            <i class="ph ph-warning-circle"></i>
            <p class="empty-title">页面与 Skills 没有读到</p>
            <p data-testid="mention-error-reason">{{ mentionErrorText }}</p>
            <button type="button" class="btn btn-sm mt-3" @mousedown.prevent="emit('retry-mention')" data-testid="mention-retry">重试</button>
          </div>
        </div>

        <!-- @@ UI 风格的候选 -->
        <div v-if="showStyleDrawer" class="style-popover">
          <div class="flex items-center justify-between h-10 px-3 border-b border-line">
            <span class="text-[13px] font-semibold text-fg">UI 风格<span class="ml-2 text-xs font-normal text-fg-3 tabular-nums">{{ filteredStyles.length }}</span></span>
          </div>
          <!-- UI 风格没有读到：说明原因并提供重试；确实没有时才显示“暂无匹配的 UI 风格” -->
          <div v-if="!filteredStyles.length && uiStylesErrorText" class="empty py-8 px-4" data-testid="ui-styles-error">
            <i class="ph ph-warning-circle"></i>
            <p class="empty-title">UI 风格没有读到</p>
            <p data-testid="ui-styles-error-reason">{{ uiStylesErrorText }}</p>
            <button type="button" class="btn btn-sm mt-3" @mousedown.prevent="emit('retry-ui-styles')" data-testid="ui-styles-retry">重试</button>
          </div>
          <div v-else-if="!filteredStyles.length" class="empty py-8"><i class="ph ph-palette"></i><p>暂无匹配的 UI 风格</p><p>粘贴截图并输入「保存为风格：名称」来创建</p></div>
          <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-2 p-2 max-h-[320px] overflow-y-auto">
            <button type="button" v-for="style in filteredStyles" :key="style.folder" class="style-card" :title="style.description || style.name" @click="selectStyle(style)">
              <div class="style-thumb"><iframe :src="'/api/ui-styles/' + encodeURIComponent(style.folder) + '/preview'" class="w-[200%] h-[200%] origin-top-left scale-50 border-0 pointer-events-none" sandbox="allow-same-origin" tabindex="-1" loading="lazy"></iframe></div>
              <div class="px-2 py-1.5 text-left"><div class="text-xs font-medium text-fg truncate">{{ style.name }}</div></div>
            </button>
          </div>
        </div>

        <div class="composer-bar">
          <button type="button" @click="fileInputRef?.click()" class="icon-btn icon-btn-sm" title="添加附件（最多 10 个）"><i class="ph ph-paperclip"></i></button>
          <button type="button" @click="insertToken('@')" class="icon-btn icon-btn-sm" title="引用页面或 Skill（也可以直接输入 @）"><i class="ph ph-at"></i></button>
          <button type="button" @click="insertToken('@@')" class="icon-btn icon-btn-sm" title="引用 UI 风格（也可以直接输入 @@）"><i class="ph ph-palette"></i></button>
          <!-- 粘贴文本后点击这里，再点输入框：自动转为文件 -->
          <button type="button" class="icon-btn icon-btn-sm relative" :class="{ 'icon-btn-active': !!pasteZoneText }"
            :title="pasteZoneText ? '已粘贴一段文本，点击输入框时会转为附件' : '粘贴为文件：在这里粘贴文本，再点击输入框'" @click="pasteInputRef?.focus()">
            <i class="ph ph-clipboard-text"></i>
            <span v-if="pasteZoneText" class="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-accent"></span>
            <textarea ref="pasteInputRef" v-model="pasteZoneText" @focus="isPasteFocused = true" @blur="isPasteFocused = false" class="paste-area" aria-label="粘贴为文件的文本"></textarea>
          </button>
          <span class="v-divider mx-1" style="height: 16px"></span>
          <button type="button" @click="flowEnabled = !flowEnabled" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': flowEnabled }"
            :title="flowEnabled ? 'Flow 模式：开启（多步流程编排）' : 'Flow 模式：关闭（直接调用）'"><i class="ph ph-flow-arrow"></i></button>
          <span class="flex-1"></span>
          <VoiceInput @transcribed="onVoiceTranscribed" />
          <button type="button" @click="send" :disabled="!text.trim() && !pendingFiles.length" class="btn btn-primary h-8 px-3" data-testid="send-button" title="发送">
            <i class="ph ph-arrow-up"></i><span>发送</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 附件文件 -->
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="fileDrawerMsgId" class="modal-backdrop" @click="fileDrawerMsgId = null"></div>
      </Transition>
      <div v-if="fileDrawerMsgId" class="fixed inset-0 z-[101] flex items-end sm:items-center justify-center p-0 sm:p-4 pointer-events-none">
        <div class="modal w-full sm:max-w-lg pointer-events-auto animate-fade-in-up rounded-b-none sm:rounded-b-lg">
          <div class="modal-head">
            <div class="flex items-center gap-2.5 min-w-0">
              <i class="ph ph-files text-lg text-accent shrink-0"></i>
              <h3 class="modal-title">附件文件</h3>
              <span class="chip tabular-nums">{{ drawerFiles.length }}</span>
            </div>
            <div class="flex items-center gap-0.5">
              <button v-if="drawerFiles.length > 1" type="button" @click="downloadAllFiles" class="btn btn-sm mr-1" title="下载全部"><i class="ph ph-download-simple"></i>全部下载</button>
              <button type="button" @click="fileDrawerMsgId = null" class="icon-btn icon-btn-sm" title="关闭"><i class="ph ph-x"></i></button>
            </div>
          </div>
          <div class="overflow-y-auto max-h-[50vh]">
            <div v-for="(att, i) in drawerFiles" :key="i" class="row-item">
              <span class="inline-flex items-center justify-center w-9 h-9 rounded-md bg-raised shrink-0"><i :class="attIcon(att)" class="text-lg"></i></span>
              <div class="flex-1 min-w-0">
                <div class="text-[13px] text-fg truncate">{{ att.name }}</div>
                <div class="text-xs text-fg-3 mt-0.5">{{ formatSize(att.size) }}</div>
              </div>
              <a :href="downloadUrl(att)" :download="att.name" class="icon-btn icon-btn-sm" title="下载"><i class="ph ph-download-simple"></i></a>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<script setup>
import { ref, watch, nextTick, computed, inject } from 'vue'
import VoiceInput from './VoiceInput.vue'
import ChatStreamBody from './ChatStreamBody.vue'
import BrandMark from './brand/BrandMark.vue'
import { BRAND_ACCENT, LOGO_VIEWBOX, LOGO_PATH } from '../brand/logo'
import { renderMd } from '../utils/markdown'
import { clock } from '../utils/datetime'
import { reasonOf } from '../utils/api'

const AI_AVATAR_LOGO = Math.round(26 * 0.62)     // 与 BrandMark 里的算法相同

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
  // 处理中显示的提示文字（例如收尾阶段的“正在收尾”）；为空时显示“正在思考”
  processingNote: { type: String, default: '' },
  chatTitle: { type: String, default: '选择一个对话' },
  todoContent: { type: String, default: null },
  watchMsgIds: { type: Array, default: () => [] },
  pages: { type: Array, default: () => [] },
  skills: { type: Array, default: () => [] },
  uiStyles: { type: Array, default: () => [] },
  // 上面两个候选列表没有读到的原因（utils/api.js 的失败结果；为空表示读到了）
  mentionError: { type: Object, default: null },
  uiStylesError: { type: Object, default: null },
  queuedMessageIds: { type: Array, default: () => [] },
  flowState: { type: Object, default: null },
  // 布局：会话列表是否已收起、右侧上下文是否展开
  listCollapsed: { type: Boolean, default: false },
  contextOpen: { type: Boolean, default: false },
  // 用户消息旁显示的名字（控制台的登录账号）
  userLabel: { type: String, default: '我' }
})
const emit = defineEmits(['send', 'toggle-sidebar', 'toggle-context', 'cancel', 'toggle-watch-msg', 'remove-queued', 'retry-mention', 'retry-ui-styles'])

const text = ref('')
const msgsRef = ref(null)
const streamingRef = ref(null)      // 实时输出组件（ChatStreamBody）
// 实时输出由对话页直接“提供”给 ChatStreamBody，不经过这里的属性（属性一变，这个组件连同历史消息列表都要重新渲染）。
// 这里注入的是同一个引用，只用来监听“要不要跟到最底部”，不在渲染里读取它的值
const streamingOutput = inject('chat-stream-output', ref(''))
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

const userInitial = computed(() => (props.userLabel ? props.userLabel.trim().charAt(0).toUpperCase() : '我'))

function fmtTime(s) {
  if (!s) return ''
  const d = new Date(s)
  if (isNaN(d.getTime())) return ''
  return clock(d)
}

// 历史消息的渲染结果缓存。这个组件因为别的状态变化重新渲染时（任务开始、结束，来了一条新消息），
// 不缓存的话所有历史消息都要重新解析一遍 Markdown 和原始输出（F7）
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
// 候选面板里显示的原因文字（“类别：原因”）
const mentionErrorText = computed(() => reasonOf(props.mentionError))
const uiStylesErrorText = computed(() => reasonOf(props.uiStylesError))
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
const createdTypes = ['page_created', 'skill_created', 'auth_created']
const specialTypes = ['page_created', 'skill_created', 'auth_created', 'mention_app', 'mention_skill', 'mention_style', ...canvasTypes]

// 复制到剪贴板；msgId 不为空时在这条回复的按钮上显示"已复制"
const copiedId = ref('')
let copiedTimer = null
function copyText(value, notice, msgId) {
  navigator.clipboard.writeText(value || '').then(() => {
    if (!msgId) return
    copiedId.value = msgId
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copiedId.value = '' }, 2000)
  }).catch(() => {})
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

function createdAttachments(attachments) {
  if (!attachments) return []
  return attachments.filter(a => createdTypes.includes(a.type))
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

// 工具栏上的 @ / @@ 按钮：在光标处插入标记并打开候选（与直接输入相同）
function insertToken(token) {
  const el = inputRef.value
  if (!el) return
  const start = el.selectionStart ?? text.value.length
  const end = el.selectionEnd ?? start
  const before = text.value.slice(0, start)
  const prefix = before && !/\s$/.test(before) ? ' ' : ''
  text.value = before + prefix + token + text.value.slice(end)
  nextTick(() => {
    el.focus()
    const pos = start + prefix.length + token.length
    el.setSelectionRange(pos, pos)
    onInput()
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

function onInput() {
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
  dragCounter.value = 0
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

// 点击主输入框时，如果"粘贴为文件"里有内容，自动转为文件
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
  if (att.type?.startsWith('image/')) return 'ph ph-image text-info'
  if (att.type?.startsWith('video/')) return 'ph ph-video-camera text-violet-400'
  if (att.type?.startsWith('audio/')) return 'ph ph-music-notes text-ok'
  if (att.type?.includes('pdf')) return 'ph ph-file-pdf text-err'
  if (att.type?.includes('zip') || att.type?.includes('rar') || att.type?.includes('tar')) return 'ph ph-file-zip text-warn'
  if (att.type?.includes('text') || att.type?.includes('json') || att.type?.includes('javascript')) return 'ph ph-file-text text-fg-2'
  return 'ph ph-file text-fg-3'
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
  if (streamingRef.value) streamingRef.value.scrollToBottom()
}

// 消息列表有了新消息：自己发出的消息跟到底部；其他情况只在用户本来就停在底部附近时才跟随
watch(() => props.messages?.length, () => {
  const last = props.messages?.[props.messages.length - 1]
  const follow = !last || last.role === 'user' || isNearBottom()
  if (follow) nextTick(scrollToBottom)
})

// 流式输出：只在用户停在底部附近时自动跟随，回看历史时不把视图拽回底部（F7）。
// 这里只是监听（不在渲染里读取 streamingOutput），输出每来一片重新渲染的只有 ChatStreamBody
watch(streamingOutput, () => {
  if (!isNearBottom()) return
  nextTick(scrollToBottom)
})

watch(text, () => {
  nextTick(() => {
    if (inputRef.value) {
      inputRef.value.style.height = 'auto'
      inputRef.value.style.height = Math.min(inputRef.value.scrollHeight, 200) + 'px'
    }
  })
})
</script>

<style scoped>
/* ---- 头部 ---- */
.chat-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  height: 52px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--background);
}
.chat-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

/* ---- 消息区：内容居中，最大宽度 812 ---- */
.thread {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.thread-inner {
  max-width: 812px;
  margin: 0 auto;
  padding: 24px 20px 28px;
}
.thread-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 14vh 16px 0;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 20px;
}
.thread-empty .empty-title { color: var(--text-primary); font-size: 16px; }

.who {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
}
.who-name { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.who-time { font-family: var(--font-code); font-size: 12px; color: var(--text-muted); }
.msg-body {
  font-size: 14px;
  line-height: 23px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.prose-chat { white-space: normal; }

/* 用户消息：略高于背景的矩形区域 */
.msg-user {
  margin-bottom: 24px;
  padding: 12px 20px 14px;
  background: var(--surface);
  border-left: 2px solid var(--border-strong);
  border-radius: 0 6px 6px 0;
}
.msg-user.is-queued { border-left-color: var(--warning); }
.avatar-user {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
}

/* AI 回复：自然文档排版 */
.msg-ai {
  display: flex;
  gap: 12px;
  margin-bottom: 24px;
}
/* 头像块：与 BrandMark（size=26）的外观一致 */
.ai-avatar {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}
.msg-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 6px;
  margin-left: -6px;
}

.sys-note {
  display: inline-flex;
  align-items: flex-start;
  gap: 6px;
  max-width: 92%;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
}
.sys-note > i { flex: none; margin-top: 1px; color: var(--text-muted); }
.sys-note.is-error { border-color: rgba(240, 113, 106, 0.35); background: rgba(240, 113, 106, 0.08); color: #F7968F; }
.sys-note.is-error > i { color: #F0716A; }

/* 执行日志 */
.log-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.log-toggle:hover { color: var(--text-primary); border-color: var(--border-strong); }
.log-toggle > i:first-child { width: 10px; font-size: 10px; }
.log-panel {
  margin-top: 6px;
  padding: 10px 14px;
  max-height: 420px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-sunken);
  font-family: var(--font-code);
}
.log-tool { padding: 6px 0; border-bottom: 1px solid var(--border-subtle); }
.log-tool:last-child { border-bottom: 0; }

/* 回复产生的页面、Skill、凭据、附件 */
.result-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  min-height: 30px;
  margin-top: 6px;
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 0.12s, background-color 0.12s;
}
a.result-item:hover, button.result-item:hover { border-color: var(--border-strong); background: var(--surface-raised); }
/* 窄屏：一行放不下时整项换到下一行，不把“已创建页面”、名称这些挤成两三行 */
@media (max-width: 639px) {
  .result-item { flex-wrap: wrap; row-gap: 2px; }
  .result-item code { min-width: 0; overflow-wrap: anywhere; }
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 12px;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.file-chip:hover { color: var(--text-primary); border-color: var(--border-strong); }

.streaming-body {
  max-height: 400px;
  overflow-y: auto;
  padding-right: 6px;
}

/* ---- 输入区 ---- */
.composer-wrap {
  flex: none;
  padding: 8px 20px 18px;
}
.composer {
  position: relative;
  max-width: 812px;
  margin: 0 auto;
  transition: border-color 0.15s;
}
.composer:focus-within { border-color: var(--border-strong); }
.drag-overlay {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px dashed var(--accent);
  border-radius: 6px;
  background: rgba(254, 173, 89, 0.08);
  color: var(--accent);
  font-size: 13px;
  font-weight: 500;
  pointer-events: none;
}
.composer-input {
  display: block;
  width: 100%;
  max-height: 200px;
  padding: 14px 16px 4px;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-ui);
  font-size: 14px;
  line-height: 22px;
}
.composer-input::placeholder { color: var(--text-muted); }
.composer-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 8px 8px 10px;
}
.paste-area {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: transparent;
  caret-color: transparent;
  cursor: pointer;
}

.mention-popover,
.style-popover {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 30;
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
}
.style-popover { max-height: none; overflow: hidden; }
.mention-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}
.mention-item.is-active { background: var(--accent-tint); color: var(--text-primary); }
.style-card {
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
  background: var(--surface-sunken);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s;
}
.style-card:hover { border-color: var(--accent); }
.style-thumb { height: 84px; overflow: hidden; background: #fff; }

.fade-enter-active, .fade-leave-active { transition: opacity 0.16s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

/* ---- Markdown ---- */
.prose-chat :deep(p) { margin: 0.45em 0; }
.prose-chat :deep(p:first-child) { margin-top: 0; }
.prose-chat :deep(p:last-child) { margin-bottom: 0; }
.prose-chat :deep(h1),
.prose-chat :deep(h2),
.prose-chat :deep(h3),
.prose-chat :deep(h4) { font-weight: 600; margin: 0.9em 0 0.35em; line-height: 1.35; color: var(--text-primary); }
.prose-chat :deep(h1) { font-size: 1.3em; }
.prose-chat :deep(h2) { font-size: 1.18em; }
.prose-chat :deep(h3) { font-size: 1.07em; }
.prose-chat :deep(h4) { font-size: 1em; }
.prose-chat :deep(ul),
.prose-chat :deep(ol) { padding-left: 1.5em; margin: 0.4em 0; }
.prose-chat :deep(li) { margin: 0.2em 0; }
.prose-chat :deep(li)::marker { color: var(--text-muted); }
.prose-chat :deep(strong) { font-weight: 600; color: var(--text-primary); }
.prose-chat :deep(code) { font-family: var(--font-code); font-size: 0.88em; background: var(--surface-raised); color: var(--text-primary); padding: 0.12em 0.38em; border-radius: 4px; }
.prose-chat :deep(pre) { background: var(--surface-sunken); border: 1px solid var(--border); border-radius: 6px; padding: 0.8em 1em; overflow-x: auto; margin: 0.55em 0; }
.prose-chat :deep(pre code) { background: none; border: 0; padding: 0; font-size: 0.86em; line-height: 1.6; }
.prose-chat :deep(blockquote) { border-left: 2px solid var(--border-strong); padding-left: 0.9em; margin: 0.55em 0; color: var(--text-secondary); }
.prose-chat :deep(a) { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.prose-chat :deep(a:hover) { color: var(--accent-hover); }
.prose-chat :deep(hr) { border: none; border-top: 1px solid var(--border); margin: 0.9em 0; }
.prose-chat :deep(table) { border-collapse: collapse; margin: 0.55em 0; font-size: 0.9em; width: 100%; display: block; max-width: 100%; overflow-x: auto; }
.prose-chat :deep(th),
.prose-chat :deep(td) { border: 1px solid var(--border); padding: 0.4em 0.7em; text-align: left; }
.prose-chat :deep(th) { background: var(--surface-raised); font-weight: 600; color: var(--text-primary); }
.prose-chat :deep(img) { max-width: 100%; border-radius: 4px; }
</style>
