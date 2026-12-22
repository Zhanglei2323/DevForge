import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
import './style.css'
import { registerSW } from 'virtual:pwa-register'

createApp(App).use(router).mount('#app')

// 默认标题（产品名 DevForge）：开发环境标注 DEV，生产构建标注 PROD。
// 只是默认值 —— 应用页面可以在自己的组件里设置 document.title，用各自的名称
document.title = import.meta.env.DEV ? 'DevForge · DEV' : 'DevForge · PROD'

// 默认 favicon：同一个 DevForge 品牌标识，开发环境与生产环境用右下角的小圆点区分。
// 同样只是默认值 —— 只在这里设置一次，应用页面自己改写 <link rel="icon"> 或在控制台设置了应用图标时以应用的为准
const defaultIcon = document.querySelector('link[rel="icon"][data-default]')
if (defaultIcon) defaultIcon.href = import.meta.env.DEV ? '/favicon-dev.svg' : '/favicon-prod.svg'

// 注册 Service Worker，自动更新
registerSW({ immediate: true })
