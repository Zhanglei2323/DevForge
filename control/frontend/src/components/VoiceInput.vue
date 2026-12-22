<template>
  <!-- 待机：麦克风按钮（右键选择识别模型） -->
  <button
    v-if="state === 'idle'"
    ref="micBtnRef"
    type="button"
    @click="startRecording"
    @contextmenu.prevent="openModelMenu"
    class="icon-btn icon-btn-sm"
    title="语音输入（右键选择识别模型）"
    data-testid="voice-input"
  >
    <i class="ph ph-microphone"></i>

    <!-- 模型选择 -->
    <Teleport to="body">
      <div v-if="showModelMenu" class="fixed inset-0 z-[130]" @click="showModelMenu = false">
        <div
          class="menu py-1 w-56"
          :style="menuStyle"
          @click.stop
        >
          <div class="menu-label !pt-1.5">Whisper 模型</div>
          <button
            type="button"
            v-for="m in models" :key="m.id"
            @click="selectModel(m.id)"
            class="menu-item justify-between"
            :class="m.id === selectedModel ? 'is-selected' : ''"
          >
            <span class="inline-flex items-center gap-2.5 min-w-0">
              <i :class="m.id === selectedModel ? 'ph ph-check-circle text-accent' : 'ph ph-circle text-fg-3'"></i>
              <span class="truncate">{{ m.label }}</span>
            </span>
            <span class="text-[11px] text-fg-3">{{ m.size }}</span>
          </button>
        </div>
      </div>
    </Teleport>
  </button>

  <!-- 正在加载识别模型 -->
  <div v-else-if="state === 'loading'" class="voice-state" title="第一次使用要先把语音识别模型下载到浏览器里">
    <i class="ph ph-circle-notch animate-spin text-accent shrink-0"></i>
    <span class="truncate">加载模型 {{ loadProgressText }}</span>
    <div class="voice-progress shrink-0">
      <div class="voice-progress-bar" :style="{ width: loadProgress + '%' }"></div>
    </div>
    <button type="button" @click="cancelLoading" class="icon-btn icon-btn-sm -mr-1" title="取消">
      <i class="ph ph-x"></i>
    </button>
  </div>

  <!-- 录音中 -->
  <div v-else-if="state === 'recording'" class="voice-state is-recording" data-testid="voice-recording">
    <canvas ref="waveformCanvas" width="120" height="28" class="voice-wave"></canvas>
    <span class="mono tabular-nums text-err w-9 text-center">{{ recordingTime }}</span>
    <button type="button" @click="stopRecording" class="voice-stop" title="停止录音并识别">
      <i class="ph ph-stop"></i>
    </button>
    <button type="button" @click="cancelRecording" class="icon-btn icon-btn-sm -mr-1" title="取消">
      <i class="ph ph-x"></i>
    </button>
  </div>

  <!-- 识别中 -->
  <div v-else-if="state === 'transcribing'" class="voice-state is-accent" title="正在把录音转成文字">
    <i class="ph ph-circle-notch animate-spin"></i>
    <span>识别中...</span>
  </div>

  <!-- 出错：点一下回到待机 -->
  <button
    v-else-if="state === 'error'"
    type="button"
    @click="state = 'idle'"
    class="voice-state is-error"
    :title="errorMsg"
  >
    <i class="ph ph-warning"></i>
    <span class="max-w-[140px] truncate">{{ errorMsg }}</span>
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

    ctx.fillStyle = '#F0716A'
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

<style scoped>
/* 录音、加载、识别这几种状态占着麦克风按钮的位置，高度和输入框工具栏的按钮一致 */
.voice-state {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
}
.voice-progress { width: 56px; height: 3px; border-radius: 2px; background: var(--border-strong); overflow: hidden; }
.voice-progress-bar { height: 100%; background: var(--accent); transition: width 0.3s; }
.voice-wave { width: 60px; height: 14px; }
.voice-state.is-recording { border-color: rgba(240, 113, 106, 0.45); background: rgba(240, 113, 106, 0.08); }
.voice-state.is-accent { color: var(--accent); border-color: var(--accent-soft); background: var(--accent-tint); }
.voice-state.is-error { color: var(--danger); border-color: rgba(240, 113, 106, 0.45); cursor: pointer; }
.voice-state.is-error:hover { background: rgba(240, 113, 106, 0.12); }
.voice-stop {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--danger);
  color: #191611;
  cursor: pointer;
  transition: background-color 0.15s;
}
.voice-stop > i { font-size: 12px; }
.voice-stop:hover { background: #F7928C; }
</style>
