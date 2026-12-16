import express from 'express';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const router = express.Router();

/**
 * Runtime 代码目录（在 app/ 共享 volume 内，Claude Code 可直接读写）:
 *   app/shell-runtimes/{routePath}/{platform}.js
 */
const runtimesBase = resolve(__dirname, '../../../app/shell-runtimes');

// GET /api/shell/config
router.get('/api/shell/config', (req, res) => {
  const appUrl = process.env.APP_EXTERNAL_URL || `http://${req.hostname}:${process.env.APP_FRONTEND_PORT || 5174}`;
  const controlUrl = process.env.CONTROL_EXTERNAL_URL || `http://${req.hostname}:${process.env.CONTROL_PORT || 3000}`;
  const debugHost = process.env.SHELL_DEBUG_HOST || '';
  res.json({ success: true, config: { appUrl, controlUrl, debugHost } });
});

/**
 * GET /api/shell/runtime?path=/calculator&platform=win32
 * 返回指定 path + platform 的主进程 runtime 代码和 hash
 */
router.get('/api/shell/runtime', (req, res) => {
  const routePath = req.query.path;
  const platform = req.query.platform || 'win32';

  if (!routePath || typeof routePath !== 'string') {
    return res.status(400).json({ success: false, error: 'path query required' });
  }

  // Normalize: /calculator → calculator
  const normalized = routePath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9_-]/g, '-');
  const filePath = resolve(runtimesBase, normalized, `${platform}.js`);

  // Path traversal check
  if (!filePath.startsWith(runtimesBase)) {
    return res.status(403).json({ success: false, error: 'Access denied' });
  }

  if (!existsSync(filePath)) {
    return res.json({ success: true, exists: false, code: null, hash: null });
  }

  const code = readFileSync(filePath, 'utf-8');
  const hash = createHash('sha256').update(code).digest('hex');
  res.json({ success: true, exists: true, code, hash });
});

/**
 * GET /api/shell/runtime/hash?path=/calculator&platform=win32
 * 仅返回 hash，用于轻量检查是否有变更
 */
router.get('/api/shell/runtime/hash', (req, res) => {
  const routePath = req.query.path;
  const platform = req.query.platform || 'win32';

  if (!routePath || typeof routePath !== 'string') {
    return res.status(400).json({ success: false, error: 'path query required' });
  }

  const normalized = routePath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9_-]/g, '-');
  const filePath = resolve(runtimesBase, normalized, `${platform}.js`);

  if (!filePath.startsWith(runtimesBase) || !existsSync(filePath)) {
    return res.json({ success: true, exists: false, hash: null });
  }

  const code = readFileSync(filePath, 'utf-8');
  const hash = createHash('sha256').update(code).digest('hex');
  res.json({ success: true, exists: true, hash });
});

/**
 * POST /api/shell/logs
 * Electron 壳子上报主进程日志，通过 WebSocket 广播给控制面板
 * Body: { logs: string, routePath?: string, level?: string }
 */
router.post('/api/shell/logs', (req, res) => {
  const { logs, routePath, level } = req.body || {};
  if (!logs) return res.status(400).json({ success: false, error: 'logs required' });

  // 动态 import broadcast 避免循环依赖
  import('../modules/websocket.js').then(({ broadcast }) => {
    broadcast({
      type: 'shell_logs',
      logs: `[Shell${routePath ? ':' + routePath : ''}] ${logs}`,
      routePath,
      level: level || 'info',
    });
  });

  res.json({ success: true });
});

// ==================== Shell 调试机管理 ====================

/**
 * POST /api/shell/debug/register
 * Electron 壳子启动时注册自己为调试机
 * Body: { ip, port, platform, electron }
 */
const debugMachines = new Map();

router.post('/api/shell/debug/register', (req, res) => {
  const { ip, port, platform, electron } = req.body || {};
  if (!ip || !port) return res.status(400).json({ success: false, error: 'ip and port required' });

  const id = `${ip}:${port}`;
  debugMachines.set(id, {
    ip, port, platform, electron,
    registeredAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  });
  console.log(`[Shell] 调试机已注册: ${id} (${platform})`);
  res.json({ success: true, id });
});

/**
 * POST /api/shell/debug/heartbeat
 * 调试机心跳
 */
router.post('/api/shell/debug/heartbeat', (req, res) => {
  const { ip, port } = req.body || {};
  const id = `${ip}:${port}`;
  const machine = debugMachines.get(id);
  if (machine) machine.lastSeen = new Date().toISOString();
  res.json({ success: true });
});

/**
 * GET /api/shell/debug/machines
 * 获取所有已连接的调试机
 */
router.get('/api/shell/debug/machines', (req, res) => {
  // 清理超过 30 秒没心跳的调试机
  const now = Date.now();
  for (const [id, m] of debugMachines) {
    if (now - new Date(m.lastSeen).getTime() > 30000) debugMachines.delete(id);
  }
  res.json({ success: true, machines: Object.fromEntries(debugMachines) });
});

/**
 * GET /api/shell/debug/bridge.js
 * Control 中转 bridge.js，WebSocket 地址指向 control 自身
 */
router.get('/api/shell/debug/bridge.js', (req, res) => {
  // bridge.js 的 WebSocket 连接指向 control（浏览器当前 host），不直连调试机
  const script = `(function(){
  if(window.__SHELL_DEBUG_BRIDGE__)return;
  window.__SHELL_DEBUG_BRIDGE__=true;
  window.__SHELL_ELECTRON__=true;
  window.__SHELL_PLATFORM__='remote-debug';

  var ws,pending={},seq=0;
  var protocol=location.protocol==='https:'?'wss:':'ws:';
  var wsUrl=protocol+'//'+location.host+'/shell-debug-ws';

  function connect(){
    ws=new WebSocket(wsUrl);
    ws.onopen=function(){console.log('[ShellBridge] Connected via control relay')};
    ws.onmessage=function(e){
      try{var m=JSON.parse(e.data);if(m.id&&pending[m.id]){
        if(m.error)pending[m.id].reject(new Error(m.error));
        else pending[m.id].resolve(m.result);
        delete pending[m.id];
      }}catch(x){}
    };
    ws.onclose=function(){setTimeout(connect,3000)};
    ws.onerror=function(){};
  }

  function invoke(method,args){
    return new Promise(function(resolve,reject){
      if(!ws||ws.readyState!==1){reject(new Error('Not connected'));return}
      var id=++seq;
      pending[id]={resolve:resolve,reject:reject};
      ws.send(JSON.stringify({id:id,method:method,args:args}));
      setTimeout(function(){if(pending[id]){pending[id].reject(new Error('Timeout'));delete pending[id]}},30000);
    });
  }

  window.Shell={
    invoke:function(m,a){return invoke(m,a)},
    loadAppUrl:function(u){return invoke('shell:loadAppUrl',u)},
    loadShellUI:function(){return invoke('shell:loadShellUI')},
    reload:function(){return invoke('shell:reload')},
    checkRuntime:function(c,r){return invoke('shell:checkRuntime',[c,r])},
    loadRuntime:function(c,r,code,h){return invoke('shell:loadRuntime',[c,r,code,h])},
    unloadRuntime:function(r){return invoke('shell:unloadRuntime',r)},
    setLogTarget:function(u){return invoke('shell:setLogTarget',u)},
    getPlatform:function(){return invoke('shell:getPlatform')},
    getVersion:function(){return invoke('shell:getVersion')},
    openExternal:function(u){return invoke('shell:openExternal',u)},
  };

  connect();
  console.log('[ShellBridge] Shell bridge loaded - calls relay through control');
})();`;

  res.set('Content-Type', 'application/javascript');
  res.send(script);
});

// shell-debug 路由已移至 shell-debug-middleware（基于 Host 判断）

/**
 * WebSocket 中继：/shell-debug-ws
 * 浏览器 → control WebSocket → 调试机 WebSocket
 * 需要在 index.js 中挂载（Express 不处理 WebSocket upgrade）
 */
export { debugMachines };

export default router;
