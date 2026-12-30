import { onMounted, onUnmounted } from 'vue'

const HEARTBEAT_INTERVAL = 10000 // 10秒

/**
 * 心跳 composable
 * 每个交互页面必须调用: useHeartbeat('/your-route')
 * 心跳经应用后端 / 开发代理转给控制端，控制端据此把页面标为“活跃”
 */
export function useHeartbeat(routePath) {
  let timer = null

  const send = async () => {
    try {
      // 两种环境都用相对地址：开发环境由 Vite 的代理转给控制端，生产环境由应用后端转给控制端。
      // （原来生产构建直连 http://<主机名>:3000，经反向代理、按域名访问时发不出去）
      await fetch('/api/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routePath })
      })
    } catch (e) {
      console.warn('[Heartbeat] 失败:', e.message)
    }
  }

  onMounted(() => {
    send()
    timer = setInterval(send, HEARTBEAT_INTERVAL)
  })

  onUnmounted(() => {
    if (timer) { clearInterval(timer); timer = null }
  })
}
