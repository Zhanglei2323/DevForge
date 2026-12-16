import { createServer, IncomingMessage, ServerResponse } from 'http';
import { ipcMain } from 'electron';
import { WebSocketServer, WebSocket } from 'ws';

const DEBUG_PORT = 9333;

/**
 * 调试服务：暴露两个能力
 *
 * 1. HTTP 代理：访问 http://{ip}:9333/proxy?url=http://localhost:53781/file-reader
 *    → 返回应用页面 HTML，并自动注入 Shell 桥接脚本
 *
 * 2. WebSocket 桥接：浏览器中的 Shell.invoke() 通过 WS 转发到 Electron 主进程执行
 */
export function startDebugServer() {
  const server = createServer(handleHttp);
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    console.log('[DebugServer] 浏览器调试连接已建立');

    ws.on('message', async (raw) => {
      let id: number | undefined;
      try {
        const msg = JSON.parse(raw.toString());
        id = msg.id;
        const { method, args } = msg;

        // 通过 Electron 内部 API 调用已注册的 ipcMain.handle handler
        const handlers = (ipcMain as any)._invokeHandlers;
        if (!handlers || !handlers.has(method)) {
          ws.send(JSON.stringify({ id, error: `No handler: ${method}` }));
          return;
        }

        const handler = handlers.get(method);
        const fakeEvent = { sender: null, senderFrame: null, processId: 0, frameId: 0 };
        const result = await handler(fakeEvent, ...(Array.isArray(args) ? args : args != null ? [args] : []));
        ws.send(JSON.stringify({ id, result }));
      } catch (err: any) {
        ws.send(JSON.stringify({ id, error: err.message }));
      }
    });

    ws.on('close', () => console.log('[DebugServer] 调试连接断开'));
  });

  server.listen(DEBUG_PORT, '0.0.0.0', () => {
    const ip = getLocalIP();
    console.log(`[DebugServer] 调试服务: http://${ip}:${DEBUG_PORT}`);
    console.log(`[DebugServer] 代理访问: http://${ip}:${DEBUG_PORT}/proxy?url={应用URL}`);
  });
}

/**
 * HTTP 请求处理
 */
async function handleHttp(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // GET / → 状态信息
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'running',
      platform: process.platform,
      electron: process.versions.electron,
      ip: getLocalIP(),
      port: DEBUG_PORT,
    }));
    return;
  }

  // GET /bridge.js → 桥接脚本（手动注入用）
  if (url.pathname === '/bridge.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end(buildBridgeScript());
    return;
  }

  // GET /proxy?url=xxx → 代理应用页面并注入桥接脚本
  if (url.pathname === '/proxy') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'url parameter required' }));
      return;
    }
    await proxyAndInject(targetUrl, req, res);
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
}

/**
 * 代理目标页面，在 </head> 前注入桥接脚本
 */
async function proxyAndInject(targetUrl: string, _req: IncomingMessage, res: ServerResponse) {
  try {
    const response = await fetch(targetUrl);
    const contentType = response.headers.get('content-type') || '';

    // 非 HTML → 直接透传（CSS, JS, 图片等）
    if (!contentType.includes('text/html')) {
      res.writeHead(response.status, { 'Content-Type': contentType });
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(buffer);
      return;
    }

    let html = await response.text();

    // 注入桥接脚本到 <head> 末尾
    const bridgeTag = `<script src="http://${getLocalIP()}:${DEBUG_PORT}/bridge.js"></script>`;
    if (html.includes('</head>')) {
      html = html.replace('</head>', `${bridgeTag}\n</head>`);
    } else {
      html = bridgeTag + '\n' + html;
    }

    // 重写页面内的相对路径资源指向原始服务器
    const origin = new URL(targetUrl).origin;
    html = html.replace(/(href|src|action)="\/(?!\/)/g, `$1="${origin}/`);

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (err: any) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Proxy failed: ${err.message}` }));
  }
}

/**
 * 浏览器端桥接脚本
 * 创建 window.Shell，所有调用通过 WebSocket 转发到 Electron 主进程
 */
function buildBridgeScript(): string {
  const ip = getLocalIP();
  return `(function(){
  if(window.__SHELL_DEBUG_BRIDGE__)return;
  window.__SHELL_DEBUG_BRIDGE__=true;
  window.__SHELL_ELECTRON__=true;
  window.__SHELL_PLATFORM__='remote-debug';

  var ws,pending={},seq=0,wsUrl='ws://${ip}:${DEBUG_PORT}';

  function connect(){
    ws=new WebSocket(wsUrl);
    ws.onopen=function(){console.log('[ShellBridge] Connected to Electron at '+wsUrl)};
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
  console.log('[ShellBridge] Shell bridge loaded - calls forward to remote Electron');
})();`;
}

function setCors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

let heartbeatTimer: any = null;

/**
 * 注册到 control 后端并保持心跳
 */
export function registerToControl(controlUrl: string) {
  if (heartbeatTimer) clearInterval(heartbeatTimer);

  const ip = getLocalIP();
  const body = {
    ip,
    port: DEBUG_PORT,
    platform: process.platform,
    electron: process.versions.electron,
  };

  const doRegister = () => {
    fetch(`${controlUrl}/api/shell/debug/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(() => {
      console.log(`[DebugServer] 已注册到 ${controlUrl} (${ip}:${DEBUG_PORT})`);
    }).catch((err: any) => {
      console.error(`[DebugServer] 注册失败: ${err.message}`);
    });
  };

  // 立即注册
  doRegister();

  // 心跳 每 15 秒（同时也是重新注册，防止 control 重启后丢失）
  heartbeatTimer = setInterval(() => {
    fetch(`${controlUrl}/api/shell/debug/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, port: DEBUG_PORT }),
    }).catch(() => {
      // 心跳失败，尝试重新注册
      doRegister();
    });
  }, 15000);
}

function getLocalIP(): string {
  const { networkInterfaces } = require('os');
  const nets = networkInterfaces();
  let fallback = '127.0.0.1';

  for (const name of Object.keys(nets)) {
    // 跳过 Docker/虚拟网卡
    const lower = name.toLowerCase();
    if (lower.includes('docker') || lower.includes('veth') || lower.includes('br-')
      || lower.includes('vmware') || lower.includes('virtualbox') || lower.includes('vbox')
      || lower.includes('wsl') || lower.includes('hyper-v')) continue;

    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        // 优先选 192.168.x.x 或 10.x.x.x 局域网地址
        if (net.address.startsWith('192.168.') || net.address.startsWith('10.')) {
          return net.address;
        }
        // 跳过 Docker 网段 172.17-31.x.x
        if (net.address.startsWith('172.')) {
          const second = parseInt(net.address.split('.')[1]);
          if (second >= 16 && second <= 31) continue;
        }
        fallback = net.address;
      }
    }
  }
  return fallback;
}
