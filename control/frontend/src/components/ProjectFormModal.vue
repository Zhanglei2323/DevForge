<template>
  <!-- 新建 / 编辑项目 -->
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-ink-900/20 backdrop-blur-[3px]" @click="$emit('close')"></div>
      <form @submit.prevent="submit" class="relative bg-paper rounded-2xl shadow-float border border-stone-200 w-full max-w-sm animate-fade-in-up" data-testid="project-form">
        <div class="flex items-center justify-between px-6 pt-5 pb-2">
          <h3 class="font-serif text-lg font-semibold text-ink-900">{{ project ? '编辑项目' : '新建项目' }}</h3>
          <button type="button" @click="$emit('close')" class="w-8 h-8 flex items-center justify-center text-ink-400 hover:text-ink-900 hover:bg-stone-100 rounded-full transition-colors">
            <i class="ph ph-x text-lg"></i>
          </button>
        </div>
        <div class="px-6 pb-6 space-y-4">
          <div>
            <label class="block text-xs font-medium text-ink-600 mb-1.5">项目名称</label>
            <input ref="nameRef" v-model="form.name" type="text" maxlength="60" placeholder="例如：爱迪声 KTV" class="input" data-testid="project-name" />
          </div>
          <div>
            <label class="block text-xs font-medium text-ink-600 mb-1.5">描述（可选）</label>
            <textarea v-model="form.description" rows="3" maxlength="500" placeholder="这个项目包含哪些应用端，例如：用户端 / 管理后台 / 收银端" class="input resize-none" data-testid="project-description"></textarea>
          </div>
          <p v-if="error" class="text-xs text-red-600" data-testid="project-form-error">{{ error }}</p>
          <p class="text-[11px] text-ink-400 leading-relaxed">
            项目只用来把相关的应用和对话归到一起，不对应独立的容器或代码仓库。
          </p>
          <div class="flex gap-3 pt-1">
            <button type="button" @click="$emit('close')" class="flex-1 py-2.5 text-sm font-medium text-ink-600 bg-surface rounded-xl hover:bg-stone-100 transition-colors">取消</button>
            <button type="submit" :disabled="saving || !form.name.trim()" class="flex-1 py-2.5 bg-ink-900 text-white text-sm font-medium rounded-xl hover:bg-ink-800 transition-colors disabled:opacity-50" data-testid="project-submit">
              {{ saving ? '保存中...' : '保存' }}
            </button>
          </div>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, reactive, watch, nextTick } from 'vue'

const props = defineProps({ visible: Boolean, project: { type: Object, default: null }, saving: Boolean })
const emit = defineEmits(['close', 'submit'])

const form = reactive({ name: '', description: '' })
const error = ref('')
const nameRef = ref(null)

watch(() => props.visible, async (visible) => {
  if (!visible) return
  form.name = props.project?.name || ''
  form.description = props.project?.description || ''
  error.value = ''
  await nextTick()
  nameRef.value?.focus?.()
}, { immediate: true })

function submit() {
  const name = form.name.trim()
  if (!name) {
    error.value = '请填写项目名称'
    return
  }
  emit('submit', { name, description: form.description.trim() })
}
defineExpose({ showError: (text) => { error.value = text } })
</script>

<style scoped>
.input {
  width: 100%;
  padding: 10px 14px;
  font-size: 14px;
  border: 1px solid #e7e5e4;
  border-radius: 12px;
  outline: none;
  transition: border-color 0.15s;
}
.input:focus { border-color: #a8a29e; }
</style>
