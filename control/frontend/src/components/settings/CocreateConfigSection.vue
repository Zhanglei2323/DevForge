<template>
  <div>
    <div class="mb-4">
      <h3 class="text-base font-semibold text-fg">智创分析 AI</h3>
      <p class="text-xs text-fg-3 mt-1 leading-5">智创会议中用于分析转录文本、提取需求的 AI 模型（OpenAI 兼容接口）</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="cocreate-api-key">API Key</label>
        <div class="relative">
          <input
            id="cocreate-api-key"
            :type="showCocreateKey ? 'text' : 'password'"
            v-model="cocreateConfig.apiKey"
            placeholder="sk-..."
            autocomplete="off" spellcheck="false"
            class="input mono pr-9" />
          <button type="button" @click="showCocreateKey = !showCocreateKey" title="显示或隐藏"
            class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2">
            <i :class="showCocreateKey ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
          </button>
        </div>
        <p v-if="cocreateConfigHasKey && !cocreateConfigKeyChanged" class="text-[11px] text-ok mt-1.5 flex items-start gap-1">
          <i class="ph ph-check-circle mt-px shrink-0"></i>已配置（留空保持不变）
        </p>
      </div>
      <div>
        <label class="label mb-1.5" for="cocreate-model">Model</label>
        <input id="cocreate-model" v-model="cocreateConfig.model" placeholder="gpt-4o" spellcheck="false" class="input mono" />
      </div>
      <div>
        <label class="label mb-1.5" for="cocreate-base-url">Base URL</label>
        <input id="cocreate-base-url" v-model="cocreateConfig.baseUrl" placeholder="https://api.openai.com/v1" spellcheck="false" class="input mono" />
      </div>
      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveCocreateConfig" :disabled="cocreateConfigSaving" class="btn btn-primary min-w-[5rem]">
          <i v-if="cocreateConfigSaving" class="ph ph-circle-notch animate-spin"></i>
          {{ cocreateConfigSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="cocreateConfigHasKey" type="button" @click="clearCocreateConfig" class="btn btn-danger">清除配置</button>
      </div>
      <div v-if="cocreateConfigMessage" class="notice" :class="cocreateConfigError ? 'notice-err' : 'notice-ok'">
        <i :class="cocreateConfigError ? 'ph ph-warning-circle' : 'ph ph-check-circle'"></i>
        <span>{{ cocreateConfigMessage }}</span>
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
