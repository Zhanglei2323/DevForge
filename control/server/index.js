import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { resolve as pathResolve, dirname } from 'path';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { setupWebSocket, broadcast, getClientCount } from './modules/websocket.js';
import { getAppLogsSince, getControlLogsSince } from './modules/process.js';
import { startHeartbeatChecker } from './modules/heartbeat.js';
import { initGitRepo } from './modules/git.js';
import { authMiddleware, hasValidSession, isAuthEnabled, parseCookie, isAllowedOrigin } from './modules/auth.js';
import { initLlmConfig, isLlmConfigured } from './modules/llm.js';
import { exportProxyMiddleware } from './modules/export.js';
// TASK-05（DevForge）：数据库扩展与启动恢复
import { ensureSchema } from './modules/db-extensions.js';
import { migrateLegacyConfig, getProfile as getModelProfileById } from './modules/model-profiles.js';
// TASK-12 追加：“OpenAI 兼容接口”的模型配置要用到的协议转换网关（只监听容器内的 127.0.0.1）
import { startOpenAICompatGateway } from './modules/openai-compat-gateway.js';
import { startTaskCenter } from './modules/task-center.js';
import { migrateLegacyProtection } from './modules/page-access.js';
import { recoverPublishRecords } from './modules/publish.js';

// 路由模块
import authRoutes from './routes/auth.routes.js';
import settingsRoutes from './routes/settings.routes.js';
import conversationsRoutes from './routes/conversations.routes.js';
import pagesRoutes from './routes/pages.routes.js';
import skillsRoutes from './routes/skills.routes.js';
import uiStylesRoutes from './routes/ui-styles.routes.js';
import gitRoutes from './routes/git.routes.js';
import appRoutes from './routes/app.routes.js';
import filesRoutes from './routes/files.routes.js';
import canvasRoutes from './routes/canvas.routes.js';
import exportRoutes from './routes/export.routes.js';
import shellRoutes, { debugMachines } from './routes/shell.routes.js';
import cocreateRoutes from './routes/cocreate.routes.js';
// TASK-05（DevForge）：项目、会话管理、多模型配置、任务中心
import appProjectsRoutes from './routes/app-projects.routes.js';
import conversationManagerRoutes from './routes/conversation-manager.routes.js';
import modelProfilesRoutes from './routes/model-profiles.routes.js';
import tasksRoutes from './routes/tasks.routes.js';
import pageAccessRoutes from './routes/page-access.routes.js';
import publishRoutes from './routes/publish.routes.js';
import appRemovalRoutes from './routes/app-removal.routes.js';   // 彻底删除应用（TASK-11-FINAL；只新增接口）
import { WebSocketServer as ShellWss, WebSocket } from 'ws';

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = express();
const server = createServer(app);
const PORT = 3000;

app.use(cors());

// ==================== Shell 调试域名代理 ====================
// 配置: SHELL_DEBUG_HOST=ssdebug.webweb.space
// 该域名的所有请求代理到 app 容器，HTML 注入 bridge.js
import { debugMachines as _debugMachines } from './routes/shell.routes.js';

const SHELL_DEBUG_HOST = process.env.SHELL_DEBUG_HOST || '';
const APP_INTERNAL = `http://${process.env.APP_CONTAINER_NAME || 'digital-avatar-app-dev'}:5174`;

app.use(async (req, res, next) => {
  const host = req.hostname;
  if (!SHELL_DEBUG_HOST || host !== SHELL_DEBUG_HOST) return next();

  // shell debug 专用 API 走 control 后端
  if (req.path.startsWith('/api/shell/')) return next();

  // 伪造 auth 响应——debug 域名跳过 app 鉴权
  if (req.path === '/api/auth/check') {
    return res.json({ success: true, authEnabled: false });
  }
  if (req.path === '/api/auth/login') {
    return res.json({ success: true });
  }
  if (req.path.startsWith('/api/pwa/') || req.path === '/manifest.json') {
    return res.json({});
  }

  // WebSocket upgrade 不在这里处理
  if (req.headers.upgrade) return next();

  try {
    const response = await fetch(`${APP_INTERNAL}${req.path}`);
    const contentType = response.headers.get('content-type') || '';

    if (!contentType.includes('text/html')) {
      res.set('Content-Type', contentType);
      res.status(response.status);
      res.send(Buffer.from(await response.arrayBuffer()));
      return;
    }

    // HTML → 注入 bridge.js + auth 绕过脚本
    let html = await response.text();
    const inject = `<script>
// Debug 模式：拦截 fetch，阻止 auth 相关请求超时或触发登录
(function(){
  var origFetch = window.fetch;
  window.fetch = function(url, opts) {
    var u = (typeof url === 'string') ? url : url?.url || '';
    // 拦截硬编码的 :3000 端口请求
    if (u.includes(':3000/api/')) {
      return Promise.resolve(new Response(JSON.stringify({success:true})));
    }
    // 阻止 401 触发登录框
    return origFetch.apply(this, arguments).then(function(res) {
      if (res.status === 401 && u.includes('/api/auth/')) {
        return new Response(JSON.stringify({success:true, authEnabled:false}), {status:200, headers:{'Content-Type':'application/json'}});
      }
      return res;
    });
  };
})();
</script>
<script src="/api/shell/debug/bridge.js"></script>`;
    if (html.includes('<head>')) {
      html = html.replace('<head>', `<head>\n${inject}`);
    } else {
      html = inject + '\n' + html;
    }

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    res.status(502).send(`Proxy error: ${err.message}`);
  }
});

// 导出容器反向代理（必须在 json 解析和 auth 之前，直接转发原始请求）
app.use(exportProxyMiddleware);

// ==================== TASK-05：数据库扩展与启动恢复 ====================
// 新表、新字段都是"只增不改"，可重复执行；原有建表与迁移语句仍在 modules/sqlite.js。
// 扩展失败时不阻止服务启动：新增功能不可用，原有功能照常
try {
  ensureSchema();
} catch (e) {
  console.error('[DB] TASK-05 结构扩展失败（项目 / 会话管理 / 多模型 / 任务中心暂不可用，原有功能不受影响）:', e.message);
}
try {
  migrateLegacyConfig();
} catch (e) {
  console.error('[ModelProfiles] 迁移原有模型配置失败:', e.message);
}
try {
  startTaskCenter();
} catch (e) {
  console.error('[TaskCenter] 启动失败:', e.message);
}
// 升级前依靠控制台登录保护的应用：先锁住，等用户在控制台设置访问密码或明确关闭保护（只执行一次）
try {
  migrateLegacyProtection();
} catch (e) {
  console.error('[PageAccess] 升级处理失败:', e.message);
}
// 上次运行时没等到结果的发布记录：补判一次（异步，不耽误启动）
recoverPublishRecords().catch(e => console.error('[Publish] 补判发布记录失败:', e.message));
// “OpenAI 兼容接口”的协议转换网关：只监听容器内的 127.0.0.1，不发布端口。启动失败只影响选用这类提供方的模型配置
try {
  startOpenAICompatGateway({ getProfile: getModelProfileById });
} catch (e) {
  console.error('[OpenAICompat] 协议转换网关启动失败（“OpenAI 兼容接口”的模型配置暂不可用，其余不受影响）:', e.message);
}

app.use(express.json({ limit: '2mb' }));
app.use(authMiddleware);

setupWebSocket(server);

// ==================== Shell 调试 WebSocket 中继 ====================
// 浏览器 ws://control/shell-debug-ws → control → ws://调试机:9333
const shellDebugWss = new ShellWss({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  if (req.url === '/shell-debug-ws') {
    // 中继只对已登录的连接开放（Cookie 或 Authorization: Bearer），判断方式与 HTTP 接口一致；中继本身不变
    // S9 收尾：靠 Cookie 登录的连接还必须来自控制台页面自己（同一个站点下的应用页面也能带着 Cookie 连上来）
    if (isAuthEnabled() && (!hasValidSession(req.headers) || (parseCookie(req.headers) && !isAllowedOrigin(req.headers)))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    shellDebugWss.handleUpgrade(req, socket, head, (ws) => {
      shellDebugWss.emit('connection', ws, req);
    });
  }
  // 其他路径的 upgrade 由 setupWebSocket 内部的 wss 处理（它自己监听了 server 的 upgrade）
});

shellDebugWss.on('connection', (browserWs) => {
  const machine = [...debugMachines.values()][0];
  if (!machine) {
    browserWs.close(4003, 'No debug machine available');
    return;
  }

  // 连接到调试机
  const targetWs = new WebSocket(`ws://${machine.ip}:${machine.port}`);

  targetWs.on('open', () => {
    console.log('[ShellRelay] 浏览器 ↔ 调试机 中继已建立');
  });

  // 双向转发消息
  browserWs.on('message', (data) => {
    if (targetWs.readyState === WebSocket.OPEN) targetWs.send(data);
  });
  targetWs.on('message', (data) => {
    if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data);
  });

  // 任一端断开则关闭另一端
  browserWs.on('close', () => targetWs.close());
  browserWs.on('error', () => targetWs.close());
  targetWs.on('close', () => browserWs.close());
  targetWs.on('error', () => browserWs.close());
});

// 挂载所有路由
app.use(authRoutes);
app.use(settingsRoutes);
app.use(appProjectsRoutes);
app.use(conversationManagerRoutes);
app.use(conversationsRoutes);
app.use(modelProfilesRoutes);
app.use(tasksRoutes);
app.use(pageAccessRoutes);
app.use(publishRoutes);
app.use(appRemovalRoutes);
app.use(pagesRoutes);
app.use(skillsRoutes);
app.use(uiStylesRoutes);
app.use(gitRoutes);
app.use(appRoutes);
app.use(filesRoutes);
app.use(canvasRoutes);
app.use(exportRoutes);
app.use(shellRoutes);
app.use(cocreateRoutes);

// ==================== 日志流推送 ====================

let logStreamInterval = null;
function startLogStreaming() {
  if (logStreamInterval) return;
  logStreamInterval = setInterval(async () => {
    if (getClientCount() === 0) return;
    try {
      const [appLogs, controlLogs] = await Promise.all([
        getAppLogsSince(4),
        getControlLogsSince(4)
      ]);
      if (appLogs) broadcast({ type: 'app_logs', logs: appLogs });
      if (controlLogs) broadcast({ type: 'control_logs', logs: controlLogs });
    } catch {}
  }, 3000);
}

// ==================== 静态文件服务（生产模式） ====================

const distPath = pathResolve(__dirname, '../frontend/dist');
if (existsSync(distPath)) {
  app.use(express.static(distPath));
  // SPA fallback: 非 API 路由返回 index.html
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api/')) {
      res.sendFile(pathResolve(distPath, 'index.html'));
    }
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Control Server] http://localhost:${PORT}`);
  console.log(`[Control Server] WebSocket 已启动`);

  try { startHeartbeatChecker(); }
  catch (e) { console.warn('[Server] 心跳检测未启动（Supabase 未配置）'); }

  startLogStreaming();

  // 初始化 Git 仓库（应用代码版本管理）
  initGitRepo().catch(e => console.warn('[Server] Git 初始化失败:', e.message));

  // 如果设置了环境变量 LLM_API_KEY，且 DB 中尚无配置，则自动写入
  if (process.env.LLM_API_KEY) {
    initLlmConfig(
      process.env.LLM_API_KEY,
      process.env.LLM_MODEL || 'google/gemini-2.5-flash'
    );
  }
  console.log(`[LLM] 二次结构化处理: ${isLlmConfigured() ? '已启用' : '未配置（可在设置中添加）'}`);
});
