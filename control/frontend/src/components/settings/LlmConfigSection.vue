<template>
  <div>
    <div class="mb-4">
      <div class="flex items-center gap-2.5">
        <h3 class="text-base font-semibold text-fg">二次结构化配置</h3>
        <span v-if="llmStatus" class="chip"
          :class="llmStatus === 'db' ? 'border-emerald-500/30 bg-emerald-500/10 text-ok' : 'border-blue-500/30 bg-blue-500/10 text-info'">
          {{ llmStatus === 'db' ? '已配置' : '来自环境变量' }}
        </span>
      </div>
      <p class="text-xs text-fg-3 mt-1 leading-5">用于二次结构化处理，自动提取页面 / Skill 标记，支持任何 OpenAI 兼容 API</p>
    </div>

    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="llm-api-key">API Key</label>
        <div class="relative">
          <input
            id="llm-api-key"
            :type="showLlmKey ? 'text' : 'password'"
            v-model="llmConfig.apiKey"
            placeholder="sk-..."
            autocomplete="off" spellcheck="false"
            class="input mono pr-9" />
          <button type="button" @click="showLlmKey = !showLlmKey" title="显示或隐藏"
            class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2">
            <i :class="showLlmKey ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
          </button>
        </div>
        <p v-if="llmHasKey && !llmKeyChanged" class="text-[11px] text-ok mt-1.5 flex items-start gap-1">
          <i class="ph ph-check-circle mt-px shrink-0"></i>已配置（留空保持不变，输入新值可覆盖）
        </p>
      </div>

      <div>
        <label class="label mb-1.5" for="llm-model">模型</label>
        <input id="llm-model" v-model="llmConfig.model"
          placeholder="google/gemini-3.1-pro-preview"
          class="input mono" />
        <p class="text-[11px] text-fg-3 mt-1.5">默认：google/gemini-3.1-pro-preview</p>
      </div>

      <div>
        <label class="label mb-1.5" for="llm-base-url">Base URL</label>
        <input id="llm-base-url" v-model="llmConfig.baseUrl"
          placeholder="https://api.example.com/v1"
          class="input mono" />
        <p class="text-[11px] text-fg-3 mt-1.5">OpenAI 兼容的 API 地址</p>
      </div>

      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveLlmConfig" :disabled="llmSaving" class="btn btn-primary min-w-[5rem]">
          <i v-if="llmSaving" class="ph ph-circle-notch animate-spin"></i>
          {{ llmSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="llmHasKey && llmStatus === 'db'" type="button" @click="clearLlmConfig" class="btn btn-danger">清除配置</button>
      </div>
      <div v-if="llmMessage" class="notice" :class="llmError ? 'notice-err' : 'notice-ok'">
        <i :class="llmError ? 'ph ph-warning-circle' : 'ph ph-check-circle'"></i>
        <span>{{ llmMessage }}</span>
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
