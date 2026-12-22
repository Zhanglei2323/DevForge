<template>
  <div class="model-profile-card group px-4 py-3.5 border-b border-line-0 last:border-b-0 transition-colors duration-100" :data-profile-id="profile.id"
    :class="profile.isDefault ? 'bg-accent-tint/40' : 'hover:bg-stone-50'">
    <div class="flex items-start">
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-medium text-sm text-fg">{{ profile.name }}</span>
          <span v-if="profile.isDefault" class="chip border-accent bg-accent text-accent-fg">默认</span>
          <span v-if="!profile.enabled" class="chip">已停用</span>
        </div>
        <p class="text-xs text-fg-3 mt-1 break-all leading-5">
          <span class="text-fg-2">{{ profile.providerLabel || profile.provider }}</span>
          <span v-if="profile.model"> · {{ profile.model }}</span>
          <span v-if="profile.hasApiKey"> · 密钥 <code class="mono text-fg-2">{{ profile.apiKeyMasked }}</code></span>
          <span v-if="profile.hasProxyKey"> · 代理密钥 <code class="mono text-fg-2">{{ profile.proxyKeyMasked }}</code></span>
        </p>
        <p v-if="profile.baseUrl || profile.proxyUrl" class="mono text-fg-3 mt-0.5 break-all">{{ profile.baseUrl || profile.proxyUrl }}</p>
        <p class="text-[11px] text-fg-3 mt-1">
          <span :class="profile.usageCount > 0 ? 'text-fg-2' : ''">{{ profile.usageCount > 0 ? `${profile.usageCount} 个会话在用` : '没有被会话使用' }}</span>
        </p>

        <!-- 脚本类提供商：配置写进 CLI 的全局配置，只有默认的那一份可用 -->
        <p v-if="meta && !meta.envBased" class="mt-2 text-[11px] text-warn leading-5">
          <i class="ph ph-warning mr-1"></i>通过官方安装脚本写入 CLI 的全局配置，只有设为默认配置的那一份可用。
        </p>

        <!-- 最近一次测试结果：只显示接口返回的真实结果 -->
        <div class="mt-2 space-y-1">
          <p v-if="meta && meta.apiTestSupported" class="text-[11px] flex items-start gap-1.5 leading-5" :class="apiLine.tone">
            <i class="ph mt-[3px] shrink-0" :class="apiLine.icon"></i>
            <span class="min-w-0">
              <span class="text-fg-3">接口测试：</span>{{ apiLine.text }}
              <span v-if="apiLine.detail" class="text-fg-3 block truncate" :title="apiLine.detail">{{ apiLine.detail }}</span>
            </span>
          </p>
          <p class="text-[11px] flex items-start gap-1.5 leading-5" :class="cliLine.tone">
            <i class="ph mt-[3px] shrink-0" :class="cliLine.icon"></i>
            <span class="min-w-0">
              <span class="text-fg-3">CLI 测试：</span>{{ cliLine.text }}
              <span v-if="cliLine.detail" class="text-fg-3 block truncate" :title="cliLine.detail">{{ cliLine.detail }}</span>
            </span>
          </p>
        </div>
      </div>

      <!-- 编辑 / 删除：桌面上悬停这一行时出现；触屏没有悬停，保持可见（否则点不到） -->
      <div class="flex gap-0.5 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 ml-3 -mr-1.5 -mt-1">
        <button type="button" @click="$emit('edit')" title="编辑" data-action="edit" class="icon-btn icon-btn-sm">
          <i class="ph ph-pencil-simple"></i>
        </button>
        <button type="button" @click="$emit('delete')" data-action="delete" :disabled="profile.usageCount > 0" class="icon-btn icon-btn-sm hover:!text-err"
          :title="profile.usageCount > 0 ? `有 ${profile.usageCount} 个会话正在使用这份配置，不能删除。请先在这些会话里改用其他模型。` : '删除'">
          <i class="ph ph-trash"></i>
        </button>
      </div>
    </div>

    <div class="mt-3 pt-3 border-t border-line-0 flex flex-wrap items-center gap-1.5">
      <button v-if="meta && meta.apiTestSupported" type="button" class="btn btn-sm" @click="$emit('test-api')" :disabled="!!busy">
        <i v-if="busy === 'test-api'" class="ph ph-circle-notch animate-spin"></i>
        {{ busy === 'test-api' ? '测试中...' : '测试接口' }}
      </button>
      <button type="button" class="btn btn-sm" @click="$emit('test-cli')" :disabled="!!busy || !cliTestable" :title="cliTestTitle">
        <i v-if="busy === 'test-cli'" class="ph ph-circle-notch animate-spin"></i>
        {{ busy === 'test-cli' ? 'CLI 测试中...' : '测试 CLI' }}
      </button>
      <button v-if="!profile.isDefault" type="button" class="btn btn-sm btn-accent" @click="$emit('set-default')" :disabled="!!busy || !profile.enabled"
        :title="profile.enabled ? '新会话默认使用这份配置' : '已停用的配置不能设为默认，请先启用'">
        设为默认
      </button>
      <button type="button" class="btn btn-sm" @click="$emit('toggle-enabled')" :disabled="!!busy" :title="profile.enabled ? '停用后不能再用它发起新任务' : '重新启用这份配置'">
        {{ profile.enabled ? '停用' : '启用' }}
      </button>
      <span v-if="busy === 'test-cli'" class="text-[11px] text-fg-3">最长约 1 分钟，是一次真实调用</span>
    </div>

    <p v-if="notice" class="notice notice-err mt-2 !py-2 !text-[12px]" data-testid="profile-notice"><i class="ph ph-warning-circle"></i><span>{{ notice }}</span></p>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { clock, day } from '../../utils/datetime'

/**
 * 一份模型配置的卡片（TASK-05 多模型配置）。
 * 显示的信息全部来自接口返回的脱敏形态：密钥只有“是否已配置”和掩码值，界面拿不到也不保存明文。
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
    ? clock(d)
    : day(d) + ' ' + clock(d)
}
const fmtLatency = (ms) => (Number.isFinite(ms) ? (ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.round(ms)} 毫秒`) : '')

function line(kind) {
  const isApi = kind === 'api'
  if (props.busy === kind) {
    return { icon: 'ph-circle-notch animate-spin', tone: 'text-accent', text: isApi ? '测试中...' : '测试中（最长约 1 分钟）...' }
  }
  const result = isApi ? props.profile.lastApiTest : props.profile.lastCliTest
  if (!result) return { icon: 'ph-minus', tone: 'text-fg-3', text: '尚未测试' }
  const at = isApi ? props.profile.lastApiTestAt : props.profile.lastCliTestAt
  const parts = []
  if (result.message) parts.push(result.message)
  if (result.latencyMs !== undefined && result.latencyMs !== null) {
    const latency = fmtLatency(result.latencyMs)
    if (latency) parts.push(latency)
  }
  const time = fmtTime(result.at || at)
  if (time) parts.push(time)
  const tone = result.ok ? 'text-ok' : (result.category === 'unsupported' ? 'text-fg-3' : 'text-err')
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
