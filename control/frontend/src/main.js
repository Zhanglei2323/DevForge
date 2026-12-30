import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
// 字体（Inter）与图标（Phosphor）随构建产物一起提供：原来页面运行时从 Google Fonts、unpkg 和 jsDelivr 加载，
// 在访问不到这些站点的网络里会长时间空白或图标缺失（TASK-11）。来源与许可见 src/assets/vendor
import './assets/vendor/inter/inter.css'
import './assets/vendor/phosphor-icons/phosphor.css'
import './style.css'

// 浏览器不满足要求时，index.html 里的检查已经显示了说明，这里不启动应用
if (!window.__devforgeUnsupported) {
  const app = createApp(App)
  // 组件里没有被处理的异常（渲染、事件处理、生命周期）：控制台里照常输出完整错误（与 Vue 默认行为一致），
  // 另外交给界面提示一次（App.vue 登记的 window.__devforgeReportError），不让一次操作悄悄没有反应（TASK-11）
  app.config.errorHandler = (err, _instance, info) => {
    console.error(`[DevForge] 界面在“${info}”时出错`, err)
    if (typeof window.__devforgeReportError === 'function') window.__devforgeReportError(err)
  }
  app.use(router).mount('#app')
}
