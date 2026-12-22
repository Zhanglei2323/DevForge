<template>
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6">
      <!-- 遮罩 -->
      <div class="absolute inset-0 bg-black/60" @click="$emit('close')"></div>

      <!-- 宽屏（640px 以上）高度固定：切换分类时窗口和左侧分类列表不会随着内容多少上下跳动，内容多时在右侧滚动 -->
      <div class="modal relative w-full max-w-3xl max-h-[86vh] sm:max-h-[82vh] sm:h-[82vh] flex flex-col overflow-hidden animate-fade-in-up" data-testid="settings-modal">
        <!-- 标题栏 -->
        <div class="modal-head shrink-0">
          <h2 class="modal-title flex items-center gap-2.5"><i class="ph ph-gear-six text-base text-fg-3"></i>设置</h2>
          <button type="button" @click="$emit('close')" class="icon-btn" title="关闭" data-testid="settings-close">
            <i class="ph ph-x"></i>
          </button>
        </div>

        <!-- 宽屏：左侧分类 + 右侧内容。按窗口宽度只渲染其中一种布局（原来两种都渲染、各挂一份，同一个分区会重复读取接口） -->
        <div v-if="!isNarrow" class="flex flex-1 min-h-0">
          <nav class="w-44 shrink-0 border-r border-line overflow-y-auto py-2 bg-sidebar">
            <button
              v-for="s in sections" :key="s.key"
              type="button"
              @click="activeSection = s.key"
              class="settings-nav"
              :class="activeSection === s.key ? 'is-active' : ''"
              :data-testid="'settings-nav-' + s.key">
              <i :class="s.icon"></i>
              <span class="truncate">{{ s.label }}</span>
            </button>
          </nav>

          <div class="flex-1 overflow-y-auto px-6 py-5">
            <ModelProfilesSection v-if="activeSection === 'claude'" :visible="visible" />
            <LlmConfigSection v-if="activeSection === 'llm'" :visible="visible" />
            <ExportDomainSection v-if="activeSection === 'export-domain'" :visible="visible" />
            <StyleGenConfigSection v-if="activeSection === 'stylegen'" :visible="visible" />
            <UiStyleSection v-if="activeSection === 'ui-style'" :visible="visible" />
            <CocreateConfigSection v-if="activeSection === 'cocreate'" :visible="visible" />
            <WhisperSection v-if="activeSection === 'whisper'" :visible="visible" />
            <SkillsSection v-if="activeSection === 'skills'" :visible="visible" />
            <GitRemoteSection v-if="activeSection === 'git-remote'" :visible="visible" />
          </div>
        </div>

        <!-- 窄屏：手风琴 -->
        <div v-else class="flex-1 overflow-y-auto">
          <div v-for="s in sections" :key="s.key" class="border-b border-line-0 last:border-b-0">
            <button
              type="button"
              @click="expandedSection = expandedSection === s.key ? null : s.key"
              class="w-full flex items-center justify-between px-5 h-11 text-left transition-colors"
              :class="expandedSection === s.key ? 'bg-panel' : 'hover:bg-panel'">
              <span class="flex items-center gap-2.5 min-w-0">
                <i :class="[s.icon, 'text-base', expandedSection === s.key ? 'text-accent' : 'text-fg-3']"></i>
                <span class="text-[13px] font-medium truncate" :class="expandedSection === s.key ? 'text-fg' : 'text-fg-2'">{{ s.label }}</span>
              </span>
              <i class="ph ph-caret-right text-xs text-fg-3 transition-transform duration-200" :class="{ 'rotate-90': expandedSection === s.key }"></i>
            </button>
            <div v-show="expandedSection === s.key" class="px-5 pb-4">
              <ModelProfilesSection v-if="s.key === 'claude'" :visible="visible" />
              <LlmConfigSection v-if="s.key === 'llm'" :visible="visible" />
              <ExportDomainSection v-if="s.key === 'export-domain'" :visible="visible" />
              <StyleGenConfigSection v-if="s.key === 'stylegen'" :visible="visible" />
              <UiStyleSection v-if="s.key === 'ui-style'" :visible="visible" />
              <CocreateConfigSection v-if="s.key === 'cocreate'" :visible="visible" />
              <WhisperSection v-if="s.key === 'whisper'" :visible="visible" />
              <SkillsSection v-if="s.key === 'skills'" :visible="visible" />
              <GitRemoteSection v-if="s.key === 'git-remote'" :visible="visible" />
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import ModelProfilesSection from './ModelProfilesSection.vue'
import LlmConfigSection from './settings/LlmConfigSection.vue'
import ExportDomainSection from './settings/ExportDomainSection.vue'
import StyleGenConfigSection from './settings/StyleGenConfigSection.vue'
import UiStyleSection from './settings/UiStyleSection.vue'
import CocreateConfigSection from './settings/CocreateConfigSection.vue'
import WhisperSection from './settings/WhisperSection.vue'
import SkillsSection from './settings/SkillsSection.vue'
import GitRemoteSection from './settings/GitRemoteSection.vue'

// 版本与发布（发布记录、提交历史、回滚）已移到左侧导航的「发布与版本」页面（/release），这里不再重复
const props = defineProps({ visible: Boolean })
const emit = defineEmits(['close'])

const sections = [
  { key: 'claude', label: '模型配置', icon: 'ph ph-cpu' },
  { key: 'llm', label: '二次结构化', icon: 'ph ph-arrows-split' },
  { key: 'whisper', label: '语音输入', icon: 'ph ph-microphone' },
  { key: 'skills', label: 'Skills', icon: 'ph ph-puzzle-piece' },
  { key: 'ui-style', label: 'UI 风格', icon: 'ph ph-palette' },
  { key: 'stylegen', label: 'UI 风格生成', icon: 'ph ph-paint-brush' },
  { key: 'cocreate', label: '智创分析 AI', icon: 'ph ph-brain' },
  { key: 'git-remote', label: 'Git 远程仓库', icon: 'ph ph-cloud-arrow-up' },
  { key: 'export-domain', label: '导出泛域名', icon: 'ph ph-globe-simple' },
]

const activeSection = ref('claude')
const expandedSection = ref(null)

// 窄屏（640px 以下）用手风琴布局；窗口大小变化时切换
const narrowQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 639px)') : null
const isNarrow = ref(!!(narrowQuery && narrowQuery.matches))
const onNarrowChange = (e) => { isNarrow.value = e.matches }
onMounted(() => { if (narrowQuery) narrowQuery.addEventListener('change', onNarrowChange) })
onUnmounted(() => { if (narrowQuery) narrowQuery.removeEventListener('change', onNarrowChange) })
</script>

<style scoped>
.settings-nav {
  display: flex;
  align-items: center;
  gap: 10px;
  width: calc(100% - 16px);
  height: 34px;
  margin: 1px 8px;
  padding: 0 10px;
  border-radius: 4px;
  border-left: 2px solid transparent;
  color: var(--text-secondary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: color 0.12s, background-color 0.12s;
}
.settings-nav > i { font-size: 16px; width: 18px; text-align: center; }
.settings-nav:hover { color: var(--text-primary); background: var(--surface-raised); }
.settings-nav.is-active { color: var(--accent); background: var(--accent-tint); border-left-color: var(--accent); font-weight: 500; }
</style>
