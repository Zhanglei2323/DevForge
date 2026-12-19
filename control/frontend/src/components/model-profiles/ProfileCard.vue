<template>
  <div class="model-profile-card group p-4 rounded-xl border transition-colors" :data-profile-id="profile.id"
    :class="profile.isDefault ? 'bg-brand-50/40 border-brand-100' : 'bg-surface border-stone-200 hover:border-stone-300'">
    <div class="flex items-start">
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-medium text-sm text-ink-900">{{ profile.name }}</span>
          <span v-if="profile.isDefault" class="text-[10px] px-2 py-0.5 bg-brand-500 text-white rounded-full font-medium">默认</span>
          <span v-if="!profile.enabled" class="text-[10px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">已停用</span>
        </div>
        <p class="text-xs text-ink-500 mt-1 break-all">
          <span>{{ profile.providerLabel || profile.provider }}</span>
          <span v-if="profile.model"> · {{ profile.model }}</span>
          <span v-if="profile.hasApiKey"> · 密钥 <code class="font-mono">{{ profile.apiKeyMasked }}</code></span>
          <span v-if="profile.hasProxyKey"> · 代理密钥 <code class="font-mono">{{ profile.proxyKeyMasked }}</code></span>
        </p>
        <p v-if="profile.baseUrl || profile.proxyUrl" class="text-[11px] text-ink-400 mt-0.5 font-mono break-all">{{ profile.baseUrl || profile.proxyUrl }}</p>
        <p class="text-[11px] text-ink-400 mt-1">
          <span :class="profile.usageCount > 0 ? 'text-ink-600' : ''">{{ profile.usageCount > 0 ? `${profile.usageCount} 个会话在用` : '没有被会话使用' }}</span>
        </p>

        <!-- 脚本类提供商：配置写进 CLI 的全局配置，只有默认的那一份可用 -->
        <p v-if="meta && !meta.envBased" class="mt-2 text-[11px] text-amber-700 leading-relaxed">
          <i class="ph-fill ph-warning mr-1"></i>通过官方安装脚本写入 CLI 的全局配置，只有设为默认配置的那一份可用。
        </p>

        <!-- 最近一次测试结果：只显示接口返回的真实结果 -->
        <div class="mt-2 space-y-1">
          <p v-if="meta && meta.apiTestSupported" class="text-[11px] flex items-start gap-1.5" :class="apiLine.tone">
            <i class="ph-bold mt-px" :class="apiLine.icon"></i>
            <span class="min-w-0">
              <span class="text-ink-500">接口测试：</span>{{ apiLine.text }}
              <span v-if="apiLine.detail" class="text-ink-400 block truncate" :title="apiLine.detail">{{ apiLine.detail }}</span>
            </span>
          </p>
          <p class="text-[11px] flex items-start gap-1.5" :class="cliLine.tone">
            <i class="ph-bold mt-px" :class="cliLine.icon"></i>
            <span class="min-w-0">
              <span class="text-ink-500">CLI 测试：</span>{{ cliLine.text }}
              <span v-if="cliLine.detail" class="text-ink-400 block truncate" :title="cliLine.detail">{{ cliLine.detail }}</span>
            </span>
          </p>
        </div>
      </div>

      <!-- 编辑 / 删除：桌面上悬停卡片时出现；触屏没有悬停，保持可见（否则点不到） -->
      <div class="flex gap-1 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 ml-3">
        <button type="button" @click="$emit('edit')" title="编辑" data-action="edit"
          class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors">
          <i class="ph ph-pencil-simple text-sm"></i>
        </button>
        <button type="button" @click="$emit('delete')" data-action="delete" :disabled="profile.usageCount > 0"
          class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          :title="profile.usageCount > 0 ? `有 ${profile.usageCount} 个会话正在使用这份配置，不能删除。请先在这些会话里改用其他模型。` : '删除'">
          <i class="ph ph-trash text-sm"></i>
        </button>
      </div>
    </div>

    <div class="mt-3 pt-3 border-t border-stone-200 flex flex-wrap items-center gap-1.5">
      <button v-if="meta && meta.apiTestSupported" type="button" @click="$emit('test-api')" :disabled="!!busy"
        class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
        {{ busy === 'test-api' ? '测试中...' : '测试接口' }}
      </button>
      <button type="button" @click="$emit('test-cli')" :disabled="!!busy || !cliTestable" :title="cliTestTitle"
        class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
        {{ busy === 'test-cli' ? 'CLI 测试中...' : '测试 CLI' }}
      </button>
      <button v-if="!profile.isDefault" type="button" @click="$emit('set-default')" :disabled="!!busy || !profile.enabled"
        :title="profile.enabled ? '新会话默认使用这份配置' : '已停用的配置不能设为默认，请先启用'"
        class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-brand-50 hover:text-brand-700 hover:border-brand-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
        设为默认
      </button>
      <button type="button" @click="$emit('toggle-enabled')" :disabled="!!busy" :title="profile.enabled ? '停用后不能再用它发起新任务' : '重新启用这份配置'"
        class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
        {{ profile.enabled ? '停用' : '启用' }}
      </button>
      <span v-if="busy === 'test-cli'" class="text-[11px] text-ink-400">最长约 1 分钟，是一次真实调用</span>
    </div>

    <p v-if="notice" class="mt-2 text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">{{ notice }}</p>
  </div>
</template>

<script setup>
import { computed } from 'vue'

/**
 * 一份模型配置的卡片（TASK-05 多模型配置）。
 * 显示的信息全部来自接口返回的脱敏形态：密钥只有"是否已配置"和掩码值，界面拿不到也不保存明文。
 * 测试结果只展示服务端记录的真实结果与耗时，不推测。
 */
const props = defineProps({
  profile: { type: Object, required: true },
  meta: { type: Object, default: null },        // 该提供方在 /api/model-profiles/meta 里的信息
  busy: { type: String, default: '' },          // 这张卡片上正在进行的操作：test-api / test-cli / default / enable / disable / delete
  notice: { type: String, default: '' }         // 这张卡片上最近一次操作失败的原因
})
defineEmits(['edit', 'delete', 'set-default', 'toggle-enabled', 'test-api', 'test-cli'])

const fmtTime = (value) => {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const n = new Date()
  return d.toDateString() === n.toDateString()
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}
const fmtLatency = (ms) => (Number.isFinite(ms) ? (ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.round(ms)} 毫秒`) : '')

function line(kind) {
  const isApi = kind === 'api'
  if (props.busy === kind) {
    return { icon: 'ph-circle-notch animate-spin', tone: 'text-brand-600', text: isApi ? '测试中...' : '测试中（最长约 1 分钟）...' }
  }
  const result = isApi ? props.profile.lastApiTest : props.profile.lastCliTest
  if (!result) return { icon: 'ph-minus', tone: 'text-ink-300', text: '尚未测试' }
  const at = isApi ? props.profile.lastApiTestAt : props.profile.lastCliTestAt
  const parts = []
  if (result.message) parts.push(result.message)
  if (result.latencyMs !== undefined && result.latencyMs !== null) {
    const latency = fmtLatency(result.latencyMs)
    if (latency) parts.push(latency)
  }
  const time = fmtTime(result.at || at)
  if (time) parts.push(time)
  const tone = result.ok ? 'text-emerald-600' : (result.category === 'unsupported' ? 'text-ink-400' : 'text-red-600')
  const icon = result.ok ? 'ph-check-circle' : (result.category === 'unsupported' ? 'ph-minus' : 'ph-x-circle')
  return { icon, tone, text: parts.join(' · '), detail: result.detail || '' }
}

const apiLine = computed(() => line('api'))
const cliLine = computed(() => line('cli'))

// 脚本类提供商的 CLI 测试用的是当前生效的全局配置：不是默认配置时测不出这份配置的真实情况
const cliTestable = computed(() => !!props.meta && (props.meta.envBased || props.profile.isDefault))
const cliTestTitle = computed(() => {
  if (!props.meta || props.meta.envBased) return '按真实任务的调用方式，用这份配置让 Claude Code 回复一句话'
  return props.profile.isDefault ? '用当前生效的全局配置让 Claude Code 回复一句话' : '这份配置通过安装脚本写入全局配置，设为默认配置后才能测试'
})
</script>
