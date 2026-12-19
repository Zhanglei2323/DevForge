import { WebSocketServer } from 'ws';
import { isAuthEnabled, validateSession, parseCookie, isAllowedOrigin } from './auth.js';
import { getAllConversationQueues } from './queue.js';
import * as pty from 'node-pty';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

let wss = null;
const clients = new Set();

// PTY instances per client: Map<ws, Map<type, ptyProcess>>
const clientTerminals = new Map();

// 当前正在处理的会话集合
const processingConversations = new Set();
// 当前排队等待处理的会话集合
const queuedConversations = new Set();

/**
 * 设置 WebSocket 服务
 */
export function setupWebSocket(server) {
  wss = new WebSocketServer({ noServer: true });

  // 处理非 shell-debug 的 WebSocket upgrade
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/shell-debug-ws') return; // 由 shell debug relay 处理
    // S9 收尾：浏览器的 WebSocket 握手不受跨域限制，同一个站点下的应用页面也能带着登录 Cookie 连上来，
    // 而这条连接可以打开终端。带了 Origin 却不是控制台自己的来源时直接拒绝（判断规则在 auth.js；消息类型与字段不变）
    if (isAuthEnabled() && !isAllowedOrigin(req.headers)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    // Auth check
    if (isAuthEnabled()) {
      const token = parseCookie(req.headers);
      if (!validateSession(token)) {
        ws.close(4001, 'Unauthorized');
        return;
      }
    }

    console.log('[WebSocket] 新客户端连接');
    clients.add(ws);

    // 发送当前处理状态给新连接的客户端
    ws.send(JSON.stringify({
      type: 'connected',
      message: '已连接到控制平台',
      processing: [...processingConversations],
      queued: [...queuedConversations],
      conversationQueues: getAllConversationQueues()
    }));

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'terminal_open') handleTerminalOpen(ws, msg);
        else if (msg.type === 'terminal_input') handleTerminalInput(ws, msg);
        else if (msg.type === 'terminal_resize') handleTerminalResize(ws, msg);
        else if (msg.type === 'terminal_close') handleTerminalClose(ws, msg);
      } catch {}
    });

    ws.on('close', () => {
      console.log('[WebSocket] 客户端断开');
      cleanupClientTerminals(ws);
      clients.delete(ws);
    });

    ws.on('error', (error) => {
      console.error('[WebSocket] 错误:', error);
      cleanupClientTerminals(ws);
      clients.delete(ws);
    });
  });

  console.log('[WebSocket] 服务已启动');
}

/**
 * 广播消息给所有客户端
 */
export function broadcast(message) {
  const data = JSON.stringify(message);
  clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(data);
    }
  });
}

/**
 * 标记会话进入队列
 */
export function markQueued(conversationId) {
  queuedConversations.add(conversationId);
}

/**
 * 标记会话离开队列
 */
export function clearQueued(conversationId) {
  queuedConversations.delete(conversationId);
}

/**
 * 标记会话开始处理
 */
export function markProcessing(conversationId) {
  queuedConversations.delete(conversationId);
  processingConversations.add(conversationId);
}

/**
 * 标记会话处理完成
 */
export function clearProcessing(conversationId) {
  processingConversations.delete(conversationId);
}

export function getProcessingList() {
  return [...processingConversations];
}

export function getQueuedList() {
  return [...queuedConversations];
}

export function getClientCount() {
  return clients.size;
}

// ==================== Terminal (PTY) ====================

const APP_CONTAINER = process.env.APP_CONTAINER_NAME || 'digital-avatar-app-dev';
const IS_DOCKER = process.env.RUNNING_IN_DOCKER === 'true' || process.env.DOCKER === 'true';

function getShellAndArgs(type) {
  const isWin = process.platform === 'win32';
  const shell = isWin ? 'powershell.exe' : '/bin/sh';

  if (IS_DOCKER) {
    // Inside Docker: app terminal → docker exec into app container; control terminal → local shell
    if (type === 'app') {
      return { shell: 'docker', args: ['exec', '-it', APP_CONTAINER, '/bin/sh'] };
    }
    return { shell, args: [] };
  }

  // Local dev mode: both spawn local shell, different cwd
  return { shell, args: [] };
}

function getCwd(type) {
  if (IS_DOCKER) return undefined; // use default
  const root = resolve(__dirname, '../../..');
  return type === 'app' ? resolve(root, 'app') : resolve(root, 'control');
}

function handleTerminalOpen(ws, msg) {
  const type = msg.termType; // 'app' | 'control'
  if (type !== 'app' && type !== 'control') return;

  let terminals = clientTerminals.get(ws);
  if (!terminals) {
    terminals = new Map();
    clientTerminals.set(ws, terminals);
  }

  // Kill existing terminal of same type
  if (terminals.has(type)) {
    try { terminals.get(type).kill(); } catch {}
    terminals.delete(type);
  }

  const { shell, args } = getShellAndArgs(type);
  const cwd = getCwd(type);
  const cols = msg.cols || 80;
  const rows = msg.rows || 24;

  try {
    const term = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols, rows,
      cwd: cwd || undefined,
      env: { ...process.env, TERM: 'xterm-256color' },
    });

    terminals.set(type, term);

    term.onData((data) => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'terminal_output', termType: type, data }));
      }
    });

    term.onExit(({ exitCode }) => {
      terminals.delete(type);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'terminal_exit', termType: type, exitCode }));
      }
    });

    console.log(`[Terminal] ${type} terminal opened (${shell} ${args.join(' ')})`);
  } catch (err) {
    console.error(`[Terminal] Failed to spawn ${type}:`, err.message);
    ws.send(JSON.stringify({ type: 'terminal_error', termType: type, error: err.message }));
  }
}

function handleTerminalInput(ws, msg) {
  const terminals = clientTerminals.get(ws);
  const term = terminals?.get(msg.termType);
  if (term) term.write(msg.data);
}

function handleTerminalResize(ws, msg) {
  const terminals = clientTerminals.get(ws);
  const term = terminals?.get(msg.termType);
  if (term && msg.cols && msg.rows) {
    try { term.resize(msg.cols, msg.rows); } catch {}
  }
}

function handleTerminalClose(ws, msg) {
  const terminals = clientTerminals.get(ws);
  const term = terminals?.get(msg.termType);
  if (term) {
    try { term.kill(); } catch {}
    terminals.delete(msg.termType);
    console.log(`[Terminal] ${msg.termType} terminal closed`);
  }
}

function cleanupClientTerminals(ws) {
  const terminals = clientTerminals.get(ws);
  if (!terminals) return;
  for (const [type, term] of terminals) {
    try { term.kill(); } catch {}
    console.log(`[Terminal] ${type} terminal cleaned up`);
  }
  clientTerminals.delete(ws);
}
