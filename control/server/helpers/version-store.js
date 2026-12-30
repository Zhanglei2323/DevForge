import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * 版本记录的存取（TASK-12）。纯文件操作，不依赖数据库和应用代码仓库，便于单测。
 *
 * 应用代码仓库里的每一次提交是一个“版本”。这里给版本记两样东西：
 *   1. 这个版本是哪条对话、哪个项目产生的（“项目版本记录”）；
 *   2. 这个版本当时，控制台里登记了哪些应用（interactive_pages 的整行）。
 * 第 2 样是“回退时同步应用登记”的依据：回退到某个版本之后，代码里有路由而控制台里没有登记的应用要把登记补回来，
 * 补回来的那一行应当就是当时的登记信息（标题、所属项目、访问密码等），而不是凭空造一个。
 *
 * 记录是一个 JSON 文件对一个版本：<目录>/<完整提交号>.json，目录由调用方给定
 * （正式环境是控制台数据卷里的 versioning/versions，随备份一起走；不新增数据库表）。
 * 没有记录的版本（这个功能上线之前产生的），回退时按 helpers/version-rollback.js 里的规则退而求其次。
 */

const COMMIT_RE = /^[0-9a-f]{40}$/;

export function createVersionStore({ dir }) {
  if (!dir) throw new Error('createVersionStore：缺少目录');

  const fileOf = (commit) => path.join(dir, `${commit}.json`);

  /** 这个版本的记录；没有或读不出来时返回 null */
  function read(commit) {
    if (!COMMIT_RE.test(String(commit || ''))) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(fileOf(commit), 'utf8'));
      return parsed && typeof parsed === 'object' && Array.isArray(parsed.pages) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** 把一份记录写到文件上：先写临时文件再改名，读的一方不会读到写了一半的内容 */
  function save(commit, body) {
    const file = fileOf(commit);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  }

  /**
   * 给一个版本记下“现在登记着哪些应用”。pages 是 interactive_pages 的整行数组，meta 是这次记录的来历
   * （对话、项目、触发方式）。已有的记录不覆盖：历史版本对应的登记以当时为准。
   */
  function record(commit, pages, meta = {}) {
    if (!COMMIT_RE.test(String(commit || ''))) return false;
    if (read(commit)) return false;
    return write(commit, pages, meta);
  }

  /** 新写一份记录（覆盖已有的）。只在确定这个提交还没有记录、或者就是要整体替换时用 */
  function write(commit, pages, meta = {}) {
    if (!COMMIT_RE.test(String(commit || ''))) return false;
    return save(commit, {
      version: 1, commit, time: new Date().toISOString(),
      meta: { conversationId: meta.conversationId || null, appProjectId: meta.appProjectId || null, trigger: meta.trigger || '' },
      pages: (pages || []).map(sanitizeRow)
    });
  }

  /**
   * 让一个版本的记录反映“现在登记着哪些应用”（登记变了而代码没有变：移除登记、回退只同步了登记）。
   * 已有的记录只更新登记：这个版本是哪条对话、哪个项目产生的、什么时候记的，都保持原样，只另外记下这次是因为什么更新的；
   * 没有记录时新建一份
   */
  function refresh(commit, pages, meta = {}) {
    if (!COMMIT_RE.test(String(commit || ''))) return false;
    const found = read(commit);
    if (!found) return write(commit, pages, meta);
    return save(commit, { ...found, meta: { ...found.meta, updatedBy: meta.trigger || '', updatedAt: new Date().toISOString() }, pages: (pages || []).map(sanitizeRow) });
  }

  /**
   * 从某一系列提交（从新到旧）里找最近的一份记录。有记录返回 { commit, pages }，都没有返回 null。
   * 回退时传入的是目标版本和它的祖先：目标版本自己有记录最好，否则用离它最近的那一份
   */
  function lookup(commits) {
    for (const commit of commits || []) {
      const found = read(commit);
      if (found) return { commit, pages: found.pages, time: found.time };
    }
    return null;
  }

  /** 所有的版本记录，新的在前（按记录里的时间，没有时间就按文件修改时间） */
  function all() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((name) => /^[0-9a-f]{40}\.json$/.test(name)); } catch { return []; }
    return names.map((name) => {
      const found = read(name.slice(0, 40));
      if (!found) return null;
      let time = Date.parse(found.time);
      if (!Number.isFinite(time)) { try { time = fs.statSync(path.join(dir, name)).mtimeMs; } catch { time = 0; } }
      return { commit: name.slice(0, 40), time, pages: found.pages };
    }).filter(Boolean).sort((a, b) => b.time - a.time);
  }

  /** 最近一份登记里含有这个路由的记录：{ commit, row }；都没有时返回 null */
  function newestWith(route) {
    for (const item of all()) {
      const row = item.pages.find((page) => page && page.route_path === route);
      if (row) return { commit: item.commit, row };
    }
    return null;
  }

  return { dir, fileOf, read, record, write, refresh, lookup, all, newestWith };
}

/** 登记记录里只留数据库列：以后表里多一列时，旧记录照样能用；多出来的键（例如包装层附加的字段）不写进去 */
const PAGE_COLUMNS = [
  'id', 'conversation_id', 'title', 'description', 'route_path', 'status', 'is_featured', 'is_public', 'last_heartbeat', 'created_at', 'updated_at',
  'pwa_name', 'pwa_icon', 'pwa_theme_color', 'app_type', 'auth_username', 'auth_password', 'app_project_id', 'access_password_hash', 'access_password_updated_at'
];

function sanitizeRow(row) {
  const out = {};
  if (!row || typeof row !== 'object') return out;
  for (const key of PAGE_COLUMNS) if (row[key] !== undefined) out[key] = row[key];
  return out;
}
