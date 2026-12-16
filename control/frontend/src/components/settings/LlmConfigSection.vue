<template>
  <div>
    <div class="mb-4">
      <div class="flex items-center gap-2">
        <h3 class="font-medium text-ink-900">二次结构化配置</h3>
        <span v-if="llmStatus" class="text-[11px] px-2 py-0.5 rounded-full font-medium"
          :class="llmStatus === 'db' ? 'bg-emerald-50 text-emerald-600' : 'bg-sky-50 text-sky-600'">
          {{ llmStatus === 'db' ? '已配置' : '来自环境变量' }}
        </span>
      </div>
      <p class="text-xs text-ink-500 mt-0.5">用于二次结构化处理，自动提取页面/Skill 标记，支持任何 OpenAI 兼容 API</p>
    </div>

    <div class="space-y-3">
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">API Key</label>
        <div class="relative">
          <input
            :type="showLlmKey ? 'text' : 'password'"
            v-model="llmConfig.apiKey"
            placeholder="sk-..."
            class="w-full px-3 py-2 pr-9 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
          <button @click="showLlmKey = !showLlmKey"
            class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-ink-400 hover:text-ink-700 transition-colors">
            <i :class="showLlmKey ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
          </button>
        </div>
        <p v-if="llmHasKey && !llmKeyChanged" class="text-[11px] text-emerald-600 mt-1">
          <i class="ph-fill ph-check-circle mr-0.5"></i>已配置（留空保持不变，输入新值可覆盖）
        </p>
      </div>

      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">模型</label>
        <input v-model="llmConfig.model"
          placeholder="google/gemini-3.1-pro-preview"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
        <p class="text-[11px] text-ink-400 mt-1">默认：google/gemini-3.1-pro-preview</p>
      </div>

      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">Base URL</label>
        <input v-model="llmConfig.baseUrl"
          placeholder="https://api.example.com/v1"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
        <p class="text-[11px] text-ink-400 mt-1">OpenAI 兼容的 API 地址</p>
      </div>

      <div class="flex items-center gap-2">
        <button @click="saveLlmConfig" :disabled="llmSaving"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 transition-colors">
          {{ llmSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="llmHasKey && llmStatus === 'db'" @click="clearLlmConfig"
          class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors">
          清除配置
        </button>
      </div>
      <div v-if="llmMessage" class="p-3 rounded-lg text-xs font-medium"
        :class="llmError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'">
        {{ llmMessage }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, computed } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const llmConfig = ref({ apiKey: '', model: 'google/gemini-3.1-pro-preview', baseUrl: '' })
const llmSaving = ref(false)
const llmMessage = ref('')
const llmError = ref(false)
const llmHasKey = ref(false)
const llmStatus = ref('')
const showLlmKey = ref(false)
const llmOriginalKey = ref('')
const llmKeyChanged = computed(() => llmConfig.value.apiKey && llmConfig.value.apiKey !== llmOriginalKey.value)

async function fetchLlmConfig() {
  try {
    const r = await fetch(`${API}/api/settings/llm-config`)
    const d = await r.json()
    if (d.success && d.data) {
      llmConfig.value.apiKey = d.data.apiKey || ''
      llmConfig.value.model = d.data.model || 'google/gemini-2.5-flash'
      llmConfig.value.baseUrl = d.data.baseUrl || ''
      llmHasKey.value = d.data.hasApiKey || false
      llmStatus.value = d.data.source || ''
      llmOriginalKey.value = d.data.apiKey || ''
    } else {
      llmConfig.value = { apiKey: '', model: 'google/gemini-2.5-flash', baseUrl: '' }
      llmHasKey.value = false
      llmStatus.value = ''
    }
  } catch {}
}

async function saveLlmConfig() {
  llmSaving.value = true
  llmMessage.value = ''
  llmError.value = false
  try {
    const body = {
      model: llmConfig.value.model || 'google/gemini-2.5-flash',
      baseUrl: llmConfig.value.baseUrl || ''
    }
    if (llmKeyChanged.value) body.apiKey = llmConfig.value.apiKey
    const r = await fetch(`${API}/api/settings/llm-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const d = await r.json()
    if (d.success) {
      llmMessage.value = '配置已保存'
      fetchLlmConfig()
    } else {
      llmMessage.value = `保存失败: ${d.error}`
      llmError.value = true
    }
  } catch (e) {
    llmMessage.value = `保存失败: ${e.message}`
    llmError.value = true
  } finally {
    llmSaving.value = false
    setTimeout(() => { llmMessage.value = '' }, 3000)
  }
}

async function clearLlmConfig() {
  if (!confirm('确定清除二次结构化配置？清除后将回退到环境变量。')) return
  try {
    await fetch(`${API}/api/settings/llm-config`, { method: 'DELETE' })
    llmConfig.value = { apiKey: '', model: 'google/gemini-3.1-pro-preview', baseUrl: '' }
    llmHasKey.value = false
    llmStatus.value = ''
    llmMessage.value = '配置已清除'
    llmError.value = false
    setTimeout(() => { llmMessage.value = '' }, 2000)
    fetchLlmConfig()
  } catch {}
}

watch(() => props.visible, (v) => { if (v) fetchLlmConfig() }, { immediate: true })
</script>
