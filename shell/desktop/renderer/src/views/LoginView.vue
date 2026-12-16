<template>
  <div class="login-page">
    <div class="login-card">
      <h1 class="title">Self Shell</h1>
      <p class="subtitle">桌面开发终端</p>

      <form @submit.prevent="handleLogin" class="form">
        <div class="field">
          <label>系统地址</label>
          <input
            v-model="systemUrl"
            type="url"
            placeholder="http://localhost:3000"
          />
        </div>

        <div class="field">
          <label>用户名</label>
          <input v-model="username" type="text" placeholder="admin" />
        </div>

        <div class="field">
          <label>密码</label>
          <input v-model="password" type="password" placeholder="password" />
        </div>

        <p v-if="error" class="error">{{ error }}</p>

        <button type="submit" :disabled="loading" class="btn-login">
          {{ loading ? '连接中...' : '连接' }}
        </button>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();

const systemUrl = ref('http://localhost:3000');
const username = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');

onMounted(() => {
  const saved = localStorage.getItem('shell_control_url');
  if (saved) systemUrl.value = saved;
});

async function handleLogin() {
  loading.value = true;
  error.value = '';

  try {
    const controlUrl = systemUrl.value.replace(/\/$/, '');

    // Check if auth is enabled
    const checkRes = await fetch(`${controlUrl}/api/auth/check`);
    const checkData = await checkRes.json();

    let authToken = '';
    if (checkData.authEnabled) {
      const res = await fetch(`${controlUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.value, password: password.value }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Login failed (${res.status})`);
      }
      const loginData = await res.json();
      authToken = loginData.token || '';
    }

    // Get shell config (带 token)
    const configRes = await fetch(`${controlUrl}/api/shell/config`, {
      headers: authToken ? { 'Authorization': `Bearer ${authToken}` } : {},
    });
    const configData = await configRes.json();
    const appUrl = configData.config?.appUrl || controlUrl.replace(':3000', ':5174');

    localStorage.setItem('shell_auth_token', authToken || 'no-auth');
    localStorage.setItem('shell_control_url', controlUrl);
    localStorage.setItem('shell_app_url', appUrl);

    // Enable log reporting & register as debug machine
    if (typeof Shell !== 'undefined') {
      await Shell.setLogTarget(controlUrl);
      await Shell.registerDebug(controlUrl);
    }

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
  padding: 40px;
}

.login-card {
  width: 100%;
  max-width: 400px;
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
  padding: 10px 12px;
  border: 1px solid #ddd;
  border-radius: 6px;
  font-size: 14px;
  outline: none;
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
  padding: 12px;
  background: #1a1a1a;
  color: #fff;
  border: none;
  border-radius: 6px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  margin-top: 8px;
}

.btn-login:disabled {
  opacity: 0.5;
}

.btn-login:hover:not(:disabled) {
  background: #333;
}
</style>
