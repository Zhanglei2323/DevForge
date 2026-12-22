<template>
  <!-- 方形品牌标识块：AI 助手头像、空状态、项目图标 -->
  <span class="inline-flex items-center justify-center shrink-0 rounded-md bg-accent-soft" :style="{ width: size + 'px', height: size + 'px' }">
    <svg :width="Math.round(size * 0.62)" :height="Math.round(size * 0.62)" :viewBox="LOGO_VIEWBOX" :fill="BRAND_ACCENT" aria-hidden="true" class="block">
      <path :d="LOGO_PATH" />
    </svg>
  </span>
</template>

<script setup>
import { BRAND_ACCENT, LOGO_VIEWBOX, LOGO_PATH } from '../../brand/logo'

defineProps({ size: { type: Number, default: 26 } })
</script>
