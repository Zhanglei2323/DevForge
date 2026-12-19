import {
  broadcast as wsBroadcast, markProcessing as wsMarkProcessing, markQueued, clearQueued, clearProcessing,
  getProcessingList, getQueuedList
} from '../modules/websocket.js';
import { markFinishing as tfMarkFinishing, unmarkFinishing as tfUnmarkFinishing, isFinishing } from '../helpers/task-finishing.js';
import { observeBroadcast, onProcessing, onFinishing } from '../modules/task-center.js';

/**
 * 任务流程使用的实时事件入口（TASK-05 任务中心）。
 *
 * 对话页和画板的任务流程原来直接从 modules/websocket.js、helpers/task-finishing.js 引入这几个函数；
 * 现在改为从这里引入同名函数：原函数原样调用、行为不变，只是多一步"把发生的事情告诉任务中心"
 * （modules/task-center.js）。这样任务流程里的广播、状态标记一行都不用改，任务记录跟着真实事件走。
 *
 * 这里的函数不改变任何 WebSocket 消息的类型和字段；task_updated 是任务中心另外追加的新消息类型。
 */
export function broadcast(message) {
  try { observeBroadcast(message); } catch (e) { console.warn('[TaskCenter] 处理任务事件出错:', e.message); }
  wsBroadcast(message);
}

export function markProcessing(conversationId) {
  wsMarkProcessing(conversationId);
  try { onProcessing(conversationId); } catch (e) { console.warn('[TaskCenter] 记录任务开始出错:', e.message); }
}

export function markFinishing(conversationId) {
  tfMarkFinishing(conversationId);
  try { onFinishing(conversationId); } catch (e) { console.warn('[TaskCenter] 记录任务收尾出错:', e.message); }
}

export { markQueued, clearQueued, clearProcessing, getProcessingList, getQueuedList, isFinishing };
export const unmarkFinishing = tfUnmarkFinishing;
