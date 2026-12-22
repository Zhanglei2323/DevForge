<template>
  <div ref="containerEl" class="w-full h-full bg-sunken"></div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

const props = defineProps({
  termType: { type: String, required: true }, // 'app' | 'control'
  active: { type: Boolean, default: false },
})

const containerEl = ref(null)
let terminal = null
let fitAddon = null
let ws = null
let resizeObserver = null

function getWsUrl() {
  if (import.meta.env.DEV) return 'ws://localhost:3000'
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}`
}

function connect() {
  ws = new WebSocket(getWsUrl())

  ws.onopen = () => {
    ws.send(JSON.stringify({
      type: 'terminal_open',
      termType: props.termType,
      cols: terminal.cols,
      rows: terminal.rows,
    }))
  }

  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data)
      if (msg.type === 'terminal_output' && msg.termType === props.termType) {
        terminal.write(msg.data)
      } else if (msg.type === 'terminal_exit' && msg.termType === props.termType) {
        terminal.writeln(`\r\n\x1b[33m[Process exited with code ${msg.exitCode}]\x1b[0m`)
      } else if (msg.type === 'terminal_error' && msg.termType === props.termType) {
        terminal.writeln(`\r\n\x1b[31m[Error: ${msg.error}]\x1b[0m`)
      }
    } catch {}
  }

  ws.onclose = () => {
    // Don't reconnect if component is unmounting
  }
}

function disconnect() {
  if (ws) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'terminal_close', termType: props.termType }))
    }
    ws.close()
    ws = null
  }
}

onMounted(() => {
  // 配色跟随控制台的 Forge Dark 主题（只改外观）
  terminal = new Terminal({
    theme: {
      background: '#0C0D0F',
      foreground: '#E9EBEC',
      cursor: '#FEAD59',
      cursorAccent: '#0C0D0F',
      selectionBackground: '#3E4147',
      black: '#101213',
      red: '#F0716A',
      green: '#5ACC99',
      yellow: '#F3B54A',
      blue: '#7BAEE0',
      magenta: '#C9A6F0',
      cyan: '#6CCBD6',
      white: '#E9EBEC',
      brightBlack: '#6F7682',
      brightRed: '#F7928C',
      brightGreen: '#7FDDB2',
      brightYellow: '#F8CB7C',
      brightBlue: '#A3C8EC',
      brightMagenta: '#D9C0F6',
      brightCyan: '#98DEE6',
      brightWhite: '#FFFFFF',
    },
    fontSize: 13,
    fontFamily: "'Cascadia Code', 'Fira Code', Consolas, monospace",
    cursorBlink: true,
    allowProposedApi: true,
  })

  fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)
  terminal.open(containerEl.value)

  nextTick(() => {
    fitAddon.fit()
  })

  terminal.onData((data) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'terminal_input', termType: props.termType, data }))
    }
  })

  terminal.onResize(({ cols, rows }) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'terminal_resize', termType: props.termType, cols, rows }))
    }
  })

  resizeObserver = new ResizeObserver(() => {
    if (props.active && fitAddon) {
      try { fitAddon.fit() } catch {}
    }
  })
  resizeObserver.observe(containerEl.value)

  if (props.active) {
    connect()
  }
})

watch(() => props.active, (active) => {
  if (active) {
    nextTick(() => {
      if (fitAddon) try { fitAddon.fit() } catch {}
      if (!ws || ws.readyState !== WebSocket.OPEN) connect()
      terminal?.focus()
    })
  }
})

onBeforeUnmount(() => {
  disconnect()
  resizeObserver?.disconnect()
  terminal?.dispose()
})
</script>
