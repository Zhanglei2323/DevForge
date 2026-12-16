<script>
export default { name: 'DirectoryTreeNode' }
</script>

<script setup>
const props = defineProps({
  item: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  selectedPath: { type: String, default: '' },
  treeNodes: { type: Object, required: true }
})

const emit = defineEmits(['select', 'toggle'])

function fileIcon(name) {
  const ext = name.split('.').pop()?.toLowerCase()
  if (['js', 'mjs', 'cjs'].includes(ext)) return 'ph ph-file-js text-yellow-600'
  if (['vue'].includes(ext)) return 'ph ph-file-vue text-emerald-600'
  if (['json'].includes(ext)) return 'ph ph-file-code text-blue-500'
  if (['css', 'scss'].includes(ext)) return 'ph ph-file-css text-purple-500'
  if (['html'].includes(ext)) return 'ph ph-file-html text-orange-500'
  if (['md'].includes(ext)) return 'ph ph-file-text text-ink-500'
  if (['ts', 'tsx'].includes(ext)) return 'ph ph-file-ts text-blue-600'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return 'ph ph-file-image text-pink-500'
  return 'ph ph-file text-ink-400'
}

function handleClick() {
  if (props.item.type === 'directory') {
    emit('toggle', props.item.path)
  } else {
    emit('select', props.item.path)
  }
}
</script>

<template>
  <div v-if="item">
    <div
      @click="handleClick"
      class="flex items-center gap-1.5 py-1 pr-2 cursor-pointer hover:bg-surface/60 text-[13px] select-none transition-colors"
      :class="{ 'bg-brand-50/80 text-brand-700': selectedPath === item.path }"
      :style="{ paddingLeft: (depth * 14 + 8) + 'px' }"
    >
      <i
        v-if="item.type === 'directory'"
        class="ph ph-caret-right text-[10px] text-ink-400 transition-transform duration-150 w-3 shrink-0"
        :class="{ 'rotate-90': item.expanded }"
      />
      <span v-else class="w-3 shrink-0" />

      <i
        class="text-sm shrink-0"
        :class="item.type === 'directory'
          ? (item.expanded ? 'ph-fill ph-folder-open text-amber-500' : 'ph-fill ph-folder text-amber-500')
          : fileIcon(item.name)"
      />

      <span class="truncate" :title="item.name">{{ item.name }}</span>

      <i
        v-if="item.loading"
        class="ph ph-circle-notch animate-spin text-[10px] text-ink-400 ml-auto shrink-0"
      />
    </div>

    <template v-if="item.type === 'directory' && item.expanded && item.children">
      <DirectoryTreeNode
        v-for="childPath in item.children"
        :key="childPath"
        :item="treeNodes.get(childPath)"
        :depth="depth + 1"
        :selected-path="selectedPath"
        :tree-nodes="treeNodes"
        @select="emit('select', $event)"
        @toggle="emit('toggle', $event)"
      />
    </template>
  </div>
</template>
