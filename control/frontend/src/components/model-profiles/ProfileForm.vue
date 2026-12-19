<template>
  <div class="p-4 bg-paper rounded-xl border border-brand-100">
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-3">
        <h4 class="text-sm font-medium text-ink-900">{{ profile ? '编辑配置' : '新增配置' }}</h4>
        <span v-if="profile && !profile.enabled" class="text-[10px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">已停用</span>
      </div>

      <!-- 名称 -->
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">名称</label>
        <input v-model="form.name" data-field="name" maxlength="60" placeholder="例如：日常使用、备用线路" :class="INPUT" />
      </div>

      <!-- 服务提供方 -->
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">服务提供方</label>
        <select v-model="form.provider" data-field="provider" :class="INPUT">
          <option value="" disabled>请选择</option>
          <option v-for="p in providers" :key="p.key" :value="p.key">{{ p.label }}</option>
        </select>
        <p v-if="meta" class="text-[11px] text-ink-400 mt-1">{{ meta.hint }}</p>
        <!-- 脚本类提供商：配置写进 CLI 的全局配置，无法按任务隔离 -->
        <p v-if="meta && !meta.envBased" class="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-700 leading-relaxed">
          <i class="ph-fill ph-warning mr-1"></i>通过官方安装脚本写入 CLI 的全局配置：只有设为默认配置的那一份可用，不能在会话里单独选用。
        </p>
      </div>

      <!-- API Key：基于环境变量的提供商和智谱需要；代理模式用的是下面的代理密钥 -->
      <div v-if="usesApiKey">
        <label class="text-xs font-medium text-ink-700 mb-1 block">
          API Key
          <span v-if="profile && profile.hasApiKey" class="text-ink-400 font-normal">（留空保持不变）</span>
        </label>
        <div class="relative">
          <input
            :type="showKey ? 'text' : 'password'"
            v-model="form.apiKey"
            data-field="apiKey"
            autocomplete="off" spellcheck="false"
            :placeholder="profile && profile.hasApiKey ? `已配置 ${profile.apiKeyMasked}，输入新值可替换` : '输入 API Key'"
            :class="MONO + ' pr-9'" />
          <button type="button" @click="showKey = !showKey" title="显示或隐藏"
            class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-ink-400 hover:text-ink-700 transition-colors">
            <i :class="showKey ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
          </button>
        </div>
        <!-- 接口返回的密钥是掩码值：只在这里显示，不回填到输入框，保存时也就不会被当成新密钥提交 -->
        <p v-if="profile && profile.hasApiKey" class="text-[11px] text-emerald-600 mt-1">
          <i class="ph-fill ph-check-circle mr-0.5"></i>已配置 {{ profile.apiKeyMasked }}（留空保持不变，输入新值可覆盖）
        </p>
      </div>

      <!-- 接口地址 -->
      <div v-if="meta && meta.hasBaseUrl">
        <label class="text-xs font-medium text-ink-700 mb-1 block">接口地址 <span class="text-ink-400 font-normal">（可选，留空用官方地址）</span></label>
        <input v-model="form.baseUrl" data-field="baseUrl" placeholder="https://api.anthropic.com" :class="MONO" />
      </div>
      <p v-else-if="meta && meta.fixedBaseUrl" class="text-[11px] text-ink-400 -mt-1 break-all">接口地址固定为 <span class="font-mono">{{ meta.fixedBaseUrl }}</span></p>

      <!-- 代理模式 -->
      <template v-if="meta && meta.hasProxy">
        <div>
          <label class="text-xs font-medium text-ink-700 mb-1 block">代理服务地址</label>
          <input v-model="form.proxyUrl" data-field="proxyUrl" placeholder="https://example.com" :class="MONO" />
        </div>
        <div>
          <label class="text-xs font-medium text-ink-700 mb-1 block">
            代理密钥
            <span v-if="profile && profile.hasProxyKey" class="text-ink-400 font-normal">（留空保持不变）</span>
          </label>
          <div class="relative">
            <input
              :type="showKey ? 'text' : 'password'"
              v-model="form.proxyKey"
              data-field="proxyKey"
              autocomplete="off" spellcheck="false"
              :placeholder="profile && profile.hasProxyKey ? `已配置 ${profile.proxyKeyMasked}，输入新值可替换` : '输入代理密钥'"
              :class="MONO + ' pr-9'" />
            <button type="button" @click="showKey = !showKey" title="显示或隐藏"
              class="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-ink-400 hover:text-ink-700 transition-colors">
              <i :class="showKey ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
            </button>
          </div>
          <p v-if="profile && profile.hasProxyKey" class="text-[11px] text-emerald-600 mt-1">
            <i class="ph-fill ph-check-circle mr-0.5"></i>已配置 {{ profile.proxyKeyMasked }}（留空保持不变，输入新值可覆盖）
          </p>
        </div>
      </template>

      <!-- 模型 -->
      <div v-if="meta">
        <label class="text-xs font-medium text-ink-700 mb-1 block">
          模型名称
          <span v-if="!meta.envBased" class="text-ink-400 font-normal">（可选）</span>
        </label>
        <input v-model="form.model" data-field="model" maxlength="120" :placeholder="meta.defaultModel || '填写提供商的模型名称'" :class="MONO" />
      </div>

      <!-- 其他参数（进阶） -->
      <div>
        <button type="button" @click="showExtra = !showExtra" class="text-xs font-medium text-ink-600 hover:text-ink-900 transition-colors">
          <i class="ph ph-caret-right mr-1 transition-transform duration-200 inline-block" :class="{ 'rotate-90': showExtra }"></i>其他参数（进阶，可选）
        </button>
        <div v-if="showExtra" class="mt-2">
          <textarea v-model="form.extraText" data-field="extra" rows="4" spellcheck="false"
            placeholder="每行一项，形如 KEY=value"
            class="w-full px-3 py-2 text-sm bg-surface border border-stone-200 rounded-lg outline-none focus:border-brand-300 resize-none transition-colors font-mono"></textarea>
          <p class="text-[11px] text-ink-400 mt-1">作为环境变量交给 Claude Code，例如 <code class="font-mono">API_TIMEOUT_MS=3000000</code>。已有的参数在这里只显示掩码值，不改动的行保持原值；删除某一行即删除该参数。</p>
          <p v-for="e in extra.errors" :key="e" class="text-[11px] text-red-600 mt-1">{{ e }}</p>
        </div>
      </div>

      <!-- 新增时：是否设为默认 -->
      <label v-if="!profile" class="flex items-center gap-2 text-xs text-ink-700 cursor-pointer">
        <input type="checkbox" v-model="form.makeDefault" data-field="makeDefault" class="w-3.5 h-3.5 accent-brand-500" />
        <span>新增后设为默认配置</span>
      </label>
      <p v-if="!profile && !hasDefault" class="text-[11px] text-ink-400 -mt-1">第一份配置会自动成为默认配置。</p>

      <p v-if="missing.length" class="text-[11px] text-ink-400">还需填写或修正：{{ missing.join('；') }}</p>

      <div class="flex items-center gap-2 justify-end">
        <button type="button" @click="emit('cancel')" class="text-xs px-3 py-1.5 text-ink-500 hover:text-ink-900 transition-colors">取消</button>
        <button type="button" @click="submit" :disabled="!canSave || saving"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          {{ saving ? '保存中...' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'

/**
 * 模型配置的新增 / 编辑表单（TASK-05 多模型配置）。
 * 自己组装提交给接口的内容，规则只有一条：密钥只出不进 ——
 * 接口返回的密钥是掩码值（**** 加末 4 位），只显示在输入框的占位文字里，不回填进输入框；
 * 用户没有输入新密钥时，提交的内容里就不带密钥字段，服务端沿用原值。
 */
const props = defineProps({
  providers: { type: Array, default: () => [] },   // GET /api/model-profiles/meta 的 providers
  profile: { type: Object, default: null },        // 编辑的是哪一份；null 表示新增
  saving: Boolean,
  hasDefault: Boolean                              // 是否已经有默认配置（没有时第一份配置会自动成为默认）
})
const emit = defineEmits(['save', 'cancel'])

const INPUT = 'w-full px-3 py-2 text-sm bg-surface border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors'
const MONO = INPUT + ' font-mono'
const URL_RE = /^https?:\/\/\S+$/i
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/

const blank = () => ({ name: '', provider: '', apiKey: '', model: '', baseUrl: '', proxyUrl: '', proxyKey: '', extraText: '', makeDefault: false })
const form = ref(blank())
const showKey = ref(false)
const showExtra = ref(false)

const isMasked = (value) => typeof value === 'string' && value.trim().startsWith('****')
const metaOf = (key) => props.providers.find(p => p.key === key) || null

function load(profile) {
  showKey.value = false
  if (!profile) {
    showExtra.value = false
    form.value = blank()
    return
  }
  const extra = profile.extraEnv || {}
  form.value = {
    name: profile.name || '',
    provider: profile.provider || '',
    apiKey: '',                // 不回填密钥
    model: profile.model || '',
    baseUrl: profile.baseUrl || '',
    proxyUrl: profile.proxyUrl || '',
    proxyKey: '',              // 不回填代理密钥
    extraText: Object.keys(extra).map(key => `${key}=${extra[key]}`).join('\n'),
    makeDefault: false
  }
  showExtra.value = !!form.value.extraText
}
watch(() => props.profile, load, { immediate: true })

const meta = computed(() => metaOf(form.value.provider))
// 代理模式用代理密钥，其余提供商都填 API Key
const usesApiKey = computed(() => !!meta.value && !meta.value.hasProxy)

watch(() => form.value.provider, (next, prev) => {
  const nextMeta = metaOf(next)
  const prevMeta = metaOf(prev)
  // 模型框还是空的、或仍是上一个提供方的默认模型时，换成新提供方的默认模型
  if (!form.value.model || (prevMeta && form.value.model === prevMeta.defaultModel)) {
    form.value.model = (nextMeta && nextMeta.defaultModel) || ''
  }
})

/** 其他参数：每行一项 KEY=value（# 开头的行是注释） */
function parseExtra(text) {
  const out = {}
  const errors = []
  String(text || '').split('\n').forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const eq = line.indexOf('=')
    const key = eq > 0 ? line.slice(0, eq).trim() : ''
    if (!ENV_NAME.test(key)) {
      errors.push(`第 ${index + 1} 行格式不对：应形如 KEY=value，变量名只用大写字母、数字和下划线`)
      return
    }
    const value = line.slice(eq + 1).trim()
    if (value) out[key] = value
  })
  return { out, errors }
}
const extra = computed(() => parseExtra(form.value.extraText))

/** 还没填好或填错的地方 */
const missing = computed(() => {
  const f = form.value
  const out = []
  if (!f.name.trim()) out.push('名称')
  if (!f.provider) out.push('服务提供方')
  if (usesApiKey.value && !(props.profile && props.profile.hasApiKey) && !f.apiKey.trim()) out.push('API Key')
  if (meta.value && meta.value.hasBaseUrl && f.baseUrl.trim() && !URL_RE.test(f.baseUrl.trim())) out.push('接口地址需以 http:// 或 https:// 开头')
  if (meta.value && meta.value.hasProxy) {
    if (!URL_RE.test(f.proxyUrl.trim())) out.push('代理服务地址')
    if (!(props.profile && props.profile.hasProxyKey) && !f.proxyKey.trim()) out.push('代理密钥')
  }
  if (meta.value && meta.value.envBased && !f.model.trim()) out.push('模型名称')
  if (/\s/.test(f.model.trim())) out.push('模型名称不能包含空格')
  return [...out, ...extra.value.errors]
})
const canSave = computed(() => missing.value.length === 0 && props.providers.length > 0)

function buildPayload() {
  const m = meta.value
  const f = form.value
  const payload = { name: f.name.trim(), provider: f.provider }
  // 密钥：只有用户真正输入了新值（不是掩码值）才带上；不带就表示保持原值
  const newSecret = (value) => {
    const text = (value || '').trim()
    return text && !isMasked(text) ? text : ''
  }
  if (m && m.hasBaseUrl) payload.baseUrl = f.baseUrl.trim()
  if (usesApiKey.value) {
    const apiKey = newSecret(f.apiKey)
    if (apiKey) payload.apiKey = apiKey
  }
  if (m && m.hasProxy) {
    payload.proxyUrl = f.proxyUrl.trim()
    const proxyKey = newSecret(f.proxyKey)
    if (proxyKey) payload.proxyKey = proxyKey
  }
  // 模型：基于环境变量的提供商必填；脚本类提供商可选 —— 新增时留空就不带这个字段，编辑时照实提交（这样才能把已有的值清空）
  if (m && (props.profile || f.model.trim())) payload.model = f.model.trim()
  // 其他参数：编辑时把现有的行原样提交（掩码值在服务端会保持原值）；全部删光时显式提交空对象
  if (Object.keys(extra.value.out).length) payload.extraEnv = extra.value.out
  else if (props.profile && Object.keys(props.profile.extraEnv || {}).length) payload.extraEnv = {}
  if (!props.profile && f.makeDefault) payload.makeDefault = true
  return payload
}

function submit() {
  if (!canSave.value || props.saving) return
  emit('save', buildPayload())
}
</script>
