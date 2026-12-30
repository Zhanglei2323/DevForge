import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';

/**
 * 应用的资源归属分析（TASK-11-FINAL）：回答“哪些文件只属于这一个应用”。
 *
 * 所有应用共用同一个代码仓库：路由登记在 frontend/src/router/，后端接口登记在 server/index.js。
 * 这里不按文件名或目录名去猜归属，只用能从代码里读出来的关系：
 *
 *   1. 从这个应用的路由登记找到它的入口组件（component 指向的文件）；
 *   2. 沿着 import / require / 模板与样式里的资源引用，算出“从入口出发能到达的文件”；
 *   3. 再算出“从其余所有代码出发能到达的文件”（路由文件按删除这条登记之后的写法算）；
 *   4. 两者的差集，就是这个应用独占的文件——删掉它们不会影响任何别的代码。
 *
 * 后端接口同理：以 server/index.js 里 import 并 app.use 的每个路由模块为入口分组，
 * 只有“整组只被 server/index.js 这一处引用”、“接口地址出现在这个应用独占的前端代码里”、
 * 而且“没有出现在其余前端代码里”的那一组，才算这个应用独占的后端。
 *
 * 凡是证明不了的，一律不算独占：动态的 import()、import.meta.glob、非字面量的 require、
 * public/ 下的静态资源、没有被任何代码引用的文件。
 * 代码里只要出现无法静态分析的动态引用，整个分析就判为不可靠（不给出任何可删除的文件）。
 *
 * 业务数据（TASK-11-CLOSE）：后端代码里按文件名引用的数据文件（如 server/data/todos.json）里，
 * 能确认只属于这一个应用的，放在返回值的 data 里 —— 默认不删，由用户在彻底删除时单独勾选；
 * 确认不了的放在 keep.uncertain 里并说明原因。判定条件见 analyzeOwnership 的第 6b) 步。
 *
 * 这个模块只读文件、只在内存里生成改写后的文本，不写磁盘、不碰 Git 和数据库（见 modules/app-removal.js）。
 */

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.pnpm-store', '.vite']);
const CODE_EXT = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue']);
const STYLE_EXT = new Set(['css', 'scss', 'less']);
const ASSET_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'avif', 'mp3', 'mp4', 'webm', 'ogg', 'wav', 'woff', 'woff2', 'ttf', 'eot', 'pdf']);
const EXT_TRIES = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.json', '.css', '.scss', '.less', '/index.js', '/index.ts', '/index.vue'];
const MAX_READ = 2 * 1024 * 1024;
const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'throw']);
const isLocalSpec = (spec) => typeof spec === 'string' && (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('/src/'));

// 平台自己的文件：永远不因为删除某个应用而删除
const PLATFORM_FILES = [
  'frontend/src/main.js', 'frontend/src/App.vue', 'frontend/src/heartbeat.js', 'frontend/src/canvas-bridge.js', 'frontend/src/cocreate-inspector.js',
  'frontend/src/views/HomePage.vue', 'frontend/src/style.css', 'server/index.js', 'server/auth.js', 'server/routes/pwa.js', 'server/routes/console-relay.js', 'server/routes/page-access.js'
];
const isPlatform = (relPath) => PLATFORM_FILES.includes(relPath) || relPath.startsWith('frontend/src/router/');

// 业务数据（TASK-11-CLOSE）：后端代码里按文件名引用的数据文件里，只有这些才可能随应用一起清理
const DATA_NAME_PATTERN = /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,6}$/;                    // 文件名（含扩展名），没有路径
const DATA_EXT = new Set(['json', 'jsonl', 'ndjson', 'db', 'sqlite', 'sqlite3', 'csv']);
const SQLITE_EXT = new Set(['db', 'sqlite', 'sqlite3']);
const PROJECT_FILES = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json', 'jsconfig.json', 'manifest.json']);
const DATA_MAX_BYTES = 32 * 1024 * 1024;                                              // 单个数据文件（含配套文件）的上限

// ==================== 记号 ====================

/** 把一段 JS 切成记号：跳过空白和注释；字符串、模板字符串、正则各算一个记号。切不了（例如字符串没写完）时抛错。 */
export function tokenizeJs(src) {
  const out = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i + 2); i = e < 0 ? n : e; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) throw new Error('注释没有结束'); i = e + 2; continue; }
    const s = i;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) { if (src[j] === '\\') j++; j++; }
      if (j >= n) throw new Error('字符串没有结束');
      out.push({ k: 'str', v: src.slice(s + 1, j), s, e: j + 1 });
      i = j + 1; continue;
    }
    if (c === '`') {
      // 模板字符串：带 ${…} 的整个算一个记号，里面的表达式不展开
      let j = i + 1, depth = 0, hasExpr = false;
      while (j < n) {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '`' && depth === 0) break;
        if (d === '$' && src[j + 1] === '{') { hasExpr = true; depth++; j += 2; continue; }
        if (d === '}' && depth > 0) depth--;
        j++;
      }
      if (j >= n) throw new Error('模板字符串没有结束');
      out.push({ k: 'tpl', v: hasExpr ? null : src.slice(s + 1, j), s, e: j + 1, hasExpr });
      i = j + 1; continue;
    }
    if (c === '/') {
      // 除号还是正则的开头：看前一个记号。判断错了也只是后面的分析做不下去（判为不可靠），不会误删
      const prev = out[out.length - 1];
      const regexAllowed = !prev || (prev.k === 'punc' && ![')', ']', '}', '++', '--'].includes(prev.v)) || (prev.k === 'name' && KEYWORDS_BEFORE_REGEX.has(prev.v));
      if (regexAllowed) {
        let j = i + 1, inClass = false;
        while (j < n) {
          const d = src[j];
          if (d === '\\') { j += 2; continue; }
          if (d === '\n') break;
          if (d === '[') inClass = true; else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          j++;
        }
        if (j < n && src[j] === '/') {
          let k = j + 1;
          while (k < n && /[a-z]/.test(src[k])) k++;
          out.push({ k: 'regex', v: src.slice(s, k), s, e: k });
          i = k; continue;
        }
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      out.push({ k: 'name', v: src.slice(i, j), s, e: j });
      i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9._]/.test(src[j])) j++;
      out.push({ k: 'num', v: src.slice(i, j), s, e: j });
      i = j; continue;
    }
    const three = src.substr(i, 3), two = src.substr(i, 2);
    if (['...', '===', '!==', '**=', '<<=', '>>=', '&&=', '||=', '??='].includes(three)) { out.push({ k: 'punc', v: three, s, e: i + 3 }); i += 3; continue; }
    if (['==', '!=', '<=', '>=', '&&', '||', '??', '?.', '=>', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'].includes(two)) { out.push({ k: 'punc', v: two, s, e: i + 2 }); i += 2; continue; }
    out.push({ k: 'punc', v: c, s, e: i + 1 });
    i++;
  }
  return out;
}

// Vue 单文件组件只把 <script> 块当代码
function codeOf(abs, src) {
  if (path.extname(abs) !== '.vue') return src;
  const parts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(src))) parts.push(m[1]);
  return parts.join('\n;\n');
}

const lineOf = (text, index) => {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

/** 一段代码里的引用：imports = 能确定目标文件的说明符；dynamic = 无法静态分析的位置；literals = 所有字符串字面量 */
export function scanCode(code) {
  const tokens = tokenizeJs(code);
  const imports = new Set(), dynamic = [], literals = new Set();
  const lit = (t) => t && (t.k === 'str' || (t.k === 'tpl' && !t.hasExpr)) ? t.v : null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const l = lit(t);
    if (l !== null) literals.add(l);
    if (t.k !== 'name') continue;
    const nx = tokens[i + 1];
    if (t.v === 'import' && nx) {
      if (nx.k === 'punc' && nx.v === '.') {
        // import.meta.glob(…)、import.meta.globEager(…)
        const dot = tokens[i + 2], m = tokens[i + 3], name = tokens[i + 4];
        if (dot && dot.v === 'meta' && m && m.v === '.' && name && name.k === 'name' && /^glob/.test(name.v)) dynamic.push({ line: lineOf(code, t.s), what: 'import.meta.' + name.v });
      } else if (nx.k === 'punc' && nx.v === '(') {
        const v = lit(tokens[i + 2]);
        if (v !== null) imports.add(v); else dynamic.push({ line: lineOf(code, t.s), what: 'import(…)' });
      } else {
        // import 语句：这一条语句里的第一个字符串就是说明符
        for (let j = i + 1; j < tokens.length && j < i + 120; j++) {
          const p = tokens[j];
          const v = lit(p);
          if (v !== null) { imports.add(v); break; }
          if (p.k === 'punc' && p.v === ';') break;
        }
      }
      continue;
    }
    if (t.v === 'export') {
      // export … from '…'
      for (let j = i + 1; j < tokens.length && j < i + 120; j++) {
        const p = tokens[j];
        if (p.k === 'name' && p.v === 'from') { const v = lit(tokens[j + 1]); if (v !== null) imports.add(v); break; }
        if ((p.k === 'punc' && p.v === ';') || lit(p) !== null) break;
      }
      continue;
    }
    if (t.v === 'require' && nx && nx.k === 'punc' && nx.v === '(') {
      const v = lit(tokens[i + 2]);
      if (v !== null) imports.add(v); else dynamic.push({ line: lineOf(code, t.s), what: 'require(…)' });
    }
  }
  return { imports, dynamic, literals };
}

// ==================== 文件与引用 ====================

function listFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(abs, out);
    else if (ent.isFile()) out.push(abs);
  }
  return out;
}

const MAX_FILES = 20000;
const readText = (abs) => {
  try {
    const st = fs.statSync(abs);
    if (st.size > MAX_READ) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch { return null; }
};

/** 把说明符解析成仓库里的文件；第三方包、解析不到的都返回 null */
function resolveSpec(fromAbs, spec, ctx) {
  if (!isLocalSpec(spec)) return null;
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(fromAbs), spec);
  else if (spec.startsWith('@/')) base = path.join(ctx.srcDir, spec.slice(2));
  else base = path.join(ctx.frontDir, spec);
  for (const ext of EXT_TRIES) if (ctx.fileSet.has(base + ext)) return base + ext;
  return null;
}

// 一个文件的引用关系
function fileEdges(abs, src, ctx) {
  const ext = path.extname(abs).slice(1);
  const targets = new Set(), dynamic = [], literals = new Set(), unresolved = new Set();
  const isCode = CODE_EXT.has(ext), isStyle = STYLE_EXT.has(ext);
  if (isCode) {
    const scanned = scanCode(codeOf(abs, src));
    for (const spec of scanned.imports) {
      const t = resolveSpec(abs, spec, ctx);
      if (t) targets.add(t); else if (isLocalSpec(spec)) unresolved.add(spec);      // 第三方包不在这份仓库里，不算悬空
    }
    for (const d of scanned.dynamic) dynamic.push({ file: abs, line: d.line, what: d.what });
    for (const l of scanned.literals) literals.add(l);
    // 资源：模板、样式和代码里按相对地址（或 @/ 别名）写出的图片、字体、音视频
    const re = /(?:\.{1,2}\/|@\/|\/src\/)[A-Za-z0-9_\-./@]*\.([A-Za-z0-9]+)/g;
    let m;
    while ((m = re.exec(src))) {
      if (!ASSET_EXT.has(m[1].toLowerCase())) continue;
      const t = resolveSpec(abs, m[0], ctx);
      if (t) targets.add(t);
    }
  } else if (isStyle) {
    const re = /@import\s+['"]([^'"]+)['"]|url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g;
    let m;
    while ((m = re.exec(src))) {
      const spec = m[1] || m[2];
      const t = resolveSpec(abs, spec, ctx);
      if (t) targets.add(t); else if (isLocalSpec(spec)) unresolved.add(spec);
    }
  }
  // 按站点根路径写出的资源地址（代码里的 '/xxx.png'，模板里的 <img src="/xxx.png">，样式里的 url(/xxx.png)）：
  // 指向 public/ 下的文件时记一条引用，只用来判断“还有谁在用”
  if ((isCode || isStyle) && abs.startsWith(ctx.srcDir + path.sep)) {
    const roots = new Set([...literals]);
    const re = /(?:^|["'(=\s])(\/[A-Za-z0-9_\-.\/@]+\.[A-Za-z0-9]{1,6})(?=$|["')\s?#])/g;
    let r;
    while ((r = re.exec(src))) roots.add(r[1]);
    for (const l of roots) {
      if (!l.startsWith('/') || l.startsWith('//')) continue;
      const cand = path.join(ctx.publicDir, l.split(/[?#]/)[0]);
      if (ctx.fileSet.has(cand)) targets.add(cand);
    }
  }
  return { targets, dynamic, literals, unresolved, isCode: isCode || isStyle };
}

function buildContext(appDir) {
  const ctx = {
    appDir, frontDir: path.join(appDir, 'frontend'), srcDir: path.join(appDir, 'frontend/src'),
    publicDir: path.join(appDir, 'frontend/public'), serverDir: path.join(appDir, 'server'),
    fileSet: new Set(), all: [], info: new Map(), sources: new Map()
  };
  for (const dir of [ctx.srcDir, ctx.publicDir, ctx.serverDir]) for (const f of listFiles(dir)) { ctx.all.push(f); ctx.fileSet.add(f); }
  return ctx;
}

const textOf = (ctx, f) => (ctx.sources.has(f) ? ctx.sources.get(f) : readText(f));
function load(ctx, abs) {
  if (ctx.info.has(abs)) return ctx.info.get(abs);
  const src = textOf(ctx, abs);
  const inf = src === null
    ? { targets: new Set(), dynamic: [], literals: new Set(), unresolved: new Set(), isCode: false, unreadable: true }
    : fileEdges(abs, src, ctx);
  ctx.info.set(abs, inf);
  return inf;
}

function closure(starts, edgesOf) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const t of edgesOf(f)) if (!seen.has(t)) stack.push(t);
  }
  return seen;
}

// ==================== 路由登记 ====================

function innermostObject(tokens, idx) {
  const stack = [];
  let best = null;
  for (let j = 0; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.k !== 'punc') continue;
    if (t.v === '{') stack.push(j);
    else if (t.v === '}' && stack.length) {
      const s = stack.pop();
      if (s < idx && idx < j) best = { s, e: j };
    }
  }
  return best;
}

// import … from 之间绑定的本地名字（X、{ a, b as c } 里的 a 和 c、* as X 里的 X）
function importLocals(tokens, from, to) {
  const names = [];
  for (let j = from; j < to; j++) {
    const t = tokens[j];
    if (t.k !== 'name' || t.v === 'from') continue;
    if (tokens[j + 1] && tokens[j + 1].k === 'name' && tokens[j + 1].v === 'as') { if (tokens[j + 2]) names.push(tokens[j + 2].v); j += 2; continue; }
    if (tokens[j - 1] && tokens[j - 1].k === 'name' && tokens[j - 1].v === 'as') continue;
    names.push(t.v);
  }
  return names;
}

// import 语句的结束位置：from 之后的说明符，再带上紧跟着的分号
function importEnd(tokens, from) {
  const last = from + 1;
  return tokens[last + 1] && tokens[last + 1].k === 'punc' && tokens[last + 1].v === ';' ? last + 1 : last;
}

function importSpecOfBinding(tokens, name) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], nx = tokens[i + 1];
    if (t.k !== 'name' || t.v !== 'import' || !nx || (nx.k === 'punc' && (nx.v === '.' || nx.v === '('))) continue;
    let from = -1;
    for (let j = i + 1; j < tokens.length && j < i + 120; j++) {
      if (tokens[j].k === 'name' && tokens[j].v === 'from') { from = j; break; }
      if (tokens[j].k === 'str' || tokens[j].k === 'tpl' || (tokens[j].k === 'punc' && tokens[j].v === ';')) break;
    }
    const spec = from > 0 ? tokens[from + 1] : null;
    if (spec && spec.k === 'str' && importLocals(tokens, i + 1, from).includes(name)) return spec.v;
  }
  return null;
}

/** 在路由文件里找 path 等于 routePath 的那一项。found=false 时 why 是原因 */
export function findRouteEntry(src, routePath) {
  let tokens;
  try { tokens = tokenizeJs(src); } catch (error) { return { found: false, why: '路由文件解析不了：' + error.message }; }
  const hits = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], colon = tokens[i + 1], val = tokens[i + 2];
    const value = val && (val.k === 'str' || (val.k === 'tpl' && !val.hasExpr)) ? val.v : null;
    if (t.k === 'name' && t.v === 'path' && colon && colon.k === 'punc' && colon.v === ':' && value === routePath) hits.push(i);
  }
  if (hits.length === 0) return { found: false, why: `路由文件里没有登记 ${routePath}` };
  if (hits.length > 1) return { found: false, why: `路由文件里有两处登记了 ${routePath}` };
  const obj = innermostObject(tokens, hits[0]);
  if (!obj) return { found: false, why: '这条路由的花括号对不上' };
  const before = tokens[obj.s - 1];
  if (!before || before.k !== 'punc' || !(before.v === '[' || before.v === ',')) return { found: false, why: '这条路由不是路由数组里的一项（例如嵌套在别的路由里，或者先用变量定义）' };
  let comp = -1, depth = 0;
  for (let j = obj.s + 1; j < obj.e; j++) {
    const t = tokens[j];
    if (t.k === 'punc' && '{[('.includes(t.v)) depth++;
    else if (t.k === 'punc' && '}])'.includes(t.v)) depth--;
    else if (depth === 0 && t.k === 'name' && ['children', 'redirect', 'components'].includes(t.v)) return { found: false, why: '这条路由带有嵌套路由、重定向或多个组件，暂时不能自动处理' };
    else if (depth === 0 && t.k === 'name' && t.v === 'component') {
      const c = tokens[j + 1];
      if (c && c.k === 'punc' && c.v === ':') { if (comp >= 0) return { found: false, why: '这条路由有两个 component' }; comp = j + 2; }
    }
  }
  if (comp < 0) return { found: false, why: '这条路由没有 component' };
  const specs = new Set();
  for (let j = comp; j < obj.e - 2; j++) {
    if (tokens[j].k === 'name' && tokens[j].v === 'import' && tokens[j + 1].k === 'punc' && tokens[j + 1].v === '(') {
      const a = tokens[j + 2];
      if (!(a && a.k === 'str')) return { found: false, why: '组件是动态导入的，但导入地址不是固定的字符串' };
      specs.add(a.v);
    }
  }
  if (specs.size === 0) {
    const id = tokens[comp];
    if (!(id && id.k === 'name')) return { found: false, why: '路由的 component 不是对某个组件文件的导入，找不到这个应用的入口' };
    const spec = importSpecOfBinding(tokens, id.v);
    if (!spec) return { found: false, why: `路由的 component（${id.v}）不是在路由文件顶部 import 进来的，找不到这个应用的入口` };
    specs.add(spec);
    return { found: true, tokens, s: obj.s, e: obj.e, specs: [...specs], binding: id.v };
  }
  return { found: true, tokens, s: obj.s, e: obj.e, specs: [...specs], binding: null };
}

/**
 * 从记号流里去掉 from..to 这一段（含其后紧跟着的一个逗号）。
 * 这一项独占一行时连整行一起去掉；和别的项写在同一行时，去掉它并保证剩下的逗号仍然正确。
 * 记号的位置按原文计算：从后往前多次调用时，前面的位置不会受影响。
 */
function cutRange(src, tokens, from, to) {
  const next = tokens[to + 1], prev = tokens[from - 1];
  const eatNextComma = !!(next && next.k === 'punc' && next.v === ',');
  const eatPrevComma = !eatNextComma && !!(prev && prev.k === 'punc' && prev.v === ',');
  let end = eatNextComma ? next.e : tokens[to].e;
  const lineStart = src.lastIndexOf('\n', tokens[from].s - 1) + 1;
  if (/^\s*$/.test(src.slice(lineStart, tokens[from].s))) {
    // 这一项独占一行：连整行一起去掉。行尾只剩空白和块注释时，注释也一起去掉
    let e = end;
    for (;;) {
      const m = /^[ \t]+/.exec(src.slice(e));
      if (m) { e += m[0].length; continue; }
      const c = /^\/\*[^]*?\*\//.exec(src.slice(e));
      if (c && !c[0].includes('\n')) { e += c[0].length; continue; }
      break;
    }
    const tail = /^[ \t]*\r?\n/.exec(src.slice(e));
    if (tail || src.slice(e).trim() === '') end = e + (tail ? tail[0].length : 0);
    return src.slice(0, lineStart) + src.slice(end);
  }
  const start = eatPrevComma ? prev.s : tokens[from].s;
  let head = src.slice(0, start), rest = src.slice(end);
  // 去掉之后两边不要粘在一起，也不要多出空格
  if (/[ \t]$/.test(head) && /^[ \t]/.test(rest)) rest = rest.replace(/^[ \t]/, '');
  else if (/\S$/.test(head) && /^\S/.test(rest)) rest = ' ' + rest;
  return head + rest;
}

// 顶部 import 进来、绑定到 name 的那条语句（记号下标）
function importStatementOfBinding(tokens, name) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], nx = tokens[i + 1];
    if (t.k !== 'name' || t.v !== 'import' || !nx || (nx.k === 'punc' && (nx.v === '.' || nx.v === '('))) continue;
    let from = -1;
    for (let j = i + 1; j < tokens.length && j < i + 120; j++) {
      if (tokens[j].k === 'name' && tokens[j].v === 'from') { from = j; break; }
      if (tokens[j].k === 'str' || tokens[j].k === 'tpl' || (tokens[j].k === 'punc' && tokens[j].v === ';')) break;
    }
    if (from > 0 && importLocals(tokens, i + 1, from).includes(name)) return { t0: i, t1: importEnd(tokens, from) };
  }
  return null;
}

// ==================== 后端接口登记 ====================

/** server/index.js 里的 import 语句和 app.use(...) 语句，以及每个本地名字在这两种语句之外还被用了几次 */
export function parseServerIndex(src) {
  const tokens = tokenizeJs(src);
  const imports = [], uses = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], nx = tokens[i + 1];
    if (t.k === 'name' && t.v === 'import' && nx && !(nx.k === 'punc' && (nx.v === '.' || nx.v === '('))) {
      let from = -1;
      for (let j = i + 1; j < tokens.length && j < i + 120; j++) {
        if (tokens[j].k === 'name' && tokens[j].v === 'from') { from = j; break; }
        if (tokens[j].k === 'str' || tokens[j].k === 'tpl' || (tokens[j].k === 'punc' && tokens[j].v === ';')) break;
      }
      const spec = from > 0 ? tokens[from + 1] : null;
      if (spec && spec.k === 'str') {
        const last = importEnd(tokens, from);
        imports.push({ spec: spec.v, locals: importLocals(tokens, i + 1, from), t0: i, t1: last });
        i = last; continue;
      }
    }
    if (t.k === 'name' && t.v === 'app' && nx && nx.k === 'punc' && nx.v === '.' && tokens[i + 2] && tokens[i + 2].k === 'name' && tokens[i + 2].v === 'use' && tokens[i + 3] && tokens[i + 3].k === 'punc' && tokens[i + 3].v === '(') {
      let depth = 0, j = i + 3;
      for (; j < tokens.length; j++) {
        const p = tokens[j];
        if (p.k === 'punc' && '{[('.includes(p.v)) depth++;
        else if (p.k === 'punc' && '}])'.includes(p.v)) { depth--; if (depth === 0) break; }
      }
      const inner = tokens.slice(i + 4, j);
      const mount = inner[0] && inner[0].k === 'str' ? inner[0].v : '';
      const at = mount ? 2 : 0;
      const simple = inner.length === at + 1 && inner[at].k === 'name' && (!mount || (inner[1].k === 'punc' && inner[1].v === ','));
      const last = tokens[j + 1] && tokens[j + 1].k === 'punc' && tokens[j + 1].v === ';' ? j + 1 : j;
      // names：括号里出现的名字（app.use(x.routes) 这种写法里是 x）；“.”后面的属性名不算
      const names = inner.filter((x, k) => x.k === 'name' && !(inner[k - 1] && inner[k - 1].k === 'punc' && inner[k - 1].v === '.')).map((x) => x.v);
      uses.push({ binding: simple ? inner[at].v : null, names, mount, simple, t0: i, t1: last });
      i = last; continue;
    }
  }
  const inRange = (idx) => imports.some((x) => idx >= x.t0 && idx <= x.t1) || uses.some((x) => idx >= x.t0 && idx <= x.t1);
  const otherUses = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].k !== 'name' || inRange(i)) continue;
    otherUses.set(tokens[i].v, (otherUses.get(tokens[i].v) || 0) + 1);
  }
  return { tokens, imports, uses, otherUses };
}

// 一个后端文件里登记的接口：router.get('/x')、app.post('/x')、router.route('/x')……（挂载前缀由 mount 给出）
function apiPaths(code, mount) {
  let tokens;
  try { tokens = tokenizeJs(code); } catch { return []; }
  const out = new Set();
  for (let i = 0; i + 4 < tokens.length; i++) {
    if (tokens[i].k !== 'name' || tokens[i + 1].k !== 'punc' || tokens[i + 1].v !== '.' || tokens[i + 2].k !== 'name') continue;
    const method = tokens[i + 2].v;
    if (!['get', 'post', 'put', 'patch', 'delete', 'all', 'route'].includes(method)) continue;
    if (!(tokens[i + 3].k === 'punc' && tokens[i + 3].v === '(' && tokens[i + 4].k === 'str' && tokens[i + 4].v.startsWith('/'))) continue;
    out.add((method === 'route' ? '' : method.toUpperCase() + ' ') + mount + tokens[i + 4].v);
  }
  return [...out];
}

// 前端代码里的一个字符串是不是在引用这个接口地址（都按路径部分比较）
function referencesApi(literal, api) {
  const p = api.replace(/^[A-Z]+ /, '').split(/[?#]/)[0];
  if (!literal.startsWith('/') || literal.startsWith('//') || literal.length < 4) return false;
  const l = literal.split(/[?#]/)[0];
  if (l.split('/').filter(Boolean).length < 2) return false;      // “/api”这样的总前缀不算引用
  return p === l || p.startsWith(l + '/') || l.startsWith(p + '/');
}

// ==================== 分析 ====================

/**
 * 分析一个应用（按它的路由路径）独占哪些文件。
 * ok=false 时 reasons 里是给用户看的原因，这时不给出任何可删除的文件。
 * 返回值里的路径都是绝对路径，由调用方（modules/app-removal.js）换成相对路径再给界面。
 */
export function analyzeOwnership({ appDir, routePath, iconFile = null }) {
  const ctx = buildContext(appDir);
  const rel = (f) => path.relative(appDir, f).split(path.sep).join('/');
  const fail = (reasons) => ({ ok: false, reasons, dynamic: [], route: null, frontend: null, backend: null, edits: [], keep: null, icon: null, data: [], _ctx: ctx, _rel: rel });
  if (typeof routePath !== 'string' || !routePath.startsWith('/') || routePath.length > 200) return fail(['路由路径不合法']);
  if (ctx.all.length > MAX_FILES) return fail(['代码文件太多，分析没有进行']);

  // 1) 路由登记：先定位路由文件，其余文件用到时再读
  const codeText = (f) => (CODE_EXT.has(path.extname(f).slice(1)) ? textOf(ctx, f) : null);
  const srcFiles = ctx.all.filter((f) => f.startsWith(ctx.srcDir + path.sep));
  const routerFiles = srcFiles.filter((f) => /\bcreateRouter\s*\(/.test(codeText(f) ?? ''));
  let route = null;
  const whys = [];
  for (const file of routerFiles) {
    const found = findRouteEntry(codeText(file), routePath);
    if (!found.found) { whys.push(found.why); continue; }
    if (route) return fail([`有两个路由文件都登记了 ${routePath}，不能确定以哪个为准`]);
    route = { file, ...found };
  }
  if (!route) return fail([routerFiles.length ? (whys[0] || '路由文件里没有登记这个应用') : '找不到路由文件（frontend/src/router/）']);

  const entries = [];
  for (const spec of route.specs) {
    const t = resolveSpec(route.file, spec, ctx);
    if (!t) return fail([`路由指向的组件文件不存在：${spec}`]);
    entries.push(t);
  }

  // 2) 路由文件删掉这条登记之后的全文；之后计算引用关系时按改写后的写法算
  let routerAfter = cutRange(codeText(route.file), route.tokens, route.s, route.e);
  // 组件是在顶部 import 进来的，而这个名字在这条路由之外再没用过：那条 import 也一起去掉，不留无用的引用
  if (route.binding) {
    const toks = tokenizeJs(routerAfter);
    const stmt = importStatementOfBinding(toks, route.binding);
    const stillUsed = !stmt || toks.some((x, idx) => x.k === 'name' && x.v === route.binding && (idx < stmt.t0 || idx > stmt.t1));
    if (stmt && !stillUsed) routerAfter = cutRange(routerAfter, toks, stmt.t0, stmt.t1);
  }
  ctx.sources.set(route.file, routerAfter);
  ctx.info.delete(route.file);

  // 3) 读全部文件；有无法静态分析的引用时整个分析判为不可靠
  for (const f of ctx.all) load(ctx, f);
  const dynamic = [];
  for (const f of srcFiles.concat(ctx.all.filter((x) => x.startsWith(ctx.serverDir + path.sep)))) {
    for (const d of load(ctx, f).dynamic) dynamic.push({ file: rel(f), line: d.line, what: d.what });
  }
  if (dynamic.length) {
    return fail([`代码里有 ${dynamic.length} 处无法静态分析的引用（动态 import、import.meta.glob 或非字面量的 require），不能保证不误删：`
      + dynamic.slice(0, 5).map((d) => `${d.file} 第 ${d.line} 行（${d.what}）`).join('；') + (dynamic.length > 5 ? ' 等' : '')
      + '。可以让 AI 把它们改成固定地址的 import 之后再彻底删除。']);
  }

  // 4) 前端：从入口能到达的 - 从其余代码能到达的 = 独占的
  const edgesOf = (f) => load(ctx, f).targets;
  const reachable = closure(entries, edgesOf);
  // “其余代码”也包括平台自己的文件：它们永远不随应用删除，所以它们引用到的文件也必须留下。
  // 实例里只剩最后一个页面时，它引入的平台模块（应用外壳生成页面时都会引入 heartbeat.js、canvas-bridge.js）按引用关系只被它用到：
  // 这不算这个应用独占，更不能因此拦下整个删除（TASK-11-CLOSE 在正式环境里删最后一个页面时遇到了）
  const rest = closure(srcFiles.filter((f) => !reachable.has(f) || isPlatform(rel(f))), edgesOf);
  const inSrc = (f) => f.startsWith(ctx.srcDir + path.sep);
  const shared = [...reachable].filter((f) => inSrc(f) && rest.has(f)).sort();
  const owned = [...reachable].filter((f) => inSrc(f) && !rest.has(f)).sort();
  const platformHit = owned.find((f) => isPlatform(rel(f)));
  if (platformHit) return fail([`按引用关系，平台自己的文件 ${rel(platformHit)} 会被算成这个应用独占的文件，这不符合预期；为避免误删不做处理`]);

  // 5) 后端：server/index.js 里登记的各个路由模块，逐组判断
  const indexFile = path.join(ctx.serverDir, 'index.js');
  const indexSource = ctx.fileSet.has(indexFile) ? textOf(ctx, indexFile) : null;
  const ownLiterals = new Set(owned.flatMap((f) => [...load(ctx, f).literals]));
  const keptLiterals = new Set(srcFiles.filter((f) => !owned.includes(f)).flatMap((f) => [...load(ctx, f).literals]));
  const uncertain = [];
  let backend = null, serverAfter = null;
  if (indexSource !== null) {
    let parsed;
    try { parsed = parseServerIndex(indexSource); } catch (error) { parsed = null; }
    const serverCode = ctx.all.filter((f) => f.startsWith(ctx.serverDir + path.sep) && load(ctx, f).isCode);
    const groups = [];
    if (parsed) {
      for (const im of parsed.imports) {
        const abs = resolveSpec(indexFile, im.spec, ctx);
        if (!abs || !abs.startsWith(ctx.serverDir + path.sep) || isPlatform(rel(abs))) continue;
        const uses = parsed.uses.filter((u) => u.names.some((n) => im.locals.includes(n)));
        const reach = closure([abs], edgesOf);
        // 判断这一组是不是“只被 server/index.js 这一处引用”时，index.js 按删掉这一处之后的写法算
        const indexEdges = () => new Set(parsed.imports.filter((x) => x !== im).map((x) => resolveSpec(indexFile, x.spec, ctx)).filter(Boolean));
        // 平台的后端文件同样算“别的后端代码”：应用的路由模块引用了它们时，这一组不删（平台文件不随应用删除，也不能因此拦下整个删除）
        const other = closure(serverCode.filter((f) => !reach.has(f) || isPlatform(rel(f))), (f) => (f === indexFile ? indexEdges() : edgesOf(f)));
        const mounts = uses.length ? [...new Set(uses.map((u) => u.mount))] : [];     // '' 表示没有挂载前缀
        const apis = mounts.length ? [...new Set(mounts.flatMap((m) => [...reach].filter((f) => f.startsWith(ctx.serverDir + path.sep) && load(ctx, f).isCode).flatMap((f) => apiPaths(codeText(f) ?? '', m))))] : [];
        groups.push({
          im, uses, abs, reach, apis,
          mine: apis.filter((p) => [...ownLiterals].some((l) => referencesApi(l, p))),
          theirs: apis.filter((p) => [...keptLiterals].some((l) => referencesApi(l, p))),
          closed: [...reach].every((f) => !other.has(f))
        });
      }
    }
    const linked = groups.filter((g) => g.mine.length > 0);
    const removable = linked.filter((g) => g.closed && g.theirs.length === 0 && g.uses.length > 0 && g.uses.every((u) => u.simple) && !g.im.locals.some((b) => (parsed.otherUses.get(b) || 0) > 0));
    for (const g of linked) {
      if (removable.includes(g)) continue;
      uncertain.push({ file: rel(g.abs), why: g.theirs.length ? '这个应用用到的这组接口，别的应用也在用，保留' : !g.closed ? '这组接口的文件还被别的后端代码引用，保留' : '这组接口在 server/index.js 里的登记方式无法自动改写，保留' });
    }
    if (removable.length) {
      const ownedServer = [...new Set(removable.flatMap((g) => [...g.reach]))].filter((f) => !isPlatform(rel(f))).sort();
      const hit = ownedServer.find((f) => isPlatform(rel(f)));       // 按上面的取法不会出现；留着作为最后一道保险
      if (hit) return fail([`后端的平台文件 ${rel(hit)} 会被算成这个应用独占的文件，这不符合预期；为避免误删不做处理`]);
      backend = { owned: ownedServer, apis: [...new Set(removable.flatMap((g) => g.apis))].sort() };
      serverAfter = indexSource;
      for (const r of removable.flatMap((g) => [g.im, ...g.uses]).sort((x, y) => parsed.tokens[x.t0].s - parsed.tokens[y.t0].s).reverse()) serverAfter = cutRange(serverAfter, parsed.tokens, r.t0, r.t1);
    }
  }

  // 6) 不自动删除、但要告诉用户的内容
  const seenWhy = new Set();
  const note = (file, why) => { const key = file + '|' + why; if (!seenWhy.has(key)) { seenWhy.add(key); uncertain.push({ file, why }); } };
  for (const f of [...reachable].sort()) if (f.startsWith(ctx.publicDir + path.sep)) note(rel(f), 'public/ 下的静态资源可能被运行时拼出来的地址引用，不自动删除');
  // 6b) 业务数据（TASK-11-CLOSE）：这个应用独占的后端代码里按文件名引用的数据文件，例如 path.join(DATA_DIR, 'todos.json')。
  //     同时满足下面几条的，列为“可以随彻底删除一起清理的业务数据”——默认不删，要用户单独勾选并再确认一次：
  //       a. 在 server/ 目录下，不是代码文件，不是平台文件；扩展名是数据文件（json、db、sqlite…）；
  //       b. 文件名（含扩展名）作为一个完整的字符串，出现在这个应用独占的后端代码里；
  //       c. 删掉这个应用之后还留着的代码里，没有任何一处出现同名的文件名（有就可能是共用的数据）；
  //       d. server/ 目录下只有这一个同名的文件（多个同名时不能确定后端代码用的是哪一个）；
  //       e. 不是依赖清单、包配置这类工程文件；是普通文件；大小在上限以内。
  //     证明不了的照旧列在“不自动删除”里并说明原因。只认一个个具体的文件，不认目录（目录里可能还有别的应用运行时写的文件）
  const data = [];
  if (backend) {
    const own = new Set(backend.owned);
    const byName = new Map();                    // 文件名 -> 出现它的后端文件
    for (const f of backend.owned) {
      for (const literal of load(ctx, f).literals) {
        const name = literal.split('/').pop();
        if (!name || !DATA_NAME_PATTERN.test(name)) continue;
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name).add(f);
      }
    }
    const candidates = ctx.all.filter((f) => f.startsWith(ctx.serverDir + path.sep) && !own.has(f) && !load(ctx, f).isCode && !isPlatform(rel(f)));
    if (byName.size) {
      const sameName = new Map();
      for (const f of candidates) sameName.set(path.basename(f), (sameName.get(path.basename(f)) || 0) + 1);
      const keptCode = ctx.all.filter((f) => !own.has(f) && !owned.includes(f) && load(ctx, f).isCode);
      const usedElsewhere = new Set();
      for (const f of keptCode) for (const literal of load(ctx, f).literals) { const name = literal.split('/').pop(); if (byName.has(name)) usedElsewhere.add(name); }
      for (const f of candidates.sort()) {
        const name = path.basename(f);
        if (!byName.has(name)) continue;
        let regular = false, size = 0, sidecars = [];
        try { regular = fs.lstatSync(f).isFile(); } catch {}
        if (regular) {
          // SQLite 数据库在运行时会有配套的预写日志等文件，它们的文件名不会出现在代码里；主文件要删时它们跟着一起列出
          sidecars = SQLITE_EXT.has(path.extname(name).slice(1).toLowerCase()) ? ['-wal', '-shm', '-journal'].map((suffix) => f + suffix).filter((x) => ctx.fileSet.has(x)) : [];
          try { size = [f, ...sidecars].reduce((sum, x) => sum + fs.statSync(x).size, 0); } catch { regular = false; }
        }
        const why = PROJECT_FILES.has(name)
          ? '后端代码里引用了它，但它是工程文件（配置、依赖清单），不随应用删除'
          : !DATA_EXT.has(path.extname(name).slice(1).toLowerCase())
            ? '后端代码里引用了它，但它不是数据文件类型（这里只认 json、db、sqlite、csv 等），不随应用删除'
          : usedElsewhere.has(name)
            ? '别的代码里也引用了同名的文件，可能是共用的数据，不随应用删除'
            : (sameName.get(name) || 0) > 1
              ? 'server 目录下有多个同名的文件，不能确定后端代码用的是哪一个，不随应用删除'
              : !regular
                ? '不是普通文件，不随应用删除'
                : size > DATA_MAX_BYTES
                  ? '文件太大，不随应用删除；需要的话请手动处理'
                  : '';
        if (why) { note(rel(f), why); continue; }
        data.push({ file: f, sidecars, size });
      }
    }
  }
  // 没有被任何代码引用的文件：删除之后会留在原来的目录里
  const inbound = new Map();
  for (const f of srcFiles) for (const t of load(ctx, f).targets) inbound.set(t, (inbound.get(t) || 0) + 1);
  for (const f of srcFiles) {
    if (owned.includes(f) || (inbound.get(f) || 0) > 0 || isPlatform(rel(f))) continue;
    const dir = path.dirname(f);
    if (owned.some((o) => o.startsWith(dir + path.sep))) note(rel(f), '和这个应用的文件放在同一个目录里，但没有被任何代码引用，不自动删除');
  }

  const iconDir = path.join(ctx.publicDir, 'pwa-icons') + path.sep;
  const icon = iconFile && ctx.fileSet.has(iconFile) && iconFile.startsWith(iconDir) ? iconFile : null;
  return {
    ok: true, reasons: [], dynamic,
    route: { file: route.file, entries },
    frontend: { owned },
    backend,
    edits: [{ file: route.file, source: routerAfter }, ...(backend ? [{ file: indexFile, source: serverAfter }] : [])],
    keep: { shared, uncertain: uncertain.sort((x, y) => x.file.localeCompare(y.file)) },
    icon, data, _ctx: ctx, _rel: rel
  };
}

// ==================== 改写之后 ====================

/** 全仓库里指向不存在文件的本地引用（“文件 -> 说明符”） */
export function danglingRefs(appDir) {
  const ctx = buildContext(appDir);
  const out = new Set();
  for (const f of ctx.all) {
    for (const spec of load(ctx, f).unresolved) out.add(path.relative(appDir, f).split(path.sep).join('/') + ' -> ' + spec);
  }
  return out;
}

/** 用 Node 自己的解析器检查一个脚本文件改写之后语法是否正确（.vue 文件不适用，直接算通过） */
export function checkSyntax(file, source) {
  if (!['.js', '.mjs', '.cjs'].includes(path.extname(file))) return { ok: true };
  const tmp = path.join(os.tmpdir(), `devforge-check-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  try {
    fs.writeFileSync(tmp, source, 'utf8');
    execFileSync(process.execPath, ['--check', tmp], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20000 });
    return { ok: true };
  } catch (error) {
    const text = String(error.stderr || error.message || '').split('\n').filter(Boolean).slice(0, 3).join('；');
    return { ok: false, error: text.split(tmp).join(path.basename(file)) };
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export const OWNERSHIP_LIMITS = [
  '只删除能从代码的引用关系上证明“只被这个应用用到”的文件；证明不了的一律保留，并在删除前列出来。',
  'public/ 下的静态资源、没有被任何代码引用的文件不自动删除。',
  '业务数据（后端代码里按文件名引用的数据文件）默认不删：能确认只属于这个应用的会单独列出来，由你勾选后再确认一次才删；确认不了的列出来、不动。',
  '代码里只要有无法静态分析的动态引用（动态 import、import.meta.glob 等），就不能彻底删除，只能移除登记。'
];
