/**
 * 到控制台的实时事件连接，断开后自动重连（TASK-04C / F18）。
 *
 * 页面里每个需要实时事件的组件各建一条连接，重连规则统一放在这里：
 *  - 重连间隔逐次加长（默认 1 秒起、最长 15 秒），服务端不可达时不会按固定频率不停请求
 *  - 浏览器恢复联网时立即重连
 *  - close() 之后（组件已卸载）不再重连，不会留下后台连接
 *  - open() 重复调用不会产生第二条连接
 *
 * WebSocket 协议本身不变，这里只负责连接的建立与恢复。
 */
export function createReconnectingSocket(url, onMessage, { minDelay = 1000, maxDelay = 15000 } = {}) {
  let ws = null
  let timer = null
  let delay = minDelay
  let active = false            // 调用方是否需要这条连接（open 之后、close 之前）

  function open() {
    const sock = new WebSocket(url)
    ws = sock
    sock.onopen = () => { if (ws === sock) delay = minDelay }
    sock.onmessage = (e) => { if (ws === sock) onMessage(e) }
    sock.onerror = () => {}    // 连接失败随后会触发 onclose
    sock.onclose = () => {
      if (ws !== sock) return  // 这条连接已被 close() 或已被新的连接取代
      ws = null
      if (!active) return
      timer = setTimeout(open, delay + Math.random() * delay * 0.3)
      delay = Math.min(maxDelay, delay * 2)
    }
  }

  function onOnline() {
    if (active && !ws) {
      clearTimeout(timer)
      delay = minDelay
      open()
    }
  }

  return {
    open() {
      if (active) return       // 已经在使用（或正在等待重连），不重复建立
      active = true
      delay = minDelay
      window.addEventListener('online', onOnline)
      open()
    },
    close() {
      active = false
      clearTimeout(timer)
      window.removeEventListener('online', onOnline)
      const sock = ws
      ws = null
      if (sock) sock.close()
    },
    get isOpen() { return !!ws && ws.readyState === 1 }
  }
}
