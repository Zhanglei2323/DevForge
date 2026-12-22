<template>
  <!-- 新建 / 编辑项目 -->
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-black/60" @click="$emit('close')"></div>
      <form @submit.prevent="submit" class="modal relative w-full max-w-sm animate-fade-in-up" data-testid="project-form">
        <div class="modal-head">
          <h3 class="modal-title flex items-center gap-2.5">
            <span class="inline-flex items-center justify-center w-7 h-7 rounded bg-accent-soft text-accent"><i class="ph ph-folder-simple"></i></span>
            {{ project ? '编辑项目' : '新建项目' }}
          </h3>
          <button type="button" @click="$emit('close')" class="icon-btn" title="关闭">
            <i class="ph ph-x"></i>
          </button>
        </div>
        <div class="px-5 py-4 space-y-4">
          <div>
            <label class="label mb-1.5">项目名称</label>
            <input ref="nameRef" v-model="form.name" type="text" maxlength="60" placeholder="例如：爱迪声 KTV" class="input" data-testid="project-name" />
          </div>
          <div>
            <label class="label mb-1.5">描述（可选）</label>
            <textarea v-model="form.description" rows="3" maxlength="500" placeholder="这个项目包含哪些应用端，例如：用户端 / 管理后台 / 收银端" class="input resize-none" data-testid="project-description"></textarea>
          </div>
          <p v-if="error" class="notice notice-err" data-testid="project-form-error"><i class="ph ph-warning-circle"></i><span>{{ error }}</span></p>
          <p class="text-xs text-fg-3 leading-5">
            项目只用来把相关的应用和对话归到一起，不对应独立的容器或代码仓库。
          </p>
        </div>
        <div class="modal-foot">
          <button type="button" @click="$emit('close')" class="btn">取消</button>
          <button type="submit" :disabled="saving || !form.name.trim()" class="btn btn-primary min-w-[5.5rem]" data-testid="project-submit">
            <i v-if="saving" class="ph ph-circle-notch animate-spin"></i>
            {{ saving ? '保存中...' : '保存' }}
          </button>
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
