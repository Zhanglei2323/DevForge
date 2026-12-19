import express from 'express';
import { isSafeId } from '../helpers/safe-path.js';
import { listTasks, getTask, TASK_STATUSES } from '../modules/task-center.js';
import { cancelConversationTask, removeQueuedMessage } from './conversations.routes.js';

/**
 * 全局任务中心接口（TASK-05）。需要控制台登录。
 * 取消任务不另建一套取消逻辑：仍然调用对话流程原有的取消处理（同一个函数）。
 */
const router = express.Router();

router.get('/api/tasks', (req, res) => {
  try {
    const query = req.query || {};
    const status = typeof query.status === 'string' ? query.status : 'all';
    const projectId = typeof query.projectId === 'string' && isSafeId(query.projectId) ? query.projectId : '';
    const conversationId = typeof query.conversationId === 'string' && isSafeId(query.conversationId) ? query.conversationId : '';
    const limit = Math.max(1, Math.min(parseInt(query.limit, 10) || 50, 200));
    const offset = Math.max(0, parseInt(query.offset, 10) || 0);
    if (status !== 'all' && status !== 'active' && !TASK_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: '未知的状态筛选' });
    }
    const result = listTasks({ status, projectId, conversationId, limit, offset });
    res.json({ success: true, ...result, statuses: TASK_STATUSES });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/api/tasks/:id', (req, res) => {
  try {
    const task = getTask(req.params.id);
    if (!task) return res.status(404).json({ success: false, error: '任务不存在' });
    res.json({ success: true, data: task });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 调用对话流程原有的处理函数：它按 (req.params, req.body) 取值、用 res.status()/res.json() 返回结果
const mockResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; }
});

router.post('/api/tasks/:id/cancel', async (req, res) => {
  try {
    const task = getTask(req.params.id);
    if (!task) return res.status(404).json({ success: false, error: '任务不存在' });
    if (!['queued', 'running', 'finishing'].includes(task.status)) {
      return res.status(409).json({ success: false, error: '任务已经结束，不能取消' });
    }
    const conversationId = task.conversation_id;
    if (!conversationId || !isSafeId(conversationId)) {
      return res.status(409).json({ success: false, error: '这个任务没有关联的会话，无法取消' });
    }
    const mock = mockResponse();
    // 还排在会话等待队列里的任务：只移除这一条，不影响同一个会话里正在执行的任务
    if (task.status === 'queued' && task.queue_position) {
      await removeQueuedMessage({ params: { id: conversationId, messageId: task.message_id }, body: {} }, mock);
    } else {
      await cancelConversationTask({ params: { id: conversationId }, body: req.body || {} }, mock);
    }
    if (mock.statusCode >= 400) return res.status(mock.statusCode).json(mock.body || { success: false, error: '取消失败' });
    res.json(mock.body || { success: true });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
