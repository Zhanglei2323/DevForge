import { pipeline, env } from '@huggingface/transformers'

// Use remote models from HuggingFace Hub, allow local cache
env.allowLocalModels = false

let transcriber = null
let currentModel = null

self.onmessage = async (e) => {
  const { type, model, audio } = e.data

  if (type === 'load') {
    if (transcriber && currentModel === model) {
      self.postMessage({ type: 'status', status: 'ready' })
      return
    }
    try {
      self.postMessage({ type: 'status', status: 'loading' })
      transcriber = await pipeline('automatic-speech-recognition', model, {
        dtype: 'fp32',
        device: 'wasm',
        progress_callback: (progress) => {
          if (progress.status === 'progress') {
            self.postMessage({
              type: 'progress',
              file: progress.file,
              progress: progress.progress,
              loaded: progress.loaded,
              total: progress.total
            })
          }
        }
      })
      currentModel = model
      self.postMessage({ type: 'status', status: 'ready' })
    } catch (err) {
      self.postMessage({ type: 'status', status: 'error', error: err.message })
    }
  }

  if (type === 'transcribe') {
    if (!transcriber) {
      self.postMessage({ type: 'status', status: 'error', error: 'Model not loaded' })
      return
    }
    try {
      self.postMessage({ type: 'status', status: 'transcribing' })
      const result = await transcriber(audio, {
        language: 'chinese',
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true
      })
      // chunks: [{ text: "把这个", timestamp: [0.0, 1.5] }, ...]
      self.postMessage({
        type: 'result',
        text: result.text.trim(),
        chunks: result.chunks || []
      })
    } catch (err) {
      self.postMessage({ type: 'status', status: 'error', error: err.message })
    }
  }
}
