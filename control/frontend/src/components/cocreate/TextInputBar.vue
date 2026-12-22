<template>
  <div class="shrink-0 border-t border-stone-200 p-3 bg-paper">
    <div class="relative">
      <textarea
        ref="textareaRef"
        v-model="text"
        @keydown.ctrl.enter.prevent="handleAnalyze"
        @keydown.meta.enter.prevent="handleAnalyze"
        @input="autoResize"
        :disabled="submitting"
        rows="2"
        :placeholder="placeholder"
        class="w-full resize-none rounded-lg border border-stone-200 bg-surface px-3 py-2 pr-10 text-sm text-ink-800 placeholder-ink-300 focus:outline-none focus:border-brand-400 focus:ring-1 focus:ring-brand-400/20 transition-colors disabled:opacity-60"
      ></textarea>
      <span
        v-if="submitting"
        class="absolute right-3 top-3 text-brand-500"
      >
        <svg class="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
          <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
        </svg>
      </span>
    </div>
    <div class="flex items-center justify-between mt-2">
      <span class="text-xs text-ink-300 flex items-center gap-1 truncate">
        <i class="ph ph-keyboard text-sm shrink-0"></i>
        <span class="truncate">Ctrl+Enter 先分析</span>
      </span>
      <div class="flex items-center gap-1.5 shrink-0">
        <button
          @click="handleAnalyze"
          :disabled="!canSubmit"
          class="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-brand-700 bg-brand-50 hover:bg-brand-100 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="保存为讨论片段 → LLM 提取需求"
        >
          <i class="ph ph-sparkle text-sm"></i>
          先分析
        </button>
        <button
          @click="handleDirect"
          :disabled="!canSubmit"
          class="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-accent-fg bg-brand-600 hover:bg-brand-700 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="跳过分析 → 直接发送到 Claude Code"
        >
          <i class="ph ph-paper-plane-right text-sm"></i>
          直接处理
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, nextTick } from 'vue'

const props = defineProps({
  submitting: { type: Boolean, default: false },
  placeholder: { type: String, default: '输入讨论内容或直接写需求...' },
})
const emit = defineEmits(['analyze', 'direct'])

const text = ref('')
const textareaRef = ref(null)

const canSubmit = computed(() => !props.submitting && text.value.trim().length > 0)

function autoResize() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 160) + 'px'
}

function handleAnalyze() {
  if (!canSubmit.value) return
  const value = text.value.trim()
  emit('analyze', value)
  text.value = ''
  nextTick(autoResize)
}

function handleDirect() {
  if (!canSubmit.value) return
  const value = text.value.trim()
  emit('direct', value)
  text.value = ''
  nextTick(autoResize)
}
</script>
