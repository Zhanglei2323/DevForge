<template>
  <div class="login-page">
    <div class="login-card">
      <h1 class="title">Self Shell</h1>
      <p class="subtitle">连接到你的 self-system</p>

      <form @submit.prevent="handleLogin" class="form">
        <div class="field">
          <label>系统地址</label>
          <input
            v-model="systemUrl"
            type="url"
            placeholder="http://192.168.1.100:3000"
            required
          />
        </div>

        <div class="field">
          <label>用户名</label>
          <input
            v-model="username"
            type="text"
            placeholder="admin"
            required
            autocomplete="username"
          />
        </div>

        <div class="field">
          <label>密码</label>
          <input
            v-model="password"
            type="password"
            placeholder="password"
            required
            autocomplete="current-password"
          />
        </div>

        <p v-if="error" class="error">{{ error }}</p>

        <button type="submit" :disabled="loading" class="btn-login">
          {{ loading ? '连接中...' : '登录' }}
        </button>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useShellState } from '../composables/useShellState';

const router = useRouter();
const { setAuth, persistedState } = useShellState();

const systemUrl = ref('');
const username = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');

onMounted(() => {
  // Restore last used system URL
  if (persistedState.controlUrl) {
    systemUrl.value = persistedState.controlUrl;
  }
});

async function handleLogin() {
  loading.value = true;
  error.value = '';

  try {
    const controlUrl = systemUrl.value.replace(/\/$/, '');

    // Check if auth is enabled
    const checkRes = await fetch(`${controlUrl}/api/auth/check`);
    const checkData = await checkRes.json();

    if (checkData.authEnabled) {
      const res = await fetch(`${controlUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.value,
          password: password.value,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Login failed (${res.status})`);
      }
    }

    // Get shell config (app URL, etc.)
    const configRes = await fetch(`${controlUrl}/api/shell/config`);
    const configData = await configRes.json();

    const appUrl = configData.config?.appUrl || controlUrl.replace(':3000', ':5174');

    // Extract auth token from cookie or response
    const loginData = await res.json().catch(() => ({}));
    const token = loginData.token || 'session-cookie';

    await setAuth(token, controlUrl, appUrl);
    router.replace('/picker');
  } catch (err: any) {
    error.value = err.message || '连接失败';
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 20px;
}

.login-card {
  width: 100%;
  max-width: 380px;
}

.title {
  font-size: 28px;
  font-weight: 700;
  text-align: center;
  margin-bottom: 4px;
}

.subtitle {
  text-align: center;
  color: #666;
  margin-bottom: 32px;
  font-size: 14px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field label {
  font-size: 13px;
  font-weight: 500;
  color: #555;
}

.field input {
  padding: 12px 14px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-size: 16px;
  outline: none;
  transition: border-color 0.2s;
  background: #fff;
}

.field input:focus {
  border-color: #333;
}

.error {
  color: #e53e3e;
  font-size: 13px;
  text-align: center;
}

.btn-login {
  padding: 14px;
  background: #1a1a1a;
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  margin-top: 8px;
}

.btn-login:disabled {
  opacity: 0.5;
}

.btn-login:active {
  opacity: 0.8;
}
</style>
