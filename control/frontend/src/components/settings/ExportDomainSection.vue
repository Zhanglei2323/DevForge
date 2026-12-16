<template>
  <div>
    <div class="mb-4">
      <h3 class="font-medium text-ink-900">导出泛域名</h3>
      <p class="text-xs text-ink-500 mt-0.5">导出的独立容器通过子域名访问，如 translate.apps.example.com</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">泛域名</label>
        <input v-model="exportDomain"
          placeholder="apps.example.com"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors font-mono" />
        <p class="text-[11px] text-ink-400 mt-1">需先将 *.{域名} DNS 指向本服务器</p>
      </div>
      <div class="flex items-center gap-2">
        <button @click="saveExportDomain" :disabled="exportDomainSaving"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 transition-colors">
          {{ exportDomainSaving ? '保存中...' : '保存' }}
        </button>
        <span v-if="exportDomainMessage" class="text-xs font-medium text-emerald-600 ml-1">{{ exportDomainMessage }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const exportDomain = ref('')
const exportDomainSaving = ref(false)
const exportDomainMessage = ref('')

async function fetchExportDomain() {
  try {
    const r = await fetch(`${API}/api/settings/export-domain`)
    const d = await r.json()
    if (d.success) exportDomain.value = d.data.domain || ''
  } catch {}
}

async function saveExportDomain() {
  exportDomainSaving.value = true
  try {
    const r = await fetch(`${API}/api/settings/export-domain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: exportDomain.value })
    })
    const d = await r.json()
    if (d.success) {
      exportDomainMessage.value = '已保存'
      setTimeout(() => { exportDomainMessage.value = '' }, 2000)
    }
  } catch {}
  exportDomainSaving.value = false
}

watch(() => props.visible, (v) => { if (v) fetchExportDomain() }, { immediate: true })
</script>
