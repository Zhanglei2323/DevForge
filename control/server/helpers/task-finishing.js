/**
 * 正在收尾的任务（TASK-04C 收尾）。
 *
 * 模型执行完之后任务还没有结束：还要登记页面、重启并验证应用、提交版本、保存回复。
 * 这段时间没有可以终止的进程，但用户仍然可能点"中断"。收尾期间的取消这样处理：
 *   - 不打断正在进行的哪一步（重启应用、提交版本做到一半停下来会留下不一致的状态）；
 *   - 在下一个可以停下的位置结束：不再开始后续步骤，不保存回复，不广播 completed；
 *   - 写一条说明，告诉用户任务停在了哪一步，然后广播 cancelled。
 * 取消请求本身记在原有的中断标记里（queue.js 的 abortedConversations），不另建一套状态。
 *
 * 对话页和画板的任务流程都用它；取消接口据此区分"模型还在执行"和"正在收尾"。
 */
const finishingTasks = new Set();       // conversationId

/** 模型执行完毕，任务进入收尾 */
export const markFinishing = conversationId => finishingTasks.add(conversationId);
/** 任务结束（无论以哪种方式） */
export const unmarkFinishing = conversationId => finishingTasks.delete(conversationId);
export const isFinishing = conversationId => finishingTasks.has(conversationId);
