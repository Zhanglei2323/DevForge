<template>
  <div class="p-3 space-y-2">
    <!-- Empty state -->
    <div v-if="requirements.length === 0" class="text-center py-8 text-ink-400">
      <i class="ph ph-lightbulb text-3xl mb-2 block"></i>
      <p class="text-sm">AI 分析讨论后会自动提取需求</p>
    </div>

    <!-- Requirements list -->
    <div
      v-for="req in requirements"
      :key="req.id"
      class="p-3 border rounded-xl space-y-2"
      :class="req.status === 'ready' ? 'bg-brand-50/50 border-brand-200' : 'bg-surface border-stone-100'"
    >
      <div class="flex items-start gap-2">
        <!-- Status icon -->
        <span class="mt-0.5 shrink-0">
          <i v-if="req.status === 'pending'" class="ph ph-circle-dashed text-amber-400"></i>
          <i v-else-if="req.status === 'ready'" class="ph-fill ph-circle text-brand-500"></i>
          <i v-else-if="req.status === 'confirmed'" class="ph-fill ph-check-circle text-blue-500"></i>
          <i v-else-if="req.status === 'sent'" class="ph-fill ph-paper-plane-tilt text-brand-500"></i>
          <i v-else-if="req.status === 'completed'" class="ph-fill ph-check-circle text-emerald-500"></i>
          <i v-else-if="req.status === 'rejected'" class="ph-fill ph-x-circle text-ink-300"></i>
        </span>

        <!-- Content -->
        <div class="flex-1 min-w-0">
          <p class="text-sm text-ink-800 leading-relaxed" :class="req.status === 'rejected' && 'line-through text-ink-400'">
            {{ req.content }}
          </p>

          <!-- Status badge -->
          <div class="flex items-center gap-2 mt-1.5">
            <span class="text-xs px-1.5 py-0.5 rounded-md" :class="statusClass(req.status)">
              {{ statusLabel(req.status) }}
            </span>
          </div>

          <!-- LLM reasoning (expandable) -->
          <details v-if="req.llm_reasoning" class="mt-1.5">
            <summary class="text-xs text-ink-400 cursor-pointer hover:text-ink-600">AI 分析</summary>
            <p class="text-xs text-ink-500 mt-1 pl-2 border-l-2 border-stone-200">{{ req.llm_reasoning }}</p>
          </details>
        </div>
      </div>

      <!-- Actions: ready 状态（讨论充分）显示醒目的执行按钮 -->
      <div v-if="req.status === 'ready'" class="flex items-center gap-1.5 pl-6">
        <button
          @click="$emit('confirm', req)"
          class="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-brand-600 hover:bg-brand-700 rounded-lg transition-colors"
        >
          <i class="ph ph-play text-sm"></i>
          执行
        </button>
        <button
          @click="$emit('reject', req)"
          class="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-ink-500 bg-stone-50 hover:bg-stone-100 rounded-lg transition-colors"
        >
          <i class="ph ph-x text-sm"></i>
          忽略
        </button>
      </div>

      <!-- Actions: pending 状态（还在讨论中）也可以强制执行 -->
      <div v-else-if="req.status === 'pending'" class="flex items-center gap-1.5 pl-6">
        <button
          @click="$emit('confirm', req)"
          class="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-brand-600 bg-brand-50 hover:bg-brand-100 rounded-lg transition-colors"
        >
          <i class="ph ph-play text-sm"></i>
          立即执行
        </button>
        <button
          @click="$emit('reject', req)"
          class="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-ink-500 bg-stone-50 hover:bg-stone-100 rounded-lg transition-colors"
        >
          <i class="ph ph-x text-sm"></i>
          忽略
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
const props = defineProps({
  requirements: Array,
  session: Object,
})
defineEmits(['confirm', 'reject'])

function statusClass(status) {
  switch (status) {
    case 'pending': return 'bg-amber-50 text-amber-600'
    case 'ready': return 'bg-brand-100 text-brand-700'
    case 'confirmed': return 'bg-blue-50 text-blue-600'
    case 'sent': return 'bg-brand-50 text-brand-600'
    case 'completed': return 'bg-emerald-50 text-emerald-600'
    case 'rejected': return 'bg-stone-100 text-ink-400'
    default: return 'bg-stone-100 text-ink-500'
  }
}

function statusLabel(status) {
  switch (status) {
    case 'pending': return '讨论中'
    case 'ready': return '可执行'
    case 'confirmed': return '已确认'
    case 'sent': return '已发送'
    case 'completed': return '已完成'
    case 'rejected': return '已忽略'
    default: return status
  }
}
</script>
