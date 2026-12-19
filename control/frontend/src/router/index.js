import { createRouter, createWebHistory } from 'vue-router'
import CollectionView from '../views/CollectionView.vue'
import CoCreateView from '../views/CoCreateView.vue'
import ChatView from '../views/ChatView.vue'
import CanvasView from '../views/CanvasView.vue'
import TasksView from '../views/TasksView.vue'
import VisualEditView from '../views/VisualEditView.vue'

const routes = [
  { path: '/', name: 'collection', component: CollectionView },
  { path: '/cocreate', name: 'cocreate', component: CoCreateView },
  { path: '/chat', name: 'chat', component: ChatView },
  { path: '/canvas', name: 'canvas', component: CanvasView },
  // TASK-05：全局任务中心、可视化编辑（按需打开：/visual-edit?pageId=…）
  { path: '/tasks', name: 'tasks', component: TasksView },
  { path: '/visual-edit', name: 'visual-edit', component: VisualEditView }
]

export default createRouter({ history: createWebHistory(), routes })
