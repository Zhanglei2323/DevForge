<template>
  <!-- 删除应用（TASK-11-FINAL）：先选方式。彻底删除必须先看清影响范围，再确认一次 -->
  <Teleport to="body">
    <div v-if="visible && page" class="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-black/60" @click="close"></div>
      <div class="modal relative w-full max-w-lg max-h-[88vh]" data-testid="app-delete-modal" role="dialog" aria-modal="true" :aria-label="`删除应用 ${page.title}`">
        <div class="modal-head items-start">
          <div class="min-w-0">
            <h3 class="modal-title flex items-center gap-2.5">
              <span class="inline-flex items-center justify-center w-7 h-7 rounded bg-accent-soft text-accent shrink-0"><i class="ph ph-trash"></i></span>
              删除应用
            </h3>
            <p class="text-xs text-fg-3 mt-1.5 truncate flex items-center gap-2">
              <span class="truncate">{{ page.title }}</span><code class="mono">{{ page.route_path }}</code>
            </p>
          </div>
          <button type="button" @click="close" class="icon-btn -mr-1.5" title="关闭" data-testid="app-delete-close"><i class="ph ph-x"></i></button>
        </div>

        <div class="modal-body space-y-4" data-testid="app-delete-body">
          <!-- 第一步：选一种方式 -->
          <template v-if="step === 'choose'">
            <p class="text-[13px] text-fg-2 leading-5">请选择删除方式。两种方式都不会删除历史对话。</p>
            <div class="space-y-2">
              <label class="choice" :class="{ 'is-on': mode === 'unregister' }" data-testid="app-delete-mode-unregister">
                <input type="radio" name="app-delete-mode" value="unregister" v-model="mode" class="sr-only" />
                <i :class="mode === 'unregister' ? 'ph ph-check-circle text-accent' : 'ph ph-circle text-fg-3'" class="text-[18px] shrink-0 mt-0.5"></i>
                <span class="min-w-0">
                  <span class="block text-[13px] font-medium text-fg">仅移除控制台登记</span>
                  <span class="block text-xs text-fg-3 leading-5 mt-0.5">控制台里不再显示这个应用。代码、页面和接口都保留，照常可以访问。</span>
                </span>
              </label>
              <label class="choice" :class="{ 'is-on': mode === 'purge' }" data-testid="app-delete-mode-purge">
                <input type="radio" name="app-delete-mode" value="purge" v-model="mode" class="sr-only" />
                <i :class="mode === 'purge' ? 'ph ph-check-circle text-accent' : 'ph ph-circle text-fg-3'" class="text-[18px] shrink-0 mt-0.5"></i>
                <span class="min-w-0">
                  <span class="block text-[13px] font-medium text-fg">彻底删除</span>
                  <span class="block text-xs text-fg-3 leading-5 mt-0.5">删除这个应用独占的代码、接口和图标，让它不再提供线上服务。下一步会先列出影响范围，再由你确认。</span>
                </span>
              </label>
            </div>
          </template>

          <!-- 仅移除登记：确认 -->
          <template v-else-if="step === 'unregister'">
            <div class="notice notice-neutral" data-testid="app-delete-unregister-note">
              <i class="ph ph-info"></i>
              <p>移除之后，控制台里不再有这个应用，打开它的页面也不会自动登记回来。它的代码、页面和接口都还在，照常可以访问；之后想让控制台重新显示它，需要在对话里让 AI 重新登记。</p>
            </div>
          </template>

          <!-- 彻底删除：影响范围 -->
          <template v-else-if="step === 'plan'">
            <p v-if="loading" class="text-[13px] text-fg-3 leading-5 flex items-center gap-2" data-testid="app-delete-plan-loading">
              <i class="ph ph-circle-notch animate-spin"></i>正在分析这个应用独占哪些文件…
            </p>
            <template v-else-if="planFailed">
              <div class="notice notice-err" data-testid="app-delete-reasons">
                <i class="ph ph-warning-circle"></i>
                <div class="flex-1 min-w-0">
                  <p class="font-medium text-fg">影响范围没有读到</p>
                  <p class="mt-0.5 break-words">{{ planFailed }}</p>
                </div>
              </div>
            </template>
            <template v-else-if="plan">
              <!-- 现在不能彻底删除：说明原因 -->
              <div v-if="!plan.ok" class="notice notice-warn" data-testid="app-delete-reasons">
                <i class="ph ph-warning-circle"></i>
                <div class="flex-1 min-w-0">
                  <p class="font-medium text-fg">现在不能彻底删除这个应用</p>
                  <ul class="mt-1 space-y-1 list-disc pl-4">
                    <li v-for="reason in plan.reasons" :key="reason" class="break-words">{{ reason }}</li>
                  </ul>
                  <p class="mt-1.5">仍然可以“仅移除控制台登记”：代码保持原样。</p>
                </div>
              </div>
              <template v-else>
                <div class="text-[13px] text-fg leading-5" data-testid="app-delete-summary">
                  将删除这个应用独占的
                  <b class="text-fg font-semibold">{{ plan.will.total }}</b> 个文件
                  <span class="text-fg-3">（前端 {{ plan.will.frontendFiles.length }} 个<span v-if="plan.will.backendFiles.length">、后端 {{ plan.will.backendFiles.length }} 个</span><span v-if="plan.will.icon">、图标 1 个</span>）</span>。
                  <span v-if="dataItems.length" class="text-fg-3">它还有 {{ dataItems.length }} 个业务数据文件，默认不删。</span>
                </div>

                <!-- 将删除的文件 -->
                <section>
                  <h4 class="label mb-1.5"><i class="ph ph-file text-fg-3 mr-1"></i>将删除的文件</h4>
                  <ul class="file-list" data-testid="app-delete-files">
                    <li v-for="f in plan.will.frontendFiles" :key="f"><code>{{ f }}</code></li>
                    <li v-for="f in plan.will.backendFiles" :key="f"><code>{{ f }}</code></li>
                    <li v-if="plan.will.icon"><code>{{ plan.will.icon }}</code></li>
                  </ul>
                </section>

                <!-- 将下线的接口 -->
                <section v-if="plan.will.apis.length">
                  <h4 class="label mb-1.5"><i class="ph ph-plug text-fg-3 mr-1"></i>将下线的接口（{{ plan.will.apis.length }} 个）</h4>
                  <ul class="file-list" data-testid="app-delete-apis">
                    <li v-for="a in plan.will.apis" :key="a"><code>{{ a }}</code></li>
                  </ul>
                </section>

                <!-- 将改写的登记 -->
                <section>
                  <h4 class="label mb-1.5"><i class="ph ph-file-code text-fg-3 mr-1"></i>将改写的登记</h4>
                  <ul class="space-y-1 text-xs text-fg-2 leading-5" data-testid="app-delete-registrations">
                    <li v-for="r in plan.will.registrations" :key="r.file"><code>{{ r.file }}</code><span class="text-fg-3">（{{ r.what }}）</span></li>
                  </ul>
                </section>

                <!-- 保留不动的内容 -->
                <section>
                  <h4 class="label mb-1.5"><i class="ph ph-shield-check text-fg-3 mr-1"></i>保留不动</h4>
                  <ul class="space-y-1.5 text-xs text-fg-2 leading-5" data-testid="app-delete-keep">
                    <li class="flex gap-2"><i class="ph ph-chats-circle text-base mt-px shrink-0"></i><span>历史对话（全部保留）</span></li>
                    <li class="flex gap-2" v-if="plan.keep.shared.length">
                      <i class="ph ph-folder text-base mt-px shrink-0"></i>
                      <span class="min-w-0">被其他应用或公共代码共用的文件 {{ plan.keep.shared.length }} 个
                        <button type="button" class="text-accent hover:underline ml-1" @click="showShared = !showShared" data-testid="app-delete-toggle-shared">{{ showShared ? '收起' : '查看' }}</button>
                      </span>
                    </li>
                    <ul v-if="showShared" class="file-list ml-6"><li v-for="f in plan.keep.shared" :key="f"><code>{{ f }}</code></li></ul>
                    <li v-for="item in plan.keep.uncertain" :key="item.file" class="flex gap-2" data-testid="app-delete-uncertain">
                      <i class="ph ph-info text-base mt-px shrink-0"></i>
                      <span class="min-w-0"><code>{{ item.file }}</code><span class="text-fg-3">—— {{ item.why }}</span></span>
                    </li>
                    <li v-if="!plan.keep.shared.length && !plan.keep.uncertain.length" class="text-fg-3">没有被共用、也没有拿不准归属的文件。</li>
                  </ul>
                </section>

                <!-- 业务数据（TASK-11-CLOSE）：默认不删。要删得单独勾选，并且再确认一次 -->
                <section v-if="dataItems.length" data-testid="app-delete-data">
                  <h4 class="label mb-1.5"><i class="ph ph-database text-fg-3 mr-1"></i>这个应用的业务数据（{{ dataItems.length }} 个文件，默认不删）</h4>
                  <ul class="file-list" data-testid="app-delete-data-files">
                    <li v-for="d in dataItems" :key="d.file">
                      <code>{{ d.file }}</code><span class="text-fg-3"> · {{ formatSize(d.size) }}<template v-if="d.sidecars.length"> · 另有 {{ d.sidecars.length }} 个配套文件</template><template v-if="!d.recoverable"> · 不在代码仓库里</template></span>
                    </li>
                  </ul>
                  <p class="text-xs text-fg-3 leading-5 mt-1.5">
                    这是它的后端代码按文件名读写的数据文件，代码里没有别的地方用到同名的文件。不勾选的话，这些文件原样留在原来的位置。
                  </p>
                  <label class="flex items-start gap-2.5 text-[13px] text-fg leading-5 cursor-pointer mt-2" data-testid="app-delete-data-toggle">
                    <input type="checkbox" v-model="deleteData" class="mt-1 accent-[var(--accent)]" data-testid="app-delete-data-input" />
                    <span>同时删除这些业务数据文件</span>
                  </label>
                  <div v-if="deleteData" class="notice notice-warn mt-2" data-testid="app-delete-data-warn">
                    <i class="ph ph-warning"></i>
                    <div class="flex-1 min-w-0">
                      <p class="font-medium text-fg">删除业务数据需要再确认一次</p>
                      <p class="mt-0.5 break-words">{{ dataWarning }}</p>
                      <label class="flex items-start gap-2.5 mt-2 cursor-pointer" data-testid="app-delete-data-ack">
                        <input type="checkbox" v-model="dataAcked" class="mt-1 accent-[var(--accent)]" data-testid="app-delete-data-ack-input" />
                        <span>{{ allRecoverable ? '我确认连同这些业务数据一起删除' : '我知道这些数据删除后找不回来，确认一起删除' }}</span>
                      </label>
                    </div>
                  </div>
                </section>

                <div class="notice notice-neutral py-2">
                  <i class="ph ph-rocket-launch"></i>
                  <p>删除后会提交到代码仓库（之后可以在“发布与版本”里整体回退），并重新发布生产环境。</p>
                </div>
                <label class="flex items-start gap-2.5 text-[13px] text-fg leading-5 cursor-pointer" data-testid="app-delete-ack">
                  <input type="checkbox" v-model="acked" class="mt-1 accent-[var(--accent)]" data-testid="app-delete-ack-input" />
                  <span>我已看清上面的影响范围，确认彻底删除这个应用</span>
                </label>
              </template>
            </template>
          </template>

          <!-- 没有成功：留在对话框里说明原因 -->
          <div v-if="error" class="notice py-2" :class="errorTone" role="alert" data-testid="app-delete-error">
            <i :class="errorTone === 'notice-err' ? 'ph ph-warning-circle' : 'ph ph-info'"></i>
            <div class="flex-1 min-w-0">
              <p class="break-words">{{ error }}</p>
              <p v-if="rollbackNote" class="mt-0.5 break-words" data-testid="app-delete-rollback">{{ rollbackNote }}</p>
            </div>
          </div>
        </div>

        <div class="modal-foot max-sm:flex-wrap">
          <template v-if="step === 'choose'">
            <button type="button" @click="close" class="btn" data-testid="app-delete-cancel">取消</button>
            <button type="button" @click="next" class="btn" :class="mode === 'purge' ? 'btn-danger' : 'btn-primary'" data-testid="app-delete-next">{{ mode === 'purge' ? '查看影响范围' : '继续' }}</button>
          </template>
          <template v-else-if="step === 'unregister'">
            <button type="button" @click="back" class="btn" :disabled="busy" data-testid="app-delete-back">返回</button>
            <button type="button" @click="confirmUnregister" :disabled="busy" class="btn btn-danger" data-testid="app-delete-confirm-unregister">{{ busy ? '处理中...' : '移除登记' }}</button>
          </template>
          <template v-else>
            <button type="button" @click="back" class="btn" :disabled="busy" data-testid="app-delete-back"><i class="ph ph-arrow-left"></i>返回</button>
            <button v-if="plan && !plan.ok" type="button" @click="switchToUnregister" class="btn" data-testid="app-delete-use-unregister">改为仅移除登记</button>
            <button type="button" v-else-if="planFailed" @click="loadPlan" class="btn btn-primary" data-testid="app-delete-retry-plan">重新读取</button>
            <button type="button" v-else @click="confirmPurge" :disabled="busy || loading || !acked || !plan || !dataConfirmed" class="btn btn-danger" data-testid="app-delete-confirm-purge">
              <i v-if="busy" class="ph ph-circle-notch animate-spin"></i>
              {{ busy ? '正在删除…' : (canPurge ? `确认彻底删除（${plan.will.total} 个文件${deleteData ? ` + ${dataFileCount} 个数据文件` : ''}）` : '确认彻底删除') }}
            </button>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { request } from '../utils/api'

const props = defineProps({ visible: Boolean, page: { type: Object, default: null } })
const emit = defineEmits(['close', 'done'])

const step = ref('choose')            // choose 选方式 | unregister 移除登记的确认 | plan 影响范围
const mode = ref('unregister')        // unregister | purge
const loading = ref(false)
const busy = ref(false)
const plan = ref(null)
const planFailed = ref('')
const error = ref('')
const errorTone = ref('notice-err')
const rollbackNote = ref('')
const acked = ref(false)
const showShared = ref(false)
// 业务数据（TASK-11-CLOSE）：默认不删；勾选之后还要单独再确认一次（dataAcked），确认按钮才可用
const deleteData = ref(false)
const dataAcked = ref(false)

const canPurge = computed(() => !!(plan.value && plan.value.ok && plan.value.will))
const dataItems = computed(() => (canPurge.value && Array.isArray(plan.value.will.data) ? plan.value.will.data : []))
const dataFileCount = computed(() => dataItems.value.reduce((n, d) => n + 1 + (Array.isArray(d.sidecars) ? d.sidecars.length : 0), 0))
const allRecoverable = computed(() => dataItems.value.every((d) => d.recoverable))
const dataConfirmed = computed(() => !deleteData.value || dataAcked.value)
const dataWarning = computed(() => {
  const items = dataItems.value
  const kept = items.filter((d) => !d.recoverable)
  if (!kept.length) return '这些文件都在代码仓库里，删除会随这次删除一起提交；之后可以在“发布与版本”里回退到之前的版本找回。'
  return kept.length === items.length
    ? '这些文件不在代码仓库里，删除后找不回来，也无法从“发布与版本”回退。'
    : `其中 ${kept.length} 个文件不在代码仓库里，删除后找不回来，也无法从“发布与版本”回退；其余的可以随这次提交一起回退找回。`
})

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

watch(() => props.visible, (value) => { if (value) reset() }, { immediate: true })

function reset() {
  step.value = 'choose'; mode.value = 'unregister'; loading.value = false; busy.value = false
  plan.value = null; planFailed.value = ''; error.value = ''; errorTone.value = 'notice-err'; rollbackNote.value = ''
  acked.value = false; showShared.value = false; deleteData.value = false; dataAcked.value = false
}
function close() { if (!busy.value) emit('close') }
function back() { if (busy.value) return; error.value = ''; rollbackNote.value = ''; step.value = 'choose' }
function switchToUnregister() { mode.value = 'unregister'; back(); step.value = 'unregister' }

async function next() {
  if (mode.value === 'unregister') { step.value = 'unregister'; return }
  step.value = 'plan'
  await loadPlan()
}

async function loadPlan() {
  loading.value = true; plan.value = null; planFailed.value = ''; acked.value = false; showShared.value = false; deleteData.value = false; dataAcked.value = false; error.value = ''
  const res = await request(`/api/pages/${props.page.id}/removal-plan`, { timeoutMs: 0 })
  loading.value = false
  if (!res.ok) planFailed.value = `${res.label}：${res.error}`
  else plan.value = res.data
}

async function confirmUnregister() {
  busy.value = true; error.value = ''
  const res = await request(`/api/pages/${props.page.id}`, { method: 'DELETE' })
  busy.value = false
  if (!res.ok) { error.value = `移除登记没有成功：${res.error}`; return }
  emit('done', { mode: 'unregister', page: props.page })
}

async function confirmPurge() {
  if (!acked.value || !canPurge.value || busy.value || !dataConfirmed.value) return
  busy.value = true; error.value = ''; rollbackNote.value = ''
  // 业务数据只在用户勾选并再次确认之后才随请求带过去；不带这个字段时服务端一律不删
  const body = { token: plan.value.token }
  if (deleteData.value) body.deleteData = true
  // 删除、校验、提交、发布都要等控制台做完，不设等待上限
  const res = await request(`/api/pages/${props.page.id}/purge`, { method: 'POST', body, timeoutMs: 0 })
  busy.value = false
  if (!res.ok) {
    const info = (res.raw && res.raw.data) || {}
    const changed = res.status === 409 && /有变化|不一样/.test(res.error || '')
    errorTone.value = info.rolledBack === false ? 'notice-err' : (info.rolledBack ? 'notice-warn' : 'notice-err')
    error.value = `没有彻底删除这个应用：${res.error}${info.rolledBack ? '。代码已经恢复成删除前的样子。' : ''}${changed ? ' 请返回后重新查看影响范围。' : ''}`
    rollbackNote.value = info.rollbackNote || (info.rolledBack === false ? '自动恢复没有完成，请到“文件管理”和“发布与版本”里检查代码。' : '')
    if (changed) { acked.value = false; plan.value = null; planFailed.value = ''; }
    return
  }
  emit('done', { mode: 'purge', page: props.page, result: res.data, plan: plan.value })
}

function onKey(e) { if (e.key === 'Escape' && props.visible) close() }
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
</script>

<style scoped>
.choice {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.12s, background-color 0.12s;
}
.choice:hover { border-color: var(--border-strong); }
.choice.is-on { border-color: var(--accent); background: var(--accent-soft); }
.choice:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
.file-list {
  max-height: 9.5rem;
  overflow-y: auto;
  padding: 6px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-sunken);
}
.file-list li { font-size: 12px; line-height: 20px; color: var(--text-secondary); white-space: nowrap; }
.file-list code { font-size: 12px; }
@media (max-width: 639px) {
  .modal-foot .btn { flex: 1 1 auto; }
}
</style>
