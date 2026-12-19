import { accessSync, constants, readdirSync, readFileSync } from 'fs';

/**
 * 任务进程的回收（TASK-04C / F3）。
 *
 * 模型在任务里用工具启动的进程——例如顺手开启的开发服务器——在任务结束后可能还活着。要回收它们，先得能可靠地
 * 认出"哪些进程是这次任务启动的"。实测 Claude Code 给每条工具命令单独开一个新会话，命令一返回，命令里放到后台的
 * 进程就成了孤儿，直接挂到 1 号进程下面，和 CLI 既不在同一个会话、也没有父子关系。
 *
 * 办法：让 CLI 成为"收养孤儿的进程"（Linux 的 child subreaper，见下面的启动器）。这样它的后代一旦成为孤儿，
 * 会挂到这个 CLI 自己下面，直到 CLI 退出。任务运行期间持续记录 CLI 的后代进程（进程号 + 启动时间），
 * CLI 退出之后，把记录里仍在运行、且启动时间一致的进程结束掉。
 *
 * 归属的依据只有一条：这个进程曾经是这次 CLI 的后代。控制服务是 CLI 的父进程，终端里的用户会话、其他任务
 * 都不在它的进程树里，所以不会被波及；别的容器里的进程在这个容器的进程表里根本看不到。
 */

/**
 * 启动器：先把自己设为 child subreaper，再立即替换成真正的程序（进程号、参数、环境、输入输出都不变）。
 * 用法：python3 -c <本段代码> <程序> [参数…]
 * 程序不是可执行格式（例如没有 "#!" 行的脚本）时，与系统一样改用 /bin/sh 运行它。
 */
export const TASK_LAUNCHER = [
  'import ctypes, os, sys',
  'ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)',                      // PR_SET_CHILD_SUBREAPER
  'try:',
  '    os.execvp(sys.argv[1], sys.argv[1:])',
  'except OSError as e:',
  '    if e.errno != 8:',
  '        raise',
  '    os.execv("/bin/sh", ["/bin/sh"] + sys.argv[1:])',          // ENOEXEC
].join('\n');

function hasLauncher() {
  try {
    accessSync('/usr/bin/python3', constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
export const HAS_TASK_LAUNCHER = hasLauncher();

/** 经由启动器启动 argv（[程序, 参数…]）时应当传给 spawn 的命令和参数；镜像里没有 python3 时原样返回 */
export const withTaskLauncher = argv => (HAS_TASK_LAUNCHER ? ['python3', '-c', TASK_LAUNCHER, ...argv] : argv);

/**
 * 读一个进程在进程表里的登记项；进程不存在（或没权限）时返回 null。
 * start 是进程的启动时间：进程号被别的进程复用时它一定不同，回收之前用它核对身份。
 */
export function readProcess(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    const fields = stat.slice(end + 2).split(' ');      // 依次是 state(3)、ppid(4)、pgrp(5)、session(6)…
    return {
      pid,
      name: stat.slice(stat.indexOf('(') + 1, end),
      state: fields[0],
      ppid: Number(fields[1]),
      sid: Number(fields[3]),
      start: fields[19],                                // 第 22 个字段
    };
  } catch {
    return null;
  }
}

/** 进程表快照（不含 1 号进程、调用方自己和已经退出待收尸的僵尸进程）。读不到 /proc 时返回空数组。 */
function snapshot(selfPid = process.pid) {
  let names;
  try {
    names = readdirSync('/proc');
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 1 || pid === selfPid) continue;
    const p = readProcess(pid);
    if (p && p.state !== 'Z') out.push(p);
  }
  return out;
}

/** 进程表里会话号为 sid、还在运行的进程（不含 1 号进程和调用方自己） */
export function listSessionProcesses(sid, selfPid = process.pid) {
  if (!Number.isInteger(sid) || sid <= 1) return [];
  return snapshot(selfPid).filter(p => p.sid === sid);
}

/** pid 的全部后代（按进程表里的父进程号逐层往下找） */
export function listDescendants(pid) {
  const all = snapshot();
  const children = new Map();
  for (const p of all) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const out = [];
  for (let queue = [pid]; queue.length;) {
    const next = [];
    for (const parent of queue) {
      for (const child of children.get(parent) || []) {
        out.push(child);
        next.push(child.pid);
      }
    }
    queue = next;
  }
  return out;
}

/**
 * 跟踪一次任务的进程：任务运行期间定期记录这个 CLI 的后代（进程号 + 启动时间）。
 * 调用方必须在 CLI 退出时调用 stop()。
 */
export function trackTaskProcesses(cliPid, { intervalMs = 250 } = {}) {
  const seen = new Map();                 // pid -> 启动时间
  const scan = () => {
    for (const p of listDescendants(cliPid)) {
      if (!seen.has(p.pid)) seen.set(p.pid, p.start);
    }
  };
  scan();
  const timer = setInterval(scan, intervalMs);
  if (timer.unref) timer.unref();
  return {
    /** 记录过的进程数（含已经退出的） */
    get count() { return seen.size; },
    stop() {
      clearInterval(timer);
      scan();                              // 最后再看一眼
    },
    /** 记录过的进程里现在还在运行的；进程号已经被别的进程复用的不算 */
    alive() {
      const out = [];
      for (const [pid, start] of seen) {
        const p = readProcess(pid);
        if (p && p.state !== 'Z' && p.start === start) out.push(p);
      }
      return out;
    },
  };
}

function signal(list, sig) {
  for (const p of list) {
    try {
      process.kill(p.pid, sig);
    } catch {
      // 进程刚好退出了，或没有权限
    }
  }
}

const stillSame = p => {
  const now = readProcess(p.pid);
  return now && now.state !== 'Z' && now.start === p.start ? now : null;
};

/**
 * 这些进程，加上它们此刻的下级进程（去重）。
 * 看护进程（node --watch、nodemon 这类：子进程没了就再拉起一个）在收尾期间会拉起新的进程，它们不在跟踪记录里；
 * 回收之前按进程树展开一次，才能一次收干净
 */
function withDescendants(list) {
  const out = new Map(list.map(p => [p.pid, p]));
  for (const p of list) {
    for (const d of listDescendants(p.pid)) if (!out.has(d.pid)) out.set(d.pid, d);
  }
  return [...out.values()];
}

/**
 * 回收一组已经确认属于某次任务的进程：先发 SIGTERM，宽限期后仍在的再发 SIGKILL。
 * 两步都连同它们此刻的下级进程一起处理（见 withDescendants）。
 * 发信号之前都按启动时间核对身份，进程号已经被复用的不会被动。
 * 返回本次回收的进程列表（没有残留时为空数组）。
 */
export function reclaimProcesses(list, { graceMs = 2000, log = () => {} } = {}) {
  const found = withDescendants(list.map(stillSame).filter(Boolean));
  if (!found.length) return [];
  const names = items => items.map(p => `${p.name}(${p.pid})`).join(', ');
  signal(found, 'SIGTERM');
  log(`[Claude] 回收这次任务留下的进程 ${found.length} 个: ${names(found)}`);
  setTimeout(() => {
    let left = found.map(stillSame).filter(Boolean);
    if (left.length) {
      signal(left, 'SIGSTOP');                 // 先停住：清理期间它们不能再拉起新的进程
      left = withDescendants(left);
      signal(left, 'SIGKILL');
      signal(left, 'SIGCONT');                 // 万一有没能结束的，让它继续运行，而不是一直停着
      const known = new Set(found.map(p => p.pid));
      const fresh = left.filter(p => !known.has(p.pid)).length;
      log(`[Claude] 强制结束 ${left.length} 个没有退出的进程: ${names(left)}${fresh > 0 ? `（其中 ${fresh} 个是收尾期间新拉起的）` : ''}`);
    }
  }, graceMs);
  return found;
}

/** 回收一个会话里的进程（CLI 自己直接启动、与它同会话的那部分） */
export function reclaimSession(sid, opts = {}) {
  return reclaimProcesses(listSessionProcesses(sid), opts);
}
