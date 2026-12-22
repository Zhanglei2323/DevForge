<template>
  <!-- 平台页面访问密码：给某个应用（页面路由）单独设置一道“打开页面需要密码”的保护 -->
  <Teleport to="body">
    <div v-if="visible && page" class="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-black/60" @click="$emit('close')"></div>
      <div class="modal relative w-full max-w-md max-h-[85vh] animate-fade-in-up" data-testid="page-access-modal">
        <div class="modal-head items-start">
          <div class="min-w-0">
            <h3 class="modal-title flex items-center gap-2.5">
              <span class="inline-flex items-center justify-center w-7 h-7 rounded bg-accent-soft text-accent shrink-0"><i class="ph ph-key"></i></span>
              访问密码
            </h3>
            <p class="text-xs text-fg-3 mt-1.5 truncate flex items-center gap-2">
              <span class="truncate">{{ page.title }}</span><code class="mono">{{ page.route_path }}</code>
            </p>
          </div>
          <button type="button" @click="$emit('close')" class="icon-btn -mr-1.5" title="关闭">
            <i class="ph ph-x"></i>
          </button>
        </div>

        <div class="modal-body space-y-4">
          <!-- 当前状态 -->
          <div v-if="page.accessLocked" class="notice notice-warn" data-testid="access-status-locked">
            <i class="ph ph-lock-key"></i>
            <p>
              这个应用升级前依靠控制台登录保护，现在已锁住：访客打不开它的页面（开发环境和生产环境都是）。
              请在下面设置一个独立的访问密码，或者明确关闭保护。
            </p>
          </div>
          <div v-else-if="page.hasAccessPassword" class="notice notice-ok" data-testid="access-status-set">
            <i class="ph ph-shield-check"></i>
            <p>已设置访问密码：访客打开这个应用的页面时需要先输入密码。</p>
          </div>
          <div v-else class="notice notice-neutral" data-testid="access-status-none">
            <i class="ph ph-lock-simple-open"></i>
            <p>没有设置访问密码：任何人都能直接打开这个应用的页面。</p>
          </div>

          <div v-if="config && !config.internalTokenConfigured" class="notice notice-err">
            <i class="ph ph-warning-circle"></i>
            <p>服务端还没有配置 INTERNAL_API_TOKEN，页面访问密码暂时不会生效（配置方法见 .env.example）。</p>
          </div>

          <!-- 设置 / 修改 -->
          <form @submit.prevent="save" class="space-y-3">
            <div>
              <label class="label mb-1.5" for="access-password">访问密码（4–128 个字符）</label>
              <input id="access-password" v-model="form.password" type="password" autocomplete="new-password" class="input" data-testid="access-password-input" />
            </div>
            <div>
              <label class="label mb-1.5" for="access-password-2">再输入一次</label>
              <input id="access-password-2" v-model="form.confirm" type="password" autocomplete="new-password" class="input" data-testid="access-password-confirm" />
            </div>
            <p v-if="error" class="notice notice-err py-2" data-testid="access-error"><i class="ph ph-warning-circle"></i><span>{{ error }}</span></p>
            <p v-if="saved" class="notice notice-ok py-2" data-testid="access-saved"><i class="ph ph-check-circle"></i><span>访问密码已保存，下次打开页面时生效。</span></p>
            <button type="submit" :disabled="saving" class="btn btn-primary btn-block h-9" data-testid="access-save">
              <i v-if="saving" class="ph ph-circle-notch animate-spin"></i>
              {{ saving ? '保存中...' : (page.hasAccessPassword || page.accessLocked ? '更新访问密码' : '保存访问密码') }}
            </button>
          </form>

          <!-- 关闭保护是用户的明确操作 -->
          <div v-if="page.hasAccessPassword || page.accessLocked" class="pt-3 border-t border-line-0">
            <button type="button" @click="clearProtection" :disabled="clearing" class="btn btn-danger btn-block" data-testid="access-clear">
              {{ clearing ? '处理中...' : '关闭保护（之后任何人都能直接打开）' }}
            </button>
          </div>

          <!-- 应用自己的登录（模型生成）由应用代码负责 -->
          <div v-if="page.hasAuthPassword" class="p-3 bg-sunken border border-line rounded-md text-xs leading-5 text-fg-2 space-y-2.5">
            <p class="flex gap-2">
              <i class="ph ph-user-circle text-base mt-px shrink-0"></i>
              <span>这个应用的页面里还有自己的登录功能（模型生成的，账号写在应用代码里）。它由应用自己负责，和这里的访问密码互不影响；要改它，需要让 AI 去改应用代码。</span>
            </p>
            <div class="flex flex-wrap gap-2 pl-6">
              <button type="button" @click="$emit('ask-ai', page, 'adjust')" class="btn btn-sm">让 AI 调整登录方式</button>
              <button type="button" @click="$emit('ask-ai', page, 'remove')" class="btn btn-sm">让 AI 移除页面内登录</button>
            </div>
          </div>

          <p class="text-xs text-fg-3 leading-5">
            访问密码只用来挡住访客打开页面，不保护应用自己的接口。需要按账号控制数据时，请让 AI 给应用加上自己的业务登录。
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, reactive, watch } from 'vue'

const props = defineProps({ visible: Boolean, page: { type: Object, default: null } })
const emit = defineEmits(['close', 'changed', 'ask-ai'])

const form = reactive({ password: '', confirm: '' })
const error = ref('')
const saved = ref(false)
const saving = ref(false)
const clearing = ref(false)
const config = ref(null)

// 每次打开（换了一个应用）时重置表单，并确认服务端已启用这项功能。
// 只认“是否打开 + 应用 ID”：同一个应用的记录刷新时（保存后页面列表重新读取）不重置，否则刚显示的“已保存”会被冲掉
watch(() => (props.visible && props.page ? props.page.id : ''), async (openId) => {
  form.password = ''
  form.confirm = ''
  error.value = ''
  saved.value = false
  if (!openId) return
  try {
    const r = await fetch('/api/page-access/config')
    const d = await r.json()
    if (d.success) config.value = d.data
  } catch {}
}, { immediate: true })

async function save() {
  error.value = ''
  saved.value = false
  const pwd = form.password
  if (pwd.length < 4 || pwd.length > 128) {
    error.value = '访问密码长度需在 4–128 个字符之间'
    return
  }
  if (pwd !== form.confirm) {
    error.value = '两次输入的密码不一致'
    return
  }
  saving.value = true
  try {
    const r = await fetch(`/api/pages/${props.page.id}/access-password`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd })
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok || d.success === false) {
      error.value = d.error || '保存失败'
      return
    }
    form.password = ''
    form.confirm = ''
    saved.value = true
    emit('changed')
  } catch {
    error.value = '网络错误'
  } finally {
    saving.value = false
  }
}

async function clearProtection() {
  if (!window.confirm('关闭后，任何人都可以直接打开这个应用的页面（开发环境和生产环境都是）。确定关闭保护？')) return
  clearing.value = true
  error.value = ''
  try {
    const r = await fetch(`/api/pages/${props.page.id}/access-password`, { method: 'DELETE' })
    const d = await r.json().catch(() => ({}))
    if (!r.ok || d.success === false) {
      error.value = d.error || '操作失败'
      return
    }
    saved.value = false
    emit('changed')
  } catch {
    error.value = '网络错误'
  } finally {
    clearing.value = false
  }
}
</script>
