<template>
  <!-- 登录页：参照设计稿 B1（居中一列、品牌标识、橙色登录按钮、两侧克制的点阵）。只保留真实的登录表单，没有别的入口 -->
  <div class="login" data-testid="login-view">
    <div class="login-dots is-left" aria-hidden="true"></div>
    <div class="login-dots is-right" aria-hidden="true"></div>

    <div class="login-col">
      <div class="flex items-center justify-center">
        <!-- 品牌标识的大小按参考图 B1：图标 34px、文字 23px -->
        <BrandLogo :size="34" :wordmark-size="23" wordmark />
      </div>
      <h1 class="login-title">登录开发控制台</h1>
      <p class="login-sub">使用控制台账号登录 DevForge</p>

      <form class="login-form" novalidate @submit.prevent="submit">
        <!-- 不是主动退出、而是登录状态失效时回到这里：说明原因（原来只显示登录表单，看起来像“点了一下就被弹出来”） -->
        <p v-if="notice" class="login-error login-notice" role="status" data-testid="login-notice">
          <i class="ph ph-info text-base shrink-0"></i><span>{{ notice }}</span>
        </p>
        <div class="field">
          <label class="label" for="login-user">用户名</label>
          <input id="login-user" v-model="username" type="text" autocomplete="username" class="input login-input"
            :placeholder="usernamePlaceholder" :disabled="loading" spellcheck="false" />
        </div>
        <div class="field">
          <label class="label" for="login-pass">密码</label>
          <div class="relative">
            <input id="login-pass" v-model="password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password"
              class="input login-input pr-11" placeholder="请输入密码" :disabled="loading" />
            <button type="button" class="icon-btn absolute right-1.5 top-1/2 -translate-y-1/2" style="width: 30px; height: 30px"
              @click="showPassword = !showPassword" :title="showPassword ? '隐藏密码' : '显示密码'" tabindex="-1">
              <i :class="showPassword ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
            </button>
          </div>
        </div>

        <p v-if="error" class="login-error" role="alert" data-testid="login-error">
          <i class="ph ph-warning-circle text-base shrink-0"></i><span>{{ error }}</span>
        </p>

        <button type="submit" class="btn btn-primary btn-lg btn-block login-submit" :disabled="loading"
          :data-state="state" data-testid="login-submit">
          <i v-if="state === 'loading'" class="ph ph-circle-notch animate-spin"></i>
          <i v-else-if="state === 'success'" class="ph ph-check"></i>
          <span>{{ LABELS[state] }}</span>
          <i v-if="state === 'idle' || state === 'failed'" class="ph ph-arrow-right"></i>
        </button>
      </form>
    </div>

    <footer class="login-foot">
      <span>© {{ year }} DevForge</span>
    </footer>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import BrandLogo from './brand/BrandLogo.vue'
import { useWorkspace } from '../composables/useWorkspace'

const props = defineProps({
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  success: { type: Boolean, default: false },
  // 登录状态失效的说明（为空表示不显示）
  notice: { type: String, default: '' }
})
const emit = defineEmits(['submit'])

// 按钮的四种状态：默认、提交中、登录失败、登录成功
const LABELS = { idle: '登录', loading: '登录中…', failed: '重新登录', success: '登录成功' }
const submitted = ref(false)
const state = computed(() => {
  if (props.success) return 'success'
  if (props.loading) return 'loading'
  if (submitted.value && props.error) return 'failed'
  return 'idle'
})

const year = new Date().getFullYear()      // 页脚的年份
const { loginUser } = useWorkspace()
const username = ref(loginUser.value || '')
const password = ref('')
const showPassword = ref(false)
const usernamePlaceholder = computed(() => (username.value ? '' : '请输入用户名'))

watch(() => props.error, (value) => { if (value) submitted.value = true })

function submit() {
  if (props.loading) return
  submitted.value = true
  showPassword.value = false
  emit('submit', { username: username.value.trim(), password: password.value })
}
</script>

<style scoped>
.login {
  position: relative;
  /* 100dvh 之前的浏览器（Chrome 108 / Firefox 101 起支持）退回 100vh（TASK-11） */
  min-height: 100vh;
  min-height: 100dvh;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--background);
  padding: 24px 16px 64px;
}
/* 点阵：3px 方点、13px 间距，只出现在左右两侧，向中间和上下淡出（纯 CSS，不用图片和脚本） */
.login-dots {
  position: absolute;
  top: 0;
  bottom: 0;
  width: min(440px, 42vw);
  pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='13' height='13'%3E%3Crect width='3' height='3' fill='%23faa44f'/%3E%3C/svg%3E");
  background-size: 13px 13px;
  -webkit-mask-image: radial-gradient(460px 340px at 0% 43%, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.7) 38%, transparent 100%);
  mask-image: radial-gradient(460px 340px at 0% 43%, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.7) 38%, transparent 100%);
}
.login-dots.is-left { left: 0; opacity: 0.62; }
.login-dots.is-right { right: 0; opacity: 0.84; transform: scaleX(-1); }

.login-col {
  position: relative;
  width: 100%;
  max-width: 388px;
  margin-top: -4vh;
}
.login-col :deep(.font-bold) { line-height: 1; }
.login-title {
  margin: 50px 0 0;
  font-size: 24px;
  line-height: 32px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.login-sub {
  margin: 10px 0 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--text-secondary);
}
.login-form { margin-top: 40px; }
.field { margin-bottom: 20px; }
.field .label { margin-bottom: 8px; }
.login-input {
  height: 45px;
  font-size: 14px;
  background: var(--surface);
  border-color: #3A3C42;
  border-radius: 6px;
}
.login-input:focus { border-color: var(--accent); }
.login-error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: -2px 0 16px;
  padding: 9px 12px;
  border: 1px solid rgba(240, 113, 106, 0.35);
  border-radius: 6px;
  background: rgba(240, 113, 106, 0.09);
  color: #F7968F;
  font-size: 13px;
  line-height: 20px;
}
.login-notice { margin: 0 0 20px; }
.login-submit { margin-top: 4px; }
.login-submit[data-state='success'] { background: var(--success); border-color: var(--success); color: #0E1A15; }
.login-submit i { font-size: 17px; }
.login-foot {
  position: absolute;
  left: 28px;
  right: 28px;
  bottom: 20px;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
