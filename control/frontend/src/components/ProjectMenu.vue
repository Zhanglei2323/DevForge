<template>
  <!-- 项目的"更多操作"：编辑、对话、添加应用、删除 -->
  <div ref="rootRef" class="relative shrink-0" @click.stop>
    <button type="button" class="icon-btn icon-btn-sm" :class="{ 'icon-btn-active': open }" :title="`项目「${project.name}」的操作`"
      :data-testid="'project-menu-' + project.id" @click="open = !open">
      <i class="ph ph-dots-three"></i>
    </button>
    <div v-if="open" class="menu right-0 top-full mt-1 w-52" data-testid="project-menu-dropdown">
      <button type="button" class="menu-item" @click="fire('edit')"><i class="ph ph-pencil-simple"></i>编辑项目</button>
      <button type="button" class="menu-item" @click="fire('new-conversation')"><i class="ph ph-chat-teardrop-text"></i>新建对话</button>
      <button type="button" class="menu-item" @click="fire('conversations')"><i class="ph ph-chats-circle"></i>查看对话</button>
      <button type="button" class="menu-item" @click="fire('add-app')"><i class="ph ph-plus"></i>添加应用</button>
      <div class="menu-sep"></div>
      <button type="button" class="menu-item menu-item-danger" @click="fire('delete')"><i class="ph ph-trash"></i>删除项目</button>
      <p class="px-3 pt-1.5 pb-2 text-[11px] leading-4 text-fg-3">删除项目只解除归属，不删除应用、对话或代码。</p>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from 'vue'

defineProps({ project: { type: Object, required: true } })
const emit = defineEmits(['edit', 'delete', 'add-app', 'conversations', 'new-conversation'])

const open = ref(false)
const rootRef = ref(null)

function fire(action) {
  open.value = false
  emit(action)
}
function onDocClick(e) {
  if (open.value && rootRef.value && !rootRef.value.contains(e.target)) open.value = false
}
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => document.removeEventListener('click', onDocClick))
</script>
