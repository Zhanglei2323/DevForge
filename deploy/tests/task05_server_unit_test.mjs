#!/usr/bin/env node
/**
 * TASK-05 服务端单元测试 —— 在 control 镜像里直接调用服务端模块（工作区的代码或镜像自带的代码）
 *
 *   数据库扩展        modules/db-extensions.js         在"升级前"的数据上执行；可重复执行；原有数据不变；回滚语句可用
 *   项目              routes/app-projects.routes.js    增删改查；应用加入 / 移出；删除项目只解除归属
 *   会话管理          routes/conversation-manager…     分页、标题 / 正文搜索与片段、置顶、归档、关联项目；不改更新时间
 *   多模型配置        modules/model-profiles.js       校验、脱敏、任务环境变量（凭据互斥、模型别名）、运行时解析、迁移、失败分类
 *                    helpers/model-runtime-file.js    任务配置文件：权限、内容、用完即删
 *   CLI 调用          modules/claude.js                两个并发任务各用各的配置文件，CLI 退出后文件被删除（用 CLI 替身）
 *   页面访问密码      modules/page-access.js           哈希与校验、路由匹配、限速、内部令牌、升级时的保护不丢失
 *   任务中心          modules/task-center.js           状态只随真实事件变化；与执行状态核对；启动恢复
 *   版本与发布        modules/git-history.js、publish  搜索分页、DEV / PROD 版本、发布结果按日志标志判定
 *   版本回退          routes/git.routes.js、modules/version-rollback.js   正式环境的接线：影响范围与确认、登记同步、恢复点、记录文件、与任务 / 发布 / 彻底删除的互斥（TASK-12；
 *                    回退本身的做法由 version_rollback_test.mjs 验证）
 *
 * 运行环境是一次性的容器：不挂载数据卷、不联网，docker 命令和 claude 命令换成脚本生成的替身，
 * 所以不会读写用户数据，不会调用模型，也不会碰真实的容器。真实容器上的表现由 task05_lab_test.py
 * （隔离实例 + CLI 替身）和 task05_real_test.py（真实模型）验证。
 * 用法见 task05_server_unit_test.sh。退出码 = 失败数。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve as pathResolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import net from 'node:net';
import { createServer as createHttpServer } from 'node:http';   // 假的 OpenAI 兼容服务（下面另有一个叫 http 的变量）

const SERVER = process.env.SS_SERVER_ROOT || '/app/control/server';
const SANDBOX = '/tmp/ss-t05';
rmSync(SANDBOX, { recursive: true, force: true });
mkdirSync(SANDBOX + '/bin', { recursive: true });
mkdirSync(SANDBOX + '/claude', { recursive: true });
// 替身 CLI 以非 root 用户运行，要能往沙盒里写记录
chmodSync(SANDBOX, 0o777);
chmodSync(SANDBOX + '/claude', 0o777);

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ').padEnd(7) + name.padEnd(36) + ' ' + detail);
};
const finish = () => {
  const fails = results.filter((r) => !r.ok).length;
  console.log(`\nRESULT pass=${results.length - fails} fail=${fails}`);
  process.exit(fails ? 1 : 0);
};
/** 每一节单独隔离：某一节中途出错时记为失败，其余各节照常执行 */
async function section(label, fn) {
  try { await fn(); }
  catch (e) { record(`${label}（这一节没有跑完）`, false, '异常：' + String(e && e.stack ? e.stack.split('\n').slice(0, 7).join(' | ') : e).slice(0, 700)); }
}
const load = (rel) => import(pathToFileURL(`${SERVER}/${rel}`).href);
const rid = (prefix) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
/** 缩短被测代码里的固定等待（重启后的 5 秒、发布跟踪的 4 秒轮询），不改变被测逻辑 */
const fastTimers = (on) => { globalThis.setTimeout = on ? (fn, ms, ...a) => realSetTimeout(fn, Math.min(ms, 5), ...a) : realSetTimeout; };
/** 运行期间收起被测代码的日志 */
const quiet = async (fn) => {
  const keep = { log: console.log, error: console.error, warn: console.warn };
  const lines = [];
  for (const k of Object.keys(keep)) console[k] = (...a) => lines.push(a.join(' '));
  try { return { value: await fn(), lines }; }
  finally { for (const k of Object.keys(keep)) console[k] = keep[k]; }
};

// ---- 替身：docker（记录调用，按控制文件应答）与 claude（记录参数，另存 --settings 文件） ----------------
// 必须在加载服务端模块之前准备好：模块加载时就会查找 claude 命令
writeFileSync(SANDBOX + '/bin/docker', [
  '#!/bin/sh',
  `echo "$1" >> ${SANDBOX}/docker.log`,
  'case "$1" in',
  `  restart) [ -f ${SANDBOX}/fail-restart ] && exit 1 ;;`,
  `  inspect) if [ -f ${SANDBOX}/not-running ]; then echo false; else echo true; fi ;;`,
  `  logs) cat ${SANDBOX}/prod-logs 2>/dev/null ;;`,
  'esac',
  'exit 0', ''
].join('\n'));
writeFileSync(SANDBOX + '/bin/claude', [
  '# TASK-05 单元测试用的 Claude Code CLI 替身：记录参数，把 --settings 指向的配置文件另存一份供核对，然后输出一段固定回复',
  `CTL=${SANDBOX}/claude`,
  'case " $* " in *" --version "*) echo "2.1.350 (fake)"; exit 0;; esac',
  'N=$(date +%s%N)',
  'printf "%s\\n" "$@" > "$CTL/args-$N.txt"',
  'prev=""',
  'for a in "$@"; do',
  '  if [ "$prev" = "--settings" ]; then cp "$a" "$CTL/settings-$N.json"; echo "$a" > "$CTL/settings-path-$N.txt"; fi',
  '  if [ "$prev" = "--model" ]; then echo "$a" > "$CTL/model-$N.txt"; fi',
  '  prev="$a"',
  'done',
  'SID="fake-session-$N"',
  'printf \'%s\\n\' "{\\"type\\":\\"assistant\\",\\"message\\":{\\"id\\":\\"msg_1\\",\\"type\\":\\"message\\",\\"role\\":\\"assistant\\",\\"model\\":\\"fake\\",\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"FAKE-REPLY\\"}],\\"stop_reason\\":null},\\"session_id\\":\\"$SID\\",\\"uuid\\":\\"uuid-1\\"}"',
  'printf \'%s\\n\' "{\\"type\\":\\"result\\",\\"subtype\\":\\"success\\",\\"is_error\\":false,\\"result\\":\\"ok\\",\\"session_id\\":\\"$SID\\"}"',
  'exit 0', ''
].join('\n'));
// claude 替身故意不以 "#!" 开头：控制服务据此按"非脚本"方式启动（与正式环境的真实 CLI 一致）
chmodSync(SANDBOX + '/bin/docker', 0o755);
chmodSync(SANDBOX + '/bin/claude', 0o755);
process.env.PATH = `${SANDBOX}/bin:${process.env.PATH}`;
process.env.INTERNAL_API_TOKEN = 'lab-internal-token';
process.env.APP_PROD_CONTAINER_NAME = '127.0.0.1';   // 发布跟踪会探测生产后端端口：这里让测试进程自己监听它

const sqlite = await load('modules/sqlite.js');
const ext = await load('modules/db-extensions.js');
const db = sqlite.sqliteDb;
const OLD = {};

// =====================================================================================================
await section('数据库扩展', async () => {
  // "升级前"的数据：只带原有字段（模拟还没有执行 TASK-05 扩展的数据库）
  const supabase = (await load('modules/supabase.js')).getSupabase();
  const { data: conv } = await supabase.from('conversations').insert({ title: '升级前的对话', session_id: 'old-session' }).select().single();
  const { data: page } = await supabase.from('interactive_pages')
    .insert({ title: '升级前的页面', route_path: '/legacy-page', status: 'active', auth_username: 'u', auth_password: 'p' }).select().single();
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('claudeConfig', ?, datetime('now'))")
    .run(JSON.stringify({ provider: 'anthropic', apiKey: 'sk-old-0001', model: 'old-model', baseUrl: 'https://old.invalid', proxyUrl: '', proxyKey: '' }));
  OLD.conv = conv.id; OLD.page = page.id;

  const names = "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('app_projects','model_profiles','tasks','publish_records')";
  const before = db.prepare(names).all().length;
  const first = ext.ensureSchema();
  const second = ext.ensureSchema();
  record('新表与新字段已创建', before === 0 && ['app_projects', 'model_profiles', 'tasks', 'publish_records'].every((t) => first.tables.includes(t)) && first.columns.length === 7,
    `新增表 ${first.tables.join(', ')}；新增字段 ${first.columns.length} 个`);
  record('可重复执行', second.tables.length === 0 && second.columns.length === 0, `第二次执行：新增 ${second.tables.length} 表、${second.columns.length} 字段`);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  record('会话表的新字段', ['app_project_id', 'model_profile_id', 'pinned', 'archived'].every((c) => cols('conversations').includes(c)), 'app_project_id, model_profile_id, pinned, archived');
  record('页面表的新字段', ['app_project_id', 'access_password_hash', 'access_password_updated_at'].every((c) => cols('interactive_pages').includes(c)), 'app_project_id, access_password_hash, access_password_updated_at');
  const c1 = db.prepare('SELECT * FROM conversations WHERE id = ?').get(OLD.conv);
  const p1 = db.prepare('SELECT * FROM interactive_pages WHERE id = ?').get(OLD.page);
  record('原有数据保持不变', c1.title === '升级前的对话' && c1.session_id === 'old-session' && p1.auth_password === 'p' && p1.route_path === '/legacy-page', '标题、会话 ID、页面口令都在');
  record('新字段有默认值', c1.pinned === 0 && c1.archived === 0 && c1.app_project_id === null && p1.access_password_hash === null, 'pinned=0 archived=0，归属与访问密码为空');
  // 旧代码只用原有字段：原有字段的读写不受多余的表 / 字段影响（回滚到旧镜像时走的就是这些语句）
  await supabase.from('conversations').update({ title: '旧代码改的标题' }).eq('id', OLD.conv).select().single();
  const { data: list } = await supabase.from('conversations').select('*').order('updated_at', { ascending: false });
  const { data: pages } = await supabase.from('interactive_pages').select('*, conversations(title)').order('created_at', { ascending: false });
  record('旧代码的读写照常可用', list.some((x) => x.id === OLD.conv && x.title === '旧代码改的标题') && pages.length === 1 && pages[0].conversations === null,
    `会话列表 ${list.length} 条，页面列表 ${pages.length} 条`);
});

// =====================================================================================================
// 进程内把路由挂到一个测试用的 express 上（不经过登录中间件：那是隔离实例测试 task05_lab_test.py 的内容）
let http = null;
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(`http://127.0.0.1:${http.port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const IDs = {};
const mount = async () => {
  const require = createRequire(pathToFileURL(`${SERVER}/package.json`));
  const express = require('express');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  for (const rel of ['routes/app-projects.routes.js', 'routes/conversation-manager.routes.js', 'routes/conversations.routes.js', 'routes/pages.routes.js',
    'routes/model-profiles.routes.js', 'routes/page-access.routes.js', 'routes/tasks.routes.js', 'routes/git.routes.js', 'routes/publish.routes.js', 'routes/settings.routes.js']) {
    app.use((await load(rel)).default);
  }
  if (http) await new Promise((res) => http.close(res));
  await new Promise((res) => { http = app.listen(0, '127.0.0.1', res); });
  http.port = http.address().port;
};

await section('项目', async () => {
  await mount();
  const created = await call('POST', '/api/app-projects', { name: '爱迪声 KTV', description: '用户端 / 管理后台 / 收银端' });
  IDs.project = created.body.data?.id;
  record('创建项目', created.status === 200 && created.body.data.name === '爱迪声 KTV' && created.body.data.app_count === 0, `状态 ${created.status}`);
  const bad = await call('POST', '/api/app-projects', { name: '   ' });
  record('项目名称必填', bad.status === 400, `状态 ${bad.status}：${bad.body.error}`);
  const badId = await call('GET', '/api/app-projects/..%2Fetc');
  record('项目 ID 校验', badId.status === 400, `状态 ${badId.status}`);
  const pageBefore = db.prepare('SELECT updated_at FROM interactive_pages WHERE id = ?').get(OLD.page).updated_at;
  const added = await call('POST', `/api/app-projects/${IDs.project}/apps`, { pageId: OLD.page });
  const app0 = added.body.data?.apps?.[0] || {};
  record('把已有应用加入项目', added.status === 200 && added.body.data.app_count === 1 && app0.id === OLD.page, `应用数 ${added.body.data?.app_count}`);
  record('项目里的应用记录不含口令', !('auth_password' in app0) && !('access_password_hash' in app0) && app0.has_auth_password === 1, '只有 has_auth_password 标记');
  record('加入项目不改应用的更新时间', db.prepare('SELECT updated_at FROM interactive_pages WHERE id = ?').get(OLD.page).updated_at === pageBefore, 'updated_at 没变');
  const missing = await call('POST', `/api/app-projects/${IDs.project}/apps`, { pageId: 'no-such-page' });
  record('加入不存在的应用被拒绝', missing.status === 404, `状态 ${missing.status}`);
  const edited = await call('PATCH', `/api/app-projects/${IDs.project}`, { name: '爱迪声 KTV（改）' });
  record('编辑项目', edited.status === 200 && edited.body.data.name === '爱迪声 KTV（改）', `状态 ${edited.status}`);
  const listed = await call('GET', '/api/app-projects');
  record('项目列表（含应用与数量）', listed.status === 200 && listed.body.data.length === 1 && listed.body.data[0].apps.length === 1 && listed.body.data[0].conversation_count === 0,
    `${listed.body.data.length} 个项目`);

  // 会话：建在项目下
  const c = await call('POST', '/api/conversations', { title: '新对话', appProjectId: IDs.project });
  IDs.convProject = c.body.data?.id;
  record('在项目下新建会话', c.status === 200 && db.prepare('SELECT app_project_id FROM conversations WHERE id = ?').get(IDs.convProject)?.app_project_id === IDs.project, `状态 ${c.status}`);
  const inProject = await call('GET', `/api/conversations/list?projectId=${IDs.project}`);
  record('按项目筛选会话', inProject.status === 200 && inProject.body.total === 1 && inProject.body.data[0].project_name === '爱迪声 KTV（改）', `命中 ${inProject.body.total}`);
  const listed2 = await call('GET', '/api/app-projects');
  record('项目统计会话数', listed2.body.data[0].conversation_count === 1, `conversation_count=${listed2.body.data[0].conversation_count}`);

  const removed = await call('DELETE', `/api/app-projects/${IDs.project}/apps/${OLD.page}`);
  record('把应用移出项目', removed.status === 200 && removed.body.data.app_count === 0, `剩余应用 ${removed.body.data?.app_count}`);
  await call('POST', `/api/app-projects/${IDs.project}/apps`, { pageId: OLD.page });
  const deleted = await call('DELETE', `/api/app-projects/${IDs.project}`);
  const after = {
    page: db.prepare('SELECT app_project_id FROM interactive_pages WHERE id = ?').get(OLD.page).app_project_id,
    conv: db.prepare('SELECT app_project_id FROM conversations WHERE id = ?').get(IDs.convProject).app_project_id
  };
  record('删除项目只解除归属', deleted.status === 200 && after.page === null && after.conv === null && db.prepare('SELECT COUNT(*) n FROM interactive_pages').get().n === 1, '应用和会话都还在，归属已清空');
  const gone = await call('GET', '/api/app-projects/' + IDs.project);
  record('删除后查不到', gone.status === 404, `状态 ${gone.status}`);
});

const convRows = {};
await section('会话管理', async () => {
  const mk = (key, title, rows) => {
    const id = rid('c');
    db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')").run(id, title);
    rows.forEach((content, i) => db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
      .run(`m-${id}-${i}`, id, content, `2026-01-02T00:0${i}:00.000Z`));
    convRows[key] = id;
    return id;
  };
  // 两条带正文关键词；第三条里同样的词只出现在系统提示中，不应被搜到
  mk('a', '登录页改版', ['把登录页改成蓝色', '好的，已经改好了']);
  mk('b', '日常讨论', ['今天天气不错', '顺便说一下收银端的配色', '收到']);
  mk('c', '系统提示', ['随便聊聊']);
  db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'system', '任务已被用户中断：收银端', '2026-01-02T00:00:10.000Z')").run(`m-${convRows.c}-sys`, convRows.c);
  mk('d', '100%_完成', ['进度 100%_done']);

  const byTitle = await call('GET', '/api/conversations/list?q=' + encodeURIComponent('登录'));
  record('按标题搜索', byTitle.body.data.some((x) => x.id === convRows.a) && byTitle.body.data.find((x) => x.id === convRows.a).match === 'title' && byTitle.body.data.find((x) => x.id === convRows.a).snippet === null,
    `命中 ${byTitle.body.total}`);
  const byContent = await call('GET', '/api/conversations/list?q=' + encodeURIComponent('收银端'));
  const hit = byContent.body.data.find((x) => x.id === convRows.b);
  record('按正文搜索并带片段', !!hit && hit.match === 'content' && hit.snippet.includes('收银端') && hit.snippet.length < 260, `命中 ${byContent.body.total}，片段：${(hit?.snippet || '').slice(0, 44)}`);
  record('系统提示不参与搜索', !byContent.body.data.some((x) => x.id === convRows.c), byContent.body.data.some((x) => x.id === convRows.c) ? '被搜到了' : '没有被搜到');
  const like = await call('GET', '/api/conversations/list?q=' + encodeURIComponent('100%_'));
  record('通配符按字面匹配', like.body.data.length === 1 && like.body.data[0].id === convRows.d, `命中 ${like.body.total}`);
  const none = await call('GET', '/api/conversations/list?q=' + encodeURIComponent('不存在的词'));
  record('搜不到时返回空', none.status === 200 && none.body.total === 0 && none.body.data.length === 0, `命中 ${none.body.total}`);
  const page1 = await call('GET', '/api/conversations/list?limit=2&offset=0');
  const page2 = await call('GET', '/api/conversations/list?limit=2&offset=2');
  const all = await call('GET', '/api/conversations/list?limit=100');
  const ids = [...page1.body.data, ...page2.body.data].map((x) => x.id);
  record('分页', page1.body.data.length === 2 && page2.body.data.length === 2 && new Set(ids).size === 4 && page1.body.total === all.body.total && all.body.data.length === all.body.total,
    `每页 2 条，共 ${all.body.total} 条`);
  record('列表项带运行状态字段', all.body.data.every((x) => x.running === null && x.pinned === false && x.archived === false && 'model_profile_id' in x), 'running=null（没有任务在跑）');
  record('列表项只有整理信息，不带消息内容', all.body.data.every((x) => typeof x.title === 'string' && !('messages' in x) && !('content' in x) && !('raw_output' in x)), '标题、时间、归属、状态');

  // 置顶 / 归档 / 关联项目：不改更新时间，不改会话 ID 与消息
  const before = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convRows.a);
  const pinned = await call('PATCH', `/api/conversations/${convRows.a}/meta`, { pinned: true });
  const afterPin = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convRows.a);
  record('置顶', pinned.status === 200 && afterPin.pinned === 1 && afterPin.updated_at === before.updated_at, `updated_at ${afterPin.updated_at === before.updated_at ? '没变' : '变了'}`);
  record('置顶的排在最前', (await call('GET', '/api/conversations/list?limit=1')).body.data[0].id === convRows.a, '第一条是置顶的会话');
  const pinnedOnly = await call('GET', '/api/conversations/list?pinned=1');
  record('只看置顶', pinnedOnly.body.total === 1 && pinnedOnly.body.data[0].id === convRows.a, `命中 ${pinnedOnly.body.total}`);
  await call('PATCH', `/api/conversations/${convRows.a}/meta`, { pinned: false });
  const archived = await call('PATCH', `/api/conversations/${convRows.a}/meta`, { archived: true });
  const active = await call('GET', '/api/conversations/list');
  const arch = await call('GET', '/api/conversations/list?archived=1');
  record('归档后从默认列表消失', archived.status === 200 && !active.body.data.some((x) => x.id === convRows.a) && arch.body.data.length === 1 && arch.body.data[0].id === convRows.a,
    `默认列表 ${active.body.total} 条，已归档 ${arch.body.total} 条`);
  const both = await call('GET', '/api/conversations/list?archived=all&limit=100');
  record('archived=all 返回全部', both.body.data.some((x) => x.id === convRows.a) && both.body.data.some((x) => x.id === convRows.b), `${both.body.total} 条`);
  const proj = await call('POST', '/api/app-projects', { name: '会话归属测试' });
  const linked = await call('PATCH', `/api/conversations/${convRows.b}/meta`, { appProjectId: proj.body.data.id });
  const linkedRow = (await call('GET', '/api/conversations/list?q=' + encodeURIComponent('收银端'))).body.data[0];
  record('会话关联项目', linked.status === 200 && linkedRow.project_name === '会话归属测试' && linkedRow.app_project_id === proj.body.data.id, `project_name=${linkedRow.project_name}`);
  record('按项目筛选能搜到关联的会话', (await call('GET', `/api/conversations/list?projectId=${proj.body.data.id}`)).body.total === 1, '命中 1');
  const unlink = await call('PATCH', `/api/conversations/${convRows.b}/meta`, { appProjectId: null });
  record('取消关联', unlink.status === 200 && db.prepare('SELECT app_project_id FROM conversations WHERE id = ?').get(convRows.b).app_project_id === null, 'app_project_id 已清空');
  const badRef = await call('PATCH', `/api/conversations/${convRows.b}/meta`, { appProjectId: 'no-such-project' });
  record('关联不存在的项目被拒绝', badRef.status === 404, `状态 ${badRef.status}`);
  const restored = await call('PATCH', `/api/conversations/${convRows.a}/meta`, { archived: false });
  record('取消归档', restored.status === 200 && restored.body.data.archived === false, 'archived=false');
  const rowA = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convRows.a);
  record('整理操作不动会话内容', db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ?').get(convRows.a).n === 2 && rowA.title === '登录页改版' && rowA.updated_at === before.updated_at, '消息、标题、更新时间都没变');
  const legacyRename = await call('PATCH', `/api/conversations/${convRows.a}`, { title: '重命名后的标题' });
  const renamed = db.prepare('SELECT updated_at, title FROM conversations WHERE id = ?').get(convRows.a);
  record('原有重命名接口照常更新时间', legacyRename.status === 200 && renamed.title === '重命名后的标题' && renamed.updated_at !== before.updated_at, '标题变了、更新时间变了');
  const snippet = await load('routes/conversation-manager.routes.js');
  record('片段截取', snippet.makeSnippet('前'.repeat(300) + '关键词在这里' + '后'.repeat(300), '关键词').includes('关键词在这里') && snippet.makeSnippet('关键词在这里', '关键词').startsWith('关键词'), '长文本带上下文，短文本从头开始');
});

// =====================================================================================================
const mp = await load('modules/model-profiles.js');
const runtimeFile = await load('helpers/model-runtime-file.js');
const PROF = {};
await section('多模型配置', async () => {
  const migrated = mp.migrateLegacyConfig();
  const list0 = mp.listProfiles();
  record('升级前的配置迁移为默认配置', !!migrated && list0.length === 1 && list0[0].name === '默认配置' && list0[0].isDefault && list0[0].model === 'old-model' && list0[0].apiKey === 'sk-old-0001',
    `迁移出 ${list0.length} 份：${list0.map((p) => p.name).join(', ')}`);
  record('迁移只执行一次', mp.migrateLegacyConfig() === null && mp.listProfiles().length === 1, '第二次不再产生新配置');
  const legacy = await call('GET', '/api/settings/claude-config');
  record('旧接口读取默认配置（返回结构不变）', legacy.status === 200 && legacy.body.data.provider === 'anthropic' && legacy.body.data.apiKey === '****0001' && legacy.body.data.hasApiKey === true && legacy.body.data.model === 'old-model',
    JSON.stringify(legacy.body.data));
  const listApi = await call('GET', '/api/model-profiles');
  record('配置列表接口不含密钥明文', listApi.status === 200 && !JSON.stringify(listApi.body).includes('sk-old-0001') && listApi.body.data[0].apiKeyMasked === '****0001' && listApi.body.defaultId === list0[0].id, '只有掩码');
  const meta = await call('GET', '/api/model-profiles/meta');
  const providerList = meta.body.data?.providers || [];
  record('提供方清单', meta.status === 200 && providerList.length === 6 && providerList.find((p) => p.key === 'zhipu').envBased === false
    && providerList.find((p) => p.key === 'openai')?.apiKeyOptional === true && providerList.find((p) => p.key === 'openai')?.wire === 'openai'
    && meta.body.data.openaiCompatGateway?.loopbackOnly === true,
    `${providerList.length} 个提供方：${providerList.map((p) => p.label).join('、')}；协议转换网关在运行=${meta.body.data.openaiCompatGateway?.listening}`);

  const made = await call('POST', '/api/model-profiles', { name: '千问', provider: 'qwen', apiKey: 'tok-qwen-1234', model: 'qwen3.5-plus' });
  PROF.b = made.body.data?.id;
  record('新增配置', made.status === 200 && made.body.data.name === '千问' && !JSON.stringify(made.body).includes('tok-qwen-1234') && made.body.data.isDefault === false, `状态 ${made.status}`);
  PROF.c = (await mp.createProfile({ name: '兼容网关', provider: 'anthropic', apiKey: 'sk-gate-7777', model: 'gw-model', baseUrl: 'https://gw.invalid/', extraEnv: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000', API_TIMEOUT_MS: '' } })).id;
  record('新增配置不改变默认', mp.getDefaultProfile().name === '默认配置' && !mp.getProfile(PROF.b).isDefault, `默认仍是「${mp.getDefaultProfile().name}」`);

  let r1 = await call('POST', '/api/model-profiles', { name: '缺密钥', provider: 'anthropic', model: 'm' });
  record('缺少密钥被拒绝', r1.status === 400 && /API Key/.test(r1.body.error), r1.body.error);
  r1 = await call('POST', '/api/model-profiles', { name: '地址不合法', provider: 'anthropic', apiKey: 'k', model: 'm', baseUrl: 'javascript:alert(1)' });
  record('接口地址必须是 http(s)', r1.status === 400, r1.body.error);
  r1 = await call('POST', '/api/model-profiles', { name: '变量名不合法', provider: 'anthropic', apiKey: 'k', model: 'm', extraEnv: { 'A B': '1' } });
  record('其他参数的变量名校验', r1.status === 400, r1.body.error);
  r1 = await call('POST', '/api/model-profiles', { name: '未知提供方', provider: 'nope' });
  record('未知的提供方被拒绝', r1.status === 400, r1.body.error);

  // ==================== OpenAI 兼容接口（TASK-12 期间追加的服务提供方） ====================
  // CLI 只会说 Anthropic 协议：这类配置的任务配置里，接口地址指向控制服务里的协议转换网关（只监听 127.0.0.1），上游地址不经过 CLI。
  // 协议转换本身（helpers/openai-compat.js、modules/openai-compat-gateway.js）由 openai_compat_test.mjs 和 openai_compat_cli_test.sh 单独验证，
  // 这里只验证它在模型配置这条链路上的接线：校验、脱敏、任务配置、运行时解析、接口测试。
  r1 = await call('POST', '/api/model-profiles', { name: '没有填模型', provider: 'openai' });
  record('OpenAI 兼容接口：没有填模型名称被拒绝', r1.status === 400 && /模型名称/.test(r1.body.error), r1.body.error);
  r1 = await call('POST', '/api/model-profiles', { name: '地址不合法', provider: 'openai', model: 'm', baseUrl: 'ftp://127.0.0.1:11434/v1' });
  record('OpenAI 兼容接口：接口地址必须是 http(s)', r1.status === 400, r1.body.error);
  const madeOpenai = await call('POST', '/api/model-profiles', { name: '本地模型', provider: 'openai', model: 'local-model', baseUrl: 'http://127.0.0.1:11434/v1/' });
  PROF.d = madeOpenai.body.data?.id;
  const openai = PROF.d ? mp.getProfile(PROF.d) : null;
  const openaiEnv = openai ? mp.taskEnvFor(openai) : null;
  record('OpenAI 兼容接口：不填密钥也能保存，接口返回里没有占位值', madeOpenai.status === 200 && !!openai && openai.apiKey === '' && openai.baseUrl === 'http://127.0.0.1:11434/v1'
    && madeOpenai.body.data?.hasApiKey === false && madeOpenai.body.data?.apiKeyMasked === '' && !JSON.stringify(madeOpenai.body).includes('devforge-openai-compat-local'), `状态 ${madeOpenai.status}`);
  record('OpenAI 兼容接口：任务配置指向协议转换网关，上游地址不经过 CLI', !!openaiEnv && /^http:\/\/127\.0\.0\.1:\d+\/openai\/[0-9a-f-]{36}$/.test(openaiEnv.ANTHROPIC_BASE_URL)
    && openaiEnv.ANTHROPIC_BASE_URL.endsWith(`/openai/${PROF.d}`) && openaiEnv.ANTHROPIC_MODEL === 'local-model' && openaiEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'local-model'
    && openaiEnv.ANTHROPIC_AUTH_TOKEN === '' && openaiEnv.ANTHROPIC_API_KEY === 'devforge-openai-compat-local' && !Object.values(openaiEnv).some((v) => String(v).includes('11434')),
    openaiEnv ? `接口地址 ${openaiEnv.ANTHROPIC_BASE_URL.replace(/[0-9a-f-]{36}$/, '<配置 ID>')}` : '没有生成任务配置');
  const legacyOpenai = openai ? mp.legacyEnvBlock(openai) : null;
  record('OpenAI 兼容接口：全局配置（回滚兼容用）同样指向网关', !!legacyOpenai && legacyOpenai.ANTHROPIC_BASE_URL === openaiEnv.ANTHROPIC_BASE_URL && legacyOpenai.ANTHROPIC_MODEL === 'local-model', legacyOpenai ? '与任务配置一致' : '没有生成');

  // 接口测试：请求格式是 OpenAI 的，发到配置里的地址；上游报错时给出准确的原因，密钥不出现在结果里
  const upstreamSeen = [];
  let upstreamFail = false;
  const fakeOpenAI = createHttpServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch {}
      upstreamSeen.push({ url: req.url, auth: req.headers.authorization, body });
      if (upstreamFail) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization}` } })); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion', model: body?.model, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } }));
    });
  });
  await new Promise((resolve) => fakeOpenAI.listen(0, '127.0.0.1', resolve));
  const fakeBase = `http://127.0.0.1:${fakeOpenAI.address().port}`;
  try {
    PROF.e = (await mp.createProfile({ name: '接口正常', provider: 'openai', apiKey: 'sk-local-test-abcd1234', model: 'local-model', baseUrl: `${fakeBase}/v1` })).id;
    const good = await mp.testApiConnection(PROF.e);
    const sent = upstreamSeen[0];
    record('OpenAI 兼容接口：接口测试发出的是 OpenAI 格式的请求', good.ok === true && good.category === 'ok' && good.respondedModel === 'local-model' && upstreamSeen.length === 1
      && sent?.url === '/v1/chat/completions' && sent?.auth === 'Bearer sk-local-test-abcd1234' && sent?.body?.model === 'local-model' && sent?.body?.stream === false && sent?.body?.messages?.[0]?.role === 'user'
      && !JSON.stringify(good).includes('sk-local-test-abcd1234'), `结果：${JSON.stringify(good)}`);
    upstreamFail = true;
    const bad = await mp.testApiConnection(PROF.e);
    record('OpenAI 兼容接口：上游鉴权失败时原因是“密钥鉴权失败”，结果里没有密钥', bad.ok === false && bad.category === 'auth' && bad.httpStatus === 401 && !JSON.stringify(bad).includes('sk-local-test-abcd1234') && String(bad.detail).includes('****'), JSON.stringify(bad));
    upstreamFail = false;
    const saved = await call('POST', `/api/model-profiles/${PROF.e}/test-api`, {});
    record('OpenAI 兼容接口：界面上的“测试接口”走同一条通道', saved.status === 200 && saved.body.data?.ok === true && saved.body.profile?.lastApiTest?.ok === true && upstreamSeen.at(-1)?.url === '/v1/chat/completions', `状态 ${saved.status}，上游共收到 ${upstreamSeen.length} 次请求`);
  } finally {
    fakeOpenAI.closeAllConnections?.();
    await new Promise((resolve) => fakeOpenAI.close(resolve));
  }
  const resolved = openai ? mp.resolveModelRuntime(null, { profileId: openai.id, profileName: openai.name, provider: 'openai', model: openai.model, env: openaiEnv, source: 'default', fallbackReason: '' }) : null;
  record('OpenAI 兼容接口：运行时解析沿用同一份任务配置', !!resolved && resolved.env.ANTHROPIC_BASE_URL === openaiEnv.ANTHROPIC_BASE_URL, resolved?.env?.ANTHROPIC_BASE_URL ? '运行时配置的接口地址指向网关' : '没有解析出运行时配置');

  const putMasked = await call('PUT', `/api/model-profiles/${PROF.b}`, { name: '千问', provider: 'qwen', apiKey: '****1234', model: 'qwen3-max' });
  const afterMask = mp.getProfile(PROF.b);
  record('掩码值不会覆盖密钥', putMasked.status === 200 && afterMask.apiKey === 'tok-qwen-1234' && afterMask.model === 'qwen3-max', '密钥保持原值，模型已更新');
  await call('PUT', `/api/model-profiles/${PROF.b}`, { apiKey: 'tok-new-9999' });
  record('输入新密钥会替换', mp.getProfile(PROF.b).apiKey === 'tok-new-9999', '密钥已替换');
  await call('PUT', `/api/model-profiles/${PROF.b}`, { apiKey: 'tok-qwen-1234' });
  await mp.updateProfile(PROF.c, { extraEnv: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '****0000' } });
  record('其他参数：掩码值保留原值', mp.getProfile(PROF.c).extraEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS === '32000', '值保持 32000');

  // 编辑：没有传的字段保持原值；传了空值按空的算（接口地址清空 = 回到官方地址）
  const kept = await mp.updateProfile(PROF.c, { name: '兼容网关' });
  const cleared = await mp.updateProfile(PROF.c, { baseUrl: '' });
  record('编辑：没传的字段不变，清空接口地址即回到官方地址', kept.baseUrl === 'https://gw.invalid' && kept.extraEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS === '32000' && kept.model === 'gw-model' && kept.apiKey === 'sk-gate-7777' && cleared.baseUrl === '', `地址 "${cleared.baseUrl}"，其他参数 ${Object.keys(cleared.extraEnv).join(',')}`);
  await mp.updateProfile(PROF.c, { baseUrl: 'https://gw.invalid/' });
  let reserved = null;
  try { await mp.updateProfile(PROF.c, { extraEnv: { ANTHROPIC_MODEL: 'another-model' } }); } catch (e) { reserved = e; }
  record('其他参数不能覆盖密钥 / 地址 / 模型', reserved?.status === 400 && /不能放在其他参数里/.test(reserved.message) && mp.getProfile(PROF.c).extraEnv.ANTHROPIC_MODEL === undefined, reserved?.message || '没有被拒绝');
  record('其他参数：像密钥的值脱敏，其余原样返回', mp.publicProfile(mp.getProfile(PROF.c)).extraEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS === '32000', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS=32000');

  const envB = mp.taskEnvFor(mp.getProfile(PROF.b));
  const envC = mp.taskEnvFor(mp.getProfile(PROF.c));
  record('令牌方式：清空残留的 API Key', envB.ANTHROPIC_AUTH_TOKEN === 'tok-qwen-1234' && envB.ANTHROPIC_API_KEY === '' && envB.ANTHROPIC_BASE_URL === 'https://coding.dashscope.aliyuncs.com/apps/anthropic', `ANTHROPIC_API_KEY="${envB.ANTHROPIC_API_KEY}"`);
  record('API Key 方式：清空残留的令牌', envC.ANTHROPIC_API_KEY === 'sk-gate-7777' && envC.ANTHROPIC_AUTH_TOKEN === '' && envC.ANTHROPIC_BASE_URL === 'https://gw.invalid', `ANTHROPIC_AUTH_TOKEN="${envC.ANTHROPIC_AUTH_TOKEN}"`);
  record('模型与全部别名指向本配置的模型', envC.ANTHROPIC_MODEL === 'gw-model' && mp.MODEL_ALIAS_KEYS.every((k) => envC[k] === 'gw-model'), mp.MODEL_ALIAS_KEYS.map((k) => envC[k]).join(','));
  record('其他参数：合并、忽略空值、非法变量名进不来', envC.CLAUDE_CODE_MAX_OUTPUT_TOKENS === '32000' && !('API_TIMEOUT_MS' in envC) && !('bad-name' in mp.taskEnvFor({ ...mp.getProfile(PROF.c), extraEnv: { 'bad-name': 'x' } })), Object.keys(envC).join(','));
  record('脚本类提供商不生成任务环境变量', mp.taskEnvFor({ provider: 'zhipu', name: 'z', apiKey: 'k', model: '' }) === null, 'zhipu → null');

  // 没填接口地址的配置：显式写官方地址，路由类设置置空。
  // 真实 CLI（2.1.350）实测：任务配置里不写接口地址，CLI 会沿用全局配置（默认配置）的地址，这份配置的密钥就被发到了别人的接口上
  const envOfficial = mp.taskEnvFor({ provider: 'anthropic', name: '官方', apiKey: 'sk-official-0000', model: 'm-official', baseUrl: '', extraEnv: {} });
  record('没填接口地址时显式写官方接口地址', envOfficial.ANTHROPIC_BASE_URL === 'https://api.anthropic.com', `ANTHROPIC_BASE_URL=${envOfficial.ANTHROPIC_BASE_URL}`);
  record('路由类设置不继承全局配置（置空）', ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].every((k) => envOfficial[k] === ''), ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].map((k) => `${k}="${envOfficial[k]}"`).join(' '));
  const envHeaders = mp.taskEnvFor({ provider: 'anthropic', name: '带自定义头', apiKey: 'sk-h-0000', model: 'm', baseUrl: '', extraEnv: { ANTHROPIC_CUSTOM_HEADERS: 'X-Tenant: demo' } });
  record('用户在其他参数里填了路由类设置时照用', envHeaders.ANTHROPIC_CUSTOM_HEADERS === 'X-Tenant: demo' && envHeaders.CLAUDE_CODE_USE_BEDROCK === '', `ANTHROPIC_CUSTOM_HEADERS=${envHeaders.ANTHROPIC_CUSTOM_HEADERS}`);

  // 运行时解析：会话选定的配置 → 默认配置 → CLI 全局配置
  const convQ = rid('conv-q');
  const convFree = rid('conv-free');
  db.prepare("INSERT INTO conversations (id, title, created_at, updated_at, model_profile_id) VALUES (?, 'q', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)").run(convQ, PROF.b);
  db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'free', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(convFree);
  const rtQ = mp.resolveModelRuntime(convQ);
  const rtFree = mp.resolveModelRuntime(convFree);
  record('运行时：会话选定的配置', rtQ.profileId === PROF.b && rtQ.model === 'qwen3-max' && rtQ.env.ANTHROPIC_AUTH_TOKEN === 'tok-qwen-1234', `${rtQ.profileName} / ${rtQ.model}`);
  record('运行时：没有选定则用默认配置', rtFree.profileId === mp.getDefaultProfile().id && rtFree.model === 'old-model' && rtFree.env.ANTHROPIC_API_KEY === 'sk-old-0001', `${rtFree.profileName} / ${rtFree.model}`);
  await mp.setProfileEnabled(PROF.b, false);
  const rtFallback = mp.resolveModelRuntime(convQ);
  record('选定的配置被停用：回退到默认并说明原因', mp.getProfile(PROF.b).enabled === false && rtFallback.profileId === mp.getDefaultProfile().id && /已停用/.test(rtFallback.fallbackReason), rtFallback.fallbackReason);
  const info = await call('GET', `/api/model-profiles/runtime?conversationId=${convQ}`);
  record('发送前的模型信息接口', info.status === 200 && info.body.data.usesFallback === true && info.body.data.selected.id === PROF.b && info.body.data.effective.id === mp.getDefaultProfile().id && info.body.data.resumeCheck.pending === false,
    `usesFallback=${info.body.data.usesFallback}`);
  const metaPatch = await call('PATCH', `/api/conversations/${convQ}/meta`, { modelProfileId: PROF.b });
  record('会话不能选用已停用的配置', metaPatch.status === 400, metaPatch.body.error);
  await mp.setProfileEnabled(PROF.b, true);
  const switched = await call('PATCH', `/api/conversations/${convQ}/meta`, { modelProfileId: PROF.c });
  record('会话改用另一份配置', switched.status === 200 && switched.body.data.model_profile_id === PROF.c, `状态 ${switched.status}`);

  // 脚本类提供商只有当前生效的那一份可用
  const zhipu = await mp.createProfile({ name: '智谱', provider: 'zhipu', apiKey: 'zk', model: 'glm-4.6' });
  const convZ = rid('conv-z');
  db.prepare("INSERT INTO conversations (id, title, created_at, updated_at, model_profile_id) VALUES (?, 'z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)").run(convZ, zhipu.id);
  let threw = null;
  try { mp.resolveModelRuntime(convZ); } catch (e) { threw = e; }
  record('脚本类配置不是当前生效的那份时明确报错', !!threw && /设为默认配置/.test(threw.message), (threw?.message || '没有报错').slice(0, 60));

  const usage = mp.countProfileUsage(PROF.c);
  const delUsed = await call('DELETE', `/api/model-profiles/${PROF.c}`);
  record('被会话使用的配置不能删除', usage === 1 && delUsed.status === 409 && /1 个会话/.test(delUsed.body.error), delUsed.body.error);
  // 旧接口的保存与清除：读写的是默认配置
  const legacySave = await call('POST', '/api/settings/claude-config', { provider: 'anthropic', apiKey: '****0001', model: 'old-model-v2', baseUrl: 'https://old.invalid' });
  record('旧接口保存：掩码保留密钥，写入默认配置', legacySave.status === 200 && mp.getDefaultProfile().apiKey === 'sk-old-0001' && mp.getDefaultProfile().model === 'old-model-v2', `模型 ${mp.getDefaultProfile().model}`);
  await call('POST', '/api/settings/claude-config', { provider: 'anthropic', apiKey: 'sk-old-0001', model: 'old-model', baseUrl: 'https://old.invalid' });
  db.prepare('UPDATE conversations SET model_profile_id = NULL WHERE id = ?').run(convZ);   // 会话不再使用这份配置之后才能删除
  await mp.deleteProfile(zhipu.id);
  const oldDefault = mp.getDefaultProfile();
  const legacyClear = await call('DELETE', '/api/settings/claude-config');
  const stillThere = mp.getProfile(oldDefault.id);
  record('旧接口清除：删除未被使用的默认配置', legacyClear.status === 200 && stillThere === null && mp.getProfile('no-such-profile') === null,
    legacyClear.status !== 200 ? `${legacyClear.status}：${legacyClear.body.error}` : (stillThere === null ? '已删除' : `还在（使用它的会话 ${mp.countProfileUsage(oldDefault.id)} 个，enabled=${stillThere.enabled}，默认=${mp.getDefaultProfile()?.name}）`));
  const promoted = mp.getDefaultProfile();
  record('默认配置被删除后自动指定新的默认', !!promoted && promoted.enabled && mp.PROVIDERS[promoted.provider].envBased === true, `新的默认：${promoted?.name}`);

  // 任务配置文件
  const f = runtimeFile.createRuntimeSettingsFile({ ANTHROPIC_API_KEY: 'sk-file-0001', ANTHROPIC_AUTH_TOKEN: '', 'bad name': 'x' }, null);
  const parsed = JSON.parse(readFileSync(f.path, 'utf8'));
  record('任务配置文件：0600、路径随机、只含合法变量', (statSync(f.path).mode & 0o777) === 0o600 && /^\/tmp\/devforge-model-[0-9a-f]{24}\.json$/.test(f.path) && parsed.env.ANTHROPIC_API_KEY === 'sk-file-0001' && parsed.env.ANTHROPIC_AUTH_TOKEN === '' && !('bad name' in parsed.env), f.path);
  f.cleanup();
  f.cleanup();
  record('任务配置文件：用完即删', !existsSync(f.path), '已删除');
  record('空环境变量不生成文件', runtimeFile.createRuntimeSettingsFile({}, null) === null && runtimeFile.createRuntimeSettingsFile({ 'bad name': 'x' }, null) === null, 'null');

  const cls = mp.classifyHttpStatus;
  record('HTTP 状态分类', cls(401) === 'auth' && cls(403) === 'auth' && cls(404, '{"error":{"message":"page not found"}}') === 'address' && cls(404, '{"error":{"message":"model not found"}}') === 'model'
    && cls(400, '{"error":{"type":"invalid_request_error","message":"model x does not exist"}}') === 'model' && cls(429) === 'rate_limit' && cls(504) === 'timeout' && cls(500) === 'server' && cls(418) === 'request', '401/403/404/400/429/504/500/418');
  const net = [
    mp.classifyNetworkError(Object.assign(new Error('x'), { name: 'AbortError' })),
    mp.classifyNetworkError(new Error('a', { cause: { code: 'ENOTFOUND' } })),
    mp.classifyNetworkError(new Error('b', { cause: { code: 'ECONNREFUSED' } })),
    mp.classifyNetworkError(new Error('c', { cause: { code: 'CERT_HAS_EXPIRED' } }))
  ];
  record('连接错误分类', eq(net, ['timeout', 'address', 'network', 'tls']), net.join('/'));
  const scrubbed = mp.scrubDetail('key sk-live-123456789 rejected for sk-live-123456789', ['sk-live-123456789']);
  record('错误原文抹掉密钥', scrubbed === 'key **** rejected for ****', scrubbed);
  const api = await mp.testApiConnection(PROF.b, { timeoutMs: 1500 });
  record('接口测试：不联网时如实报告"地址无法解析"', api.ok === false && (api.category === 'address' || api.category === 'network') && api.latencyMs > 0 && api.detail.length <= 300, `${api.category}：${api.message}（${api.latencyMs}ms）`);
});
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// =====================================================================================================
const cliCalls = () => readdirSync(`${SANDBOX}/claude`).filter((f) => f.startsWith('model-')).map((f) => f.replace('model-', '').replace('.txt', ''));
const callArgs = (id) => readFileSync(`${SANDBOX}/claude/args-${id}.txt`, 'utf8').split('\n').filter(Boolean);
const callEnv = (id) => (existsSync(`${SANDBOX}/claude/settings-${id}.json`) ? JSON.parse(readFileSync(`${SANDBOX}/claude/settings-${id}.json`, 'utf8')).env : null);
const callModel = (id) => readFileSync(`${SANDBOX}/claude/model-${id}.txt`, 'utf8').trim();
const leftModelFiles = () => readdirSync('/tmp').filter((f) => f.startsWith('devforge-model-'));
const CLI = {};
await section('CLI 调用', async () => {
  const claude = await load('modules/claude.js');
  // 清掉前面的配置，建三份：A 给会话 a 用，B 给会话 b 用，G 是默认配置（它的环境变量会写进 CLI 的全局配置文件）
  for (const p of mp.listProfiles()) {
    db.prepare('UPDATE conversations SET model_profile_id = NULL WHERE model_profile_id = ?').run(p.id);
    await mp.deleteProfile(p.id);
  }
  const a = await mp.createProfile({ name: '任务用 A', provider: 'anthropic', apiKey: 'sk-task-a-1111', model: 'model-a', baseUrl: 'https://a.invalid' });
  const b = await mp.createProfile({ name: '任务用 B', provider: 'qwen', apiKey: 'tok-task-b-2222', model: 'model-b' });
  const g = await mp.createProfile({ name: '默认 G', provider: 'anthropic', apiKey: 'sk-default-g-3333', model: 'model-g', baseUrl: 'https://g.invalid' });
  await mp.setDefaultProfile(g.id);
  CLI.a = rid('cli-a'); CLI.b = rid('cli-b'); CLI.free = rid('cli-free');
  for (const id of Object.values(CLI)) db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'cli', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(id);
  db.prepare('UPDATE conversations SET model_profile_id = ? WHERE id IN (?, ?)').run(a.id, CLI.a, CLI.b);
  db.prepare('UPDATE conversations SET model_profile_id = ? WHERE id = ?').run(b.id, CLI.b);

  const before = cliCalls().length;
  const out = await quiet(() => Promise.all([
    claude.callClaudeCode('REQ-A', CLI.a, [], [], [], null, []),
    claude.callClaudeCode('REQ-B', CLI.b, [], [], [], null, [])
  ]));
  record('两个任务并发执行都成功', out.value.every((r) => typeof r.stdout === 'string' && r.stdout.includes('FAKE-REPLY')), out.value.map((r) => r.sessionId).join(', '));
  const ids = cliCalls();
  const idA = ids.find((id) => callModel(id) === 'model-a');
  const idB = ids.find((id) => callModel(id) === 'model-b');
  const envA = idA ? callEnv(idA) : null;
  const envB = idB ? callEnv(idB) : null;
  record('各用各的模型', !!idA && !!idB && ids.length === before + 2, `model-a=${!!idA} model-b=${!!idB}`);
  record('各用各的配置文件（API Key 方式）', envA?.ANTHROPIC_API_KEY === 'sk-task-a-1111' && envA?.ANTHROPIC_AUTH_TOKEN === '' && envA?.ANTHROPIC_BASE_URL === 'https://a.invalid' && envA?.ANTHROPIC_MODEL === 'model-a', envA ? `ANTHROPIC_API_KEY=****${envA.ANTHROPIC_API_KEY.slice(-4)}` : '没有拿到配置文件');
  record('各用各的配置文件（令牌方式）', envB?.ANTHROPIC_AUTH_TOKEN === 'tok-task-b-2222' && envB?.ANTHROPIC_API_KEY === '' && envB?.ANTHROPIC_MODEL === 'model-b', envB ? `ANTHROPIC_AUTH_TOKEN=****${envB.ANTHROPIC_AUTH_TOKEN.slice(-4)}` : '没有拿到配置文件');
  record('任务的配置里没有别的配置的密钥', !!envA && !!envB && !JSON.stringify(envA).includes('tok-task-b-2222') && !JSON.stringify(envA).includes('sk-default-g-3333') && !JSON.stringify(envB).includes('sk-task-a-1111') && !JSON.stringify(envB).includes('sk-default-g-3333'), '互不出现');
  const globalEnv = JSON.parse(readFileSync('/home/claude/.claude/settings.json', 'utf8')).env || {};
  record('全局配置只对应默认配置（供回滚兼容）', globalEnv.ANTHROPIC_API_KEY === 'sk-default-g-3333' && globalEnv.ANTHROPIC_MODEL === 'model-g', `全局模型 ${globalEnv.ANTHROPIC_MODEL}`);
  const argsA = idA ? callArgs(idA) : [];
  const settingsIdx = argsA.indexOf('--settings');
  record('--settings 指向临时配置文件，其余参数不变', settingsIdx > 0 && /^\/tmp\/devforge-model-[0-9a-f]{24}\.json$/.test(argsA[settingsIdx + 1])
    && argsA[0] === '--model' && argsA[1] === 'model-a' && argsA.includes('--dangerously-skip-permissions') && argsA.includes('stream-json') && argsA.includes('--verbose') && argsA.includes('-p'), argsA.filter((x) => !x.includes('Read the file')).join(' '));
  record('密钥不出现在命令行参数里', !argsA.join(' ').includes('sk-task-a-1111'), '参数里没有密钥');
  record('CLI 退出后配置文件已删除', leftModelFiles().length === 0, `剩余 ${leftModelFiles().length} 个`);

  // 恢复会话：--resume 照旧，同样带本配置的配置文件
  const resumedBefore = cliCalls().length;
  await quiet(() => claude.callClaudeCode('REQ-A2', CLI.a, [], [], [], 'session-xyz', []));
  const idR = cliCalls().find((id) => !ids.includes(id));
  const argsR = idR ? callArgs(idR) : [];
  record('恢复会话时 --resume 与配置文件都在', cliCalls().length === resumedBefore + 1 && argsR.includes('--resume') && argsR[argsR.indexOf('--resume') + 1] === 'session-xyz' && callEnv(idR)?.ANTHROPIC_API_KEY === 'sk-task-a-1111', argsR.filter((x) => x.startsWith('--')).join(' '));

  // 没有任何配置时：沿用原来的方式（不带 --settings，模型取设置里的模型名）
  for (const p of mp.listProfiles()) {
    db.prepare('UPDATE conversations SET model_profile_id = NULL WHERE model_profile_id = ?').run(p.id);
    await mp.deleteProfile(p.id);
  }
  const legacyBefore = cliCalls();
  await quiet(() => claude.callClaudeCode('REQ-FREE', CLI.free, [], [], [], null, []));
  const idL = cliCalls().find((id) => !legacyBefore.includes(id));
  const argsL = idL ? callArgs(idL) : [];
  record('没有配置时沿用原来的调用方式', !argsL.includes('--settings') && callEnv(idL) === null && typeof argsL[1] === 'string', `模型 ${argsL[1]}，不带 --settings`);
  record('全部结束后没有残留的配置文件', leftModelFiles().length === 0, `剩余 ${leftModelFiles().length} 个`);
});

// =====================================================================================================
const pa = await load('modules/page-access.js');
await section('页面访问密码', async () => {
  const lockedPage = rid('page');
  db.prepare("INSERT INTO interactive_pages (id, title, route_path, status, created_at, updated_at) VALUES (?, '没有登录的应用', '/locked-app', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(lockedPage);
  const n = pa.migrateLegacyProtection();
  record('升级时：没有页面登录的应用先锁住', n === 1 && pa.findProtectedRoute('/locked-app') === '/locked-app' && pa.findProtectedRoute('/legacy-page') === null, `锁住 ${n} 个`);
  record('升级时：有页面登录的应用不受影响', db.prepare('SELECT access_password_hash FROM interactive_pages WHERE id = ?').get(OLD.page).access_password_hash === null, '保持原样');
  const locked = pa.verifyRouteAccess('/locked-app/orders', '随便填');
  record('被锁住的旧应用不放行，并说明怎么处理', locked.ok === false && locked.reason === 'locked' && /控制台/.test(locked.message), locked.message.slice(0, 40));
  record('升级处理只执行一次', pa.migrateLegacyProtection() === 0, '第二次不处理');

  const config1 = await call('GET', '/api/page-access/config');
  record('配置接口：功能已生效、有待处理的应用', config1.status === 200 && config1.body.data.internalTokenConfigured === true && config1.body.data.lockedPages.length === 1 && config1.body.data.lockedPages[0].id === lockedPage, JSON.stringify(config1.body.data.lockedPages));
  const short = await call('PUT', `/api/pages/${lockedPage}/access-password`, { password: '12' });
  record('密码太短被拒绝', short.status === 400, short.body.error);
  const set = await call('PUT', `/api/pages/${lockedPage}/access-password`, { password: 'ktv-2026' });
  const stored = db.prepare('SELECT access_password_hash, access_password_updated_at FROM interactive_pages WHERE id = ?').get(lockedPage);
  record('设置访问密码：库里只有哈希', set.status === 200 && stored.access_password_hash.startsWith('scrypt$') && stored.access_password_hash !== 'ktv-2026' && !!stored.access_password_updated_at, 'scrypt 哈希');
  record('设置后不再处于待处理状态', pa.getAccessPolicy().routes['/locked-app'].locked === false && pa.verifyAccessPassword('ktv-2026', stored.access_password_hash) === true && pa.verifyAccessPassword('ktv-2027', stored.access_password_hash) === false, '校验通过 / 不通过');
  const wrong = pa.verifyRouteAccess('/locked-app', 'wrong-pass');
  const right = pa.verifyRouteAccess('/locked-app', 'ktv-2026');
  const sub = pa.verifyRouteAccess('/locked-app/orders/12?x=1', 'ktv-2026');
  const other = pa.verifyRouteAccess('/other-app', '');
  record('校验：错误 / 正确 / 子路径 / 不受保护的页面', wrong.ok === false && wrong.reason === 'wrong' && right.ok === true && sub.ok === true && other.ok === true && other.protected === false, `${wrong.reason} / ${right.reason || 'ok'} / 子路径 ${sub.ok} / 其他页面 protected=${other.protected}`);
  record('空密码不算失败次数', pa.verifyRouteAccess('/locked-app', '').reason === 'empty', 'empty');

  // 限速：同一路由连续失败 10 次后暂停校验
  const brute = rid('brute');
  db.prepare("INSERT INTO interactive_pages (id, title, route_path, status, created_at, updated_at) VALUES (?, '暴力尝试', ?, 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(brute, `/${brute}`);
  pa.setPageAccessPassword(brute, 'right-one');
  const attempts = Array.from({ length: 10 }, () => pa.verifyRouteAccess(`/${brute}`, 'wrong-one'));
  const blocked = pa.verifyRouteAccess(`/${brute}`, 'right-one');
  record('连续失败后限速', attempts.every((x) => x.ok === false && x.reason === 'wrong') && blocked.ok === false && blocked.reason === 'rate_limited' && blocked.retryAfterSec > 0, `第 11 次（密码正确）：${blocked.reason}，${blocked.retryAfterSec} 秒后恢复`);

  record('路径规范化', pa.normalizeRoute('/a/b/?x=1#y') === '/a/b' && pa.normalizeRoute('a') === '/a' && pa.normalizeRoute('/') === '/' && pa.normalizeRoute('/a\nb') === '' && pa.findProtectedRoute('locked-app') === '/locked-app', '/a/b、/a、/、控制字符拒绝、不带斜杠也能匹配');
  const tokenReq = (value) => ({ get: (name) => (name === 'x-internal-token' ? value : undefined) });
  record('内部令牌校验', pa.hasValidInternalToken(tokenReq(undefined)) === false && pa.hasValidInternalToken(tokenReq('wrong')) === false && pa.hasValidInternalToken(tokenReq('lab-internal-token')) === true, '无 / 错 / 对');
  const noToken = await call('GET', '/api/app-access/policy');
  const badToken = await call('POST', '/api/app-access/verify', { route: '/locked-app', password: 'ktv-2026' }, { 'x-internal-token': 'nope' });
  record('内部接口没有令牌一律 401', noToken.status === 401 && badToken.status === 401, `policy ${noToken.status}，verify ${badToken.status}`);
  const policy = await call('GET', '/api/app-access/policy', undefined, { 'x-internal-token': 'lab-internal-token' });
  const routes = policy.body.data?.routes || {};
  record('受保护清单：只有路由、版本号与是否待处理', policy.status === 200 && routes['/locked-app'] && routes['/locked-app'].locked === false && typeof routes['/locked-app'].version === 'string' && !('id' in routes['/locked-app']) && !JSON.stringify(policy.body).includes('scrypt') && !Object.keys(routes).includes('/legacy-page'),
    Object.keys(routes).join(', '));
  const verifyBad = await call('POST', '/api/app-access/verify', { route: '/locked-app', password: 'nope-nope' }, { 'x-internal-token': 'lab-internal-token' });
  const verifyOk = await call('POST', '/api/app-access/verify', { route: '/locked-app', password: 'ktv-2026' }, { 'x-internal-token': 'lab-internal-token' });
  record('内部校验接口：只返回是否通过', verifyBad.status === 401 && verifyBad.body.success === false && verifyOk.status === 200 && verifyOk.body.success === true && !JSON.stringify(verifyOk.body).includes('scrypt'), `${verifyBad.status} / ${verifyOk.status}`);

  const pagesApi = await call('GET', '/api/pages');
  const lockedRow = pagesApi.body.data.find((p) => p.id === lockedPage);
  const legacyRow = pagesApi.body.data.find((p) => p.id === OLD.page);
  record('页面列表接口：不带哈希和口令', pagesApi.status === 200 && !JSON.stringify(pagesApi.body).includes('scrypt$') && !JSON.stringify(pagesApi.body).includes('"auth_password":"p"')
    && lockedRow.hasAccessPassword === true && lockedRow.accessLocked === false && legacyRow.hasAccessPassword === false && legacyRow.hasAuthPassword === true, 'hasAccessPassword / accessLocked 标记');
  const cleared = await call('DELETE', `/api/pages/${lockedPage}/access-password`);
  const afterClear = pa.verifyRouteAccess('/locked-app', '');
  record('关闭保护后页面可以直接打开', cleared.status === 200 && afterClear.ok === true && afterClear.protected === false && pa.getAccessPolicy().routes['/locked-app'] === undefined, '不再受保护');
  const config2 = await call('GET', '/api/page-access/config');
  record('没有待处理的应用了', config2.body.data.lockedPages.length === 0, JSON.stringify(config2.body.data.lockedPages));
});

// =====================================================================================================
const tc = await load('modules/task-center.js');
const queue = await load('modules/queue.js');
const T = {};
const statusOf = (id) => tc.getTask(id)?.status;
await section('任务中心', async () => {
  const mkConv = (key) => { T[key] = rid('task'); db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, '任务测试', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(T[key]); };
  mkConv('c1'); mkConv('c5'); mkConv('c6');
  const t1 = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-1', source: 'chat', title: '做一个首页' }).id;
  T.t1 = t1;
  record('任务接收后是"排队中"', statusOf(t1) === 'queued' && tc.getTask(t1).queued_at && tc.getTask(t1).started_at === null, 'queued');
  tc.observeBroadcast({ type: 'processing', conversationId: T.c1, requestId: t1, message: '正在处理需求...' });
  const running = tc.getTask(t1);
  record('模型开始执行：执行中，记下实际开始时间与当前步骤', running.status === 'running' && !!running.started_at && running.step === '正在处理需求...', `${running.status}，${running.step}`);
  tc.observeBroadcast({ type: 'processing', conversationId: T.c1, requestId: t1, message: '正在重启应用并验证...' });
  tc.onFinishing(T.c1);
  const finishing = tc.getTask(t1);
  record('模型执行完：正在收尾', finishing.status === 'finishing' && finishing.step.includes('收尾'), finishing.step);
  tc.observeBroadcast({ type: 'completed', conversationId: T.c1, requestId: t1, message: '完成' });
  const done = tc.getTask(t1);
  record('任务完成', done.status === 'completed' && !!done.finished_at && done.reason === '' && done.model_profile_id === null && typeof done.model_name === 'string', `${done.status}，finished_at=${!!done.finished_at}，模型 ${done.model_name}（沿用全局配置）`);

  const t2 = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-2', source: 'chat', title: '第二个' }).id;
  tc.observeBroadcast({ type: 'completed', conversationId: T.c1, requestId: t2, message: '完成（应用验证失败）' });
  record('应用验证失败单列一种状态', statusOf(t2) === 'verify_failed', statusOf(t2));
  const t3 = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-3', source: 'chat', title: '第三个' }).id;
  const reason = 'Claude Code 失败 (exit 1)\n' + 'x'.repeat(2000);
  tc.observeBroadcast({ type: 'error', conversationId: T.c1, requestId: t3, message: reason });
  const failed = tc.getTask(t3);
  record('执行失败：带上原因（限长）', failed.status === 'failed' && failed.reason.startsWith('Claude Code 失败') && failed.reason.length <= 300, `原因长度 ${failed.reason.length}`);
  tc.observeBroadcast({ type: 'completed', conversationId: T.c1, requestId: t3, message: '完成' });
  record('已结束的任务不再变化', statusOf(t3) === 'failed', statusOf(t3));
  const t4 = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-4', source: 'chat', title: '第四个' }).id;
  tc.observeBroadcast({ type: 'cancelled', conversationId: T.c1 });
  record('取消接口的事件：该会话未结束的任务都算取消', statusOf(t4) === 'cancelled' && tc.getTask(t4).reason === '用户取消', `${statusOf(t4)}：${tc.getTask(t4).reason}`);
  const t4b = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-4b', source: 'chat', title: '收尾中被中断' }).id;
  db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'system', '任务已被用户中断（收尾阶段）：代码没有提交版本。', '2026-01-03T00:00:00.000Z')").run(`m-${t4b}`, T.c1);
  tc.observeBroadcast({ type: 'cancelled', conversationId: T.c1 });
  record('收尾阶段被中断：原因取自会话里的说明', tc.getTask(t4b).reason.startsWith('任务已被用户中断（收尾阶段）'), tc.getTask(t4b).reason);
  const t4c = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-4c', source: 'chat', title: '被移出队列' }).id;
  tc.cancelTaskForMessage('msg-4c');
  record('排队中的消息被移出队列', statusOf(t4c) === 'cancelled' && tc.getTask(t4c).reason === '已从队列移除', tc.getTask(t4c).reason);

  // 与实际执行状态核对
  const t5 = tc.createTask({ requestId: rid('t'), conversationId: T.c5, messageId: 'msg-5', source: 'chat', title: '状态丢失' }).id;
  const t6 = tc.createTask({ requestId: rid('t'), conversationId: T.c6, messageId: 'msg-6', source: 'chat', title: '真的在排队' }).id;
  queue.markConversationProcessing(T.c6);
  tc.sweepStaleTasks();
  record('核对：会话已不在执行队列里的任务标成失败并写明原因', statusOf(t5) === 'failed' && /不在执行队列/.test(tc.getTask(t5).reason) && statusOf(t6) === 'queued', `${statusOf(t5)} / ${statusOf(t6)}`);
  queue.clearConversationProcessing(T.c6);
  const t7 = tc.createTask({ requestId: rid('t'), conversationId: T.c6, messageId: 'msg-7', source: 'chat', title: '服务重启' }).id;
  tc.recoverStaleTasks();
  record('启动恢复：上一轮没结束的任务标成"服务重启，任务中断"', statusOf(t7) === 'failed' && tc.getTask(t7).reason === '服务重启，任务中断' && statusOf(t6) === 'failed', `${statusOf(t7)}，${statusOf(t6)}`);

  // 同一毫秒的两个请求 ID 不会冲突
  const dup = rid('dup');
  const d1 = tc.createTask({ requestId: dup, conversationId: T.c1, messageId: 'd1', source: 'chat', title: 'A' }).id;
  const d2 = tc.createTask({ requestId: dup, conversationId: T.c1, messageId: 'd2', source: 'chat', title: 'B' }).id;
  record('重复的请求 ID 不冲突', d1 === dup && d2.startsWith(dup + '-') && tc.getTask(d2).title === 'B', `${d1} / ${d2.slice(-8)}`);

  const listFailed = await call('GET', '/api/tasks?status=failed');
  const listActive = await call('GET', '/api/tasks?status=active');
  const listAll = await call('GET', '/api/tasks?limit=100');
  record('任务列表：按状态筛选', listFailed.status === 200 && listFailed.body.data.every((t) => t.status === 'failed') && listFailed.body.total >= 3 && listActive.body.data.every((t) => ['queued', 'running', 'finishing'].includes(t.status)) && listAll.body.total === listAll.body.data.length,
    `失败 ${listFailed.body.total} 条，进行中 ${listActive.body.total} 条，共 ${listAll.body.total} 条`);
  record('任务记录：只有真实字段，没有进度百分比', listAll.body.data.every((t) => !('percent' in t) && !('progress' in t) && typeof t.title === 'string' && 'started_at' in t && 'finished_at' in t && 'reason' in t), '字段齐全');
  const byConv = await call('GET', `/api/tasks?conversationId=${T.c1}&limit=100`);
  record('任务列表：按会话筛选', byConv.body.data.every((t) => t.conversation_id === T.c1) && byConv.body.total >= 8, `${byConv.body.total} 条`);
  const badStatus = await call('GET', '/api/tasks?status=nope');
  record('未知的状态筛选被拒绝', badStatus.status === 400, `状态 ${badStatus.status}`);
  const one = await call('GET', `/api/tasks/${t1}`);
  const none = await call('GET', '/api/tasks/no-such-task');
  record('单条任务', one.status === 200 && one.body.data.id === t1 && one.body.data.conversation_title === '任务测试' && none.status === 404, `状态 ${one.status} / ${none.status}`);
  const cancelDone = await call('POST', `/api/tasks/${t1}/cancel`);
  record('已结束的任务不能取消', cancelDone.status === 409, cancelDone.body.error);
  const cancelQueued = tc.createTask({ requestId: rid('t'), conversationId: T.c1, messageId: 'msg-q', source: 'chat', title: '排在会话队列里' }).id;
  queue.addToConversationQueue(T.c1, { messageId: 'msg-q', requestId: cancelQueued, payload: {} });
  const cancelQueuedRes = await call('POST', `/api/tasks/${cancelQueued}/cancel`);
  record('取消排队中的任务：只移除这一条', cancelQueuedRes.status === 200 && statusOf(cancelQueued) === 'cancelled' && queue.getConversationQueue(T.c1).length === 0, `状态 ${cancelQueuedRes.status} → ${statusOf(cancelQueued)}`);
  const cancelMissing = await call('POST', '/api/tasks/no-such-task/cancel');
  record('取消不存在的任务', cancelMissing.status === 404, `状态 ${cancelMissing.status}`);
  const projId = rid('proj');
  db.prepare("INSERT INTO app_projects (id, name, description, created_at, updated_at) VALUES (?, '任务所属项目', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(projId);
  db.prepare('UPDATE conversations SET app_project_id = ? WHERE id = ?').run(projId, T.c1);
  const byProject = await call('GET', `/api/tasks?projectId=${projId}&limit=100`);
  record('任务列表：按项目筛选，带项目名', byProject.body.total === byConv.body.total + 1 && byProject.body.data.every((t) => t.project_id === projId && t.project_name === '任务所属项目'), `${byProject.body.total} 条`);

  // 会话删除后任务记录一并删除；启动时清理所属会话已不存在的记录（画板任务除外）
  const orphan = tc.createTask({ requestId: rid('t'), conversationId: 'conv-gone-' + rid('x'), messageId: null, source: 'chat', title: '会话已经不在了' }).id;
  const canvasTask = tc.createTask({ requestId: rid('t'), conversationId: 'canvas-session-' + rid('x'), messageId: null, source: 'canvas', title: '画板：整理流程' }).id;
  const orphanShape = tc.getTask(orphan);
  const orphansBefore = (await call('GET', '/api/tasks?limit=200')).body.data.filter((t) => t.source !== 'canvas' && t.conversation_exists === false).length;
  const removedOrphans = tc.removeOrphanTasks();
  record('任务记录标明所属会话还在不在', orphanShape.conversation_exists === false && tc.getTask(t1).conversation_exists === true,
    `会话已不存在的=${orphanShape.conversation_exists}，会话还在的=${tc.getTask(t1).conversation_exists}`);
  record('启动清理：删掉所属会话已不存在的任务记录，会话还在的和画板的都保留',
    orphansBefore >= 1 && removedOrphans === orphansBefore && tc.getTask(orphan) === null && !!tc.getTask(canvasTask) && statusOf(t1) === 'completed' && !!tc.getTask(t6),
    `清理 ${removedOrphans} 条（清理前共 ${orphansBefore} 条这样的记录）；再次执行=${tc.removeOrphanTasks()} 条`);
  const beforeRemove = tc.listTasks({ conversationId: T.c1, limit: 100 }).total;
  const removed = tc.removeTasksForConversation(T.c1);
  record('会话删除后它的任务记录一并删除，别的会话不受影响',
    beforeRemove >= 9 && removed === beforeRemove && tc.listTasks({ conversationId: T.c1 }).total === 0 && !!tc.getTask(t6) && tc.getTask(t1) === null, `删除 ${removed} 条`);

  // 切换模型后的恢复提示
  const p1 = await mp.createProfile({ name: '恢复提示 A', provider: 'anthropic', apiKey: 'sk-res-a-0001', model: 'ra' });
  const p2 = await mp.createProfile({ name: '恢复提示 B', provider: 'anthropic', apiKey: 'sk-res-b-0002', model: 'rb', baseUrl: 'https://rb.invalid' });
  const convS = rid('conv-s');
  db.prepare("INSERT INTO conversations (id, title, created_at, updated_at, session_id, model_profile_id) VALUES (?, 's', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'sess-1', ?)").run(convS, p2.id);
  record('没有上下文时不提示', mp.resumeCheckInfo(rid('none')).pending === false, 'pending=false');
  const infoSame = mp.resumeCheckInfo(convS);
  db.prepare("INSERT INTO tasks (id, conversation_id, source, title, model_profile_id, model_name, status, queued_at, started_at, finished_at, created_at) VALUES (?, ?, 'chat', 't', ?, 'ra', 'completed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z', '2026-01-01T00:00:05.000Z', '2026-01-01T00:00:00.000Z')").run(rid('rt'), convS, p1.id);
  const infoCross = mp.resumeCheckInfo(convS);
  record('上下文来自另一份配置时给出提示', infoSame.pending === true && infoSame.sameEndpoint === false && /不同服务/.test(infoSame.notice) && infoCross.pending === true, infoSame.notice.slice(0, 48) + '…');
  await call('PATCH', `/api/conversations/${convS}/meta`, { modelProfileId: p1.id });
  record('切回原来的配置后不再提示', mp.resumeCheckInfo(convS).pending === false, 'pending=false');
});

// =====================================================================================================
const gh = await load('modules/git-history.js');
const pub = await load('modules/publish.js');
const APP_DIR = pathResolve(SERVER, 'modules', '../../../app');
const git = (...args) => spawnSync('git', ['-C', APP_DIR, '-c', 'user.name=Unit Test', '-c', 'user.email=unit@example.invalid', ...args], { encoding: 'utf8' });
await section('版本与发布', async () => {
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  const init = git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('commit', '-q', '--allow-empty', '-m', 'feat: 首页');
  git('commit', '-q', '--allow-empty', '-m', 'fix: 修复登录问题');
  git('commit', '-q', '--allow-empty', '-m', 'docs: 使用说明');
  record('准备测试用的代码仓库', init.status === 0, APP_DIR);

  const all = await gh.searchCommitHistory({ limit: 100 });
  record('提交历史', all.total === 4 && all.data.length === 4 && all.data[0].message === 'docs: 使用说明' && all.data[0].current === true && all.data[1].current === false && /^[0-9a-f]{40}$/.test(all.data[0].commit), `${all.total} 条`);
  const found = await gh.searchCommitHistory({ q: '登录' });
  record('按提交信息搜索', found.total === 1 && found.data[0].message === 'fix: 修复登录问题' && found.q === '登录', `命中 ${found.total}`);
  record('搜索不区分大小写', (await gh.searchCommitHistory({ q: 'FIX' })).total === 1 && (await gh.searchCommitHistory({ q: 'fix' })).total === 1, 'FIX / fix 都命中 1 条');
  record('搜索词按字面匹配（不当正则）', (await gh.searchCommitHistory({ q: '(修复[' })).total === 0 && (await gh.searchCommitHistory({ q: "'; rm -rf /" })).total === 0, '特殊字符不出错');
  const page = await gh.searchCommitHistory({ limit: 2, offset: 2 });
  record('分页', page.data.length === 2 && page.total === 4 && page.data[1].message === 'init', `第 2 页：${page.data.map((x) => x.message).join('，')}`);
  const apiPage = await call('GET', '/api/git/commits?q=' + encodeURIComponent('feat') + '&limit=1&offset=0');
  record('提交历史接口：搜索与分页', apiPage.status === 200 && apiPage.body.total === 1 && apiPage.body.data[0].hash.length === 7 && apiPage.body.data[0].message === 'feat: 首页', `total=${apiPage.body.total}`);
  const apiDefault = await call('GET', '/api/git/commits');
  record('提交历史接口：不传参数时与原来兼容', apiDefault.status === 200 && apiDefault.body.data.length === 4 && apiDefault.body.data[0].hash && apiDefault.body.data[0].date && apiDefault.body.data[0].message, `${apiDefault.body.data.length} 条`);

  const head = await gh.getHeadInfo();
  writeFileSync(`${APP_DIR}/uncommitted.txt`, 'x');
  const dirty = await gh.getHeadInfo();
  git('add', '-A'); git('commit', '-q', '-m', 'chore: 提交测试文件');
  record('当前版本：提交、说明、未提交改动数', head.message === 'docs: 使用说明' && head.dirtyCount === 0 && dirty.dirtyCount === 1 && head.branch === 'main', `未提交改动 ${dirty.dirtyCount} 处`);
  record('提交号格式校验', gh.isCommitHash('abc123') === true && gh.isCommitHash('; rm -rf /') === false && gh.isCommitHash('') === false, 'abc123 合法');
  const badCheckout = await call('POST', '/api/git/checkout', { hash: 'abc; rm -rf /' });
  record('回退接口拒绝不合法的提交号', badCheckout.status === 400, `状态 ${badCheckout.status}`);

  // ---- 发布跟踪（docker 命令是替身，结果按替身给出的日志判断） ----
  fastTimers(true);
  try {
    const noRecord = await call('GET', '/api/git/versions');
    record('版本总览：没有发布过时 PROD 版本取不到，如实说明', noRecord.status === 200 && noRecord.body.data.dev.message === 'chore: 提交测试文件' && noRecord.body.data.prod.reliable === false && /无法可靠取得/.test(noRecord.body.data.prod.reason), noRecord.body.data.prod.reason.slice(0, 36) + '…');

    const waitFinal = async (id) => {
      for (let i = 0; i < 200; i++) {
        const rec = (await pub.listPublishRecords({ limit: 20 })).data.find((x) => x.id === id);
        if (rec && rec.final) return rec;
        await sleep(10);
      }
      return null;
    };
    rmSync(`${SANDBOX}/not-running`, { force: true });
    writeFileSync(`${SANDBOX}/prod-logs`, '[构建] 构建前端生产版本...\n[错误] 前端构建失败，退出码: 1\n[回退] 将以开发模式启动...\n应用服务已启动！（生产模式）\n');
    const degraded = await pub.startPublish({ trigger: 'api' });
    const degradedFinal = await waitFinal(degraded.id);
    record('发布：构建失败（回落开发模式）如实标出并带原因', degradedFinal?.status === 'degraded' && /前端构建失败/.test(degradedFinal.reason) && degradedFinal.commitMessage === 'chore: 提交测试文件' && degradedFinal.durationMs !== null && /开发模式/.test(degradedFinal.detail), `${degradedFinal?.status}：${degradedFinal?.reason}（发布时的版本 ${degradedFinal?.shortCommit}）`);

    writeFileSync(`${SANDBOX}/not-running`, '');
    writeFileSync(`${SANDBOX}/prod-logs`, '[构建] 构建前端生产版本...\n');
    const failedStart = await pub.startPublish();
    const failedFinal = await waitFinal(failedStart.id);
    record('发布：容器没有在运行 → 启动失败', failedFinal?.status === 'failed' && /没有在运行/.test(failedFinal.reason), `${failedFinal?.status}：${failedFinal?.reason}`);
    rmSync(`${SANDBOX}/not-running`, { force: true });

    const server = net.createServer();
    await new Promise((res) => server.listen(3001, '127.0.0.1', res));
    // 先只给"构建中"的日志：这次发布会停在构建中，用来验证同一时间只能发布一次
    writeFileSync(`${SANDBOX}/prod-logs`, '[构建] 构建前端生产版本...\n');
    const okStart = await pub.startPublish();
    let conflict = null;
    try { await pub.startPublish(); } catch (e) { conflict = e; }
    record('同一时间只允许一次发布', !!conflict && conflict.status === 409 && (await pub.listPublishRecords({ limit: 5 })).data.filter((x) => x.status === 'building').length === 1, conflict?.message || '没有拦截');
    writeFileSync(`${SANDBOX}/prod-logs`, '[构建] 构建前端生产版本...\n[启动] 应用后端 - 生产模式 (Port 3001)...\n应用服务已启动！（生产模式）\n');
    const okFinal = await waitFinal(okStart.id);
    record('发布：看到启动标志且后端端口可连通 → 发布成功', okFinal?.status === 'success' && okFinal.commit === (await gh.getHeadInfo()).commit && okFinal.commitMessage === 'chore: 提交测试文件' && okFinal.reason === '', `${okFinal?.statusLabel}，${okFinal.durationMs}ms，版本 ${okFinal?.shortCommit}`);
    server.close();

    writeFileSync(`${SANDBOX}/fail-restart`, '');
    let restartError = null;
    await pub.startPublish().catch((e) => { restartError = e; });
    rmSync(`${SANDBOX}/fail-restart`, { force: true });
    const restartFinal = (await pub.listPublishRecords({ limit: 1 })).data[0];
    record('发布：重启失败 → 按失败处理并记录', !!restartError && /重启生产容器失败/.test(restartError.message) && restartFinal?.status === 'failed' && /重启生产容器失败/.test(restartFinal.reason), restartError?.message.slice(0, 50) || '没有报错');

    // 启动恢复与重新检查
    const headNow = await gh.getHeadInfo();
    const old1 = rid('pub'); const old2 = rid('pub');
    const oldAt = new Date(Date.now() - 3600 * 1000).toISOString();
    writeFileSync(`${SANDBOX}/prod-logs`, '[构建] 构建前端生产版本...\n');
    await pub.recoverPublishRecords();
    db.prepare("INSERT INTO publish_records (id, status, commit_hash, subject, dirty_count, started_at, trigger) VALUES (?, 'building', ?, ?, 0, ?, 'console')").run(old1, headNow.commit, headNow.message, oldAt);
    db.prepare("INSERT INTO publish_records (id, status, commit_hash, subject, dirty_count, started_at, trigger) VALUES (?, 'building', ?, ?, 0, ?, 'console')").run(old2, headNow.commit, headNow.message, oldAt);
    await pub.recoverPublishRecords();
    const r1 = (await pub.listPublishRecords({ limit: 50 })).data.find((x) => x.id === old1);
    record('启动恢复：判断不了的记录如实标成"未确认"', r1?.status === 'unknown' && /控制服务重启/.test(r1.reason), `${r1?.status}：${r1?.reason}`);
    const r2 = (await pub.listPublishRecords({ limit: 50 })).data.find((x) => x.id === old2);
    rmSync(`${SANDBOX}/not-running`, { force: true });
    writeFileSync(`${SANDBOX}/prod-logs`, '[错误] 前端构建失败，退出码: 2\n应用服务已启动！（生产模式）\n');
    const rechecked = await pub.recheckPublish(old2);
    record('重新检查：按当前日志更新结果', r2?.status === 'unknown' && rechecked?.status === 'degraded' && /退出码: 2/.test(rechecked.reason), `${r2?.status} → ${rechecked?.status}`);

    const overview = await call('GET', '/api/git/versions');
    record('版本总览：DEV 与 PROD 分别是各自的版本', overview.body.data.dev.message === 'chore: 提交测试文件' && overview.body.data.prod.reliable === true && overview.body.data.prod.message === 'chore: 提交测试文件' && overview.body.data.prod.publishStatus === 'success' && overview.body.data.prod.commit === overview.body.data.dev.commit, `PROD：${overview.body.data.prod.source}`);
    const status = await call('GET', '/api/publish/status');
    const records = await call('GET', '/api/publish/records?limit=3&offset=0');
    record('发布状态与历史接口', status.status === 200 && status.body.data.publishing === false && typeof status.body.data.prodRunning === 'boolean' && records.body.data.length === 3 && records.body.total >= 4, `历史共 ${records.body.total} 条`);
  } finally {
    fastTimers(false);
  }
});

// =====================================================================================================
await section('版本回退：正式环境的接线', async () => {
  // 真实的数据库、真实的代码仓库（现建在容器里的 /app/app）、真实的路由；只有 docker 是替身（回退之后重启开发容器的那一条命令）。
  // 回退怎么做由 version_rollback_test.mjs 单独验证（临时仓库 + 内存里的登记），这里验证的是接线：
  // 路由 ↔ 引擎 ↔ interactive_pages 表 ↔ 版本记录 ↔ 代码仓库，以及任务、发布、“彻底删除应用”与回退之间的互斥
  const lock = await load('helpers/op-lock.js');
  const supabase = (await load('modules/supabase.js')).getSupabase();
  const put = (rel, text) => { mkdirSync(pathResolve(APP_DIR, rel, '..'), { recursive: true }); writeFileSync(pathResolve(APP_DIR, rel), text); };
  const read = (rel) => readFileSync(pathResolve(APP_DIR, rel), 'utf8');
  const has = (rel) => existsSync(pathResolve(APP_DIR, rel));
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Unit Test');
  git('config', 'user.email', 'unit@example.invalid');
  put('.gitignore', 'node_modules/\ndist/\n');
  const ROUTER = "import Home from '../views/Home.vue';\n\nexport default [\n  { path: '/', name: 'home', component: Home },\n";
  const routerFile = (routes) => ROUTER + routes.map((r) => `  { path: '${r}', name: '${r.slice(1)}', component: () => import('../views/${r.slice(1, 2).toUpperCase()}${r.slice(2)}.vue') },\n`).join('') + '];\n';
  const V = 'frontend/src/views/';
  put(V + 'Home.vue', '<template>home</template>\n');
  // 这个数据库里还有前面各节登记的应用（代码里没有它们）：让它们的路由在代码里“还找得到”，回退就不会动它们的登记
  const others = db.prepare('SELECT route_path FROM interactive_pages').all().map((x) => x.route_path).filter(Boolean);
  put('frontend/src/legacy-routes.txt', `${others.join('\n')}\n`);
  put(V + 'PageA.vue', 'A v1\n');
  put(V + 'PageB.vue', 'B v1\n');
  put('frontend/src/router/index.js', routerFile(['/page-a', '/page-b']));
  git('add', '-A'); git('commit', '-q', '-m', 'feat: v1');
  const v1 = git('rev-parse', 'HEAD').stdout.trim();
  // 之后的一版：改了 A、去掉 B（文件和路由）、新增 C
  put(V + 'PageA.vue', 'A v2\n');
  rmSync(pathResolve(APP_DIR, V, 'PageB.vue'));
  put(V + 'PageC.vue', 'C v2\n');
  put('frontend/src/router/index.js', routerFile(['/page-a', '/page-c']));
  git('add', '-A'); git('commit', '-q', '-m', 'feat: v2');
  const v2 = git('rev-parse', 'HEAD').stdout.trim();
  // 工作区里还有没提交的改动，和应用运行时写出来的一份数据文件
  put(V + 'PageA.vue', 'A uncommitted\n');
  put('server/data/records.json', '{"rows": 7}\n');
  const project = (await call('POST', '/api/app-projects', { name: '回退测试用的项目' })).body.data?.id;
  const ids = {};
  for (const [key, title, route, extra] of [['a', '应用 A', '/page-a', {}], ['b', '应用 B', '/page-b', {}], ['c', '应用 C', '/page-c', { app_project_id: project }]]) {
    const { data } = await supabase.from('interactive_pages').insert({ title, route_path: route, status: 'active', ...extra }).select().single();
    ids[key] = data.id;
  }
  const rows = () => db.prepare('SELECT id, title, route_path, app_project_id FROM interactive_pages WHERE id IN (?, ?, ?) ORDER BY route_path').all(...Object.values(ids));
  const routesNow = async () => (await rows()).map((x) => x.route_path);
  const subjects = (n) => git('log', `-${n}`, '--format=%s').stdout.trim().split('\n');
  const head = () => git('rev-parse', 'HEAD').stdout.trim();
  const state = () => JSON.stringify({ a: has(V + 'PageA.vue') ? read(V + 'PageA.vue') : null, b: has(V + 'PageB.vue'), c: has(V + 'PageC.vue'), data: read('server/data/records.json') });
  fastTimers(true);
  try {
    const plan = await call('GET', `/api/git/rollback-plan?hash=${v1}`);
    const p = plan.body.data || {};
    record('回退接线：影响范围（要还原 / 移除的文件、要撤销的登记、提醒）', plan.status === 200 && p.ok === true && typeof p.token === 'string' && p.token.length > 10
      && p.will.restoreCount === 3 && p.will.remove.join() === V + 'PageC.vue' && p.will.unregister.map((x) => x.title).sort().join() === '应用 C'
      && p.dirtyCount === 2 && p.warnings.some((w) => /未提交的改动/.test(w)) && p.affects === 'all-apps' && p.prodNeedsPublish === true,
    `HTTP ${plan.status}；还原 ${p.will?.restoreCount}、移除 ${p.will?.removeCount}、撤销 ${p.will?.unregister?.length} 个登记；不能回退的原因=${JSON.stringify(p.reasons)}`);
    const before = `${head()}|${state()}|${JSON.stringify(rows())}`;

    const noToken = await call('POST', '/api/git/checkout', { hash: v1 });
    const wrong = await call('POST', '/api/git/checkout', { hash: v1, token: 'not-the-token-shown-to-the-user' });
    const bad = await call('GET', '/api/git/rollback-plan?hash=..%2F..%2Fetc');
    record('回退接线：不带确认信息、确认信息不对、提交号不合法时都不动任何东西', noToken.status === 400 && /缺少确认信息/.test(noToken.body.error)
      && wrong.status === 409 && /有了变化/.test(wrong.body.error) && bad.status === 400 && `${head()}|${state()}|${JSON.stringify(rows())}` === before,
    `不带 token → ${noToken.status}「${noToken.body.error}」；token 不对 → ${wrong.status}「${wrong.body.error}」；提交号不合法 → ${bad.status}；代码、登记、提交都没有变化=${`${head()}|${state()}|${JSON.stringify(rows())}` === before}`);

    const purgeHeld = lock.tryAcquire('purge');
    const duringPurge = await call('POST', '/api/git/checkout', { hash: v1, token: p.token });
    purgeHeld.release();
    record('回退接线：正在“彻底删除应用”时不能回退', duringPurge.status === 409 && /彻底删除应用/.test(duringPurge.body.error) && head() === v2, `HTTP ${duringPurge.status}「${duringPurge.body.error}」`);

    // 按用户看到的 token 执行（与 purge 那一次被拒绝的请求用的是同一个 token：被拒绝的请求没有改变任何东西，所以它仍然有效）
    const first = await quiet(() => call('POST', '/api/git/checkout', { hash: v1, token: p.token }));
    const d = first.value.body.data || {};
    const autosave = git('rev-parse', 'HEAD~1').stdout.trim();
    record('回退接线：执行 —— 文件回到目标版本，之后新增的文件移除，登记跟着代码走，数据文件不动', first.value.status === 200 && d.success === true
      && d.files?.restored === 3 && d.files?.removed === 1 && d.registrations?.unregistered === 1 && d.registrations?.restored === 0 && d.devRestart === 'ok'
      && read(V + 'PageA.vue') === 'A v1\n' && read(V + 'PageB.vue') === 'B v1\n' && !has(V + 'PageC.vue') && read('server/data/records.json') === '{"rows": 7}\n'
      && (await routesNow()).join() === '/page-a,/page-b' && subjects(3).join('|') === `Rollback to ${v1.slice(0, 7)}|Auto-save before rollback|feat: v2`
      && d.restorePoint?.commit === autosave.slice(0, 7) && git('show', `${autosave}:${V}PageA.vue`).stdout === 'A uncommitted\n',
    `HTTP ${first.value.status}；还原 ${d.files?.restored}、移除 ${d.files?.removed}、撤销 ${d.registrations?.unregistered}；登记=${(await routesNow()).join(',')}；提交=${subjects(3).join(' / ')}；恢复点=${d.restorePoint?.commit}；未提交的改动在恢复点里=${git('show', `${autosave}:${V}PageA.vue`).stdout === 'A uncommitted\n'}`);

    const versionsDir = pathResolve(SERVER, 'modules', '../../../data/versioning');     // 与数据库同一个目录（容器里是 /app/data）
    const recordFiles = existsSync(`${versionsDir}/rollbacks`) ? readdirSync(`${versionsDir}/rollbacks`) : [];
    const lastRecord = recordFiles.length ? JSON.parse(readFileSync(`${versionsDir}/rollbacks/${recordFiles[0]}`, 'utf8')) : null;
    record('回退接线：版本记录和回退记录写在数据目录', existsSync(`${versionsDir}/versions/${head()}.json`) && existsSync(`${versionsDir}/versions/${autosave}.json`)
      && (() => { const rec = JSON.parse(readFileSync(`${versionsDir}/versions/${head()}.json`, 'utf8')).pages.map((x) => x.id); return rec.includes(ids.a) && rec.includes(ids.b) && !rec.includes(ids.c); })()     // 这个版本的登记：A、B 在，C 不在
      && lastRecord?.state === 'done' && lastRecord?.registrations?.removed?.length === 1,
    `${versionsDir}：版本记录里有回退产生的版本和恢复点；回退记录 state=${lastRecord?.state}，记下了撤销的 ${lastRecord?.registrations?.removed?.length} 条登记`);

    // 回到恢复点：代码回来；这个版本的代码里没有的应用（B）登记撤销、代码里有而登记里没有的（C）按记录整行补回（包括所属项目）
    const back = await call('GET', `/api/git/rollback-plan?hash=${d.restorePoint.commit}`);
    const bp = back.body.data || {};
    const undone = await quiet(() => call('POST', '/api/git/checkout', { hash: d.restorePoint.commit, token: bp.token }));
    const u = undone.value.body.data || {};
    const cRow = (await rows()).find((x) => x.id === ids.c);
    record('回退接线：回到恢复点 —— 代码和登记都回到回退之前（登记跟着那个版本的代码走）', back.status === 200 && bp.ok === true
      && bp.will.restorePages.map((x) => x.title).join() === '应用 C' && bp.will.unregister.map((x) => x.title).join() === '应用 B'
      && bp.will.restoreCount === 3 && bp.will.removeCount === 1 && bp.will.remove.join() === V + 'PageB.vue'
      && [...bp.will.restore].sort().join() === ['frontend/src/router/index.js', V + 'PageA.vue', V + 'PageC.vue'].sort().join()
      && undone.value.status === 200 && u.registrations?.unregistered === 1 && u.registrations?.restored === 1
      && read(V + 'PageA.vue') === 'A uncommitted\n' && read(V + 'PageC.vue') === 'C v2\n' && !has(V + 'PageB.vue')
      && (await routesNow()).join() === '/page-a,/page-c' && cRow?.app_project_id === project && cRow?.title === '应用 C' && git('status', '--porcelain').stdout.trim() === '',
    `影响范围：补回 ${JSON.stringify(bp.will?.restorePages?.map((x) => x.title))}、撤销 ${JSON.stringify(bp.will?.unregister?.map((x) => x.title))}、还原 ${bp.will?.restoreCount} 个文件；执行 HTTP ${undone.value.status}，撤销 ${u.registrations?.unregistered}、补回 ${u.registrations?.restored}；登记=${(await routesNow()).join(',')}；补回的应用 C 的所属项目保持不变=${cRow?.app_project_id === project}；工作区干净=${git('status', '--porcelain').stdout.trim() === ''}`);

    // 回退进行中：不接收新任务，也不开始发布（两头一起堵：回退那一边也会核对有没有任务 / 发布在进行）
    const conv = rid('conv-rb');
    db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, '回退互斥', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(conv);
    const rbHeld = lock.tryAcquire('rollback');
    const sendMessage = await call('POST', `/api/conversations/${conv}/messages`, { content: '你好' });
    const startPub = await call('POST', '/api/publish', {});
    const planStill = await call('GET', `/api/git/rollback-plan?hash=${v1}`);
    rbHeld.release();
    record('回退接线：回退进行中不接收新任务、不开始发布', sendMessage.status === 409 && /版本回退/.test(sendMessage.body.error) && /没有发送/.test(sendMessage.body.error)
      && db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(conv).n === 0
      && startPub.status === 409 && /版本回退/.test(startPub.body.error) && /没有开始/.test(startPub.body.error) && planStill.status === 200,
    `发消息 → ${sendMessage.status}「${sendMessage.body.error}」，写入的消息 0 条；发布 → ${startPub.status}「${startPub.body.error}」；这期间仍然可以看影响范围=${planStill.status === 200}`);

    // 开发容器重启失败：回退本身成功，如实告诉界面
    writeFileSync(`${SANDBOX}/fail-restart`, '');
    const again = await call('GET', `/api/git/rollback-plan?hash=${v1}`);
    const third = await quiet(() => call('POST', '/api/git/checkout', { hash: v1, token: again.body.data?.token }));
    rmSync(`${SANDBOX}/fail-restart`, { force: true });
    record('回退接线：开发容器没有重启成功时如实说明（回退本身是成功的）', third.value.status === 200 && third.value.body.data?.success === true && third.value.body.data?.devRestart === 'failed' && read(V + 'PageA.vue') === 'A v1\n'
      && third.value.body.data?.registrations?.restored === 1 && (await routesNow()).join() === '/page-a,/page-b',
      `HTTP ${third.value.status}；devRestart=${third.value.body.data?.devRestart}；服务端日志=${(first.lines.concat(third.lines).filter((l) => /Restart after checkout failed/.test(l)).length ? '有重启失败的记录' : '没有记录')}`);

    // 只是移除登记（代码没变）：之后“回到当前版本”不会把这条登记补回来
    const removed = await call('DELETE', `/api/pages/${ids.a}`);
    const same = await call('GET', `/api/git/rollback-plan?hash=${head()}`);
    record('回退接线：只移除登记之后，回到当前版本不会把它补回来', removed.status === 200 && (await routesNow()).join() === '/page-b' && same.body.data?.ok === false
      && (same.body.data?.reasons || []).some((r) => /已经与这个版本一致/.test(r)),
    `移除登记 → HTTP ${removed.status}，剩余登记 ${(await routesNow()).length} 条；回到当前版本的影响范围：${JSON.stringify(same.body.data?.reasons)}`);
  } finally {
    rmSync(`${SANDBOX}/fail-restart`, { force: true });
    fastTimers(false);
  }
});

// =====================================================================================================
await section('回滚语句', async () => {
  // 撤销 TASK-05 结构后，原有数据仍在；再次执行扩展又能恢复（文档里的回滚参考必须真的可用）
  let error = null;
  try { for (const sql of ext.ROLLBACK_SQL) db.exec(sql); } catch (e) { error = e; }
  record('回滚语句可以执行', error === null, error?.message || `${ext.ROLLBACK_SQL.length} 条语句全部成功`);
  const still = db.prepare('SELECT * FROM conversations WHERE id = ?').get(OLD.conv);
  const pageStill = db.prepare('SELECT * FROM interactive_pages WHERE id = ?').get(OLD.page);
  record('回滚后原有数据还在', still.title === '旧代码改的标题' && still.session_id === 'old-session' && pageStill.auth_password === 'p', '会话与页面都在');
  const again = ext.ensureSchema();
  record('回滚后再次升级', again.tables.length === 4 && again.columns.length === 7, `再次新增 ${again.tables.length} 表 ${again.columns.length} 字段`);
});

if (http) http.close();
finish();
