<template>
  <!-- 任务进行中、还没有输出时的“正在思考” -->
  <div v-if="!output" class="thinking mt-1.5">
    <span>{{ processingNote || '正在思考' }}</span>
    <span class="flex gap-1 ml-1"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></span>
  </div>
  <!-- 实时输出：高度到上限后在块内滚动 -->
  <div v-else ref="body" class="msg-body prose-chat streaming-body mt-1.5" v-html="renderMd(output)"></div>
</template>

<script setup>
/**
 * 任务进行中的实时输出（F7：长对话里流式输出不卡）。
 *
 * 单独成一个组件：输出每到一片，只有这一个组件重新渲染，上面的历史消息不跟着重新渲染。
 * 输出内容不通过属性传入（属性每变一次，收到它的那一层组件都要重新渲染一遍），
 * 而是由对话页（ChatView）把它“提供”出来，这里和 ChatPanel 各自注入后读取，ChatPanel 的模板不读它。
 * ChatPanel 仍然在输出变化时决定要不要跟到最底部，需要时调用这里暴露的 scrollToBottom()。
 */
import { ref, inject } from 'vue'
import { renderMd } from '../utils/markdown'

defineProps({
  // 处理中显示的提示文字（例如收尾阶段的“正在收尾”）；为空时显示“正在思考”
  processingNote: { type: String, default: '' }
})
const output = inject('chat-stream-output', ref(''))
const body = ref(null)

function scrollToBottom() {
  if (body.value) body.value.scrollTop = body.value.scrollHeight
}
defineExpose({ scrollToBottom })
</script>

<style scoped>
.thinking {
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 23px;
}
.typing-dot {
  width: 5px;
  height: 5px;
  margin: 0 1.5px;
  border-radius: 50%;
  background: var(--accent);
  animation: bounce-dot 1.4s infinite ease-in-out both;
}
.typing-dot:nth-child(1) { animation-delay: -0.32s; }
.typing-dot:nth-child(2) { animation-delay: -0.16s; }
@keyframes bounce-dot {
  0%, 80%, 100% { transform: scale(0); opacity: 0.4; }
  40% { transform: scale(1); opacity: 1; }
}
/* 正文和 Markdown 的样式（.msg-body、.prose-chat、.streaming-body）沿用 ChatPanel 的：这个组件的根元素带得上那里的作用域标记 */
</style>
