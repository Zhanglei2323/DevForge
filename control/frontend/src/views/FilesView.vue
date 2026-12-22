<template>
  <!-- 文件管理：开发环境容器里的文件（原来是“应用与项目”页面底部的一块，现在单独一页） -->
  <div class="page">
    <div class="page-head">
      <div class="min-w-0">
        <h1 class="text-h1">文件管理</h1>
        <p class="page-sub">浏览和编辑开发环境容器里的文件，应用代码在 <code class="mono text-fg-2">/app</code> 下。改动直接作用于开发环境（页面热更新）；⌘/Ctrl + S 保存。</p>
      </div>
    </div>
    <div class="flex-1 min-h-0 page-x pb-6">
      <FileEditorPanel />
    </div>
  </div>
</template>

<script setup>
import FileEditorPanel from '../components/FileEditorPanel.vue'
</script>
