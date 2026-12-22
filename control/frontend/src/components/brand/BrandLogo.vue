<template>
  <!-- 品牌标识：只有这一个 Logo 组件，顶栏、折叠导航、登录页都引用它（矢量路径在 src/brand/logo.js） -->
  <span class="inline-flex items-center gap-2.5 leading-none shrink-0">
    <svg :width="size" :height="size" :viewBox="LOGO_VIEWBOX" :fill="BRAND_ACCENT" aria-hidden="true" class="block shrink-0">
      <path :d="LOGO_PATH" />
    </svg>
    <span v-if="wordmark" class="font-bold tracking-[-0.02em] text-fg whitespace-nowrap" :style="{ fontSize: (wordmarkSize || Math.round(size * 0.64)) + 'px' }">{{ BRAND_NAME }}</span>
  </span>
</template>

<script setup>
import { BRAND_NAME, BRAND_ACCENT, LOGO_VIEWBOX, LOGO_PATH } from '../../brand/logo'

defineProps({
  size: { type: Number, default: 28 },
  wordmark: { type: Boolean, default: false },
  // 文字标识的字号；不传时按图标大小推算
  wordmarkSize: { type: Number, default: 0 }
})
</script>
