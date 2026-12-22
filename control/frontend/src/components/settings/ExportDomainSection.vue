<template>
  <div>
    <div class="mb-4">
      <h3 class="text-base font-semibold text-fg">导出泛域名</h3>
      <p class="text-xs text-fg-3 mt-1 leading-5">导出的独立容器通过子域名访问，如 translate.apps.example.com</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="export-domain-input">泛域名</label>
        <input id="export-domain-input" v-model="exportDomain"
          placeholder="apps.example.com" spellcheck="false"
          class="input mono" />
        <p class="text-[11px] text-fg-3 mt-1.5">需先把该域名的泛解析（*.{域名}）指向本服务器</p>
      </div>
      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveExportDomain" :disabled="exportDomainSaving" class="btn btn-primary min-w-[5rem]">
          <i v-if="exportDomainSaving" class="ph ph-circle-notch animate-spin"></i>
          {{ exportDomainSaving ? '保存中...' : '保存' }}
        </button>
        <span v-if="exportDomainMessage" class="text-xs font-medium text-ok inline-flex items-center gap-1"><i class="ph ph-check-circle"></i>{{ exportDomainMessage }}</span>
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
