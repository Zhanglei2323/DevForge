<template>
  <!-- idle: mic button -->
  <button
    v-if="state === 'idle'"
    ref="micBtnRef"
    @click="startRecording"
    @contextmenu.prevent="openModelMenu"
    class="w-10 h-10 flex items-center justify-center text-ink-400 hover:text-brand-500 rounded-full hover:bg-stone-100 transition-colors relative"
    title="语音输入 (右键选择模型)"
  >
    <i class="ph ph-microphone text-lg"></i>

    <!-- Model selector dropdown -->
    <Teleport to="body">
      <div v-if="showModelMenu" class="fixed inset-0 z-50" @click="showModelMenu = false">
        <div
          class="absolute bg-paper border border-stone-200 rounded-2xl shadow-xl py-2 w-56 z-50"
          :style="menuStyle"
          @click.stop
        >
          <div class="px-3 py-1.5 text-xs text-ink-400 font-medium">Whisper 模型</div>
          <button
            v-for="m in models" :key="m.id"
            @click="selectModel(m.id)"
            class="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-stone-50 transition-colors"
            :class="m.id === selectedModel ? 'text-brand-600' : 'text-ink-700'"
          >
            <i :class="m.id === selectedModel ? 'ph-fill ph-circle text-brand-500' : 'ph ph-circle text-ink-300'" class="text-xs"></i>
            <span class="flex-1 text-left">{{ m.label }}</span>
            <span class="text-xs text-ink-400">{{ m.size }}</span>
          </button>
        </div>
      </div>
    </Teleport>
  </button>

  <!-- loading model -->
  <div v-else-if="state === 'loading'" class="flex items-center gap-2 px-3 py-1.5 bg-stone-50 rounded-2xl text-xs text-ink-500">
    <svg class="animate-spin w-4 h-4 text-brand-500" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
    </svg>
    <div class="flex flex-col gap-0.5 min-w-0">
      <span class="truncate">加载模型中... {{ loadProgressText }}</span>
      <div class="w-24 h-1 bg-stone-200 rounded-full overflow-hidden">
        <div class="h-full bg-brand-500 rounded-full transition-all duration-300" :style="{ width: loadProgress + '%' }"></div>
      </div>
    </div>
    <button @click="cancelLoading" class="text-ink-300 hover:text-red-500 transition-colors ml-1 shrink-0">
      <i class="ph ph-x text-sm"></i>
    </button>
  </div>

  <!-- recording -->
  <div v-else-if="state === 'recording'" class="flex items-center gap-2 px-3 py-1.5 bg-red-50 rounded-2xl">
    <canvas ref="waveformCanvas" width="120" height="28" class="rounded"></canvas>
    <span class="text-xs text-red-500 font-mono tabular-nums w-8">{{ recordingTime }}</span>
    <button @click="stopRecording" class="w-7 h-7 flex items-center justify-center bg-red-500 text-white rounded-full hover:bg-red-600 transition-colors" title="停止录音">
      <i class="ph-bold ph-stop text-xs"></i>
    </button>
    <button @click="cancelRecording" class="text-ink-300 hover:text-red-500 transition-colors" title="取消">
      <i class="ph ph-x text-sm"></i>
    </button>
  </div>

  <!-- transcribing -->
  <div v-else-if="state === 'transcribing'" class="flex items-center gap-2 px-3 py-1.5 bg-brand-50 rounded-2xl text-xs text-brand-600">
    <svg class="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-20"></circle>
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
    </svg>
    <span>识别中...</span>
  </div>

  <!-- error -->
  <button
    v-else-if="state === 'error'"
    @click="state = 'idle'"
    class="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 rounded-2xl text-xs text-red-500 hover:bg-red-100 transition-colors"
    :title="errorMsg"
  >
    <i class="ph ph-warning text-sm"></i>
    <span class="max-w-[100px] truncate">{{ errorMsg }}</span>
  </button>
</template>

<script setup>
import { ref, onBeforeUnmount, nextTick } from 'vue'

const emit = defineEmits(['transcribed'])

const models = [
  { id: 'Xenova/whisper-tiny', label: 'whisper-tiny', size: '~39MB' },
  { id: 'Xenova/whisper-base', label: 'whisper-base', size: '~77MB' },
  { id: 'Xenova/whisper-small', label: 'whisper-small', size: '~244MB' },
  { id: 'Xenova/whisper-medium', label: 'whisper-medium', size: '~769MB' },
]

const state = ref('idle') // idle | loading | recording | transcribing | error
const selectedModel = ref(localStorage.getItem('whisper-model') || 'Xenova/whisper-base')
const showModelMenu = ref(false)
const menuStyle = ref({})
const micBtnRef = ref(null)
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

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('../workers/whisper.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = handleWorkerMessage
  }
  return worker
}

function handleWorkerMessage(e) {
  const { type, status, text, error, progress } = e.data

  if (type === 'status') {
    if (status === 'ready') {
      if (state.value === 'loading') {
        // Model loaded, start recording
        doStartRecording()
      }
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
    state.value = 'idle'
    if (text) {
      emit('transcribed', text)
    }
  }
}

async function startRecording() {
  // Ensure model is loaded first
  const w = getWorker()
  state.value = 'loading'
  loadProgress.value = 0
  loadProgressText.value = ''
  w.postMessage({ type: 'load', model: selectedModel.value })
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
  audioChunks = []
  recordingSeconds = 0
  recordingTime.value = '0:00'

  // Setup audio analysis for waveform
  audioContext = new AudioContext()
  const source = audioContext.createMediaStreamSource(mediaStream)
  analyser = audioContext.createAnalyser()
  analyser.fftSize = 256
  source.connect(analyser)

  // Start MediaRecorder
  mediaRecorder = new MediaRecorder(mediaStream, { mimeType: 'audio/webm;codecs=opus' })
  mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) audioChunks.push(e.data)
  }
  mediaRecorder.onstop = () => {
    processRecording()
  }
  mediaRecorder.start()

  // Timer
  recordingTimer = setInterval(() => {
    recordingSeconds++
    const m = Math.floor(recordingSeconds / 60)
    const s = recordingSeconds % 60
    recordingTime.value = `${m}:${s.toString().padStart(2, '0')}`
  }, 1000)

  // Waveform animation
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

  // Draw waveform bars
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

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop()
  }
  cleanupRecording()
}

function cancelRecording() {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.ondataavailable = null
    mediaRecorder.onstop = null
    mediaRecorder.stop()
  }
  cleanupRecording()
  state.value = 'idle'
}

function cancelLoading() {
  if (worker) {
    worker.terminate()
    worker = null
  }
  state.value = 'idle'
}

function cleanupRecording() {
  if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null }
  if (animationFrame) { cancelAnimationFrame(animationFrame); animationFrame = null }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null }
  if (audioContext) { audioContext.close(); audioContext = null }
  analyser = null
}

async function processRecording() {
  if (!audioChunks.length) { state.value = 'idle'; return }

  state.value = 'transcribing'

  // Convert to float32 audio data
  const blob = new Blob(audioChunks, { type: 'audio/webm' })
  const arrayBuffer = await blob.arrayBuffer()

  // Decode to PCM float32
  const ctx = new AudioContext({ sampleRate: 16000 })
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer)
    const float32Data = audioBuffer.getChannelData(0)
    getWorker().postMessage({ type: 'transcribe', audio: float32Data })
  } catch {
    state.value = 'error'
    errorMsg.value = '音频解码失败'
  } finally {
    ctx.close()
  }
}

function openModelMenu() {
  if (micBtnRef.value) {
    const rect = micBtnRef.value.getBoundingClientRect()
    menuStyle.value = {
      bottom: (window.innerHeight - rect.top + 8) + 'px',
      right: (window.innerWidth - rect.right) + 'px'
    }
  }
  showModelMenu.value = !showModelMenu.value
}

function selectModel(modelId) {
  selectedModel.value = modelId
  localStorage.setItem('whisper-model', modelId)
  showModelMenu.value = false
  // If worker has a different model loaded, terminate so it reloads next time
  if (worker) {
    worker.terminate()
    worker = null
  }
}

onBeforeUnmount(() => {
  cleanupRecording()
  if (worker) { worker.terminate(); worker = null }
})
</script>
