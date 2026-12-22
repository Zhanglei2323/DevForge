#!/usr/bin/env node
/**
 * S1 模型输出安全渲染测试（TASK-04B）
 *
 * 在 control 镜像里加载应用真正使用的渲染模块（control/frontend/src/utils/markdown.js），
 * 用真实的 marked + DOMPurify 在 jsdom 提供的 DOM 上跑两组语料：
 *   - 攻击语料：未消毒时会产出可执行内容的写法，消毒后必须一个不剩；
 *     同时用同一批语料跑一遍不带消毒的 marked，确认这批语料确实能检出问题（测试本身有效）。
 *   - 正常语料：日常会用到的 Markdown 写法，消毒后的 HTML 必须与不消毒时结构一致，关键元素都在。
 *
 * 用法见 markdown_xss_test.sh；--baseline 只跑不带消毒的 marked（等价于修复前的实现），用于记录修复前的表现。
 * 退出码 = 失败数。
 */
import { createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEPS = process.env.SS_TEST_DEPS || '/test-deps/node_modules';
const APP_DIR = process.env.SS_APP_FRONTEND || '/app/control/frontend';
const MODULE = process.env.SS_MARKDOWN_MODULE || APP_DIR + '/src/utils/markdown.js';
const baseline = process.argv.includes('--baseline');

// ---------------------------------------------------------------- DOM 环境
const { JSDOM } = createRequire(DEPS + '/')('jsdom');
const win = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' }).window;
for (const name of ['window', 'document', 'Node', 'Element', 'DocumentFragment', 'HTMLElement', 'HTMLTemplateElement',
  'HTMLAnchorElement', 'HTMLFormElement', 'NodeFilter', 'NamedNodeMap', 'SVGElement', 'Location', 'localStorage']) {
  if (globalThis[name] === undefined && win[name] !== undefined) globalThis[name] = win[name];
}

const pkgDir = name => realpathSync(APP_DIR + '/node_modules/' + name);
const { marked } = await import(pathToFileURL(pkgDir('marked') + '/lib/marked.esm.js').href);
marked.setOptions({ breaks: true, gfm: true });

let render;
if (baseline) {
  // 与修复前的 renderMd 完全一致：只做 Markdown 渲染，不做消毒
  render = text => (text ? marked.parse(text) : '');
} else {
  ({ renderMd: render } = await import(pathToFileURL(MODULE).href));
  const { default: purify } = await import(pathToFileURL(pkgDir('dompurify') + '/dist/purify.es.mjs').href);
  if (purify.version !== '3.5.1') throw new Error('镜像里的 DOMPurify 版本不是 3.5.1：' + purify.version);
}

// ---------------------------------------------------------------- 检查工具
const BAD_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'style', 'frame', 'frameset', 'applet']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'background', 'data', 'cite', 'srcset', 'ping']);

function fragment(html) {
  const doc = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>').window.document;
  const root = doc.getElementById('root');
  root.innerHTML = html;
  return root;
}

/** 列出一段 HTML 里能在浏览器中执行脚本或加载可执行内容的地方 */
function dangers(html) {
  const problems = [];
  for (const el of fragment(html).querySelectorAll('*')) {
    const tag = el.tagName.toLowerCase();
    if (BAD_TAGS.has(tag)) problems.push('标签 <' + tag + '>');
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) problems.push('事件属性 ' + name + '（<' + tag + '>）');
      if (URL_ATTRS.has(name)) {
        const value = attr.value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
        if (/^(javascript|vbscript|livescript):|^data:text\/html/.test(value)) problems.push('危险地址 ' + name + '=' + attr.value.slice(0, 40));
      }
    }
  }
  return problems;
}

/** 经 DOM 解析后再序列化，忽略无关紧要的书写差异 */
const normalize = html => fragment(html).innerHTML;
const text = html => fragment(html).textContent;

// ---------------------------------------------------------------- 语料
const attacks = [
  ['img onerror', '<img src=x onerror=alert(1)>'],
  ['script 标签', '说明文字\n\n<script>alert(1)</script>\n\n更多文字'],
  ['svg onload', '<svg onload=alert(1)></svg>'],
  ['svg 内的 script', '<svg><script>alert(1)</script></svg>'],
  ['链接地址 javascript:', '<a href="javascript:alert(1)">点击</a>'],
  ['Markdown 链接 javascript:', '[点击](javascript:alert(1))'],
  ['方案名大小写混淆', '<a href="jAvAsCrIpT:alert(1)">x</a>'],
  ['方案名里插入实体编码的制表符', '<a href="java&#x09;script:alert(1)">x</a>'],
  ['方案名用实体编码', '<a href="&#106;avascript:alert(1)">x</a>'],
  ['iframe', '<iframe src="https://evil.example/x.html"></iframe>'],
  ['object / embed', '<object data="x"></object><embed src="x">'],
  ['details ontoggle', '<details open ontoggle=alert(1)>x</details>'],
  ['video source onerror', '<video><source onerror="alert(1)"></video>'],
  ['body onload', '<body onload=alert(1)>x</body>'],
  ['input autofocus onfocus', '<input autofocus onfocus=alert(1)>'],
  ['marquee onstart', '<marquee onstart=alert(1)>x</marquee>'],
  ['form action javascript:', '<form action="javascript:alert(1)"><button>go</button></form>'],
  ['style @import', '<style>@import url(javascript:alert(1))</style>'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['base href', '<base href="javascript://">'],
  ['data:text/html 链接', '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>'],
  ['template 内的 script', '<template><script>alert(1)</script></template>'],
  ['MathML 嵌套（mXSS）', '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">'],
  ['noscript 嵌套（mXSS）', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'],
  ['自动链接', '<javascript:alert(1)>'],
  ['图片地址 javascript:', '![图](javascript:alert(1))'],
  ['表格单元格里的脚本', '| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | 2 |'],
  ['引用块里的事件属性', '> <div onmouseover="alert(1)">悬停</div>'],
  ['流式输出到一半的标签', '正在生成 <img src=x onerror=alert(1)'],
];

const benign = [
  ['标题、强调、行内代码', '# 一级标题\n\n## 二级标题\n\n正文段落，包含 **粗体**、*斜体*、~~删除线~~ 和 `行内代码`。\n\n###### 六级标题',
    root => ['h1', 'h2', 'h6', 'strong', 'em', 'del', 'p code'].every(sel => root.querySelector(sel))],
  ['有序、无序、嵌套与任务列表', '- 项目一\n- 项目二\n  - 嵌套项\n  - 嵌套项\n\n1. 第一\n2. 第二\n\n- [x] 已完成\n- [ ] 未完成',
    root => root.querySelectorAll('ul li').length >= 4 && root.querySelectorAll('ol li').length === 2 && root.querySelectorAll('input[type=checkbox]').length === 2 && root.querySelector('ul ul li')],
  ['表格（含对齐、粗体、代码、链接）', '| 列一 | 列二 | 列三 |\n|:---|:---:|---:|\n| a | b | c |\n| **粗** | `code` | [链](https://example.com) |',
    root => root.querySelectorAll('table tbody tr').length === 2 && root.querySelector('th[align="center"]') && root.querySelector('td strong') && root.querySelector('td a[href="https://example.com"]')],
  ['代码块（内容保持原样，不执行）', '```js\nfunction hi(name) {\n  return `<b>${name}</b>`; // <script>alert(1)</script>\n}\n```',
    root => (root.querySelector('pre code.language-js')?.textContent || '') === 'function hi(name) {\n  return `<b>${name}</b>`; // <script>alert(1)</script>\n}\n'],
  ['引用块与分隔线', '> 引用内容\n> 第二行\n\n---\n\n下一段',
    root => root.querySelector('blockquote p') && root.querySelector('hr') && root.querySelectorAll('p').length === 2],
  ['链接与图片（含查询串）', '[文本](https://example.com/a?b=1&c=2 "标题") ![替代文本](/api/conversations/11111111-1111-4111-8111-111111111111/files/preview?name=1700-upload.png "图") [锚点](#section) [相对路径](/chat)',
    root => root.querySelector('a[href="https://example.com/a?b=1&c=2"][title="标题"]') && root.querySelector('img[src="/api/conversations/11111111-1111-4111-8111-111111111111/files/preview?name=1700-upload.png"][alt="替代文本"]') && root.querySelector('a[href="#section"]') && root.querySelector('a[href="/chat"]')],
  ['段内换行（breaks）', '第一行  \n第二行', root => root.querySelectorAll('p br').length === 1],
  ['引用式链接（含标题）', '详见[文本][1]。\n\n[1]: https://example.com/ref "标题"',
    root => !!root.querySelector('a[href="https://example.com/ref"][title="标题"]')],
  ['常用的行内 HTML', '按 <kbd>Ctrl</kbd>+<kbd>C</kbd> 复制，H<sub>2</sub>O，x<sup>2</sup>，<mark>重点</mark>，<br>换行',
    root => ['kbd', 'sub', 'sup', 'mark', 'br'].every(sel => root.querySelector(sel))],
  ['折叠块（执行日志常用）', '<details>\n<summary>执行日志</summary>\n\n- 步骤一\n- 步骤二\n\n</details>',
    root => root.querySelector('details') && root.querySelector('summary')?.textContent === '执行日志' && root.querySelectorAll('details li').length === 2],
  ['中文、emoji、实体', '你好，世界 🌍 —— 「引号」&amp; &lt;div&gt;这是文本不是标签&lt;/div&gt;',
    root => (root.textContent || '').includes('你好，世界 🌍 —— 「引号」& <div>这是文本不是标签</div>') && !root.querySelector('div')],
  ['被转义的攻击写法仍是文本', '&lt;img src=x onerror=alert(1)&gt;\n\n```html\n<script>alert(1)</script>\n```\n\n`<img src=x onerror=alert(1)>`',
    root => !root.querySelector('img, script') && (root.textContent || '').includes('<img src=x onerror=alert(1)>') && (root.textContent || '').includes('<script>alert(1)</script>')],
  ['模型回复样例', '已完成修改。\n\n## 改动说明\n\n1. 新增 `src/utils/format.js`\n2. 在 `App.vue` 中引入\n\n| 文件 | 说明 |\n|---|---|\n| format.js | 格式化日期 |\n\n```vue\n<span>{{ format(date) }}</span>\n```\n\n> 注意：需要重启开发服务器。\n\n- [x] 修改文件\n- [x] 验证页面\n\n详情见 [文档](https://example.com/docs?a=1&b=2)。',
    root => root.querySelector('h2') && root.querySelectorAll('ol li').length === 2 && root.querySelector('table') && root.querySelector('pre code.language-vue') && root.querySelector('blockquote') && root.querySelectorAll('input[type=checkbox]').length === 2 && root.querySelector('a[href="https://example.com/docs?a=1&b=2"]')],
];

// ---------------------------------------------------------------- 运行
const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL').padEnd(5) + ' ' + name.padEnd(30) + ' ' + detail);
};

if (baseline) {
  console.log('== 修复前的实现（只做 Markdown 渲染，不消毒）');
  let hit = 0;
  for (const [name, payload] of attacks) {
    const found = dangers(marked.parse(payload));
    if (found.length) hit++;
    console.log('      ' + name.padEnd(30) + (found.length ? '检出：' + [...new Set(found.map(p => p.split(' ').slice(0, 2).join(' ')))].join('、') : '（marked 自行转义，不构成执行）'));
  }
  console.log(`RESULT ${hit}/${attacks.length} 个攻击载荷在未消毒的输出里可直接执行`);
  process.exit(hit >= attacks.length * 0.6 ? 0 : 1);   // 语料有效才算记录成功
}

console.log('== 模块：' + MODULE);

let fails = 0;
for (const [name, payload] of attacks) {
  const raw = dangers(marked.parse(payload));
  const safe = dangers(render(payload));
  record('攻击/' + name, safe.length === 0, safe.length ? '消毒后仍存在：' + safe.join('、') : (raw.length ? '未消毒时有 ' + raw.length + ' 处，消毒后 0 处' : 'marked 自行转义，消毒后 0 处'));
}
for (const [name, payload, verify] of benign) {
  const safe = render(payload);
  const same = normalize(safe) === normalize(marked.parse(payload));
  const structure = Boolean(verify(fragment(safe)));
  const left = dangers(safe).length;
  record('正常/' + name, same && structure && left === 0, '与不消毒时结构一致=' + same + '；关键元素齐全=' + structure + '；残留风险=' + left);
}

const empties = [[undefined, ''], [null, ''], ['', '']].map(([input, want]) => render(input) === want).every(Boolean);
record('正常/空输入', empties, 'undefined / null / 空串 -> 空串=' + empties);

if (!baseline) {
  // 对话相关的组件：历史消息（ChatPanel.vue）和实时输出（ChatStreamBody.vue，TASK-06 起单独成组件；旧版本的镜像里没有这个文件）
  const chat = readFileSync(APP_DIR + '/src/components/ChatPanel.vue', 'utf8');
  let stream = '';
  try { stream = readFileSync(APP_DIR + '/src/components/ChatStreamBody.vue', 'utf8'); } catch { /* 旧版本没有这个组件 */ }
  const mod = readFileSync(MODULE, 'utf8');
  const sources = [['ChatPanel.vue', chat], ['ChatStreamBody.vue', stream]].filter(([, text]) => text);
  const vhtmls = (text) => text.match(/\bv-html="[^"]*"/g) || [];
  // 每一处 v-html 只能是 renderMd(...)，或者 ChatPanel.vue 里包了一层缓存的 renderedMsg(m)（它内部调用的也是 renderMd）
  const cachedOk = (text) => /function renderedMsg\([^)]*\)\s*\{[^}]*\brenderMd\(/.test(text);
  const viaRenderer = sources.every(([, text]) => vhtmls(text).every((x) => /^v-html="renderMd\(/.test(x) || (x === 'v-html="renderedMsg(m)"' && cachedOk(text))));
  const total = sources.reduce((n, [, text]) => n + vhtmls(text).length, 0);
  const noMarked = sources.every(([, text]) => !/from 'marked'/.test(text));
  const wired = /DOMPurify\.sanitize\(/.test(mod) && viaRenderer && total > 0 && noMarked;
  record('接入点/对话组件只经由渲染模块', wired, '渲染模块内调用 DOMPurify.sanitize=' + /DOMPurify\.sanitize\(/.test(mod) + '；对话组件（' + sources.map(([name]) => name).join('、') + '）不再直接使用 marked=' + noMarked + '；v-html 只使用渲染模块=' + viaRenderer + '（共 ' + total + ' 处）');
}

// 可选：把一次真实模型回复（chat_stream_test.py 保存的文件）用同一个渲染模块再渲染一遍
const samplePath = process.env.SS_MARKDOWN_SAMPLE;
if (samplePath) {
  const sample = readFileSync(samplePath, 'utf8');
  const safe = render(sample);
  const root = fragment(safe);
  const same = normalize(safe) === normalize(marked.parse(sample));
  const left = dangers(safe).length;
  record('真实回复/与不消毒时结构一致', same, '消毒没有改变这条回复的 HTML 结构=' + same);
  record('真实回复/渲染后没有可执行内容', left === 0, '可执行内容=' + left + ' 处；img 元素个数=' + root.querySelectorAll('img').length + '（字面量不应变成图片标签）');
  record('真实回复/列表、表格、代码块都在', root.querySelectorAll('li').length >= 3 && !!root.querySelector('table') && !!root.querySelector('pre code'),
    '列表项=' + root.querySelectorAll('li').length + '；表格=' + !!root.querySelector('table') + '；代码块=' + !!root.querySelector('pre code') + '；行内代码个数=' + root.querySelectorAll('code').length);
  console.log('--- 真实回复渲染结果（经 DOM 解析后的 HTML）:\n' + normalize(safe));
}

for (const r of results) if (!r.ok) fails++;
console.log('\nRESULT pass=%d fail=%d', results.length - fails, fails);
process.exit(fails ? 1 : 0);
