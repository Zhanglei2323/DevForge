<template>
  <div>
    <div class="flex items-start justify-between gap-3 mb-4">
      <div class="min-w-0">
        <h3 class="text-base font-semibold text-fg">Skills</h3>
        <p class="text-xs text-fg-3 mt-1 leading-5">Claude Code 的扩展能力，在对话中可以自动使用；也可以在对话里描述需求让它创建</p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span v-if="skills.length" class="chip">{{ skills.length }}</span>
        <button type="button" @click="showCreateForm = !showCreateForm" class="btn btn-sm" :class="showCreateForm ? 'bg-raised' : ''">
          <i class="ph ph-plus"></i>手动添加
        </button>
      </div>
    </div>

    <!-- 手动添加 -->
    <div v-if="showCreateForm" class="mb-4 p-4 border border-accent-soft bg-panel rounded-md">
      <div class="space-y-3">
        <div>
          <label class="label mb-1.5" for="skill-new-name">名称</label>
          <input id="skill-new-name" v-model="newSkill.name" placeholder="例如: weather-api" spellcheck="false" class="input mono" />
        </div>
        <div>
          <label class="label mb-1.5" for="skill-new-desc">描述</label>
          <input id="skill-new-desc" v-model="newSkill.description" placeholder="这个 skill 的用途" class="input" />
        </div>
        <div>
          <label class="label mb-1.5" for="skill-new-content">内容</label>
          <textarea id="skill-new-content" v-model="newSkill.content" rows="5" placeholder="Skill 的详细说明、API 端点、使用方式等..." spellcheck="false" class="input mono resize-none"></textarea>
        </div>
        <div class="flex gap-2 justify-end">
          <button type="button" @click="showCreateForm = false" class="btn btn-ghost">取消</button>
          <button type="button" @click="handleCreate" :disabled="!newSkill.name || !newSkill.description" class="btn btn-primary">创建</button>
        </div>
      </div>
    </div>

    <!-- 列表 -->
    <div v-if="skills.length" class="panel panel-rows overflow-hidden">
      <div v-for="skill in skills" :key="skill.folder" class="group p-4 border-b border-line-0 last:border-b-0 transition-colors duration-100 hover:bg-stone-50">
        <div class="flex items-start justify-between">
          <button type="button" class="flex-1 min-w-0 text-left cursor-pointer" @click="viewSkill(skill)" :title="expandedSkill === skill.folder ? '收起内容' : '查看内容'">
            <div class="flex items-center gap-2">
              <i class="ph ph-caret-right text-fg-3 text-xs transition-transform duration-150" :class="{ 'rotate-90': expandedSkill === skill.folder }"></i>
              <span class="font-medium text-sm text-fg">{{ skill.name }}</span>
              <code class="mono text-fg-3">{{ skill.folder }}</code>
            </div>
            <p class="text-xs text-fg-3 mt-1 pl-4 line-clamp-2">{{ skill.description }}</p>
          </button>
          <div class="flex gap-0.5 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 ml-3 -mr-1.5">
            <button type="button" @click="viewSkill(skill)" class="icon-btn icon-btn-sm" :title="expandedSkill === skill.folder ? '收起' : '查看'">
              <i :class="expandedSkill === skill.folder ? 'ph ph-eye-slash' : 'ph ph-eye'"></i>
            </button>
            <button type="button" @click="startEdit(skill)" class="icon-btn icon-btn-sm" title="编辑">
              <i class="ph ph-pencil-simple"></i>
            </button>
            <button type="button" @click="handleDelete(skill.folder)" class="icon-btn icon-btn-sm hover:!text-err" title="删除">
              <i class="ph ph-trash"></i>
            </button>
          </div>
        </div>

        <!-- 内容（查看） -->
        <div v-if="expandedSkill === skill.folder && editingSkill !== skill.folder" class="mt-3 pt-3 border-t border-line-0">
          <pre class="mono whitespace-pre-wrap break-words text-fg-2 bg-sunken p-3 rounded border border-line-0 max-h-60 overflow-y-auto">{{ skill.content }}</pre>
        </div>

        <!-- 编辑 -->
        <div v-if="editingSkill === skill.folder" class="mt-3 pt-3 border-t border-line-0">
          <div class="space-y-3">
            <div>
              <label class="label mb-1.5">名称</label>
              <input v-model="editSkillData.name" spellcheck="false" class="input mono" />
            </div>
            <div>
              <label class="label mb-1.5">描述</label>
              <input v-model="editSkillData.description" class="input" />
            </div>
            <div>
              <label class="label mb-1.5">内容</label>
              <textarea v-model="editSkillData.content" rows="8" spellcheck="false" class="input mono resize-none"></textarea>
            </div>
            <div class="flex gap-2 justify-end">
              <button type="button" @click="cancelEdit" class="btn btn-ghost">取消</button>
              <button type="button" @click="handleUpdate" :disabled="editSkillSaving || !editSkillData.name || !editSkillData.description" class="btn btn-primary min-w-[5rem]">
                <i v-if="editSkillSaving" class="ph ph-circle-notch animate-spin"></i>
                {{ editSkillSaving ? '保存中...' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 还在读取 / 没有读到清单：如实说明并可重试，不显示成“暂无 Skills”（TASK-11） -->
    <div v-else-if="skillsLoading" class="empty">
      <i class="ph ph-circle-notch animate-spin"></i>
      <p>读取中…</p>
    </div>
    <div v-else-if="skillsError" class="empty" data-testid="skills-load-error" role="alert">
      <i class="ph ph-plug"></i>
      <p class="empty-title">Skills 没有读到</p>
      <p>{{ reasonOf(skillsError) }}</p>
      <button type="button" class="btn btn-sm mt-3" @click="fetchSkills">重试</button>
    </div>

    <!-- 空状态 -->
    <div v-else class="empty">
      <i class="ph ph-puzzle-piece"></i>
      <p class="empty-title">暂无 Skills</p>
      <p>在对话中描述 API 文档即可自动创建，或手动添加</p>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'
import { request, reasonOf } from '../../utils/api'

const props = defineProps({ visible: Boolean })
const API = ''

const skills = ref([])
// 读取情况（TASK-11）：没有读到清单时记下原因（见 utils/api.js），界面上说明原因并可重试
const skillsLoading = ref(false)
const skillsError = ref(null)
const showCreateForm = ref(false)
const expandedSkill = ref(null)
const newSkill = ref({ name: '', description: '', content: '' })
const editingSkill = ref(null)
const editSkillData = ref({ name: '', description: '', content: '' })
const editSkillSaving = ref(false)

async function fetchSkills() {
  skillsLoading.value = true
  const res = await request(`${API}/api/skills`)
  skillsLoading.value = false
  if (!res.ok) { skillsError.value = res; return }
  skillsError.value = null
  skills.value = Array.isArray(res.data) ? res.data : []
}

function viewSkill(skill) {
  expandedSkill.value = expandedSkill.value === skill.folder ? null : skill.folder
}

async function handleCreate() {
  if (!newSkill.value.name || !newSkill.value.description) return
  try {
    await fetch(`${API}/api/skills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newSkill.value)
    })
    newSkill.value = { name: '', description: '', content: '' }
    showCreateForm.value = false
    fetchSkills()
  } catch {}
}

async function handleDelete(name) {
  if (!confirm(`确定删除 Skill「${name}」？`)) return
  try {
    await fetch(`${API}/api/skills/${name}`, { method: 'DELETE' })
    fetchSkills()
  } catch {}
}

function startEdit(skill) {
  editingSkill.value = skill.folder
  editSkillData.value = { name: skill.name, description: skill.description, content: skill.content || '' }
  expandedSkill.value = null
}

function cancelEdit() {
  editingSkill.value = null
  editSkillData.value = { name: '', description: '', content: '' }
}

async function handleUpdate() {
  if (!editingSkill.value || !editSkillData.value.name || !editSkillData.value.description) return
  editSkillSaving.value = true
  try {
    const r = await fetch(`${API}/api/skills/${editingSkill.value}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(editSkillData.value)
    })
    const d = await r.json()
    if (d.success) {
      editingSkill.value = null
      editSkillData.value = { name: '', description: '', content: '' }
      fetchSkills()
    }
  } catch {}
  editSkillSaving.value = false
}

watch(() => props.visible, (v) => { if (v) fetchSkills() }, { immediate: true })
</script>
