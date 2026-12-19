import { ref } from 'vue'

/**
 * 项目（TASK-05）：一组应用 + 相关会话的逻辑归属。
 * 项目只是组织关系，不对应独立的容器、代码仓库或权限边界；接口见 control/server/routes/app-projects.routes.js。
 */
const API = ''

async function request(path, options) {
  const r = await fetch(`${API}${path}`, options && options.body !== undefined
    ? { method: options.method || 'GET', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }
    : { method: (options && options.method) || 'GET' })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || d.success === false) throw new Error(d.error || `请求失败（${r.status}）`)
  return d
}

export function useProjects() {
  const projects = ref([])

  async function fetchProjects() {
    try {
      const d = await request('/api/app-projects')
      projects.value = d.data || []
    } catch {
      // 读取失败时保留上一次的列表
    }
    return projects.value
  }

  // 以下几个操作成功后都返回更新后的项目对象
  async function createProject(payload) {
    const d = await request('/api/app-projects', { method: 'POST', body: { name: payload.name, description: payload.description || '' } })
    await fetchProjects()
    return d.data
  }
  async function updateProject(id, payload) {
    const d = await request(`/api/app-projects/${id}`, { method: 'PATCH', body: { name: payload.name, description: payload.description || '' } })
    await fetchProjects()
    return d.data
  }
  // 删除项目只解除应用和会话的归属，不删除任何应用、会话或代码
  async function deleteProject(id) {
    await request(`/api/app-projects/${id}`, { method: 'DELETE' })
    await fetchProjects()
  }
  // 把已有应用加入项目（一个应用最多属于一个项目）
  async function addApp(projectId, pageId) {
    const d = await request(`/api/app-projects/${projectId}/apps`, { method: 'POST', body: { pageId } })
    await fetchProjects()
    return d.data
  }
  async function removeApp(projectId, pageId) {
    const d = await request(`/api/app-projects/${projectId}/apps/${pageId}`, { method: 'DELETE' })
    await fetchProjects()
    return d.data
  }

  return { projects, fetchProjects, createProject, updateProject, deleteProject, addApp, removeApp }
}
