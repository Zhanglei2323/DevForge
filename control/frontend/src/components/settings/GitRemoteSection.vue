<template>
  <div>
    <div class="mb-4">
      <div class="flex items-center gap-2.5">
        <h3 class="text-base font-semibold text-fg">Git 远程仓库</h3>
        <span v-if="remoteConfig.repoUrl || remoteConfig.hasToken" class="chip border-emerald-500/30 bg-emerald-500/10 text-ok">已配置</span>
      </div>
      <p class="text-xs text-fg-3 mt-1 leading-5">配置远程仓库地址和访问令牌，用于把应用代码推送到远程仓库</p>
    </div>

    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="git-remote-url">仓库地址</label>
        <input id="git-remote-url" v-model="remoteConfig.repoUrl"
          placeholder="https://github.com/user/repo.git" spellcheck="false" class="input mono" />
      </div>
      <div>
        <label class="label mb-1.5" for="git-remote-token">PAT Token</label>
        <div class="relative">
          <input
            id="git-remote-token"
            :type="showToken ? 'text' : 'password'"
            v-model="remoteConfig.token"
            placeholder="ghp_xxxxxxxxxxxx"
            autocomplete="off" spellcheck="false"
            class="input mono pr-9" />
          <button type="button" @click="showToken = !showToken" title="显示或隐藏"
            class="icon-btn icon-btn-sm absolute right-1 top-1/2 -translate-y-1/2">
            <i :class="showToken ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
          </button>
        </div>
        <p v-if="remoteConfig.hasToken && !remoteConfig.token" class="text-[11px] text-ok mt-1.5 flex items-start gap-1">
          <i class="ph ph-check-circle mt-px shrink-0"></i>已配置（留空保持不变，输入新值可覆盖）
        </p>
      </div>
      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveRemoteConfig" :disabled="remoteSaving" class="btn btn-primary min-w-[5rem]">
          <i v-if="remoteSaving" class="ph ph-circle-notch animate-spin"></i>
          {{ remoteSaving ? '保存中...' : '保存配置' }}
        </button>
        <button type="button" @click="testPush" :disabled="remotePushing || !remoteConfig.repoUrl" class="btn">
          <i :class="remotePushing ? 'ph ph-circle-notch animate-spin' : 'ph ph-cloud-arrow-up'"></i>
          {{ remotePushing ? '推送中...' : '测试推送' }}
        </button>
      </div>
      <div v-if="remoteMessage" class="notice" :class="remoteMessageError ? 'notice-err' : 'notice-ok'">
        <i :class="remoteMessageError ? 'ph ph-warning-circle' : 'ph ph-check-circle'"></i>
        <span>{{ remoteMessage }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const remoteConfig = ref({ repoUrl: '', token: '', hasToken: false })
const showToken = ref(false)
const remoteSaving = ref(false)
const remotePushing = ref(false)
const remoteMessage = ref('')
const remoteMessageError = ref(false)

async function fetchRemoteConfig() {
  try {
    const r = await fetch(`${API}/api/git/remote-config`)
    const d = await r.json()
    if (d.success) {
      remoteConfig.value.repoUrl = d.data.repoUrl || ''
      remoteConfig.value.hasToken = d.data.hasToken || false
      remoteConfig.value.token = ''
    }
  } catch {}
}

async function saveRemoteConfig() {
  remoteSaving.value = true
  remoteMessage.value = ''
  try {
    const body = { repoUrl: remoteConfig.value.repoUrl }
    if (remoteConfig.value.token) body.token = remoteConfig.value.token
    const r = await fetch(`${API}/api/git/remote-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const d = await r.json()
    if (d.success) {
      remoteMessage.value = '远程仓库配置已保存'
      remoteMessageError.value = false
      remoteConfig.value.hasToken = d.data.hasToken
      remoteConfig.value.token = ''
    } else {
      remoteMessage.value = `保存失败: ${d.error}`
      remoteMessageError.value = true
    }
  } catch (e) {
    remoteMessage.value = `保存失败: ${e.message}`
    remoteMessageError.value = true
  } finally {
    remoteSaving.value = false
  }
}

async function testPush() {
  remotePushing.value = true
  remoteMessage.value = ''
  try {
    const r = await fetch(`${API}/api/git/push`, { method: 'POST' })
    const d = await r.json()
    if (d.success) {
      remoteMessage.value = '推送成功!'
      remoteMessageError.value = false
    } else {
      remoteMessage.value = `推送失败: ${d.error}`
      remoteMessageError.value = true
    }
  } catch (e) {
    remoteMessage.value = `推送失败: ${e.message}`
    remoteMessageError.value = true
  } finally {
    remotePushing.value = false
  }
}

watch(() => props.visible, (v) => { if (v) fetchRemoteConfig() }, { immediate: true })
</script>
