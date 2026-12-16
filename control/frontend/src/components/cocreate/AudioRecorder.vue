<template>
  <div class="shrink-0 border-b border-stone-200 p-3">
    <!-- Idle -->
    <div v-if="state === 'idle'" class="flex items-center gap-2">
      <button
        @click="startRecording"
        class="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-brand-600 text-white rounded-xl hover:bg-brand-700 transition-colors text-sm font-medium"
      >
        <i class="ph ph-microphone text-lg"></i>
        开始录音
      </button>
    </div>

    <!-- Loading model -->
    <div v-else-if="state === 'loading'" class="flex items-center gap-2 px-3 py-2 bg-stone-50 rounded-xl">
      <svg class="animate-spin w-4 h-4 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
        <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
      </svg>
      <div class="flex-1 min-w-0">
        <span class="text-xs text-ink-500">加载模型... {{ loadProgressText }}</span>
        <div class="w-full h-1 bg-stone-200 rounded-full overflow-hidden mt-1">
          <div class="h-full bg-brand-500 rounded-full transition-all duration-300" :style="{ width: loadProgress + '%' }"></div>
        </div>
      </div>
      <button @click="cancelLoading" class="text-ink-300 hover:text-red-500 shrink-0">
        <i class="ph ph-x text-sm"></i>
      </button>
    </div>

    <!-- Recording -->
    <div v-else-if="state === 'recording'" class="space-y-2">
      <div class="flex items-center gap-2">
        <canvas ref="waveformCanvas" width="120" height="24" class="rounded shrink-0"></canvas>
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2 text-xs">
            <span class="text-red-500 font-mono tabular-nums">{{ recordingTime }}</span>
            <span class="text-ink-300">/</span>
            <span class="text-ink-400 font-mono tabular-nums">{{ intervalDisplay }}</span>
          </div>
          <div class="w-full h-1 bg-stone-200 rounded-full overflow-hidden mt-1">
            <div
              class="h-full bg-red-400 rounded-full transition-all duration-1000"
              :style="{ width: timerProgress + '%' }"
            ></div>
          </div>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <button
          @click="forceProcess"
          class="flex-1 flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium text-brand-700 bg-brand-50 hover:bg-brand-100 rounded-lg transition-colors"
        >
          <i class="ph ph-lightning text-sm"></i>
          立即处理
        </button>
        <button
          @click="stopRecording"
          class="flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors"
        >
          <i class="ph-bold ph-stop text-xs"></i>
          停止
        </button>
      </div>
    </div>

    <!-- Transcribing -->
    <div v-else-if="state === 'transcribing'" class="flex items-center gap-2 px-3 py-2.5 bg-brand-50 rounded-xl">
      <svg class="animate-spin w-4 h-4 text-brand-500 shrink-0" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
        <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
      </svg>
      <span class="text-xs text-brand-600">识别中...</span>
    </div>

    <!-- Error -->
    <button
      v-else-if="state === 'error'"
      @click="state = 'idle'"
      class="w-full flex items-center gap-1.5 px-3 py-2.5 bg-red-50 rounded-xl text-xs text-red-500 hover:bg-red-100 transition-colors"
      :title="errorMsg"
    >
      <i class="ph ph-warning text-sm"></i>
      <span class="truncate">{{ errorMsg }}</span>
    </button>
  </div>
</template>

<script setup>
import { ref, onBeforeUnmount, nextTick, computed, watch } from 'vue'

const props = defineProps({
  session: Object,
})
const emit = defineEmits(['transcribed', 'segment-start', 'recording-change'])

const WHISPER_MODEL = 'Xenova/whisper-base'

const state = ref('idle')
const loadProgress = ref(0)
const loadProgressText = ref('')
const errorMsg = ref('')
const recordingTime = ref('0:00')
const waveformCanvas = ref(null)

let worker = null
let mediaRecorder = null
let audioChunks = []
let audioContext = null
let analyser = null
let mediaStream = null
let animationFrame = null
let recordingTimer = null
let recordingSeconds = 0
let intervalTimer = null

const interval = computed(() => props.session?.transcript_interval || 60)
const intervalDisplay = computed(() => {
  const m = Math.floor(interval.value / 60)
  const s = interval.value % 60
  return `${m}:${s.toString().padStart(2, '0')}`
})
const timerProgress = computed(() => {
  return Math.min(100, (recordingSeconds % interval.value) / interval.value * 100)
})

// ==================== Whisper Worker ====================

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('../../workers/whisper.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = handleWorkerMessage
  }
  return worker
}

function handleWorkerMessage(e) {
  const { type, status, text, error, progress } = e.data

  if (type === 'status') {
    if (status === 'ready') {
      if (state.value === 'loading') doStartRecording()
    } else if (status === 'transcribing') {
      state.value = 'transcribing'
    } else if (status === 'error') {
      state.value = 'error'
      errorMsg.value = error || '未知错误'
    }
  }

  if (type === 'progress') {
    loadProgress.value = Math.round(progress || 0)
    loadProgressText.value = `${loadProgress.value}%`
  }

  if (type === 'result') {
    // 转录完成，恢复录音
    if (text) emit('transcribed', { text, chunks: e.data.chunks || [] })
    // 如果会话还在录音，继续
    if (mediaStream && mediaRecorder) {
      state.value = 'recording'
    } else {
      state.value = 'idle'
    }
  }
}

// ==================== Recording ====================

async function startRecording() {
  const w = getWorker()
  state.value = 'loading'
  loadProgress.value = 0
  loadProgressText.value = ''
  w.postMessage({ type: 'load', model: WHISPER_MODEL })
}

async function doStartRecording() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch {
    state.value = 'error'
    errorMsg.value = '无法访问麦克风'
    return
  }

  state.value = 'recording'
  emit('recording-change', true)
  audioChunks = []
  recordingSeconds = 0
  recordingTime.value = '0:00'

  // Audio analysis for waveform
  audioContext = new AudioContext()
  const source = audioContext.createMediaStreamSource(mediaStream)
  analyser = audioContext.createAnalyser()
  analyser.fftSize = 256
  source.connect(analyser)

  // MediaRecorder
  mediaRecorder = new MediaRecorder(mediaStream, { mimeType: 'audio/webm;codecs=opus' })
  mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) audioChunks.push(e.data)
  }
  mediaRecorder.start(1000) // 每秒收集一次 chunk

  emit('segment-start')

  // Timer
  recordingTimer = setInterval(() => {
    recordingSeconds++
    const m = Math.floor(recordingSeconds / 60)
    const s = recordingSeconds % 60
    recordingTime.value = `${m}:${s.toString().padStart(2, '0')}`
  }, 1000)

  // Interval timer — 每 N 秒自动切片转录
  intervalTimer = setInterval(() => {
    processCurrentChunk()
  }, interval.value * 1000)

  // Waveform
  await nextTick()
  drawWaveform()
}

function drawWaveform() {
  if (state.value !== 'recording' || !analyser || !waveformCanvas.value) return
  const canvas = waveformCanvas.value
  const ctx = canvas.getContext('2d')
  const bufLen = analyser.frequencyBinCount
  const dataArray = new Uint8Array(bufLen)
  analyser.getByteTimeDomainData(dataArray)

  ctx.clearRect(0, 0, canvas.width, canvas.height)

  const barCount = 30
  const barWidth = (canvas.width - (barCount - 1)) / barCount
  const step = Math.floor(bufLen / barCount)

  for (let i = 0; i < barCount; i++) {
    let sum = 0
    for (let j = 0; j < step; j++) {
      const val = (dataArray[i * step + j] - 128) / 128
      sum += Math.abs(val)
    }
    const avg = sum / step
    const barHeight = Math.max(2, avg * canvas.height * 2)
    const x = i * (barWidth + 1)
    const y = (canvas.height - barHeight) / 2

    ctx.fillStyle = '#ef4444'
    ctx.beginPath()
    ctx.roundRect(x, y, barWidth, barHeight, 1)
    ctx.fill()
  }

  animationFrame = requestAnimationFrame(drawWaveform)
}

// ==================== Chunk Processing ====================

function processCurrentChunk() {
  if (!mediaRecorder || mediaRecorder.state !== 'recording' || audioChunks.length === 0) return

  // 收集当前 chunks 并清空
  const chunksToProcess = [...audioChunks]
  audioChunks = []

  // 转码并送入 whisper
  transcribeChunks(chunksToProcess)

  // 通知新片段开始
  emit('segment-start')
}

async function transcribeChunks(chunks) {
  const prevState = state.value
  state.value = 'transcribing'

  const blob = new Blob(chunks, { type: 'audio/webm' })
  const arrayBuffer = await blob.arrayBuffer()

  const ctx = new AudioContext({ sampleRate: 16000 })
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer)
    const float32Data = audioBuffer.getChannelData(0)

    // 检查音频是否太短（< 1s）
    if (float32Data.length < 16000) {
      state.value = prevState === 'recording' ? 'recording' : 'idle'
      return
    }

    getWorker().postMessage({ type: 'transcribe', audio: float32Data })
  } catch {
    state.value = 'error'
    errorMsg.value = '音频解码失败'
  } finally {
    ctx.close()
  }
}

// ==================== Controls ====================

function forceProcess() {
  // 清除自动定时器并立即处理
  if (intervalTimer) {
    clearInterval(intervalTimer)
  }
  processCurrentChunk()
  // 重新设置定时器
  intervalTimer = setInterval(() => {
    processCurrentChunk()
  }, interval.value * 1000)
}

function stopRecording() {
  emit('recording-change', false)
  // 先处理剩余的 chunks
  if (audioChunks.length > 0) {
    const chunksToProcess = [...audioChunks]
    audioChunks = []
    transcribeChunks(chunksToProcess)
  }

  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop()
  }
  cleanupRecording()
}

function cancelLoading() {
  if (worker) { worker.terminate(); worker = null }
  state.value = 'idle'
}

function cleanupRecording() {
  if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null }
  if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null }
  if (animationFrame) { cancelAnimationFrame(animationFrame); animationFrame = null }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null }
  if (audioContext) { audioContext.close(); audioContext = null }
  analyser = null
  mediaRecorder = null
}

onBeforeUnmount(() => {
  cleanupRecording()
  if (worker) { worker.terminate(); worker = null }
})
</script>
