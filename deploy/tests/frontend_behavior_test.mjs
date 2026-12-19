#!/usr/bin/env node
/**
 * 前端行为与性能检查（TASK-04C）—— 对构建出的前端在 jsdom 里实测
 *
 *   F6  执行日志按需加载：打开会话时列表里的原始输出只是开头部分，展开"执行日志"时才取完整内容
 *   F7  长会话：打开耗时、流式输出期间每个分片的处理耗时（历史消息多时的额外开销）、回看历史时不被拽回底部
 *   F18 断线重连：断开后自动重连并补拉消息；离开页面后不再重连；重复登录不会产生第二条连接
 *   PWA 图标上传失败时有明确提示，不再静默
 *   收尾中断 模型回复完之后（重启应用、提交版本）点中断，任务不会立刻停下：处理中气泡说明当前步骤完成后才会停止；
 *             任务停下后提示撤掉，下一条任务不沿用。服务端的广播和接口应答谁先到都一样
 *
 * 计时类结果只在 jsdom 里成立（没有真实浏览器的布局与绘制），用来对比修复前后的相对开销；
 * 交互类结果检查的是界面发出的请求和渲染出的 DOM。脚本对修复前后两份构建产物的判定标准完全相同：
 * 拿修复前的镜像跑，失败的那些行就是这次修复解决的问题。
 *
 * 用法见 markdown_xss_test.sh。退出码 = 失败数。
 */
import { launch, flush, sleep, send, record, finish, type, loginForm, CONV } from './frontend_harness.mjs';

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const note = (name, r, detail) => record(name, r.ok, detail);
const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;

// 一段有代表性的助手回复（标题、强调、列表、表格、代码块）
const DOC = [
  '## 改动说明', '', '这是用于性能测试的正文，包含 **粗体**、*斜体* 和 `行内代码`。这一段会重复出现，用来模拟真实对话里较长的回复。', '',
  '- 第一个要点', '- 第二个要点', '- 第三个要点', '',
  '| 文件 | 改动 |', '| --- | --- |', '| index.vue | 新增按钮 |', '| api.js | 新增接口 |', '',
  '```js', 'export function add(a, b) {', '  return a + b', '}', '```', '',
].join('\n').repeat(2);
// 原始输出（stream-json）：主要是状态事件，夹着几次工具调用
const RAW = (Array.from({ length: 60 }, (_, i) =>
  JSON.stringify({ type: 'system', subtype: 'status', message: '思考中', seq: i })).join('\n') + '\n'
  + JSON.stringify({ type: 'assistant', message: { id: 'msg_x', content: [{ type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/app/frontend/src/views/x/index.vue' } }] } }) + '\n'
  + JSON.stringify({ type: 'result', subtype: 'success' }));

function history(n) {
  const out = [];
  for (let i = 0; i < n / 2; i++) {
    out.push({ id: 'u' + i, conversation_id: '11111111-1111-4111-8111-111111111111', role: 'user', content: '请输出第 ' + i + ' 段示例' });
    out.push({ id: 'a' + i, conversation_id: '11111111-1111-4111-8111-111111111111', role: 'assistant', content: DOC, raw_output: RAW });
  }
  return out;
}

async function openChat(pg, wantBubbles) {
  const d = pg.w.document;
  d.querySelector('a[href="/chat"]').click();
  let n = 0;
  for (let i = 0; i < 800 && n < wantBubbles; i++) { await sleep(25); n = d.querySelectorAll('.prose-chat').length; }
  return n;
}
const scrollerOf = el => { let e = el; while (e && !/overflow-y-auto/.test(e.className || '')) e = e.parentElement; return e; };

/** 打开 n 条消息的会话并喂 chunks 个流式分片，返回各项耗时 */
async function measure(n, chunks = 30) {
  const pg = await launch({ authenticated: true, messages: history(n) });
  const d = pg.w.document;
  let t = performance.now();
  const bubbles = await openChat(pg, n / 2);
  const openMs = performance.now() - t;
  send(pg, { type: 'processing', conversationId: '11111111-1111-4111-8111-111111111111', requestId: 'r1', message: '正在处理需求...' });
  await flush();
  const times = [];
  for (let i = 0; i < chunks; i++) {
    const piece = '这是第 ' + i + ' 段流式输出，包含 **粗体** 与 `代码`，还有一句稍长的话用来接近真实的回复长度。\n\n';
    t = performance.now();
    send(pg, { type: 'claude_output', conversationId: '11111111-1111-4111-8111-111111111111', message: piece });
    await flush();
    times.push(performance.now() - t);
  }
  const streamText = [...d.querySelectorAll('.prose-chat')].pop()?.textContent || '';
  pg.close();
  return { openMs, perChunk: avg(times.slice(5)), problems: pg.problems.slice(0, 2), rendered: bubbles, streamOk: streamText.includes('第 29 段') };
}

/** 同一规模测 3 次取最小值：最小值受偶然的卡顿影响最小 */
async function best(n) {
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await measure(n));
  const min = k => Math.min(...runs.map(r => r[k]));
  return { openMs: min('openMs'), perChunk: min('perChunk'), problems: runs.flatMap(r => r.problems), rendered: runs.every(r => r.rendered === n / 2), streamOk: runs.every(r => r.streamOk) };
}

const metrics = {};
/** 每一节单独隔离：某一节中途出错时记为失败，其余各节照常执行 */
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(label + '（这一节没有跑完）', false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e).slice(0, 260)); }
}

await section('F6 执行日志', async () => {
    const id = 'a1';
    const first = RAW.split('\n')[60];                      // 第一次工具调用（Edit）所在的那一行
    const head = first + '\n{"type":"assistant","message":{"con';   // 列表里只带来开头 64 KB，最后一行被截断
    const full = first + '\n'
      + JSON.stringify({ type: 'assistant', message: { id: 'msg_y', content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'pnpm install' } }] } }) + '\n'
      + JSON.stringify({ type: 'assistant', message: { id: 'msg_z', content: [{ type: 'tool_use', id: 'tu3', name: 'Write', input: { file_path: '/app/app/temp/x/a.js' } }] } }) + '\n'
      + JSON.stringify({ type: 'result', subtype: 'success' });
    const pg = await launch({ authenticated: true, messages: [
      { id: 'u1', conversation_id: '11111111-1111-4111-8111-111111111111', role: 'user', content: '请修改文件' },
      { id, conversation_id: '11111111-1111-4111-8111-111111111111', role: 'assistant', content: '已修改文件。', raw_output: head, raw_truncated: true },
    ], reply: ctx => ctx.path === `/api/messages/${id}/raw-output` ? json({ success: true, data: { id, raw_output: full } }) : undefined });
    const d = pg.w.document;
    await openChat(pg, 1);
    const btn = [...d.querySelectorAll('button')].find(b => b.textContent.includes('执行日志'));
    if (!btn) {
      note('F6/展开执行日志时加载完整内容', { ok: false, detail: '界面上没有找到"执行日志"按钮' });
    } else {
      btn.click();
      await sleep(400); await flush(); await sleep(100);
      const fetched = pg.calls.filter(c => c.url === `/api/messages/${id}/raw-output`).length;
      const panel = btn.nextElementSibling;
      const tools = panel ? [...panel.querySelectorAll('i.ph-terminal-window')].map(i => i.parentElement.textContent.trim()) : [];
      note('F6/展开执行日志时加载完整内容', { ok: fetched === 1 && tools.length === 3 },
        `向 raw-output 接口发了 ${fetched} 次请求；执行日志里列出 ${tools.length} 次工具调用（${tools.join('、') || '无'}）；完整内容里有 3 次，列表带来的开头部分只能解析出 1 次`);
    }
    note('F6/运行期间没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
    pg.close();
});

await section('F7 打开与流式耗时', async () => {
  for (const n of [20, 200]) {
    const r = await best(n);
    metrics[n] = { openMs: Math.round(r.openMs), perChunkMs: +r.perChunk.toFixed(2) };
    note(`F7/长会话 ${n} 条消息可正常打开和流式显示`, { ok: r.rendered && r.streamOk && r.problems.length === 0 },
      `${n} 条消息（其中 ${n / 2} 条助手回复，每条正文约 ${DOC.length} 字符、原始输出约 ${(RAW.length / 1024).toFixed(0)} KB）：打开并渲染完成用时 ${r.openMs.toFixed(0)} ms；` +
      `流式输出期间每个分片的处理耗时平均 ${r.perChunk.toFixed(2)} ms（30 个分片，去掉前 5 个；各为 3 次测量里的最小值）${r.problems.length ? '；控制台有错误输出：' + r.problems.join(' | ') : ''}`);
  }
  const extra = metrics[200].perChunkMs - metrics[20].perChunkMs;
  // 修复前每个分片都要把全部历史消息的 Markdown 重新解析一遍，每条历史消息让分片多出 1 毫秒以上；
  // 修复后剩下的是界面框架更新列表本身的开销，每条 0.02 毫秒左右，且不随正文长度增长（见验收文档里的判别实验）
  const perMessage = extra / 180;
  note('F7/流式输出时不再重复解析历史消息', { ok: perMessage < 0.1 },
    `历史消息从 20 条增加到 200 条后，每个流式分片的处理耗时变化 ${extra >= 0 ? '+' : ''}${extra.toFixed(2)} ms，平均每条历史消息 ${perMessage >= 0 ? '+' : ''}${(perMessage * 1000).toFixed(1)} 微秒` +
    (perMessage < 0.1 ? '（修复前每条 1300 微秒以上，且随正文长度成倍增长）' : '，历史消息仍在每个分片到来时被重新解析'));
});

await section('F7 滚动跟随', async () => {
    const pg = await launch({ authenticated: true, messages: history(40) });
    const d = pg.w.document;
    await openChat(pg, 20);
    const list = scrollerOf(d.querySelector('.prose-chat'));
    const chunk = '继续输出的一段文字。\n\n';
    send(pg, { type: 'processing', conversationId: '11111111-1111-4111-8111-111111111111', requestId: 'r2', message: '正在处理需求...' });
    send(pg, { type: 'claude_output', conversationId: '11111111-1111-4111-8111-111111111111', message: chunk });
    await flush();
    // jsdom 没有布局：给消息列表一个固定的尺寸
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 5000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 500 });
    list.scrollTop = 4500;                       // 用户停在底部附近
    send(pg, { type: 'claude_output', conversationId: '11111111-1111-4111-8111-111111111111', message: chunk });
    await flush();
    const followed = list.scrollTop;
    list.scrollTop = 500;                        // 用户往上翻看历史（离底部 4000）
    send(pg, { type: 'claude_output', conversationId: '11111111-1111-4111-8111-111111111111', message: chunk });
    await flush();
    const kept = list.scrollTop;
    note('F7/回看历史时流式输出不拽回底部', { ok: followed === 5000 && kept === 500 },
      `停在底部附近时分片到达后位置=${followed}（应跟到底部 5000）；往上翻看时分片到达后位置=${kept}（应保持 500${kept === 5000 ? '，实际被拽回了底部' : ''}）`);
    pg.close();
});

await section('F18 重连后补拉消息', async () => {
    const MESSAGES = '/api/conversations/11111111-1111-4111-8111-111111111111/messages';
    const pg = await launch({ authenticated: true, messages: history(6) });
    const d = pg.w.document;
    await openChat(pg, 3);
    const connected = { type: 'connected', processing: [], queued: [], conversationQueues: {} };
    send(pg, connected);                                              // 首次连接：服务端总会发来 connected
    await flush(); await sleep(100);
    const fetches = () => pg.calls.filter(c => c.url === MESSAGES).length;
    const n0 = pg.sockets.length, f0 = fetches();
    let reopened = null, waitMs = 0;
    pg.sockets[n0 - 1].onclose();                                    // 服务端断开了连接
    const t = performance.now();
    while (performance.now() - t < 6500 && !reopened) { await sleep(50); reopened = pg.sockets.length > n0 ? pg.sockets[pg.sockets.length - 1] : null; }
    waitMs = performance.now() - t;
    if (reopened) {
      reopened.onmessage({ data: JSON.stringify(connected) });
      await flush(); await sleep(100);
    }
    note('F18/断开后自动重连并补拉消息', { ok: !!reopened && fetches() > f0 },
      `${reopened ? waitMs.toFixed(0) + ' ms 后建立了新连接' : '6.5 秒内没有重连'}；重连后${fetches() > f0 ? '重新拉取了当前会话的消息' : '没有重新拉取消息（断线期间完成的结果要等切换会话才能看到）'}`);

    const n1 = pg.sockets.length;
    pg.sockets[n1 - 1].onclose();                                    // 连接再次断开（重连已在排队）
    d.querySelector('a[href="/"]').click();                          // 离开对话页，组件卸载
    await flush(); await sleep(5800);
    note('F18/离开页面后不再重连', { ok: pg.sockets.length === n1 },
      `离开对话页 5.8 秒后新建的连接数=${pg.sockets.length - n1}${pg.sockets.length > n1 ? '（组件已经卸载，后台还在每几秒重连一次）' : ''}`);
    pg.close();
});
await section('F18 重新登录', async () => {
    const pg = await launch({ authenticated: true, loginStatus: 200 });   // 停在首页；之后输入的账号密码算作正确
    await sleep(300);
    const n0 = pg.sockets.length;
    pg.state.authenticated = false;                                  // 登录态失效：之后的接口请求都返回 401
    const t = performance.now();
    while (performance.now() - t < 11500 && !loginForm(pg.w)) await sleep(100);   // 首页每 10 秒轮询一次；轮询请求收到 401 后界面回到登录表单
    const backToLogin = !!loginForm(pg.w);
    if (!backToLogin) return note('F18/登录过期后重新登录不会多出一条连接', { ok: false }, '登录态失效 11.5 秒后界面仍没有回到登录表单，后面的步骤没有执行');
    type(pg, 'input[autocomplete="username"]', 'lab-user');
    type(pg, 'input[autocomplete="current-password"]', 'lab-pass');
    pg.w.document.querySelector('form button[type="submit"]').click();
    await sleep(700);
    const extra = pg.sockets.length - n0;
    note('F18/登录过期后重新登录不会多出一条连接', { ok: extra === 0 },
      `登录态失效 ${(performance.now() - t).toFixed(0)} ms 后界面回到登录表单；重新登录后新建的连接数=${extra}${extra > 0 ? '（旧连接还在，多出来的连接会让日志重复出现）' : ''}`);
    pg.close();
});

await section('收尾中断提示', async () => {
    const CANCEL = `/api/conversations/${CONV}/cancel`;
    const FIN = '正在收尾：当前步骤完成后停止';
    const HINT = { type: 'processing', conversationId: CONV, message: FIN };
    const START = { type: 'processing', conversationId: CONV, requestId: 'r3', message: '正在验证应用 (1/3)...' };
    const RUNNING = { success: true, wasRunning: true, interrupted: true, finishing: true };
    const bubble = d => { const b = d.querySelector('button[title="中断任务"]'); return b ? b.parentElement.parentElement.textContent.trim() : ''; };
    const pg = await launch({ authenticated: true, messages: history(2), reply: ctx => ctx.method === 'POST' && ctx.path === CANCEL ? json(RUNNING) : undefined });
    const d = pg.w.document;
    await openChat(pg, 1);
    send(pg, START); await flush(); await sleep(50);
    const before = bubble(d);
    d.querySelector('button[title="中断任务"]').click();
    await sleep(300); await flush(); await sleep(100);
    const posts = pg.calls.filter(c => c.method === 'POST' && c.url === CANCEL).length;
    const after = bubble(d);
    note('收尾中断/点中断后说明当前步骤完成后才停止', { ok: posts === 1 && before.includes('正在思考') && after.includes(FIN) },
      `任务在重启并验证应用时气泡文字=${JSON.stringify(before)}；点中断：接口被调用 ${posts} 次、答复 finishing=true；之后气泡文字=${JSON.stringify(after)}`);
    send(pg, { type: 'cancelled', conversationId: CONV }); await flush(); await sleep(150);
    const gone = !d.querySelector('button[title="中断任务"]');
    send(pg, START); await flush(); await sleep(50);
    const again = bubble(d);
    note('收尾中断/任务停下后提示撤掉，下一个任务不沿用', { ok: gone && again.includes('正在思考') && !again.includes(FIN) },
      `任务停下（cancelled）后${gone ? '处理中气泡已消失' : '处理中气泡仍在'}；下一条任务开始后气泡文字=${JSON.stringify(again)}`);
    note('收尾中断/运行期间没有报错', { ok: pg.problems.length === 0 }, pg.problems.length ? '控制台有错误输出：' + pg.problems.slice(0, 2).join(' | ') : '控制台没有错误输出');
    pg.close();
});
await section('收尾中断提示（广播与应答的先后）', async () => {
    // 服务端先广播提示再应答中断接口；网络上应答也可能先到。两种顺序下提示都要留住
    const CANCEL = `/api/conversations/${CONV}/cancel`;
    const FIN = '正在收尾：当前步骤完成后停止';
    const HINT = { type: 'processing', conversationId: CONV, message: FIN };
    const RUNNING = { success: true, wasRunning: true, interrupted: true, finishing: true };
    for (const [label, order] of [['提示先到、应答后到', 'ws'], ['应答先到、提示后到', 'http']]) {
        let pg, told = false;
        pg = await launch({ authenticated: true, messages: history(2), reply: ctx => {
            if (ctx.method !== 'POST' || ctx.path !== CANCEL) return undefined;
            if (order === 'ws' && !told) { told = true; send(pg, HINT); }
            return json(RUNNING);
        } });
        const d = pg.w.document;
        await openChat(pg, 1);
        send(pg, { type: 'processing', conversationId: CONV, requestId: 'r3', message: '正在验证应用 (1/3)...' }); await flush(); await sleep(50);
        d.querySelector('button[title="中断任务"]').click();
        await sleep(250); await flush();
        if (order === 'http') { send(pg, HINT); await flush(); await sleep(100); }
        const text = [...d.querySelectorAll('button[title="中断任务"]')].map(b => b.parentElement.parentElement.textContent.trim()).join(' ');
        note(`收尾中断/${label}时提示都保留`, { ok: text.includes(FIN) }, `点中断并收到提示之后，气泡文字=${JSON.stringify(text || '（没有处理中气泡）')}`);
        pg.close();
    }
});
await section('PWA 图标上传', async () => {
    const page = { id: '22222222-2222-4222-8222-222222222222', title: '测试应用', route_path: '/ss-test', status: 'active', pwa_icon: null, created_at: '2026-12-18T00:00:00Z' };
    const pg = await launch({ authenticated: true, reply: ctx => {
      if (ctx.path === '/api/pages') return json({ success: true, data: [page] });
      if (ctx.method === 'POST' && ctx.path.endsWith('/pwa-icon')) return json({ success: false, error: '图标只支持 png / jpg / jpeg / webp / gif / ico 格式' }, 400);
      return undefined;
    } });
    const alerts = [];
    pg.w.alert = (msg) => alerts.push(String(msg));
    pg.w.URL.createObjectURL = () => 'blob:test';
    const d = pg.w.document;
    await sleep(400);
    // TASK-05：应用卡片上次常用的操作（PWA 设置等）收进了"更多操作"菜单，先打开菜单
    const menuButton = d.querySelector('[data-testid="page-menu-' + page.id + '"]');
    if (menuButton) { menuButton.click(); await sleep(150); }
    const open = [...d.querySelectorAll('button')].find(b => b.querySelector('i.ph-device-mobile'));
    if (!open) return note('PWA/图标上传失败时有明确提示', { ok: false }, '首页的应用卡片（更多操作菜单）里没有找到 PWA 设置按钮');
    open.click();
    await sleep(400);
    const input = d.querySelector('input[type="file"][accept="image/*"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new pg.w.File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })] });
    input.dispatchEvent(new pg.w.Event('change', { bubbles: true }));
    await flush();
    const iconPosts = () => pg.calls.filter(c => c.method === 'POST' && c.url.endsWith('/pwa-icon')).length;
    const puts = () => pg.calls.filter(c => c.method === 'PUT' && c.url.endsWith('/pwa')).length;
    const p0 = iconPosts(), q0 = puts();
    [...d.querySelectorAll('button')].find(b => b.textContent.trim() === '保存设置').click();
    await sleep(400); await flush(); await sleep(100);
    const told = alerts.some(a => a.includes('图标只支持'));
    note('PWA/图标上传失败时有明确提示', { ok: iconPosts() - p0 === 1 && told && puts() === q0 },
      `上传请求返回 400；界面提示=${told ? JSON.stringify(alerts.find(a => a.includes('图标只支持'))) : '没有任何提示'}；${puts() > q0 ? '仍然继续保存了其余设置并关闭了弹窗' : '没有继续保存其余设置'}`);
    pg.close();
});

console.log('METRICS ' + JSON.stringify(metrics));
finish();
