<template>
  <div>
    <div class="mb-4">
      <h3 class="font-medium text-ink-900">智创分析 AI</h3>
      <p class="text-xs text-ink-500 mt-0.5">智创会议中用于分析转录文本、提取需求的 AI 模型（OpenAI 兼容接口）</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">API Key</label>
        <div class="relative">
          <input
            :type="showCocreateKey ? 'text' : 'password'"
            v-model="cocreateConfig.apiKey"
            placeholder="sk-..."
            class="w-full px-3 py-2 pr-9 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
          <button @click="showCocreateKey = !showCocreateKey"
            class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-ink-400 hover:text-ink-700 transition-colors">
            <i :class="showCocreateKey ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
          </button>
        </div>
        <p v-if="cocreateConfigHasKey && !cocreateConfigKeyChanged" class="text-[11px] text-emerald-600 mt-1">
          <i class="ph-fill ph-check-circle mr-0.5"></i>已配置（留空保持不变）
        </p>
      </div>
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">Model</label>
        <input v-model="cocreateConfig.model"
          placeholder="gpt-4o"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
      </div>
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">Base URL</label>
        <input v-model="cocreateConfig.baseUrl"
          placeholder="https://api.openai.com/v1"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
      </div>
      <div class="flex items-center gap-2">
        <button @click="saveCocreateConfig" :disabled="cocreateConfigSaving"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 transition-colors">
          {{ cocreateConfigSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="cocreateConfigHasKey" @click="clearCocreateConfig"
          class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors">
          清除配置
        </button>
      </div>
      <div v-if="cocreateConfigMessage" class="p-3 rounded-lg text-xs font-medium"
        :class="cocreateConfigError ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'">
        {{ cocreateConfigMessage }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, computed } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const cocreateConfig = ref({ apiKey: '', model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' })
const cocreateConfigSaving = ref(false)
const cocreateConfigMessage = ref('')
const cocreateConfigError = ref(false)
const cocreateConfigHasKey = ref(false)
const showCocreateKey = ref(false)
const cocreateConfigOriginalKey = ref('')
const cocreateConfigKeyChanged = computed(() =>
  cocreateConfig.value.apiKey && cocreateConfig.value.apiKey !== cocreateConfigOriginalKey.value
)

async function fetchCocreateConfig() {
  try {
    const r = await fetch(`${API}/api/settings/cocreate-config`)
    const d = await r.json()
    if (d.success && d.data) {
      cocreateConfig.value.apiKey = d.data.apiKey || ''
      cocreateConfig.value.model = d.data.model || 'gpt-4o'
      cocreateConfig.value.baseUrl = d.data.baseUrl || 'https://api.openai.com/v1'
      cocreateConfigHasKey.value = d.data.hasApiKey || false
      cocreateConfigOriginalKey.value = d.data.apiKey || ''
    }
  } catch {}
}

async function saveCocreateConfig() {
  cocreateConfigSaving.value = true
  cocreateConfigMessage.value = ''
  cocreateConfigError.value = false
  try {
    const body = { model: cocreateConfig.value.model, baseUrl: cocreateConfig.value.baseUrl }
    if (cocreateConfigKeyChanged.value) body.apiKey = cocreateConfig.value.apiKey
    const r = await fetch(`${API}/api/settings/cocreate-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const d = await r.json()
    if (d.success) {
      cocreateConfigMessage.value = '配置已保存'
      fetchCocreateConfig()
    } else {
      cocreateConfigMessage.value = `保存失败: ${d.error}`
      cocreateConfigError.value = true
    }
  } catch (e) {
    cocreateConfigMessage.value = `保存失败: ${e.message}`
    cocreateConfigError.value = true
  } finally {
    cocreateConfigSaving.value = false
    setTimeout(() => { cocreateConfigMessage.value = '' }, 3000)
  }
}

async function clearCocreateConfig() {
  if (!confirm('确定清除智创分析 AI 配置？')) return
  try {
    await fetch(`${API}/api/settings/cocreate-config`, { method: 'DELETE' })
    cocreateConfig.value = { apiKey: '', model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' }
    cocreateConfigHasKey.value = false
    cocreateConfigMessage.value = '配置已清除'
    cocreateConfigError.value = false
    setTimeout(() => { cocreateConfigMessage.value = '' }, 2000)
  } catch {}
}

watch(() => props.visible, (v) => { if (v) fetchCocreateConfig() }, { immediate: true })
</script>
