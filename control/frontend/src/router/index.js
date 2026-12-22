import { createRouter, createWebHistory } from 'vue-router'
import CollectionView from '../views/CollectionView.vue'
import CoCreateView from '../views/CoCreateView.vue'
import ChatView from '../views/ChatView.vue'
import CanvasView from '../views/CanvasView.vue'
import TasksView from '../views/TasksView.vue'
import VisualEditView from '../views/VisualEditView.vue'
import FilesView from '../views/FilesView.vue'
import TerminalView from '../views/TerminalView.vue'
import ReleaseView from '../views/ReleaseView.vue'

// 页面都静态引入（打包成一个文件）：工作台的导航一次就能用，也便于在 jsdom 里直接加载构建产物测试
const routes = [
  { path: '/', name: 'collection', component: CollectionView },
  { path: '/cocreate', name: 'cocreate', component: CoCreateView },
  { path: '/chat', name: 'chat', component: ChatView },
  { path: '/canvas', name: 'canvas', component: CanvasView },
  // TASK-05：全局任务中心、可视化编辑（按需打开：/visual-edit?pageId=…）
  { path: '/tasks', name: 'tasks', component: TasksView },
  { path: '/visual-edit', name: 'visual-edit', component: VisualEditView },
  // TASK-06：原来收在页面底部或侧栏里的文件管理、终端与日志、版本与发布，各自成为主导航里的一页
  { path: '/files', name: 'files', component: FilesView },
  { path: '/terminal', name: 'terminal', component: TerminalView },
  { path: '/release', name: 'release', component: ReleaseView }
]

export default createRouter({ history: createWebHistory(), routes })
