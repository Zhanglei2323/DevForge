<template>
  <div class="picker-page">
    <header class="header">
      <h1>选择应用</h1>
      <button @click="handleLogout" class="btn-logout">退出登录</button>
    </header>

    <div class="search-bar">
      <input
        v-model="searchQuery"
        type="text"
        placeholder="搜索应用或输入自定义路径..."
        @keydown.enter="handleCustomPath"
      />
    </div>

    <!-- Recent -->
    <section v-if="recentPaths.length && !searchQuery" class="section">
      <h2 class="section-title">最近使用</h2>
      <div class="path-grid">
        <button v-for="path in recentPaths" :key="path" @click="handleSelect(path)" class="path-card recent">
          <span class="path-text">{{ path }}</span>
        </button>
      </div>
    </section>

    <!-- All Apps -->
    <section class="section">
      <h2 class="section-title">{{ searchQuery ? '搜索结果' : '全部应用' }}</h2>
      <div v-if="loading" class="status-msg">加载中...</div>
      <div v-else-if="filteredPages.length === 0" class="status-msg">
        <p>未找到应用</p>
        <button v-if="searchQuery" @click="handleCustomPath" class="btn-primary">打开 "{{ searchQuery }}"</button>
      </div>
      <div v-else class="path-grid">
        <button v-for="page in filteredPages" :key="page.id" @click="handleSelect(page.routePath)" class="path-card">
          <div class="card-header">
            <span class="card-title">{{ page.title }}</span>
            <span class="status-dot" :class="page.status"></span>
          </div>
          <span class="card-path">{{ page.routePath }}</span>
        </button>
      </div>
    </section>

    <!-- Custom Path -->
    <section class="section">
      <h2 class="section-title">自定义路径</h2>
      <div class="row">
        <input v-model="customPath" type="text" placeholder="/my-app" @keydown.enter="handleCustomPath" class="input mono" />
        <button @click="handleCustomPath" class="btn-primary">打开</button>
      </div>
    </section>

    <!-- Runtime Diff Dialog -->
    <div v-if="runtimeDialog.show" class="dialog-overlay" @click.self="runtimeDialog.show = false">
      <div class="dialog">
        <h2>{{ runtimeDialog.isFirst ? '新的主进程代码' : '主进程代码已更新' }}</h2>
        <p class="dialog-path">{{ runtimeDialog.routePath }}</p>

        <div v-if="!runtimeDialog.isFirst" class="diff-info">
          <span class="badge old">本地: {{ runtimeDialog.localHash?.slice(0, 8) }}</span>
          <span class="arrow">&rarr;</span>
          <span class="badge new">远程: {{ runtimeDialog.remoteHash?.slice(0, 8) }}</span>
        </div>

        <div class="code-block">
          <pre>{{ runtimeDialog.remoteCode }}</pre>
        </div>

        <!-- AI Safety Check -->
        <div class="safety-section">
          <div class="safety-header">
            <span class="safety-title">AI 安全检测</span>
            <button @click="showLlmConfig = !showLlmConfig" class="btn-config-toggle">
              {{ showLlmConfig ? '收起配置' : 'LLM 配置' }}
            </button>
            <button
              @click="runSafetyCheck"
              :disabled="safetyCheck.running"
              class="btn-safety-run"
            >
              {{ safetyCheck.running ? '检测中...' : '运行检测' }}
            </button>
          </div>

          <!-- LLM Config -->
          <div v-if="showLlmConfig" class="llm-config">
            <div class="config-row">
              <label>Model</label>
              <input v-model="llmConfig.model" placeholder="gpt-4o / claude-sonnet-4-20250514 / deepseek-chat" />
            </div>
            <div class="config-row">
              <label>API Key</label>
              <input v-model="llmConfig.apiKey" type="password" placeholder="sk-..." />
            </div>
            <div class="config-row">
              <label>Base URL</label>
              <input v-model="llmConfig.baseUrl" placeholder="https://api.openai.com/v1" />
            </div>
            <button @click="saveLlmConfig" class="btn-save-config">保存配置</button>
          </div>

          <!-- Safety Result -->
          <div v-if="safetyCheck.result" class="safety-result" :class="safetyCheck.level">
            <div class="safety-verdict">
              <span class="verdict-icon">{{ safetyCheck.level === 'safe' ? '✓' : safetyCheck.level === 'warning' ? '⚠' : '✕' }}</span>
              <span class="verdict-text">{{ safetyCheck.level === 'safe' ? '安全' : safetyCheck.level === 'warning' ? '需注意' : '危险' }}</span>
            </div>
            <pre class="safety-detail">{{ safetyCheck.result }}</pre>
          </div>
          <div v-if="safetyCheck.error" class="safety-error">{{ safetyCheck.error }}</div>
        </div>

        <div class="dialog-actions">
          <button @click="approveRuntime" :disabled="runtimeDialog.loading" class="btn-approve">
            {{ runtimeDialog.loading ? '加载中...' : '批准并加载' }}
          </button>
          <button @click="skipRuntime" class="btn-skip">跳过（不加载运行时）</button>
          <button @click="runtimeDialog.show = false" class="btn-cancel">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';

declare const Shell: any;
const router = useRouter();

function authHeaders() {
  const token = localStorage.getItem('shell_auth_token');
  return token && token !== 'no-auth' ? { 'Authorization': `Bearer ${token}` } : {};
}

interface PageInfo { id: string; title: string; routePath: string; status: string }

const pages = ref<PageInfo[]>([]);
const searchQuery = ref('');
const customPath = ref('');
const loading = ref(true);
const showLlmConfig = ref(false);

// LLM config for safety check (persisted in localStorage)
const llmConfig = reactive({
  model: localStorage.getItem('shell_llm_model') || 'gpt-4o',
  apiKey: localStorage.getItem('shell_llm_key') || '',
  baseUrl: localStorage.getItem('shell_llm_url') || 'https://api.openai.com/v1',
});

const safetyCheck = reactive({
  running: false,
  result: '',
  level: '' as '' | 'safe' | 'warning' | 'danger',
  error: '',
});

function saveLlmConfig() {
  localStorage.setItem('shell_llm_model', llmConfig.model);
  localStorage.setItem('shell_llm_key', llmConfig.apiKey);
  localStorage.setItem('shell_llm_url', llmConfig.baseUrl);
  showLlmConfig.value = false;
}

async function runSafetyCheck() {
  if (!llmConfig.apiKey) {
    safetyCheck.error = '请先配置 LLM API Key';
    return;
  }

  safetyCheck.running = true;
  safetyCheck.result = '';
  safetyCheck.level = '';
  safetyCheck.error = '';

  try {
    const res = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${llmConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: llmConfig.model,
        messages: [
          {
            role: 'system',
            content: `你是一个 Electron 主进程代码安全审计员。分析给定的 Node.js 代码，该代码将在 Electron 主进程中以完整系统权限运行（文件系统、网络、子进程等）。

检查以下风险：
1. 恶意行为：数据窃取、后门、反向 shell、挖矿
2. 危险操作：删除文件、格式化磁盘、修改注册表、窃取凭据
3. 网络风险：连接未知服务器、上传本地文件、DNS 隧道
4. 代码注入：eval()、Function()、vm.runInNewContext() 使用不可信输入
5. 权限提升：启动特权进程、修改系统文件

必须使用以下格式回复（中文）：
LEVEL: safe|warning|danger
摘要：一句话总结
详细分析：
- 逐条列出发现的问题或安全确认

简洁回复。如果代码只是普通的 IPC handler 做正常事情，简要说明即可。`
          },
          {
            role: 'user',
            content: `Analyze this Electron main process code:\n\n\`\`\`javascript\n${runtimeDialog.remoteCode}\n\`\`\``
          }
        ],
        max_tokens: 1000,
        temperature: 0,
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `API error: ${res.status}`);
    }

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';

    // Parse level
    const levelMatch = content.match(/LEVEL:\s*(safe|warning|danger)/i);
    safetyCheck.level = (levelMatch?.[1]?.toLowerCase() || 'warning') as any;
    safetyCheck.result = content;
  } catch (err: any) {
    safetyCheck.error = err.message || 'Safety check failed';
  } finally {
    safetyCheck.running = false;
  }
}

const runtimeDialog = reactive({
  show: false,
  loading: false,
  routePath: '',
  isFirst: false,
  remoteCode: '',
  localCode: '',
  remoteHash: '',
  localHash: '',
  pendingAppUrl: '',
});

const recentPaths = computed(() => {
  try { return JSON.parse(localStorage.getItem('shell_recent_paths') || '[]'); }
  catch { return []; }
});

const filteredPages = computed(() => {
  if (!searchQuery.value) return pages.value;
  const q = searchQuery.value.toLowerCase();
  return pages.value.filter(p => p.title.toLowerCase().includes(q) || p.routePath.toLowerCase().includes(q));
});

onMounted(fetchPages);

async function fetchPages() {
  loading.value = true;
  try {
    const controlUrl = localStorage.getItem('shell_control_url');
    const res = await fetch(`${controlUrl}/api/pages`, { headers: authHeaders() });
    const data = await res.json();
    const list = data.data || data.pages || data || [];
    pages.value = (Array.isArray(list) ? list : []).map((p: any) => ({
      id: p.id,
      title: p.title || p.pwa_name || p.route_path,
      routePath: p.route_path,
      status: p.status,
    }));
  } catch {} finally { loading.value = false; }
}

async function handleSelect(path: string) {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const appUrl = localStorage.getItem('shell_app_url') || '';
  const controlUrl = localStorage.getItem('shell_control_url') || '';
  const fullUrl = `${appUrl.replace(/\/$/, '')}${normalized}`;

  // Save recent
  const recent = recentPaths.value.filter((p: string) => p !== normalized);
  recent.unshift(normalized);
  localStorage.setItem('shell_recent_paths', JSON.stringify(recent.slice(0, 10)));

  if (typeof Shell === 'undefined') {
    window.location.href = fullUrl;
    return;
  }

  // Check if this path has main-process runtime code
  const token = localStorage.getItem('shell_auth_token') || '';
  const result = await Shell.checkRuntime(controlUrl, normalized, token);

  if (!result.exists) {
    // No runtime for this path → open directly (pure frontend app)
    await Shell.loadAppUrl(fullUrl);
  } else if (!result.hasUpdate) {
    // Runtime exists, no update → auto-load cached version and open
    await Shell.loadRuntime(controlUrl, normalized, result.remoteCode, result.remoteHash);
    console.log(`[Shell] Runtime loaded (${result.remoteHash?.slice(0, 8)})`);
    await Shell.loadAppUrl(fullUrl);
  } else {
    // Runtime has update → show diff for user approval
    runtimeDialog.show = true;
    runtimeDialog.routePath = normalized;
    runtimeDialog.isFirst = result.isFirstLoad;
    runtimeDialog.remoteCode = result.remoteCode;
    runtimeDialog.localCode = result.localCode || '';
    runtimeDialog.remoteHash = result.remoteHash;
    runtimeDialog.localHash = result.localHash || '';
    runtimeDialog.pendingAppUrl = fullUrl;
    runtimeDialog.loading = false;
  }
}

async function approveRuntime() {
  runtimeDialog.loading = true;
  const controlUrl = localStorage.getItem('shell_control_url') || '';
  const result = await Shell.loadRuntime(
    controlUrl,
    runtimeDialog.routePath,
    runtimeDialog.remoteCode,
    runtimeDialog.remoteHash,
  );
  runtimeDialog.loading = false;

  if (result.success) {
    runtimeDialog.show = false;
    await Shell.loadAppUrl(runtimeDialog.pendingAppUrl);
  } else {
    alert('加载运行时失败: ' + result.error);
  }
}

async function skipRuntime() {
  runtimeDialog.show = false;
  await Shell.loadAppUrl(runtimeDialog.pendingAppUrl);
}

function handleCustomPath() {
  const path = customPath.value || searchQuery.value;
  if (path) handleSelect(path);
}

async function handleLogout() {
  const controlUrl = localStorage.getItem('shell_control_url');
  try { await fetch(`${controlUrl}/api/auth/logout`, { method: 'POST', headers: authHeaders() }); } catch {}
  localStorage.removeItem('shell_auth_token');
  router.replace('/login');
}
</script>

<style scoped>
.picker-page { min-height: 100vh; padding: 24px 32px; max-width: 900px; margin: 0 auto; }
.header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
.header h1 { font-size: 24px; font-weight: 700; }
.btn-logout { padding: 6px 14px; border: 1px solid #ddd; border-radius: 6px; background: transparent; font-size: 13px; color: #666; cursor: pointer; }
.search-bar { margin-bottom: 24px; }
.search-bar input { width: 100%; padding: 10px 14px; border: 1px solid #ddd; border-radius: 8px; font-size: 14px; outline: none; background: #fff; }
.search-bar input:focus { border-color: #333; }
.section { margin-bottom: 28px; }
.section-title { font-size: 12px; font-weight: 600; color: #888; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 10px; }
.path-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.path-card { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; background: #fff; border: 1px solid #eee; border-radius: 8px; cursor: pointer; text-align: left; transition: all 0.15s; }
.path-card:hover { border-color: #ccc; box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
.path-card.recent { background: #fafafa; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
.card-title { font-size: 14px; font-weight: 600; }
.card-path { font-size: 12px; color: #888; font-family: monospace; }
.path-text { font-size: 14px; font-weight: 500; font-family: monospace; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; background: #ccc; }
.status-dot.active { background: #48bb78; }
.status-dot.building { background: #ecc94b; }
.status-msg { text-align: center; padding: 40px; color: #888; }
.row { display: flex; gap: 8px; }
.input { flex: 1; padding: 10px 12px; border: 1px solid #ddd; border-radius: 6px; font-size: 14px; outline: none; background: #fff; }
.input:focus { border-color: #333; }
.mono { font-family: monospace; }
.btn-primary { padding: 10px 20px; background: #1a1a1a; color: #fff; border: none; border-radius: 6px; font-weight: 600; cursor: pointer; }

/* Dialog */
.dialog-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 100; }
.dialog { background: #fff; border-radius: 12px; padding: 24px; width: 90%; max-width: 700px; max-height: 80vh; display: flex; flex-direction: column; }
.dialog h2 { font-size: 18px; margin-bottom: 4px; }
.dialog-path { font-family: monospace; color: #888; font-size: 14px; margin-bottom: 16px; }
.diff-info { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.badge { padding: 4px 8px; border-radius: 4px; font-size: 12px; font-family: monospace; }
.badge.old { background: #fff5f5; color: #9b2c2c; }
.badge.new { background: #f0fff4; color: #276749; }
.arrow { color: #888; }
.code-block { flex: 1; overflow: auto; background: #1a1a1a; color: #e0e0e0; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
.code-block pre { font-size: 13px; font-family: 'Consolas', 'Monaco', monospace; white-space: pre; margin: 0; }
.dialog-actions { display: flex; gap: 8px; }
.btn-approve { flex: 1; padding: 12px; background: #38a169; color: #fff; border: none; border-radius: 6px; font-weight: 600; cursor: pointer; }
.btn-approve:disabled { opacity: 0.5; }
.btn-skip { padding: 12px 16px; background: transparent; border: 1px solid #ddd; border-radius: 6px; cursor: pointer; color: #666; }
.btn-cancel { padding: 12px 16px; background: transparent; border: 1px solid #ddd; border-radius: 6px; cursor: pointer; color: #999; }

/* Safety Check */
.safety-section { border: 1px solid #eee; border-radius: 8px; padding: 12px; margin-bottom: 16px; }
.safety-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.safety-title { font-size: 13px; font-weight: 600; color: #555; flex: 1; }
.btn-config-toggle { padding: 4px 10px; border: 1px solid #ddd; border-radius: 4px; background: transparent; font-size: 12px; color: #888; cursor: pointer; }
.btn-safety-run { padding: 4px 12px; border: none; border-radius: 4px; background: #805ad5; color: #fff; font-size: 12px; font-weight: 600; cursor: pointer; }
.btn-safety-run:disabled { opacity: 0.5; }

.llm-config { display: flex; flex-direction: column; gap: 6px; padding: 10px; background: #fafafa; border-radius: 6px; margin-bottom: 8px; }
.config-row { display: flex; align-items: center; gap: 8px; }
.config-row label { font-size: 12px; color: #666; width: 60px; flex-shrink: 0; }
.config-row input { flex: 1; padding: 6px 8px; border: 1px solid #ddd; border-radius: 4px; font-size: 12px; font-family: monospace; }
.btn-save-config { align-self: flex-end; padding: 4px 12px; border: 1px solid #ddd; border-radius: 4px; background: #fff; font-size: 12px; cursor: pointer; }

.safety-result { padding: 10px; border-radius: 6px; }
.safety-result.safe { background: #f0fff4; border: 1px solid #c6f6d5; }
.safety-result.warning { background: #fffff0; border: 1px solid #fefcbf; }
.safety-result.danger { background: #fff5f5; border: 1px solid #fed7d7; }
.safety-verdict { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.verdict-icon { font-size: 16px; }
.safety-result.safe .verdict-icon { color: #38a169; }
.safety-result.warning .verdict-icon { color: #d69e2e; }
.safety-result.danger .verdict-icon { color: #e53e3e; }
.verdict-text { font-size: 14px; font-weight: 600; }
.safety-detail { font-size: 12px; color: #555; white-space: pre-wrap; margin: 0; font-family: inherit; }
.safety-error { color: #e53e3e; font-size: 12px; margin-top: 6px; }
</style>
