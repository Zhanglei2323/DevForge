<template>
  <div class="p-3 space-y-3">
    <!-- Empty state -->
    <div v-if="transcripts.length === 0 && !analyzing" class="text-center py-8 text-ink-400">
      <i class="ph ph-waveform text-3xl mb-2 block"></i>
      <p class="text-sm">开始录音后，转录文本会显示在这里</p>
    </div>

    <!-- Transcript segments -->
    <div
      v-for="t in transcripts"
      :key="t.id"
      class="group"
    >
      <div class="flex items-start gap-2">
        <span class="text-xs font-mono text-ink-400 shrink-0 mt-0.5 tabular-nums">
          {{ formatTime(t.segment_number) }}
        </span>
        <div class="flex-1 min-w-0">
          <p class="text-sm text-ink-800 leading-relaxed">{{ t.raw_text }}</p>

          <!-- DOM timeline annotations -->
          <div
            v-if="t.dom_timeline && t.dom_timeline.length > 0"
            class="mt-1.5 space-y-0.5"
          >
            <div
              v-for="(dom, i) in collapseDomTimeline(t.dom_timeline)"
              :key="i"
              class="flex items-center gap-1.5 text-xs text-ink-400"
            >
              <i class="ph ph-cursor-click text-xs text-blue-400"></i>
              <span class="font-mono truncate">{{ dom.selector }}</span>
              <span v-if="dom.text" class="text-ink-300 truncate">"{{ dom.text }}"</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Analyzing indicator -->
    <div v-if="analyzing" class="flex items-center gap-2 px-3 py-2 bg-brand-50 rounded-lg">
      <svg class="animate-spin w-3.5 h-3.5 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
        <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
      </svg>
      <span class="text-xs text-brand-600">正在分析需求...</span>
    </div>
  </div>
</template>

<script setup>
const props = defineProps({
  transcripts: Array,
  analyzing: Boolean,
})

function formatTime(segmentNumber) {
  const totalSeconds = (segmentNumber - 1) * 60
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function collapseDomTimeline(timeline) {
  if (!timeline || !Array.isArray(timeline)) return []
  // Collapse consecutive same selectors, keep unique
  const seen = new Set()
  return timeline.filter(d => {
    if (seen.has(d.selector)) return false
    seen.add(d.selector)
    return true
  }).slice(0, 5) // Max 5 unique entries per segment
}
</script>
