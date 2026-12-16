<template>
  <div>
    <div class="mb-4">
      <h3 class="font-medium text-ink-900">语音输入</h3>
      <p class="text-xs text-ink-500 mt-0.5">本地 Whisper 语音转文字，无需上传云端，更注重隐私</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="text-xs font-medium text-ink-700 mb-1 block">Whisper 模型</label>
        <select v-model="whisperModel"
          class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors">
          <option v-for="m in whisperModels" :key="m.id" :value="m.id">
            {{ m.label }} ({{ m.size }})
          </option>
        </select>
        <p class="text-[11px] text-ink-400 mt-1">模型越大识别越准确，首次使用时自动下载并缓存到浏览器</p>
      </div>
      <div class="flex items-center gap-2">
        <button @click="saveWhisperModel"
          class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 transition-colors">
          保存
        </button>
        <span v-if="whisperMessage" class="text-xs font-medium text-emerald-600 ml-1">{{ whisperMessage }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue'

const whisperModels = [
  { id: 'Xenova/whisper-tiny', label: 'whisper-tiny', size: '~39MB' },
  { id: 'Xenova/whisper-base', label: 'whisper-base', size: '~77MB' },
  { id: 'Xenova/whisper-small', label: 'whisper-small', size: '~244MB' },
  { id: 'Xenova/whisper-medium', label: 'whisper-medium', size: '~769MB' },
]
const whisperModel = ref(localStorage.getItem('whisper-model') || 'Xenova/whisper-base')
const whisperMessage = ref('')

function saveWhisperModel() {
  localStorage.setItem('whisper-model', whisperModel.value)
  whisperMessage.value = '已保存'
  setTimeout(() => { whisperMessage.value = '' }, 2000)
}
</script>
