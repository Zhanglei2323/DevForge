<template>
  <div>
    <div class="flex items-center justify-between mb-4">
      <div>
        <h3 class="font-medium text-ink-900">Skills</h3>
        <p class="text-xs text-ink-500 mt-0.5">Claude Code 的扩展能力，可在对话中自动使用</p>
      </div>
      <div class="flex items-center gap-2">
        <span v-if="skills.length" class="text-[11px] px-2 py-0.5 bg-stone-100 text-ink-500 rounded-full font-medium">{{ skills.length }}</span>
        <button @click="showCreateForm = !showCreateForm"
          class="text-xs font-medium px-3 py-1.5 rounded-full border border-stone-200 text-ink-600 hover:bg-stone-50 transition-colors">
          <i class="ph ph-plus mr-1"></i>手动添加
        </button>
      </div>
    </div>

    <!-- Create Form -->
    <div v-if="showCreateForm" class="mb-4 p-4 bg-surface rounded-xl border border-stone-200">
      <div class="space-y-3">
        <div>
          <label class="text-xs font-medium text-ink-700 mb-1 block">名称</label>
          <input v-model="newSkill.name" placeholder="例如: weather-api" class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors" />
        </div>
        <div>
          <label class="text-xs font-medium text-ink-700 mb-1 block">描述</label>
          <input v-model="newSkill.description" placeholder="这个 skill 的用途" class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors" />
        </div>
        <div>
          <label class="text-xs font-medium text-ink-700 mb-1 block">内容</label>
          <textarea v-model="newSkill.content" rows="5" placeholder="Skill 的详细说明、API 端点、使用方式等..." class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 resize-none transition-colors font-mono"></textarea>
        </div>
        <div class="flex gap-2 justify-end">
          <button @click="showCreateForm = false" class="text-xs px-3 py-1.5 text-ink-500 hover:text-ink-900 transition-colors">取消</button>
          <button @click="handleCreate" :disabled="!newSkill.name || !newSkill.description" class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">创建</button>
        </div>
      </div>
    </div>

    <!-- Skills List -->
    <div v-if="skills.length" class="space-y-2">
      <div v-for="skill in skills" :key="skill.folder" class="group p-4 bg-surface rounded-xl border border-stone-200 hover:border-stone-300 transition-colors">
        <div class="flex items-start justify-between">
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-medium text-sm text-ink-900">{{ skill.name }}</span>
              <span class="text-[10px] px-2 py-0.5 bg-brand-50 text-brand-600 rounded-full font-medium">skill</span>
            </div>
            <p class="text-xs text-ink-500 mt-1 line-clamp-2">{{ skill.description }}</p>
          </div>
          <div class="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-3">
            <button @click="viewSkill(skill)" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors" :title="expandedSkill === skill.folder ? '收起' : '查看'">
              <i :class="expandedSkill === skill.folder ? 'ph ph-eye-slash' : 'ph ph-eye'" class="text-sm"></i>
            </button>
            <button @click="startEdit(skill)" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-brand-600 hover:bg-brand-50 rounded-full transition-colors" title="编辑">
              <i class="ph ph-pencil-simple text-sm"></i>
            </button>
            <button @click="handleDelete(skill.folder)" class="w-7 h-7 flex items-center justify-center text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-colors" title="删除">
              <i class="ph ph-trash text-sm"></i>
            </button>
          </div>
        </div>

        <!-- Expanded Content (view mode) -->
        <div v-if="expandedSkill === skill.folder && editingSkill !== skill.folder" class="mt-3 pt-3 border-t border-stone-200">
          <pre class="text-xs text-ink-700 whitespace-pre-wrap font-mono bg-paper p-3 rounded-lg border border-stone-100 max-h-60 overflow-y-auto">{{ skill.content }}</pre>
        </div>

        <!-- Edit Mode -->
        <div v-if="editingSkill === skill.folder" class="mt-3 pt-3 border-t border-stone-200">
          <div class="space-y-3">
            <div>
              <label class="text-xs font-medium text-ink-700 mb-1 block">名称</label>
              <input v-model="editSkillData.name" class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors" />
            </div>
            <div>
              <label class="text-xs font-medium text-ink-700 mb-1 block">描述</label>
              <input v-model="editSkillData.description" class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 transition-colors" />
            </div>
            <div>
              <label class="text-xs font-medium text-ink-700 mb-1 block">内容</label>
              <textarea v-model="editSkillData.content" rows="8" class="w-full px-3 py-2 text-sm bg-paper border border-stone-200 rounded-lg outline-none focus:border-brand-300 resize-none transition-colors font-mono"></textarea>
            </div>
            <div class="flex gap-2 justify-end">
              <button @click="cancelEdit" class="text-xs px-3 py-1.5 text-ink-500 hover:text-ink-900 transition-colors">取消</button>
              <button @click="handleUpdate" :disabled="editSkillSaving || !editSkillData.name || !editSkillData.description"
                class="text-xs font-medium px-4 py-1.5 bg-brand-500 text-white rounded-full hover:bg-brand-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                {{ editSkillSaving ? '保存中...' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else class="text-center py-10 text-ink-400">
      <div class="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3">
        <i class="ph ph-puzzle-piece text-2xl text-ink-300"></i>
      </div>
      <p class="text-sm font-medium text-ink-700">暂无 Skills</p>
      <p class="text-xs mt-1">在对话中描述 API 文档即可自动创建，或手动添加</p>
    </div>
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ visible: Boolean })
const API = ''

const skills = ref([])
const showCreateForm = ref(false)
const expandedSkill = ref(null)
const newSkill = ref({ name: '', description: '', content: '' })
const editingSkill = ref(null)
const editSkillData = ref({ name: '', description: '', content: '' })
const editSkillSaving = ref(false)

async function fetchSkills() {
  try {
    const r = await fetch(`${API}/api/skills`)
    const d = await r.json()
    if (d.success) skills.value = d.data
  } catch {}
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
