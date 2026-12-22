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
    <button
      type="button"
      @click="handleClick"
      class="tree-node flex items-center gap-1.5 w-full h-7 pr-2 text-left cursor-pointer text-[13px] select-none transition-colors duration-100"
      :class="selectedPath === item.path ? 'is-selected' : ''"
      :style="{ paddingLeft: (depth * 14 + 8) + 'px' }"
      :title="item.name"
    >
      <i
        v-if="item.type === 'directory'"
        class="ph ph-caret-right text-[10px] text-fg-3 transition-transform duration-150 w-3 shrink-0"
        :class="{ 'rotate-90': item.expanded }"
      />
      <span v-else class="w-3 shrink-0" />

      <i
        class="text-sm shrink-0"
        :class="item.type === 'directory' ? 'ph ph-folder text-accent' : 'ph ph-file text-fg-3'"
      />

      <span class="truncate">{{ item.name }}</span>

      <i
        v-if="item.loading"
        class="ph ph-circle-notch animate-spin text-[10px] text-fg-3 ml-auto shrink-0"
      />
    </button>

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

<style scoped>
.tree-node {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
}
.tree-node:hover { color: var(--text-primary); background: var(--surface-raised); }
.tree-node.is-selected { color: var(--accent); background: var(--accent-soft); }
.tree-node.is-selected > i:first-child { color: var(--accent); }
</style>
