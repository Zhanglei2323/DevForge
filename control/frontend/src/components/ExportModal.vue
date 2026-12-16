<template>
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-50 flex items-center justify-center">
      <!-- Backdrop -->
      <div class="absolute inset-0 bg-black/30 backdrop-blur-sm" @click="$emit('close')"></div>

      <!-- Modal -->
      <div class="relative bg-paper rounded-3xl border border-stone-200 shadow-xl w-full max-w-md mx-4 p-6 max-h-[90vh] overflow-y-auto">
        <div class="flex items-center justify-between mb-6">
          <h2 class="font-serif text-xl font-semibold text-ink-900">独立部署</h2>
          <button @click="$emit('close')" class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-700 hover:bg-stone-100 rounded-full transition-colors">
            <i class="ph ph-x text-lg"></i>
          </button>
        </div>

        <div class="text-sm text-ink-500 mb-5 bg-surface rounded-xl px-4 py-3 border border-stone-100">
          <span class="font-medium text-ink-700">{{ page?.title }}</span>
          <span class="text-ink-400 ml-2 font-mono text-xs">{{ page?.route_path }}</span>
        </div>

        <!-- Subdomain -->
        <div class="mb-5">
          <label class="block text-sm font-medium text-ink-700 mb-1.5">子域名前缀</label>
          <div class="flex items-center gap-2">
            <input v-model="form.subdomain" type="text" class="flex-1 px-3 py-2 text-sm border border-stone-200 rounded-xl focus:border-ink-400 focus:outline-none transition-colors" placeholder="my-app" />
            <span v-if="exportDomain" class="text-xs text-ink-400 shrink-0">.{{ exportDomain }}</span>
          </div>
        </div>

        <!-- Database Selection -->
        <div class="mb-5">
          <label class="block text-sm font-medium text-ink-700 mb-2">数据库</label>
          <div class="grid grid-cols-2 gap-2">
            <button @click="form.dbType = 'sqlite'"
              class="flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all text-center"
              :class="form.dbType === 'sqlite' ? 'border-brand-500 bg-brand-50/50' : 'border-stone-200 hover:border-stone-300'">
              <i class="ph-duotone ph-database text-xl" :class="form.dbType === 'sqlite' ? 'text-brand-500' : 'text-ink-400'"></i>
              <span class="text-sm font-medium" :class="form.dbType === 'sqlite' ? 'text-brand-700' : 'text-ink-700'">SQLite</span>
              <span class="text-[11px] text-ink-400">本地轻量级</span>
            </button>
            <button @click="form.dbType = 'supabase'"
              class="flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 transition-all text-center"
              :class="form.dbType === 'supabase' ? 'border-brand-500 bg-brand-50/50' : 'border-stone-200 hover:border-stone-300'">
              <i class="ph-duotone ph-cloud text-xl" :class="form.dbType === 'supabase' ? 'text-brand-500' : 'text-ink-400'"></i>
              <span class="text-sm font-medium" :class="form.dbType === 'supabase' ? 'text-brand-700' : 'text-ink-700'">Supabase</span>
              <span class="text-[11px] text-ink-400">外部云数据库</span>
            </button>
          </div>
        </div>

        <!-- Supabase Config (conditional) -->
        <div v-if="form.dbType === 'supabase'" class="mb-5 space-y-3 bg-surface rounded-xl p-4 border border-stone-100">
          <div>
            <label class="block text-xs font-medium text-ink-600 mb-1">Supabase URL</label>
            <input v-model="form.supabaseUrl" type="url" class="w-full px-3 py-2 text-sm border border-stone-200 rounded-lg focus:border-ink-400 focus:outline-none transition-colors" placeholder="https://xxx.supabase.co" />
          </div>
          <div>
            <label class="block text-xs font-medium text-ink-600 mb-1">Anon Key</label>
            <input v-model="form.supabaseKey" type="text" class="w-full px-3 py-2 text-sm border border-stone-200 rounded-lg focus:border-ink-400 focus:outline-none transition-colors font-mono text-xs" placeholder="eyJhbGci..." />
          </div>
        </div>

        <!-- Multi-user Auth Toggle -->
        <div class="mb-6 flex items-center justify-between bg-surface rounded-xl px-4 py-3 border border-stone-100">
          <div>
            <div class="text-sm font-medium text-ink-700">多用户账号体系</div>
            <div class="text-xs text-ink-400 mt-0.5">支持注册/登录，适合多人访问场景</div>
          </div>
          <button @click="form.multiUserAuth = !form.multiUserAuth"
            class="relative w-10 h-6 rounded-full transition-colors duration-200"
            :class="form.multiUserAuth ? 'bg-brand-500' : 'bg-stone-300'">
            <span class="absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200"
              :class="form.multiUserAuth ? 'translate-x-4' : ''"></span>
          </button>
        </div>

        <!-- Actions -->
        <div class="flex gap-3">
          <button @click="$emit('close')" class="flex-1 px-4 py-2.5 text-sm font-medium text-ink-600 bg-surface border border-stone-200 rounded-xl hover:bg-stone-100 transition-colors">
            取消
          </button>
          <button @click="handleExport" :disabled="!canExport" class="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-ink-900 rounded-xl hover:bg-ink-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <i class="ph ph-package mr-1.5"></i>
            开始导出
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch } from 'vue'

const props = defineProps({
  page: Object,
  visible: Boolean,
  exportDomain: { type: String, default: '' }
})

const emit = defineEmits(['close', 'export'])

const form = ref({
  subdomain: '',
  dbType: 'sqlite',
  supabaseUrl: '',
  supabaseKey: '',
  multiUserAuth: true
})

// Pre-fill subdomain from route path
watch(() => props.page, (page) => {
  if (page) {
    form.value.subdomain = page.route_path.replace(/^\//, '').replace(/[^a-z0-9-]/g, '-') || 'page'
  }
}, { immediate: true })

// Supabase mode defaults to multi-user on
watch(() => form.value.dbType, (dbType) => {
  if (dbType === 'supabase') {
    form.value.multiUserAuth = true
  }
})

const canExport = computed(() => {
  if (!form.value.subdomain.trim()) return false
  if (form.value.dbType === 'supabase') {
    return !!(form.value.supabaseUrl.trim() && form.value.supabaseKey.trim())
  }
  return true
})

function handleExport() {
  emit('export', {
    subdomain: form.value.subdomain.trim(),
    dbType: form.value.dbType,
    supabaseUrl: form.value.supabaseUrl.trim() || undefined,
    supabaseKey: form.value.supabaseKey.trim() || undefined,
    multiUserAuth: form.value.multiUserAuth
  })
}
</script>
