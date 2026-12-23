#!/usr/bin/env node
/**
 * 服务端单元测试（TASK-04C）—— 在 control 镜像里直接调用镜像中的服务端模块
 *
 *   文本块拼接        helpers/text-blocks.js          文本块之间补空行；续写不重复；同一事件里的文本块不会被误合并
 *   任务进程回收      helpers/task-processes.js      只回收"会话号等于这次 CLI 进程号"的进程；忽略 SIGTERM 的补 SIGKILL；
 *                                                   看护进程在收尾期间新拉起的子进程也一并结束
 *   应用验证          helpers/file-utils.js          容器在运行但服务没响应时判定为失败，并带回给用户看的原因
 *   应用重启互斥      modules/process.js             并发的重启请求只重启一次；真实检查前端和后端是否响应
 *   日志截取          modules/process.js             只保留最后一次重启之后的日志（字符串标记与数组标记）；发布是否完成靠它判断
 *   页面口令不外泄    helpers/redact.js              接口返回的页面记录不带明文口令
 *
 * 运行环境是一次性的容器：不挂载数据卷、不联网，docker 命令换成本脚本生成的替身（记录调用、按需要应答），
 * 所以不会碰真实的应用容器。真实容器上的表现由 stability_test.py 和 task_flow_test.py 验证。
 * 用法见 server_unit_test.sh。退出码 = 失败数。
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SERVER = process.env.SS_SERVER_ROOT || '/app/control/server';
const SANDBOX = '/tmp/ss-unit';                 // 一次性容器里的临时目录
mkdirSync(SANDBOX + '/bin', { recursive: true });

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL').padEnd(5) + ' ' + name.padEnd(34) + ' ' + detail);
};
const finish = () => {
  const fails = results.filter(r => !r.ok).length;
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
};
/** 每一节单独隔离：某一节中途出错时记为失败，其余各节照常执行 */
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(label + '（这一节没有跑完）', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 260)); }
}
/** 加载镜像里的模块；修复前的镜像里没有这个模块时记一行失败并返回 null */
async function load(rel, label) {
  try { return await import(pathToFileURL(`${SERVER}/${rel}`).href); }
  catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND') { record(label, false, `修复前的镜像里没有 ${rel}`); return null; }
    throw e;
  }
}

const realSetTimeout = globalThis.setTimeout;
const sleep = ms => new Promise(r => realSetTimeout(r, ms));
/** 被测代码里的固定等待（8 秒、3 秒）在这里缩短，不改变被测逻辑 */
const fastTimers = on => { globalThis.setTimeout = on ? (fn, ms, ...a) => realSetTimeout(fn, Math.min(ms, 5), ...a) : realSetTimeout; };
/** 运行期间收起被测代码的日志，失败时带回最后几行 */
async function quiet(fn) {
  const keep = { log: console.log, error: console.error };
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  try { return { value: await fn(), lines }; }
  finally { console.log = keep.log; console.error = keep.error; }
}

// ---- docker 命令的替身：记录收到的子命令；restart 按需要失败；exec 输出预设的服务状态 -------------
writeFileSync(SANDBOX + '/bin/docker', [
  '#!/bin/sh',
  `echo "$1|$2|$3" >> ${SANDBOX}/docker.log`,
  'case "$1" in',
  `  restart) [ -f ${SANDBOX}/fail-restart ] && exit 1; sleep 0.3 ;;`,
  `  exec) [ -f ${SANDBOX}/services ] && exec cat ${SANDBOX}/services; exit 1 ;;`,
  `  logs) [ -f ${SANDBOX}/docker-logs ] && exec cat ${SANDBOX}/docker-logs; exit 1 ;;`,
  'esac',
  'exit 0',
].join('\n'), { mode: 0o755 });
process.env.PATH = SANDBOX + '/bin:' + process.env.PATH;
const dockerCalls = () => existsSync(SANDBOX + '/docker.log') ? readFileSync(SANDBOX + '/docker.log', 'utf8').split('\n').filter(Boolean) : [];
const clearCalls = () => rmSync(SANDBOX + '/docker.log', { force: true });
const setFile = (name, content) => content === null ? rmSync(SANDBOX + '/' + name, { force: true }) : writeFileSync(SANDBOX + '/' + name, content);

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** 结束首领进程并等它从进程表里消失（对应 CLI 自己退出、被父进程收尸之后） */
const leaderExits = async pid => { process.kill(pid, 'SIGKILL'); for (let i = 0; i < 100 && alive(pid); i++) await sleep(20); return !alive(pid); };
/** 起一个独立会话的首领进程（和 CLI 的启动方式一致：detached），它的子进程都属于这个会话 */
const leader = async (script, ...names) => {
  const child = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
  let gone = null;
  child.on('exit', (code, signal) => { gone = `退出码 ${code}，信号 ${signal}`; });
  await sleep(250);                                              // 等它的子进程启动
  if (gone) throw new Error(`首领进程提前退出了（${gone}），脚本：${script}`);
  for (const n of names) appendFileSync(SANDBOX + '/pids', n + ':' + child.pid + '\n');
  return child.pid;
};
try {
  // ================================================================ 文本块拼接
  await section('文本块拼接', async () => {
    const mod = await load('helpers/text-blocks.js', '文本块/独立文本块之间有空行分隔');
    if (!mod) return;
    /** steps：[文本, key, messageId, eventId] */
    const run = steps => { const j = mod.createTextBlockJoiner(); return steps.map(s => j.push(...s)).join(''); };
    const check = (name, steps, want) => {
      const got = run(steps);
      record(name, got === want, `得到 ${JSON.stringify(got)}${got === want ? '' : `，应为 ${JSON.stringify(want)}`}`);
    };
    // 现有原始输出里的真实形态：先说一句"我先读取说明文件"，调用工具，再输出以"## 标题"开头的正文（两条消息、两个事件）
    check('文本块/真实形态：前言与正文之间补空行', [
      ['我先读取说明文件。', 'e1#0', 'm1', 'e1'],
      ['## 改动说明\n\n正文第一段', 'e3#0', 'm2', 'e3'],
    ], '我先读取说明文件。\n\n## 改动说明\n\n正文第一段');
    check('文本块/同一条消息里的两个独立文本块', [
      ['第一步完成。', 'e1#0', 'm1', 'e1'],
      ['接下来处理第二步。', 'e3#0', 'm1', 'e3'],        // 中间隔着一个工具调用事件
    ], '第一步完成。\n\n接下来处理第二步。');
    check('文本块/同一文本块分两次累计输出时不重复', [
      ['正在处理', 'e1#0', 'm1', 'e1'],
      ['正在处理，请稍候', 'e2#0', 'm1', 'e2'],
    ], '正在处理，请稍候');
    check('文本块/同一事件里的两个文本块不会被误合并', [
      ['好的', 'e1#0', 'm1', 'e1'],
      ['好的，我来处理', 'e1#1', 'm1', 'e1'],            // 后一块正好以前一块开头，但它们是同一事件里的两个独立文本块
    ], '好的\n\n好的，我来处理');
    check('文本块/事件没有 uuid 时不按续写处理', [
      ['好的', '#0', 'm1', ''],
      ['好的，我来处理', '#0', 'm1', ''],
    ], '好的\n\n好的，我来处理');
    check('文本块/前一块以一个换行结尾时只再补一个', [
      ['第一块\n', 'e1#0', 'm1', 'e1'], ['第二块', 'e2#0', 'm2', 'e2'],
    ], '第一块\n\n第二块');
    check('文本块/前一块已经以空行结尾时不再补', [
      ['第一块\n\n', 'e1#0', 'm1', 'e1'], ['第二块', 'e2#0', 'm2', 'e2'],
    ], '第一块\n\n第二块');
    check('文本块/文本本身不改动', [['```js\nconsole.log(1)\n```', 'e1#0', 'm1', 'e1']], '```js\nconsole.log(1)\n```');
  });

  // ================================================================ 任务进程回收
  await section('任务进程回收', async () => {
    const mod = await load('helpers/task-processes.js', '进程回收/有这个模块');
    if (!mod) return;
    writeFileSync(SANDBOX + '/pids', '');
    try {
      // 1) 普通残留：首领已经退出，会话里留下两个进程
      const sid1 = await leader('sleep 301 & sleep 302 & wait');
      const listed = mod.listSessionProcesses(sid1);
      await leaderExits(sid1);                                 // 模拟 CLI 自己退出
      const other = spawn('sleep', ['303'], { stdio: 'ignore' });   // 与这次任务无关的进程（别的会话）
      const logs = [];
      const reclaimed = mod.reclaimSession(sid1, { graceMs: 300, log: m => logs.push(m) });
      await sleep(700);
      const left = mod.listSessionProcesses(sid1);
      record('进程回收/首领在时能列出会话里的进程', listed.length === 3,
        `会话里有 ${listed.length} 个进程（首领、两个子进程），列出 ${listed.length} 个`);
      record('进程回收/回收首领已退出的会话里剩下的进程', reclaimed.length === 2 && left.length === 0 && logs.length === 1,
        `回收了 ${reclaimed.length} 个，宽限期后会话里还剩 ${left.length} 个；日志 ${logs.length} 条（${logs[0] ? logs[0].replace(/\(\d+\)/g, '') : '无'}）`);
      record('进程回收/不波及其他会话的进程', alive(other.pid), other.pid && alive(other.pid) ? '另一个会话里的进程仍在运行' : '另一个会话里的进程被结束了');

      // 2) 忽略 SIGTERM 的残留：宽限期后强制结束
      const sid2 = await leader("trap '' TERM; sleep 304 & wait");
      await leaderExits(sid2);
      const logs2 = [];
      const reclaimed2 = mod.reclaimSession(sid2, { graceMs: 300, log: m => logs2.push(m) });
      await sleep(100);
      const stubborn = mod.listSessionProcesses(sid2).length;
      await sleep(700);
      const left2 = mod.listSessionProcesses(sid2).length;
      record('进程回收/不退出的进程在宽限期后被强制结束', reclaimed2.length === 1 && stubborn === 1 && left2 === 0 && logs2.length === 2,
        `回收 ${reclaimed2.length} 个；它忽略 SIGTERM（100 ms 后仍在=${stubborn === 1}），宽限期后剩余 ${left2} 个；日志 ${logs2.length} 条${logs2[1] ? '，第二条：' + logs2[1].replace(/\(\d+\)/g, '') : ''}`);

      // 3) 进程名里带空格和括号时 /proc 的解析不出错
      copyFileSync('/bin/sleep', SANDBOX + '/bin/sl)e(ep');
      const sid3 = await leader(`'${SANDBOX}/bin/sl)e(ep' 305 & wait`);
      const listed3 = mod.listSessionProcesses(sid3);
      await leaderExits(sid3);
      const reclaimed3 = mod.reclaimSession(sid3, { graceMs: 300 });
      await sleep(500);
      record('进程回收/进程名里有括号时也能正确识别', listed3.length === 2 && listed3.some(p => p.name === 'sl)e(ep'),
        `列出 ${listed3.length} 个，进程名=${JSON.stringify(listed3.map(p => p.name))}；首领退出后回收 ${reclaimed3.length} 个，宽限期后剩余 ${mod.listSessionProcesses(sid3).length} 个`);

      // 4) 边界：无效的会话号、不存在的会话、什么都没剩下
      const none = [1, 0, -5, NaN, 99999999, '12'].map(sid => mod.reclaimSession(sid).length);
      record('进程回收/没有残留或会话号无效时不做任何事', none.every(n => n === 0), `对 1、0、-5、NaN、不存在的会话号、字符串各调用一次，回收个数=${JSON.stringify(none)}`);
      const mine = mod.listSessionProcesses(process.pid);
      record('进程回收/列表不含调用方自己', !mine.some(p => p.pid === process.pid), `调用方所在的会话里有 ${mine.length} 个进程，其中不含自己=${!mine.some(p => p.pid === process.pid)}`);
      other.kill();
    } finally {
      // 兜底：这一节结束时不再留下任何测试进程
      for (const line of readFileSync(SANDBOX + '/pids', 'utf8').split('\n')) {
        if (!line) continue;
        for (const p of mod.listSessionProcesses(Number(line.split(':')[1]))) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
      }
    }
  });

  // ================================================================ 任务进程的跟踪（真实 CLI 的形态）
  await section('任务进程跟踪', async () => {
    const mod = await load('helpers/task-processes.js', '进程跟踪/有这个模块');
    if (!mod) return;
    if (typeof mod.trackTaskProcesses !== 'function') {
      record('进程跟踪/能认出任务放到后台的进程', false, '这个镜像只按 CLI 的会话号回收；正式环境实测真实 CLI 放到后台的进程不在 CLI 的会话里，回收 0 次');
      return;
    }
    writeFileSync(SANDBOX + '/pids', '');
    try {
      // 启动器本身：原样转交程序和参数；没有 "#!" 行的脚本改用 /bin/sh 运行
      const launched = argv => { const [cmd, ...args] = mod.withTaskLauncher(argv); return { cmd, args }; };
      const l1 = launched(['/bin/sh', '-c', 'printf "hi %s" "$1"', 'x', 'x']);       // sh -c 的第一个参数是 $0
      const hello = spawnSync(l1.cmd, l1.args, { encoding: 'utf8', timeout: 20000 });
      writeFileSync(SANDBOX + '/noshebang', 'printf "NO-SHEBANG %s" "$1"\n', { mode: 0o755 });
      const l2 = launched([SANDBOX + '/noshebang', 'ok']);
      const viaSh = spawnSync(l2.cmd, l2.args, { encoding: 'utf8', timeout: 20000 });
      record('进程跟踪/启动器原样转交程序和参数', hello.status === 0 && hello.stdout === 'hi x' && viaSh.status === 0 && viaSh.stdout === 'NO-SHEBANG ok',
        `经由启动器执行 sh -c：输出=${JSON.stringify(hello.stdout)}；执行没有 "#!" 行的脚本：输出=${JSON.stringify(viaSh.stdout)}${hello.stderr || viaSh.stderr ? '；错误输出：' + (hello.stderr || viaSh.stderr).slice(0, 80) : ''}`);

      // 与真实 CLI 相同的形态：命令在单独的新会话里执行，命令返回后后台进程成为孤儿
      const start = script => {
        const l = launched(['sh', '-c', script]);
        const c = spawn(l.cmd, l.args, { detached: true, stdio: 'ignore' });
        appendFileSync(SANDBOX + '/pids', 'track:' + c.pid + '\n');
        return c;
      };
      const child = start("setsid sh -c 'sleep 307 &' ; sleep 30");
      const tracker = mod.trackTaskProcesses(child.pid);
      await sleep(800);
      const seen = tracker.alive();
      const orphan = seen.find(p => p.name === 'sleep' && p.ppid === child.pid);
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) mod.listDescendants(child.pid);
      const scanMs = (performance.now() - t0) / 20;
      record('进程跟踪/命令放到后台的进程挂在 CLI 下面，被记了下来', !!orphan && orphan.sid !== child.pid && !seen.some(p => p.pid === process.pid),
        orphan ? `后台进程的父进程=${orphan.ppid === child.pid ? '这个 CLI' : orphan.ppid}，会话号${orphan.sid !== child.pid ? '不' : ''}等于 CLI 的进程号；记下的后代共 ${tracker.count} 个；扫描一次进程表平均 ${scanMs.toFixed(2)} ms`
               : '后台进程没有被记下来');

      // CLI 被强行结束（取消、异常退出）：它下面的前台命令和放到后台的进程都还在，都要回收
      await leaderExits(child.pid);
      tracker.stop();
      let leftovers = tracker.alive();
      let reclaimed = mod.reclaimProcesses(leftovers, { graceMs: 300 });
      await sleep(700);
      record('进程跟踪/CLI 被强行结束后回收还在运行的进程', leftovers.length === 2 && reclaimed.length === 2 && tracker.alive().length === 0,
        `CLI 被结束时还在运行的记录 ${leftovers.length} 个（${leftovers.map(p => p.name).join('、') || '无'}），回收 ${reclaimed.length} 个，宽限期后剩余 ${tracker.alive().length} 个`);

      // CLI 自己正常退出：只剩放到后台的那个进程
      const child2 = start("setsid sh -c 'sleep 311 &' ; sleep 1");
      const tracker2 = mod.trackTaskProcesses(child2.pid);
      for (let i = 0; i < 100 && alive(child2.pid); i++) await sleep(50);      // 等它自己结束
      tracker2.stop();
      leftovers = tracker2.alive();
      const logs = [];
      reclaimed = mod.reclaimProcesses(leftovers, { graceMs: 300, log: m => logs.push(m) });
      await sleep(700);
      record('进程跟踪/CLI 正常结束后回收放到后台的进程', !alive(child2.pid) && leftovers.length === 1 && reclaimed.length === 1 && tracker2.alive().length === 0 && logs.length === 1,
        `CLI 正常结束，用时不到几秒；它退出后还在运行的记录 ${leftovers.length} 个（${leftovers.map(p => p.name).join('、') || '无'}），回收 ${reclaimed.length} 个，宽限期后剩余 ${tracker2.alive().length} 个`);

      // 看护进程（node --watch、nodemon 这类工具的做法）：收到 SIGTERM 不退出，子进程没了就再拉起一个。
      // 新拉起的子进程不在跟踪记录里：回收时要把幸存的进程此刻的下级进程一并结束
      const leaves312 = () => (spawnSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).stdout || '').split('\n').filter(l => /sleep 312$/.test(l));
      const child3 = start(`setsid sh -c "trap ':' TERM; while true; do bash -c 'sleep 312'; done" ; sleep 1`);
      const tracker3 = mod.trackTaskProcesses(child3.pid);
      for (let i = 0; i < 100 && alive(child3.pid); i++) await sleep(50);      // 等它自己结束
      tracker3.stop();
      leftovers = tracker3.alive();
      const logs3 = [];
      reclaimed = mod.reclaimProcesses(leftovers, { graceMs: 300, log: m => logs3.push(m) });
      await sleep(280);
      const respawned = leaves312().length;              // 宽限期内：原来的子进程被结束后，看护进程又拉起了一个
      await sleep(700);
      const left3 = leaves312().length;
      record('进程跟踪/看护进程在收尾期间新拉起的子进程也一并结束', leftovers.length === 2 && left3 === 0 && logs3.length === 2,
        `任务留下一个看护进程（收到 SIGTERM 不退出，子进程没了就再拉起一个）；CLI 退出后还在运行的记录 ${leftovers.length} 个（${leftovers.map(p => p.name).join('、')}），回收 ${reclaimed.length} 个；` +
        `发出 SIGTERM 约 300 ms 后带标记的子进程 ${respawned} 个${respawned ? '（原来的被结束后又拉起了新的，它不在跟踪记录里）' : ''}；宽限期后剩余 ${left3} 个${left3 ? '：新拉起的子进程成了孤儿，留在容器里' : ''}`);
      for (const l of leaves312()) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }

      // 身份核对：进程号相同但启动时间对不上的，不是当初记下的那个进程，不动
      const other = spawn('sleep', ['308'], { stdio: 'ignore' });
      const fake = mod.reclaimProcesses([{ pid: other.pid, start: '1', name: 'sleep' }, { pid: 1, start: '1', name: 'init' }], { graceMs: 300 });
      await sleep(500);
      record('进程跟踪/进程号对不上启动时间的不动', fake.length === 0 && alive(other.pid),
        `拿一个正在运行的进程的进程号配上别的启动时间去回收：回收 ${fake.length} 个，那个进程${alive(other.pid) ? '仍在运行' : '被结束了'}`);
      other.kill();
    } finally {
      for (const line of readFileSync(SANDBOX + '/pids', 'utf8').split('\n')) {
        if (!line) continue;
        for (const p of mod.listDescendants(Number(line.split(':')[1]))) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
        for (const p of mod.listSessionProcesses(Number(line.split(':')[1]))) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
      }
    }
  });

  // ================================================================ 应用验证
  await section('应用验证', async () => {
    const mod = await load('helpers/file-utils.js', '应用验证/有这个模块');
    if (!mod) return;
    const proc = await load('modules/process.js', '应用验证/有 process 模块');
    if (!proc) return;
    const running = { frontend: { running: true }, server: { running: true } };
    const stopped = { frontend: { running: false }, server: { running: false } };
    const errorLog = 'Digital Avatar - 应用容器\n> node index.js\nnode:internal/modules/cjs/loader:1  throw err;\nError: Cannot find module \'./routes/pages.js\'\n    at Object.<anonymous> (/app/server/index.js:14:1)';
    /** 跑一次验证：statuses 是每次尝试时读到的容器状态（用完后保持最后一个），services 是服务检查的结果 */
    // restart：替换"重启应用"的替身（用来模拟一次耗时较长的重启）；shouldStop(c)：收到中断时返回 true，c 是到目前为止的调用计数
    const verify = async ({ statuses = [running], services = { frontend: true, backend: true }, withCheck = true, restart = null, shouldStop = null } = {}) => {
      const events = [];
      let fixes = 0;
      const calls = { restarts: 0, restartDone: 0, status: 0 };
      const deps = {
        broadcast: e => events.push(e.message),
        restartAppProject: async () => { calls.restarts++; if (restart) await restart(); calls.restartDone++; await sleep(1); },
        getAppStatus: async () => { calls.status++; return statuses.length > 1 ? statuses.shift() : statuses[0]; },
        getAppLogs: async () => errorLog,
        verifyAndFixApp: async () => { fixes++; },
      };
      if (withCheck) deps.checkAppServices = async () => services;
      if (shouldStop) deps.shouldStop = () => shouldStop(calls);
      const r = await quiet(() => mod.verifyAppAfterChange('conv-1', 'req-1', deps));
      return { result: r.value, events, fixes, restarts: calls.restarts, done: calls.restartDone, statusCalls: calls.status, lines: r.lines };
    };
    fastTimers(true);
    try {
      let v = await verify();
      record('应用验证/正常时返回成功', JSON.stringify(v.result) === '{"ok":true}' && v.restarts === 1 && v.fixes === 0,
        `返回=${JSON.stringify(v.result)}；重启 ${v.restarts} 次；自动修复 ${v.fixes} 次`);
      record('应用验证/返回值是固定的两个字段', !!v.result && Object.keys(v.result).join() === 'ok',
        `字段=${v.result ? Object.keys(v.result).join('、') : '无'}`);

      v = await verify({ statuses: [stopped] });
      record('应用验证/容器没有运行时 3 次后报告失败和原因', !!v.result && v.result.ok === false && v.restarts === 3 && v.fixes === 2 &&
        v.result.reason.startsWith('应用验证失败：重启应用并自动修复 3 次后，应用容器没有在运行。请手动检查应用。') && v.result.reason.includes('Error: Cannot find module'),
        `返回=${JSON.stringify(v.result)}；重启 ${v.restarts} 次；自动修复 ${v.fixes} 次`);

      for (const [services, want] of [[{ frontend: true, backend: false }, '后端服务没有响应'], [{ frontend: false, backend: true }, '前端服务没有响应'], [{ frontend: false, backend: false }, '后端和前端服务没有响应']]) {
        v = await verify({ statuses: [running], services });
        record(`应用验证/容器在运行但${want.slice(0, want.indexOf('服务'))}没响应时报告失败`, !!v.result && v.result.ok === false && (v.result.reason || '').includes(want),
          `返回=${JSON.stringify(v.result)}`);
      }

      v = await verify({ statuses: [running], services: null });
      record('应用验证/无法确认服务状态时退回到只看容器状态', JSON.stringify(v.result) === '{"ok":true}',
        `服务检查返回 null（命令本身失败）时返回=${JSON.stringify(v.result)}`);

      v = await verify({ statuses: [stopped, running] });
      record('应用验证/自动修复后恢复正常时报告成功', JSON.stringify(v.result) === '{"ok":true}' && v.restarts === 2 && v.fixes === 1,
        `第 1 次容器没有运行、第 2 次正常：返回=${JSON.stringify(v.result)}；重启 ${v.restarts} 次；自动修复 ${v.fixes} 次`);

      v = await verify({ withCheck: false });
      record('应用验证/不传服务检查时仍可使用', JSON.stringify(v.result) === '{"ok":true}', `返回=${JSON.stringify(v.result)}`);

      // ---- 收尾阶段收到中断：在可以停下的位置停下（shouldStop）
      v = await verify({ shouldStop: () => true });
      record('应用验证/收到中断后不再开始重启', v.result.cancelled === true && v.result.ok === false && v.restarts === 0,
        `返回=${JSON.stringify(v.result)}；重启 ${v.restarts} 次`);

      v = await verify({ shouldStop: c => c.restarts > 0 });            // 重启之前没有中断；重启之后进入等待，这时收到中断
      record('应用验证/等待应用启动期间收到中断就不再等下去', v.result.cancelled === true && v.restarts === 1 && v.done === 1 && v.statusCalls === 0 && v.fixes === 0,
        `重启 ${v.restarts} 次（做完 ${v.done} 次）之后停下；之后没有再检查应用状态（${v.statusCalls} 次），没有调用自动修复（${v.fixes} 次）`);

      let requested = false;
      realSetTimeout(() => { requested = true; }, 120);                  // 重启进行到一半时收到中断
      const t0 = performance.now();
      v = await verify({ restart: () => sleep(300), shouldStop: () => requested });
      record('应用验证/重启一旦开始就做完，不会半途中断', requested && v.result.cancelled === true && v.done === 1 && v.restarts === 1 && v.statusCalls === 0 && performance.now() - t0 >= 290,
        `重启耗时 300 ms，中断在 120 ms 时到达：重启做完=${v.done === 1}，之后停下（用时 ${Math.round(performance.now() - t0)} ms）；没有再检查应用状态、没有调用自动修复`);

      v = await verify({ statuses: [stopped], shouldStop: c => c.status > 0 });   // 检查完应用状态、发现启动失败之后才收到中断
      record('应用验证/自动修复之前收到中断就不再调用模型修复', v.result.cancelled === true && v.restarts === 1 && v.statusCalls === 1 && v.fixes === 0,
        `第 1 次重启和状态检查做完（重启 ${v.restarts} 次，状态检查 ${v.statusCalls} 次）之后停下；自动修复 ${v.fixes} 次`);

      v = await verify({ statuses: [stopped] });
      const last = v.events[v.events.length - 1] || '';
      record('应用验证/界面上最后一条提示是验证失败', last === '应用验证失败，请手动检查' && !v.events.some(e => /完成/.test(e)),
        `发给界面的处理中提示依次是：${v.events.join(' → ')}`);
    } finally { fastTimers(false); }
  });

  // ================================================================ 应用重启互斥与真实服务检查
  await section('应用重启互斥', async () => {
    const proc = await load('modules/process.js', '重启互斥/有 process 模块');
    if (!proc) return;
    if (typeof proc.checkAppServices !== 'function') record('重启互斥/有服务检查函数', false, '修复前的镜像里没有 checkAppServices（只看容器是否在运行）');
    fastTimers(true);
    try {
      clearCalls();
      await Promise.all(Array.from({ length: 5 }, () => proc.restartAppProject()));
      const n = dockerCalls().filter(c => c.startsWith('restart|')).length;
      record('重启互斥/同时到达的 5 次重启请求只重启一次', n === 1, `实际执行的 docker restart 次数=${n}`);

      clearCalls();
      await sleep(20);
      await proc.restartAppProject();
      const again = dockerCalls().filter(c => c.startsWith('restart|')).length;
      record('重启互斥/上一次结束后新的请求会真正执行', again === 1, `随后单独发起一次：执行的 docker restart 次数=${again}`);

      setFile('fail-restart', '');
      const outcome = await proc.restartAppProject().then(() => '成功', e => '失败：' + e.message);
      setFile('fail-restart', null);
      clearCalls();
      const after = await proc.restartAppProject().then(() => '成功', e => '失败：' + e.message);
      const n2 = dockerCalls().filter(c => c.startsWith('restart|')).length;
      record('重启互斥/重启失败会报告给调用方，且之后的重启不受影响', outcome.startsWith('失败：重启应用容器失败') && after === '成功' && n2 === 1,
        `docker restart 失败时返回=${JSON.stringify(outcome.slice(0, 30))}；之后的重启=${after}（执行次数 ${n2}）`);
    } finally { fastTimers(false); }

    if (typeof proc.checkAppServices === 'function') {
      const rows = [];
      for (const [file, want] of [['[true, true]', '{"frontend":true,"backend":true}'], ['[true, false]', '{"frontend":false,"backend":true}'], ['[false, false]', '{"frontend":false,"backend":false}'], [null, 'null']]) {
        setFile('services', file);
        const got = await proc.checkAppServices();
        rows.push(JSON.stringify(got) === want);
        if (file === null) record('重启互斥/命令失败时服务检查返回 null', got === null, `docker exec 失败时返回=${JSON.stringify(got)}`);
        else if (file === '[true, false]') record('重启互斥/服务检查能分出前端和后端', JSON.stringify(got) === want, `容器里后端应答、前端不应答时返回=${JSON.stringify(got)}`);
      }
      setFile('services', '[true, true]');
      clearCalls();
      await proc.checkAppServices();
      const cmd = dockerCalls().find(c => c.startsWith('exec|')) || '';
      const appContainer = process.env.APP_CONTAINER_NAME || 'digital-avatar-app';     // 与被测代码读取的是同一个配置项
      record('重启互斥/服务检查从应用容器内部发起请求', rows.every(Boolean) && cmd === `exec|${appContainer}|node`, `四种应答的解析结果=${JSON.stringify(rows)}；执行的命令：docker ${cmd.replace(/\|/g, ' ') || '（没有记录到）'} -e "…"（请求 127.0.0.1:3001 和 127.0.0.1:5174）`);
    }
  });

  // ================================================================ 日志截取：只保留最后一次重启之后的内容
  // 发布是否完成，靠的就是“这一次启动的日志里有没有启动完成的标志”。这里曾出过一次缺陷：标记按单个字符去匹配，
  // 截出来的日志缺了启动完成的标志，每次发布都被判成“5 分钟内没有启动”。发布流程本身由 fresh_install_test.py 在真实容器上验证。
  await section('日志截取', async () => {
    const proc = await load('modules/process.js', '日志截取/有 process 模块');
    if (!proc) return;
    if (typeof proc.getAppProdLogs !== 'function') { record('日志截取/有生产日志函数', false, '修复前的镜像里没有 getAppProdLogs'); return; }
    const BANNER = '  DevForge - 应用容器（生产模式）';
    const READY = '应用服务已启动！（生产模式）';
    const LAST = '[App Server] http://localhost:3001';
    const count = (text, word) => text.split(word).length - 1;
    const prodLog = [BANNER, '[启动] 安装应用项目依赖...', READY, '[启动] 安装应用项目依赖...', BANNER, '[构建] 构建前端生产版本...', READY, '[App Server] 生产模式：静态文件服务已启用', LAST].join('\n');

    setFile('docker-logs', prodLog);
    const got = await proc.getAppProdLogs(600);
    const cmd = dockerCalls().find(c => c.startsWith('logs|')) || '';
    setFile('docker-logs', null);
    clearCalls();
    record('日志截取/生产日志从最后一次启动的横幅开始，带得到启动完成的标志',
      got.startsWith(BANNER) && got.endsWith(LAST) && count(got, READY) === 1 && count(got, BANNER) === 1,
      `以横幅开头=${got.startsWith(BANNER)}，以最后一行结尾=${got.endsWith(LAST)}，“已启动”出现 ${count(got, READY)} 次（应为 1），横幅出现 ${count(got, BANNER)} 次（应为 1）`);
    record('日志截取/生产日志取的是生产容器', cmd === `logs|--tail|600`, `执行的命令：docker ${cmd.replace(/\|/g, ' ') || '（没有记录到）'} <生产容器> 2>&1`);

    const appLog = ['  Digital Avatar - 应用容器', '[启动] 开发环境 v1', '  DevForge - 应用容器', '[启动] 开发环境 v2', '[Vite] ready'].join('\n');
    setFile('docker-logs', appLog);
    const dev = await proc.getAppLogs(200);
    setFile('docker-logs', null);
    record('日志截取/应用日志同时认新旧两种横幅，取最后一次', dev.startsWith('  DevForge - 应用容器') && !dev.includes('v1'), `得到 ${JSON.stringify(dev.slice(0, 40))}…，是否还带着上一次启动的内容=${dev.includes('v1')}`);

    setFile('docker-logs', '只有一行日志');
    const plain = await proc.getAppLogs(200);
    setFile('docker-logs', null);
    record('日志截取/日志里没有横幅时原样返回', plain === '只有一行日志', `得到 ${JSON.stringify(plain)}`);
  });

  // ================================================================ 收尾状态登记
  await section('收尾状态登记', async () => {
    const mod = await load('helpers/task-finishing.js', '收尾状态/有这个模块');
    if (!mod) return;
    mod.markFinishing('c1'); mod.markFinishing('c2'); mod.unmarkFinishing('c1');
    record('收尾状态/只登记还没结束的任务', mod.isFinishing('c2') === true && mod.isFinishing('c1') === false && mod.isFinishing('c3') === false,
      '标记 c1、c2 之后解除 c1：c2 仍在收尾=' + mod.isFinishing('c2') + '，c1=' + mod.isFinishing('c1') + '，从未标记的 c3=' + mod.isFinishing('c3'));
    mod.unmarkFinishing('c2');
  });

  // ================================================================ 页面口令不外泄
  await section('页面口令不外泄', async () => {
    const mod = await load('helpers/redact.js', '页面口令/有这个函数');
    if (!mod || typeof mod.withoutPageSecret !== 'function') {
      if (mod) record('页面口令/有这个函数', false, '修复前的镜像里没有 withoutPageSecret（接口把明文口令返回给浏览器）');
      return;
    }
    const page = { id: 'p1', title: '示例应用', route_path: '/demo', status: 'active', auth_password: 'lab-secret-0001', pwa_enabled: true };
    const out = mod.withoutPageSecret(page);
    record('页面口令/返回的页面记录里没有口令', !('auth_password' in out) && !JSON.stringify(out).includes('lab-secret-0001') && out.hasAuthPassword === true,
      `字段=${Object.keys(out).join('、')}；hasAuthPassword=${out.hasAuthPassword}；序列化后含口令=${JSON.stringify(out).includes('lab-secret-0001')}`);
    record('页面口令/其余字段原样保留', out.id === 'p1' && out.title === '示例应用' && out.route_path === '/demo' && out.status === 'active' && out.pwa_enabled === true,
      `其余字段=${JSON.stringify({ id: out.id, title: out.title, route_path: out.route_path, status: out.status, pwa_enabled: out.pwa_enabled })}`);
    record('页面口令/传入的对象不被修改', page.auth_password === 'lab-secret-0001', `原对象里的口令仍在=${page.auth_password === 'lab-secret-0001'}（数据库里的值不动）`);
    const empty = mod.withoutPageSecret({ id: 'p2', auth_password: '' });
    record('页面口令/没有设置口令时标记为未设置', empty.hasAuthPassword === false && !('auth_password' in empty), `hasAuthPassword=${empty.hasAuthPassword}`);
    record('页面口令/空值安全', mod.withoutPageSecret(null) === null && mod.withoutPageSecret(undefined) === undefined, '传入 null / undefined 时原样返回');
  });
} catch (e) {
  record('运行/脚本执行', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e).slice(0, 300));
}

// 收尾：这一节留下的测试进程都不应该还在
const leftover = existsSync(SANDBOX + '/pids') ? readFileSync(SANDBOX + '/pids', 'utf8').split('\n').filter(Boolean).map(l => Number(l.split(':')[1])).filter(alive) : [];
record('收尾/没有留下测试进程', leftover.length === 0, leftover.length ? `还在运行的首领进程 ${leftover.length} 个` : '测试中启动的会话首领都已退出');
finish();
