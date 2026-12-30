<template>
  <div class="model-profiles-section">
    <div class="flex items-start justify-between gap-3 mb-4">
      <div class="min-w-0">
        <h3 class="text-base font-semibold text-fg">模型配置</h3>
        <p class="text-xs text-fg-3 mt-1 leading-5">可保存多份模型配置；新对话默认使用带「默认」标记的那一份，也可以在对话里单独选择</p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span v-if="profiles.length" class="chip">{{ profiles.length }} 份</span>
        <button type="button" @click="startCreate" :disabled="!providers.length || formOpen" class="btn btn-sm"
          title="新增一份模型配置">
          <i class="ph ph-plus"></i>新增配置
        </button>
      </div>
    </div>

    <div v-if="message" class="notice mb-3" :class="messageError ? 'notice-err' : 'notice-ok'" data-testid="profiles-message">
      <i :class="messageError ? 'ph ph-warning-circle' : 'ph ph-check-circle'"></i>
      <span class="min-w-0 break-words">{{ message }}</span>
    </div>

    <!-- 新增 / 编辑 -->
    <ProfileForm v-if="formOpen" class="mb-4" :providers="providers" :profile="editing" :saving="saving" :hasDefault="hasDefault" :gateway="gateway"
      @save="handleSave" @cancel="closeForm" />

    <div v-if="profiles.length">
      <div class="panel panel-rows overflow-hidden">
        <ProfileCard v-for="p in profiles" :key="p.id" :profile="p" :meta="metaFor(p)" :busy="busy[p.id] || ''" :notice="notices[p.id] || ''"
          @edit="startEdit(p)" @delete="handleDelete(p)" @set-default="handleSetDefault(p)" @toggle-enabled="handleToggleEnabled(p)"
          @test-api="handleTest(p, 'test-api')" @test-cli="handleTest(p, 'test-cli')" />
      </div>
      <p class="text-[11px] text-fg-3 mt-2.5 leading-5"><i class="ph ph-info mr-1"></i>「测试接口」「测试 CLI」各是一次真实调用，费用很小；接口测试给出准确的失败原因，CLI 测试说明按真实任务的调用方式能否跑通。</p>
    </div>

    <!-- 清单没有读到：如实说“没读到”并提供重试，不显示成“暂无模型配置”（TASK-11） -->
    <div v-else-if="!loading && loadError" class="empty" data-testid="profiles-load-error" role="alert">
      <i class="ph ph-plug"></i>
      <p class="empty-title">模型配置没有读到</p>
      <p>{{ loadError }}</p>
      <button type="button" class="btn btn-sm mt-3" @click="reload">重试</button>
    </div>
    <div v-else-if="!loading" class="empty">
      <i class="ph ph-cpu"></i>
      <p class="empty-title">暂无模型配置</p>
      <p>任务沿用 Claude Code 自己的全局配置（与升级前一致）。<br />新增一份配置后，可以在这里切换默认模型。</p>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import ProfileForm from './model-profiles/ProfileForm.vue'
import ProfileCard from './model-profiles/ProfileCard.vue'

/**
 * 多模型配置（TASK-05）。放进设置弹窗里，取代原来只有一份的 Claude Code 配置。
 *
 * 密钥的规则：界面只接收服务端返回的脱敏形态（是否已配置 + 掩码值）。新增或修改时把用户输入的密钥提交给服务端，
 * 之后不再回显；用户没有输入新密钥时，提交的内容里不带密钥字段（见 ProfileForm.vue）。
 * 密钥不写进 localStorage，也不写进控制台日志。
 */
const props = defineProps({ visible: { type: Boolean, default: true } })
const API = ''
const JSON_HEADERS = { 'Content-Type': 'application/json' }
// 各类请求的超时：CLI 测试最长约 1 分钟；接口测试最长约 25 秒；脚本类提供商设为默认 / 保存时会执行官方安装脚本
const TIMEOUT_MS = { save: 100000, testApi: 45000, testCli: 115000, other: 60000 }

/** 发请求并统一处理返回。成功：{ ok: true, data, raw }；失败：{ ok: false, error } */
async function request(path, options = {}, timeoutMs = TIMEOUT_MS.other) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const r = await fetch(`${API}${path}`, { ...options, signal: controller.signal })
    const d = await r.json().catch(() => ({}))
    if (!r.ok || !d.success) return { ok: false, error: d.error || `请求失败（HTTP ${r.status}）`, raw: d }
    return { ok: true, data: d.data, raw: d }
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? '请求超时，请稍后刷新查看结果' : '网络错误，请稍后重试' }
  } finally {
    clearTimeout(timer)
  }
}

const profiles = ref([])
const providers = ref([])
const providersLoaded = ref(false)
const gateway = ref(null)          // “OpenAI 兼容接口”的协议转换网关有没有在运行；没读到时为 null，不显示相关提示
const loading = ref(true)
const loadError = ref('')        // 清单没有读到的原因（读到之后清空）；为空且 profiles 为空才是“暂无模型配置”
const formOpen = ref(false)
const editing = ref(null)          // 正在编辑的配置；null 表示新增
const saving = ref(false)
const busy = ref({})               // id -> 这张卡片上正在进行的操作
const notices = ref({})            // id -> 这张卡片上最近一次失败的原因
const message = ref('')
const messageError = ref(false)
let messageTimer = null

const hasDefault = computed(() => profiles.value.some(p => p.isDefault && p.enabled))

function showMessage(text, isError) {
  message.value = text
  messageError.value = !!isError
  clearTimeout(messageTimer)
  if (!isError) messageTimer = setTimeout(() => { message.value = '' }, 4000)
}

function setEntry(target, id, value) {
  const next = { ...target.value }
  if (value) next[id] = value
  else delete next[id]
  target.value = next
}
const setBusy = (id, value) => setEntry(busy, id, value)
const setNotice = (id, value) => setEntry(notices, id, value)

/** 服务提供方清单没取到时，用配置自身带的信息顶上：只影响按钮的有无，不影响数据 */
function metaFor(p) {
  return providers.value.find(m => m.key === p.provider) || {
    key: p.provider, label: p.providerLabel, envBased: p.envBased, hasBaseUrl: false, hasProxy: p.provider === 'proxy',
    apiTestSupported: !!p.envBased || p.provider === 'proxy'
  }
}

async function fetchProfiles() {
  const [list, meta] = await Promise.all([
    request('/api/model-profiles'),
    providersLoaded.value ? Promise.resolve(null) : request('/api/model-profiles/meta')
  ])
  if (list.ok) {
    profiles.value = Array.isArray(list.data) ? list.data : []
    loadError.value = ''
  } else {
    loadError.value = list.error
    if (!profiles.value.length) showMessage(`读取模型配置失败：${list.error}`, true)
  }
  if (meta) {
    if (meta.ok && Array.isArray(meta.data && meta.data.providers)) {
      providers.value = meta.data.providers
      gateway.value = meta.data.openaiCompatGateway || null
      providersLoaded.value = true
    } else {
      showMessage(`读取服务提供方清单失败：${meta.error || '未知原因'}（暂时不能新增或编辑配置）`, true)
    }
  }
  loading.value = false
}

/** 没读到清单时重新读取（提示里的“重试”） */
function reload() { loading.value = true; return fetchProfiles() }

/** 测试接口顺带返回了这份配置的最新状态：先合并进来，界面立刻反映结果 */
function mergeProfile(profile) {
  const index = profiles.value.findIndex(p => p.id === profile.id)
  if (index >= 0) profiles.value[index] = { ...profiles.value[index], ...profile }
}

// ==================== 新增 / 编辑 ====================

function startCreate() {
  if (!providers.value.length) return
  refreshGateway()
  editing.value = null
  formOpen.value = true
}

function startEdit(profile) {
  if (!providers.value.length) {
    showMessage('服务提供方清单没有读到，暂时不能编辑配置。请关闭设置后重试。', true)
    return
  }
  refreshGateway()
  editing.value = profile
  formOpen.value = true
}

/** 上次读到协议转换网关没有在运行：打开表单时重新看一眼，免得恢复之后还提示旧的结论 */
async function refreshGateway() {
  if (!gateway.value || gateway.value.listening) return
  const res = await request('/api/model-profiles/meta')
  if (res.ok && res.data) gateway.value = res.data.openaiCompatGateway || null
}

function closeForm() {
  formOpen.value = false
  editing.value = null
}

async function handleSave(payload) {
  if (saving.value) return
  const target = editing.value
  saving.value = true
  const res = target
    ? await request(`/api/model-profiles/${target.id}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(payload) }, TIMEOUT_MS.save)
    : await request('/api/model-profiles', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }, TIMEOUT_MS.save)
  saving.value = false
  if (!res.ok) return showMessage(`保存失败：${res.error}`, true)
  closeForm()
  showMessage('配置已保存并生效', false)
  await fetchProfiles()
}

// ==================== 卡片上的操作 ====================

/** 同一张卡片上，上一次操作结束前不重复发起 */
async function act(profile, kind, path, body, { label, timeoutMs = TIMEOUT_MS.other, onCard = false, done = '' } = {}) {
  if (busy.value[profile.id]) return { ok: false, error: '' }
  setBusy(profile.id, kind)
  setNotice(profile.id, '')
  const res = await request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body || {}) }, timeoutMs)
  setBusy(profile.id, '')
  if (!res.ok) {
    const text = `${label}失败：${res.error}`
    showMessage(text, true)
    if (onCard) setNotice(profile.id, text)
    return res
  }
  if (res.raw && res.raw.profile) mergeProfile(res.raw.profile)
  await fetchProfiles()
  if (done) showMessage(done, false)
  return res
}

const handleSetDefault = (p) => act(p, 'default', `/api/model-profiles/${p.id}/default`, {}, { label: '设为默认', timeoutMs: TIMEOUT_MS.save, done: `已把「${p.name}」设为默认配置` })

async function handleToggleEnabled(p) {
  const enable = !p.enabled
  const res = await act(p, enable ? 'enable' : 'disable', `/api/model-profiles/${p.id}/enabled`, { enabled: enable },
    { label: enable ? '启用' : '停用', done: enable ? `已启用「${p.name}」` : `已停用「${p.name}」` })
  // 停用的是默认配置时，服务端会把默认标识交给另一份可用的配置；没有别的配置时就没有默认配置了
  if (res && res.ok && !enable && p.isDefault) {
    await fetchProfiles()
    if (!profiles.value.some(x => x.isDefault && x.enabled)) showMessage(`已停用「${p.name}」。现在没有默认配置，任务会沿用 Claude Code 自己的全局配置。`, false)
  }
}

async function handleTest(p, kind) {
  const isCli = kind === 'test-cli'
  // 请求本身失败（太频繁、已有测试在进行等）时原因显示在这张卡片上；测试结果本身显示在卡片的测试记录里
  const res = await act(p, kind, `/api/model-profiles/${p.id}/${kind}`, {},
    { label: isCli ? 'CLI 测试' : '接口测试', timeoutMs: isCli ? TIMEOUT_MS.testCli : TIMEOUT_MS.testApi, onCard: true })
  if (res && res.ok) {
    const result = res.data || {}
    if (!result.ok && result.category === 'timeout') {
      setNotice(p.id, isCli ? 'CLI 测试超时：密钥错误或网络不通时 CLI 会一直重试。请先看接口测试给出的原因。' : '接口测试超时。')
    }
  }
}

async function handleDelete(p) {
  if (p.usageCount > 0 || busy.value[p.id]) return
  if (!confirm(`确定删除模型配置「${p.name}」？删除后不能恢复。`)) return
  setBusy(p.id, 'delete')
  setNotice(p.id, '')
  const res = await request(`/api/model-profiles/${p.id}`, { method: 'DELETE' })
  setBusy(p.id, '')
  if (!res.ok) return showMessage(`删除失败：${res.error}`, true)
  if (editing.value && editing.value.id === p.id) closeForm()
  showMessage('配置已删除', false)
  await fetchProfiles()
}

// 每次打开设置弹窗时重新读取；重新打开时收起上一次没保存的表单（密钥输入框里的内容随之清空）
watch(() => props.visible, (v) => {
  if (!v) return
  closeForm()
  fetchProfiles()
}, { immediate: true })
</script>
