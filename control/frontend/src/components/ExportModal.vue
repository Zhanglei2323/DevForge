<template>
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-black/60" @click="$emit('close')"></div>

      <div class="modal relative w-full max-w-md max-h-[90vh] animate-fade-in-up" data-testid="export-modal">
        <div class="modal-head">
          <h2 class="modal-title flex items-center gap-2.5">
            <span class="inline-flex items-center justify-center w-7 h-7 rounded bg-accent-soft text-accent"><i class="ph ph-package"></i></span>
            独立部署
          </h2>
          <button type="button" @click="$emit('close')" class="icon-btn" title="关闭">
            <i class="ph ph-x"></i>
          </button>
        </div>

        <div class="modal-body space-y-5">
          <div class="flex items-baseline gap-2 min-w-0 px-3 py-2.5 bg-sunken border border-line rounded-md">
            <span class="text-[13px] font-medium text-fg truncate">{{ page?.title }}</span>
            <code class="mono text-fg-3 truncate">{{ page?.route_path }}</code>
          </div>

          <!-- 子域名 -->
          <div>
            <label class="label mb-1.5" for="export-subdomain">子域名前缀</label>
            <div class="flex items-center gap-2">
              <input id="export-subdomain" v-model="form.subdomain" type="text" class="input" placeholder="my-app" />
              <span v-if="exportDomain" class="text-xs text-fg-3 shrink-0">.{{ exportDomain }}</span>
            </div>
          </div>

          <!-- 数据库 -->
          <div>
            <label class="label mb-1.5">数据库</label>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" @click="form.dbType = 'sqlite'"
                class="flex flex-col items-center gap-1 p-3 border rounded-md text-left transition-colors"
                :class="form.dbType === 'sqlite' ? 'border-accent bg-accent-tint' : 'border-line hover:border-line-2 hover:bg-raised'"
                :aria-pressed="form.dbType === 'sqlite'">
                <i class="ph ph-database text-xl" :class="form.dbType === 'sqlite' ? 'text-accent' : 'text-fg-3'"></i>
                <span class="text-[13px] font-medium mt-1" :class="form.dbType === 'sqlite' ? 'text-fg' : 'text-fg-2'">SQLite</span>
                <span class="text-[11px] text-fg-3">本地轻量级</span>
              </button>
              <button type="button" @click="form.dbType = 'supabase'"
                class="flex flex-col items-center gap-1 p-3 border rounded-md text-left transition-colors"
                :class="form.dbType === 'supabase' ? 'border-accent bg-accent-tint' : 'border-line hover:border-line-2 hover:bg-raised'"
                :aria-pressed="form.dbType === 'supabase'">
                <i class="ph ph-cloud text-xl" :class="form.dbType === 'supabase' ? 'text-accent' : 'text-fg-3'"></i>
                <span class="text-[13px] font-medium mt-1" :class="form.dbType === 'supabase' ? 'text-fg' : 'text-fg-2'">Supabase</span>
                <span class="text-[11px] text-fg-3">外部云数据库</span>
              </button>
            </div>
          </div>

          <!-- 选了 Supabase 才需要填 -->
          <div v-if="form.dbType === 'supabase'" class="space-y-3 p-3.5 bg-sunken border border-line rounded-md">
            <div>
              <label class="label mb-1" for="export-supabase-url">Supabase URL</label>
              <input id="export-supabase-url" v-model="form.supabaseUrl" type="url" class="input" placeholder="https://xxx.supabase.co" />
            </div>
            <div>
              <label class="label mb-1" for="export-supabase-key">Anon Key</label>
              <input id="export-supabase-key" v-model="form.supabaseKey" type="text" class="input mono" placeholder="eyJhbGci..." />
            </div>
          </div>

          <!-- 多用户账号体系 -->
          <div class="flex items-center justify-between gap-4 px-3.5 py-3 bg-sunken border border-line rounded-md">
            <div class="min-w-0">
              <div class="text-[13px] font-medium text-fg">多用户账号体系</div>
              <div class="text-xs text-fg-3 mt-0.5">支持注册 / 登录，适合多人访问的场景</div>
            </div>
            <button type="button" @click="form.multiUserAuth = !form.multiUserAuth" role="switch"
              class="switch shrink-0" :class="form.multiUserAuth ? 'is-on' : ''" :aria-checked="form.multiUserAuth">
              <span class="switch-knob"></span>
            </button>
          </div>
        </div>

        <div class="modal-foot">
          <button type="button" @click="$emit('close')" class="btn">取消</button>
          <button type="button" @click="handleExport" :disabled="!canExport" class="btn btn-primary min-w-[6.5rem]">
            <i class="ph ph-package"></i>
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

// 子域名默认取路由路径
watch(() => props.page, (page) => {
  if (page) {
    form.value.subdomain = page.route_path.replace(/^\//, '').replace(/[^a-z0-9-]/g, '-') || 'page'
  }
}, { immediate: true })

// 选了 Supabase 时默认打开多用户账号体系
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

<style scoped>
/* 拨动开关：轨 36×20，圆点 16 */
.switch {
  position: relative;
  width: 36px;
  height: 20px;
  border-radius: 10px;
  background: var(--border-strong);
  cursor: pointer;
  transition: background-color 0.15s;
}
.switch:hover { background: #4A4E55; }
.switch.is-on { background: var(--accent); }
.switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--surface);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
  transition: transform 0.15s ease;
}
.switch.is-on .switch-knob { background: #191611; transform: translateX(16px); }
</style>
