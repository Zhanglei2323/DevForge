<template>
  <div>
    <div class="mb-4">
      <div class="flex items-center gap-2">
        <h3 class="font-medium text-ink-900">UI 风格生成 AI</h3>
        <span v-if="styleGenHasKey" class="text-[11px] px-2 py-0.5 rounded-full font-medium bg-emerald-50 text-emerald-600">已配置</span>
      </div>
      <p class="text-xs text-ink-500 mt-0.5">用于从截图生成 UI 风格 HTML 案例代码，支持 OpenAI 兼容格式的 API</p>
    </div>

    <div class="space-y-3">
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">API Key</label>
        <div class="relative">
          <input
            :type="showStyleGenKey ? 'text' : 'password'"
            v-model="styleGenConfig.apiKey"
            placeholder="AIzaSy..."
            class="w-full px-3 py-2 pr-9 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
          <button @click="showStyleGenKey = !showStyleGenKey"
            class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-ink-400 hover:text-ink-700 transition-colors">
            <i :class="showStyleGenKey ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
          </button>
        </div>
        <p v-if="styleGenHasKey && !styleGenKeyChanged" class="text-[11px] text-emerald-600 mt-1">
          <i class="ph-fill ph-check-circle mr-0.5"></i>已配置（留空保持不变，输入新值可覆盖）
        </p>
      </div>

      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">模型</label>
        <input v-model="styleGenConfig.model"
          placeholder="gemini-3.1-pro-preview"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
        <p class="text-[11px] text-ink-400 mt-1">默认：gemini-3.1-pro-preview</p>
      </div>

      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">Base URL</label>
        <input v-model="styleGenConfig.baseUrl"
          placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
        <p class="text-[11px] text-ink-400 mt-1">默认：Google Gemini API，也可替换为其他 OpenAI 兼容地址</p>
      </div>

      <div class="flex items-center gap-2">
        <button @click="saveStyleGenConfig" :disabled="styleGenSaving"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 transition-colors">
          {{ styleGenSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="styleGenHasKey" @click="clearStyleGenConfig"
          class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors">
          清除配置
        </button>
      </div>
      <div v-if="styleGenMessage" class="p-3 rounded-lg text-xs font-medium"
        :class="styleGenError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'">
        {{ styleGenMessage }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, computed } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const styleGenConfig = ref({ apiKey: '', model: 'gemini-3.1-pro-preview', baseUrl: '' })
const styleGenSaving = ref(false)
const styleGenMessage = ref('')
const styleGenError = ref(false)
const styleGenHasKey = ref(false)
const showStyleGenKey = ref(false)
const styleGenOriginalKey = ref('')
const styleGenKeyChanged = computed(() => styleGenConfig.value.apiKey && styleGenConfig.value.apiKey !== styleGenOriginalKey.value)

async function fetchStyleGenConfig() {
  try {
    const r = await fetch(`${API}/api/settings/stylegen-config`)
    const d = await r.json()
    if (d.success && d.data) {
      styleGenConfig.value.apiKey = d.data.apiKey || ''
      styleGenConfig.value.model = d.data.model || 'gemini-3.1-pro-preview'
      styleGenConfig.value.baseUrl = d.data.baseUrl || ''
      styleGenHasKey.value = d.data.hasApiKey || false
      styleGenOriginalKey.value = d.data.apiKey || ''
    } else {
      styleGenConfig.value = { apiKey: '', model: 'gemini-3.1-pro-preview', baseUrl: '' }
      styleGenHasKey.value = false
    }
  } catch {}
}

async function saveStyleGenConfig() {
  styleGenSaving.value = true
  styleGenMessage.value = ''
  styleGenError.value = false
  try {
    const body = {
      model: styleGenConfig.value.model || 'gemini-3.1-pro-preview',
      baseUrl: styleGenConfig.value.baseUrl || ''
    }
    if (styleGenKeyChanged.value) body.apiKey = styleGenConfig.value.apiKey
    const r = await fetch(`${API}/api/settings/stylegen-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const d = await r.json()
    if (d.success) {
      styleGenMessage.value = '配置已保存'
      fetchStyleGenConfig()
    } else {
      styleGenMessage.value = `保存失败: ${d.error}`
      styleGenError.value = true
    }
  } catch (e) {
    styleGenMessage.value = `保存失败: ${e.message}`
    styleGenError.value = true
  } finally {
    styleGenSaving.value = false
    setTimeout(() => { styleGenMessage.value = '' }, 3000)
  }
}

async function clearStyleGenConfig() {
  if (!confirm('确定清除 UI 风格生成 AI 配置？')) return
  try {
    await fetch(`${API}/api/settings/stylegen-config`, { method: 'DELETE' })
    styleGenConfig.value = { apiKey: '', model: 'gemini-3.1-pro-preview', baseUrl: '' }
    styleGenHasKey.value = false
    styleGenMessage.value = '配置已清除'
    styleGenError.value = false
    setTimeout(() => { styleGenMessage.value = '' }, 2000)
  } catch {}
}

watch(() => props.visible, (v) => { if (v) fetchStyleGenConfig() }, { immediate: true })
</script>
