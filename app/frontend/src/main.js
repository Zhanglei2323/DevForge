import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
import './style.css'
import { registerSW } from 'virtual:pwa-register'

createApp(App).use(router).mount('#app')

// 默认标题（产品名 DevForge）：开发环境标注 DEV，生产构建标注 PROD。
// 只是默认值 —— 应用页面可以在自己的组件里设置 document.title，用各自的名称
document.title = import.meta.env.DEV ? 'DevForge · DEV' : 'DevForge · PROD'

// 注册 Service Worker，自动更新
registerSW({ immediate: true })
