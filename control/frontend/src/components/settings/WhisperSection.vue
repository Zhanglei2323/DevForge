<template>
  <div>
    <div class="mb-4">
      <h3 class="text-base font-semibold text-fg">语音输入</h3>
      <p class="text-xs text-fg-3 mt-1 leading-5">对话输入框里的麦克风按钮：本地 Whisper 语音转文字，音频不上传云端</p>
    </div>
    <div class="space-y-3">
      <div>
        <label class="label mb-1.5" for="whisper-model">Whisper 模型</label>
        <select id="whisper-model" v-model="whisperModel" class="select">
          <option v-for="m in whisperModels" :key="m.id" :value="m.id">
            {{ m.label }}（{{ m.size }}）
          </option>
        </select>
        <p class="text-[11px] text-fg-3 mt-1.5">模型越大识别越准确，首次使用时自动下载并缓存在浏览器里</p>
      </div>
      <div class="flex items-center gap-2 pt-1">
        <button type="button" @click="saveWhisperModel" class="btn btn-primary min-w-[5rem]">保存</button>
        <span v-if="whisperMessage" class="text-xs font-medium text-ok inline-flex items-center gap-1"><i class="ph ph-check-circle"></i>{{ whisperMessage }}</span>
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
