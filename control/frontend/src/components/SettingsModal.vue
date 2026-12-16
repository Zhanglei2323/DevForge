<template>
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-[100] flex items-center justify-center">
      <!-- Backdrop -->
      <div class="absolute inset-0 bg-ink-900/20 backdrop-blur-[3px]" @click="$emit('close')"></div>

      <!-- Modal -->
      <div class="relative bg-paper rounded-2xl shadow-float border border-stone-200 w-[90vw] max-w-3xl max-h-[80vh] flex flex-col overflow-hidden animate-fade-in-up">
        <!-- Header -->
        <div class="flex items-center justify-between px-6 py-4 border-b border-stone-100">
          <h2 class="font-serif text-lg font-semibold text-ink-900">设置</h2>
          <button @click="$emit('close')" class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-stone-100 rounded-full transition-colors">
            <i class="ph ph-x text-lg"></i>
          </button>
        </div>

        <!-- PC: Left nav + Right content -->
        <div class="hidden sm:flex flex-1 overflow-hidden">
          <!-- Left Nav -->
          <nav class="w-44 shrink-0 border-r border-stone-100 overflow-y-auto py-2">
            <button
              v-for="s in sections" :key="s.key"
              @click="activeSection = s.key"
              class="w-full flex items-center gap-2.5 px-4 py-2 text-left text-sm transition-colors"
              :class="activeSection === s.key
                ? 'text-brand-600 bg-brand-50/60 font-medium'
                : 'text-ink-600 hover:bg-stone-50 hover:text-ink-900'">
              <i :class="s.icon" class="text-base"></i>
              <span class="truncate">{{ s.label }}</span>
            </button>
          </nav>

          <!-- Right Content -->
          <div class="flex-1 overflow-y-auto px-6 py-5">
            <ClaudeConfigSection v-if="activeSection === 'claude'" :visible="visible" />
            <LlmConfigSection v-if="activeSection === 'llm'" :visible="visible" />
            <ExportDomainSection v-if="activeSection === 'export-domain'" :visible="visible" />
            <StyleGenConfigSection v-if="activeSection === 'stylegen'" :visible="visible" />
            <UiStyleSection v-if="activeSection === 'ui-style'" :visible="visible" />
            <CocreateConfigSection v-if="activeSection === 'cocreate'" :visible="visible" />
            <WhisperSection v-if="activeSection === 'whisper'" :visible="visible" />
            <SkillsSection v-if="activeSection === 'skills'" :visible="visible" />
            <GitRemoteSection v-if="activeSection === 'git-remote'" :visible="visible" />
            <GitVersionSection v-if="activeSection === 'git-version'" :visible="visible" />
          </div>
        </div>

        <!-- Mobile: Accordion -->
        <div class="sm:hidden flex-1 overflow-y-auto">
          <div v-for="s in sections" :key="s.key" class="border-b border-stone-100 last:border-b-0">
            <button
              @click="expandedSection = expandedSection === s.key ? null : s.key"
              class="w-full flex items-center justify-between px-5 py-3 text-left transition-colors"
              :class="expandedSection === s.key ? 'bg-brand-50/40' : 'hover:bg-stone-50'">
              <div class="flex items-center gap-2.5">
                <i :class="[s.icon, 'text-base', expandedSection === s.key ? 'text-brand-600' : 'text-ink-400']"></i>
                <span class="text-sm font-medium" :class="expandedSection === s.key ? 'text-brand-600' : 'text-ink-700'">{{ s.label }}</span>
              </div>
              <i class="ph ph-caret-right text-xs text-ink-400 transition-transform duration-200" :class="{ 'rotate-90': expandedSection === s.key }"></i>
            </button>
            <div v-show="expandedSection === s.key" class="px-5 pb-4">
              <ClaudeConfigSection v-if="s.key === 'claude'" :visible="visible" />
              <LlmConfigSection v-if="s.key === 'llm'" :visible="visible" />
              <ExportDomainSection v-if="s.key === 'export-domain'" :visible="visible" />
              <StyleGenConfigSection v-if="s.key === 'stylegen'" :visible="visible" />
              <UiStyleSection v-if="s.key === 'ui-style'" :visible="visible" />
              <CocreateConfigSection v-if="s.key === 'cocreate'" :visible="visible" />
              <WhisperSection v-if="s.key === 'whisper'" :visible="visible" />
              <SkillsSection v-if="s.key === 'skills'" :visible="visible" />
              <GitRemoteSection v-if="s.key === 'git-remote'" :visible="visible" />
              <GitVersionSection v-if="s.key === 'git-version'" :visible="visible" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref } from 'vue'
import ClaudeConfigSection from './settings/ClaudeConfigSection.vue'
import LlmConfigSection from './settings/LlmConfigSection.vue'
import ExportDomainSection from './settings/ExportDomainSection.vue'
import StyleGenConfigSection from './settings/StyleGenConfigSection.vue'
import UiStyleSection from './settings/UiStyleSection.vue'
import CocreateConfigSection from './settings/CocreateConfigSection.vue'
import WhisperSection from './settings/WhisperSection.vue'
import SkillsSection from './settings/SkillsSection.vue'
import GitRemoteSection from './settings/GitRemoteSection.vue'
import GitVersionSection from './settings/GitVersionSection.vue'

const props = defineProps({ visible: Boolean })
const emit = defineEmits(['close'])

const sections = [
  { key: 'claude', label: 'Claude Code', icon: 'ph ph-robot' },
  { key: 'llm', label: '二次结构化', icon: 'ph ph-arrows-split' },
  { key: 'export-domain', label: '导出泛域名', icon: 'ph ph-globe-simple' },
  { key: 'stylegen', label: 'UI 风格生成', icon: 'ph ph-paint-brush' },
  { key: 'ui-style', label: 'UI 风格', icon: 'ph ph-palette' },
  { key: 'cocreate', label: '智创分析 AI', icon: 'ph ph-brain' },
  { key: 'whisper', label: '语音输入', icon: 'ph ph-microphone' },
  { key: 'skills', label: 'Skills', icon: 'ph ph-puzzle-piece' },
  { key: 'git-remote', label: 'Git 远程仓库', icon: 'ph ph-cloud-arrow-up' },
  { key: 'git-version', label: 'Git 版本管理', icon: 'ph ph-git-branch' },
]

const activeSection = ref('claude')
const expandedSection = ref(null)
</script>
