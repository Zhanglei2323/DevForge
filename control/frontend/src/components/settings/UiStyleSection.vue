<template>
  <div>
    <div class="mb-4">
      <h3 class="text-base font-semibold text-fg">UI 风格</h3>
      <p class="text-xs text-fg-3 mt-1 leading-5">生成页面时的默认设计风格；在对话里用 @@ 指定风格，或直接描述想要的样式时，以对话里的为准</p>
    </div>
    <textarea v-model="uiStyle" rows="6"
      class="input resize-none leading-relaxed"
      placeholder="描述你期望的 UI 风格..."></textarea>
    <div class="flex items-center gap-2 mt-3">
      <button type="button" @click="saveUiStyle" :disabled="uiStyleSaving" class="btn btn-primary min-w-[5rem]">
        <i v-if="uiStyleSaving" class="ph ph-circle-notch animate-spin"></i>
        {{ uiStyleSaving ? '保存中...' : '保存' }}
      </button>
      <button type="button" @click="resetUiStyle" class="btn">恢复默认</button>
      <span v-if="uiStyleMessage" class="text-xs font-medium text-ok inline-flex items-center gap-1"><i class="ph ph-check-circle"></i>{{ uiStyleMessage }}</span>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const DEFAULT_UI_STYLE = '黑白新粗野风格（Neo-Brutalism），使用 Tailwind CSS 4。纯黑白配色为主，粗黑边框（2-4px solid black），无圆角或极小圆角，粗体大字排版，强对比色块，按钮带实色阴影偏移（shadow-[4px_4px_0_black]），布局大胆直接，留白克制。响应式设计，移动端友好。'
const uiStyle = ref(DEFAULT_UI_STYLE)
const uiStyleSaving = ref(false)
const uiStyleMessage = ref('')

async function fetchSettings() {
  try {
    const r = await fetch(`${API}/api/settings`)
    const d = await r.json()
    if (d.success && d.data.uiStyle) uiStyle.value = d.data.uiStyle
  } catch {}
}

async function saveUiStyle() {
  uiStyleSaving.value = true
  uiStyleMessage.value = ''
  try {
    const r = await fetch(`${API}/api/settings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiStyle: uiStyle.value })
    })
    const d = await r.json()
    if (d.success) uiStyleMessage.value = '已保存'
  } catch {}
  uiStyleSaving.value = false
  setTimeout(() => { uiStyleMessage.value = '' }, 2000)
}

function resetUiStyle() {
  uiStyle.value = DEFAULT_UI_STYLE
}

watch(() => props.visible, (v) => { if (v) fetchSettings() }, { immediate: true })
</script>
