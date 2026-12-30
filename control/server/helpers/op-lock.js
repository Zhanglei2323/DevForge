/**
 * “会改写代码仓库的操作”之间的互斥（TASK-12）。
 *
 * 版本回退和“彻底删除应用”都会改写代码仓库里的文件、并且各自带一套失败恢复。两个同时进行的话，
 * 一方的恢复会把另一方刚做的改动一起撤掉，或者两边的文件校验互相干扰。所以同一时间只允许其中一个在进行。
 * 任务在执行、发布在进行这两种情况由各自模块判断（isTaskRunning、isPublishing），不在这里。
 *
 * 纯内存实现：进程重启后自然清空。不访问网络和磁盘，便于单测。
 */

const LABELS = { rollback: '版本回退', purge: '彻底删除应用' };
const holders = new Map();          // 操作名 → 开始时间

/** 当前正在进行的操作名；没有就是空串 */
export function currentOperation() {
  return holders.keys().next().value || '';
}

/** 有操作正在进行时写给用户看的一句话（发消息、发布这些要改代码或读代码的操作，这时不能开始）；没有操作在进行就是空串 */
export function ongoingMessage() {
  const name = currentOperation();
  return name ? `${LABELS[name] || name}正在进行，请等它结束再试` : '';
}

/**
 * 申请开始一个操作。成功时返回 { ok: true, release }，release 幂等；
 * 已经有操作在进行时返回 { ok: false, heldBy, message }，message 是写给用户看的原因。
 */
export function tryAcquire(name) {
  for (const other of holders.keys()) {
    if (other !== name) return { ok: false, heldBy: other, message: `正在${LABELS[other] || other}，请等它结束再试` };
  }
  if (holders.has(name)) return { ok: false, heldBy: name, message: `另一个${LABELS[name] || name}操作正在进行，请稍后再试` };
  holders.set(name, Date.now());
  let released = false;
  return {
    ok: true,
    heldBy: '',
    message: '',
    release() {
      if (released) return;
      released = true;
      holders.delete(name);
    }
  };
}
