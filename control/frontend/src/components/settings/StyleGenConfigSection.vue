<template>
  <div>
    <div class="mb-4">
      <div class="flex items-center gap-2.5">
        <h3 class="text-base font-semibold text-fg">UI 风格生成 AI</h3>
        <span v-if="styleGenHasKey" class="chip border-emerald-500/30 bg-emerald-500/10 text-ok">已配置</span>
      </div>
      <p class="text-xs text-fg-3 mt-1 leading-5">对话里上传界面截图、让它生成可复用的 UI 风格时使用的模型，支持 OpenAI 兼容格式的 API</p>
    </div>

    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="stylegen-api-key">API Key</label>
        <div class="relative">
          <input
            id="stylegen-api-key"
            :type="showStyleGenKey ? 'text' : 'password'"
            v-model="styleGenConfig.apiKey"
            placeholder="AIzaSy..."
            autocomplete="off" spellcheck="false"
            class="input mono pr-9" />
          <button type="button" @click="showStyleGenKey = !showStyleGenKey" title="显示或隐藏"
            class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2">
            <i :class="showStyleGenKey ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
          </button>
        </div>
        <p v-if="styleGenHasKey && !styleGenKeyChanged" class="text-[11px] text-ok mt-1.5 flex items-start gap-1">
          <i class="ph ph-check-circle mt-px shrink-0"></i>已配置（留空保持不变，输入新值可覆盖）
        </p>
      </div>

      <div>
        <label class="label mb-1.5" for="stylegen-model">模型</label>
        <input id="stylegen-model" v-model="styleGenConfig.model"
          placeholder="gemini-3.1-pro-preview" spellcheck="false" class="input mono" />
        <p class="text-[11px] text-fg-3 mt-1.5">默认：gemini-3.1-pro-preview</p>
      </div>

      <div>
        <label class="label mb-1.5" for="stylegen-base-url">Base URL</label>
        <input id="stylegen-base-url" v-model="styleGenConfig.baseUrl"
          placeholder="https://generativelanguage.googleapis.com/v1beta/openai" spellcheck="false" class="input mono" />
        <p class="text-[11px] text-fg-3 mt-1.5">默认：Google Gemini API，也可换成其他 OpenAI 兼容地址</p>
      </div>

      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveStyleGenConfig" :disabled="styleGenSaving" class="btn btn-primary min-w-[5rem]">
          <i v-if="styleGenSaving" class="ph ph-circle-notch animate-spin"></i>
          {{ styleGenSaving ? '保存中...' : '保存' }}
        </button>
        <button v-if="styleGenHasKey" type="button" @click="clearStyleGenConfig" class="btn btn-danger">清除配置</button>
      </div>
      <div v-if="styleGenMessage" class="notice" :class="styleGenError ? 'notice-err' : 'notice-ok'">
        <i :class="styleGenError ? 'ph ph-warning-circle' : 'ph ph-check-circle'"></i>
        <span>{{ styleGenMessage }}</span>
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
