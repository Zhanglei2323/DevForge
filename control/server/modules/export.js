import { execSync, exec } from 'child_process';
import { readFileSync, existsSync, mkdirSync, chownSync } from 'fs';
import { rm } from 'fs/promises';
import { resolve as pathResolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import httpProxy from 'http-proxy';
const { createProxyServer } = httpProxy;
import { callClaudeCode } from './claude.js';
import { broadcast, markProcessing, clearProcessing } from './websocket.js';
import { getSupabase } from './supabase.js';
import { sqliteDb } from './sqlite.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = pathResolve(__dirname, '../../..');

// ==================== 反向代理中间件 ====================

const proxy = createProxyServer({ ws: true, xfwd: true });
proxy.on('error', (err, req, res) => {
  console.error('[ExportProxy] 代理错误:', err.message);
  if (res.writeHead) res.writeHead(502).end('Bad Gateway');
});

/**
 * 获取当前配置的导出泛域名（如 apps.webweb.space）
 */
function getExportDomain() {
  try {
    const row = sqliteDb.prepare("SELECT value FROM settings WHERE key = 'exportDomain'").get();
    if (row) {
      const val = row.value.replace(/^"(.*)"$/, '$1'); // 去掉可能的 JSON 引号
      if (val) return val;
    }
  } catch {}
  return process.env.EXPORT_DOMAIN || '';
}

/**
 * 根据子域名查找对应的导出容器端口
 */
function findExportBySubdomain(subdomain) {
  try {
    return sqliteDb.prepare('SELECT port, container_name FROM exported_containers WHERE subdomain = ? AND status != ?').get(subdomain, 'removed');
  } catch { return null; }
}

/**
 * 反向代理中间件：匹配 *.{exportDomain} 的请求，转发到对应容器
 */
export function exportProxyMiddleware(req, res, next) {
  const host = req.headers.host;
  if (!host) return next();

  const exportDomain = getExportDomain();
  if (!exportDomain) { console.log(`[ExportProxy] 跳过: exportDomain 未配置`); return next(); }

  // 检查是否匹配 xxx.{exportDomain}
  const suffix = '.' + exportDomain;
  const hostWithoutPort = host.split(':')[0];
  if (!hostWithoutPort.endsWith(suffix)) return next();

  const subdomain = hostWithoutPort.slice(0, -suffix.length);
  console.log(`[ExportProxy] host=${host}, exportDomain=${exportDomain}, subdomain=${subdomain}`);
  if (!subdomain || subdomain.includes('.')) return next();

  const container = findExportBySubdomain(subdomain);
  if (!container) {
    console.log(`[ExportProxy] 未找到 subdomain="${subdomain}" 的容器记录`);
    return res.status(404).send(`未找到子域名 "${subdomain}" 对应的导出容器`);
  }

  // 在同一 Docker 网络内，用容器名访问（端口固定 3001）
  const target = `http://${container.container_name}:3001`;
  console.log(`[ExportProxy] 转发 ${subdomain} → ${target}`);
  proxy.web(req, res, { target });
}

/**
 * 从 router/index.js 解析路由到组件的映射
 * 支持静态 import 和懒加载 () => import('...') 两种方式
 * 返回 Map<routePath, { componentName, importPath }>
 */
function parseRouterComponents(routerContent) {
  const map = new Map();
  // 1. 收集静态 import: import XxxPage from '../views/Xxx.vue'
  const staticImportRegex = /import\s+(\w+)\s+from\s+['"](.*?)['"]/g;
  const staticImports = new Map();
  let m;
  while ((m = staticImportRegex.exec(routerContent)) !== null) {
    staticImports.set(m[1], m[2]);
  }
  // 2. 匹配静态组件: component: XxxPage
  const staticRouteRegex = /\{\s*path:\s*['"](\/.+?)['"]\s*,\s*name:\s*['"](.*?)['"]\s*,\s*component:\s*(\w+)\s*\}/g;
  while ((m = staticRouteRegex.exec(routerContent)) !== null) {
    const componentName = m[3];
    map.set(m[1], { componentName, importPath: staticImports.get(componentName) || '' });
  }
  // 3. 匹配懒加载组件: component: () => import('../views/Xxx.vue')
  const lazyRouteRegex = /\{\s*path:\s*['"](\/.+?)['"]\s*,\s*name:\s*['"](.*?)['"]\s*,\s*component:\s*\(\)\s*=>\s*import\(\s*['"](.*?)['"]\s*\)/g;
  while ((m = lazyRouteRegex.exec(routerContent)) !== null) {
    const importPath = m[3];
    const componentName = importPath.split('/').pop().replace('.vue', '');
    map.set(m[1], { componentName, importPath });
  }
  return map;
}

/**
 * 从 app/server/index.js 解析后端路由 imports
 * 返回 Map<importName, filePath>
 */
function parseBackendRoutes(indexContent) {
  const routes = new Map();
  const section = indexContent.match(/--- APP ROUTES START ---\n([\s\S]*?)--- APP ROUTES END ---/);
  if (!section) return routes;
  const importRegex = /import\s+(\w+)\s+from\s+['"](.*?)['"]/g;
  let m;
  while ((m = importRegex.exec(section[1])) !== null) {
    routes.set(m[1], m[2]);
  }
  return routes;
}

/**
 * 分配可用端口（从 4001 开始）
 */
function allocatePort() {
  const usedPorts = new Set();
  try {
    const rows = sqliteDb.prepare('SELECT port FROM exported_containers WHERE status != ?').all('removed');
    rows.forEach(r => usedPorts.add(r.port));
  } catch {}
  for (let port = 4001; port < 5000; port++) {
    if (!usedPorts.has(port)) return port;
  }
  throw new Error('无可用端口 (4001-4999)');
}

/**
 * 生成随机密码
 */
function randomPassword() {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * 将路由路径转为 slug（/translate → translate, /todo-list → todo-list）
 */
function routeToSlug(routePath) {
  return routePath.replace(/^\//, '').replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'page';
}

/**
 * 主流程：将页面导出为独立 Docker 容器
 */
export async function exportPageToContainer(pageId, subdomain, options = {}) {
  const { dbType = 'sqlite', supabaseUrl, supabaseKey, multiUserAuth = false } = options;
  const supabase = getSupabase();
  const { data: page } = await supabase.from('interactive_pages').select('*').eq('id', pageId).single();
  if (!page) throw new Error('页面不存在');

  const slug = routeToSlug(page.route_path);
  const containerName = `self-export-${slug}`;
  const imageName = `${containerName}:latest`;
  const port = allocatePort();
  const authUsername = page.auth_username || 'user';
  const authPassword = page.auth_password || randomPassword();
  const exportId = randomUUID();
  const subdomainSlug = (subdomain || slug).toLowerCase().replace(/[^a-z0-9-]/g, '-');

  // 检查子域名冲突
  const existing = sqliteDb.prepare('SELECT id FROM exported_containers WHERE subdomain = ? AND status != ?').get(subdomainSlug, 'removed');
  if (existing) throw new Error(`子域名 "${subdomainSlug}" 已被占用`);

  // 构建目录
  const buildDir = pathResolve(projectRoot, 'app/temp/_exports', containerName);
  mkdirSync(buildDir, { recursive: true });

  // 插入 DB 记录
  sqliteDb.prepare(`INSERT INTO exported_containers (id, page_id, page_title, route_path, container_name, image_name, port, subdomain, status, auth_username, auth_password, db_type, supabase_url, supabase_key, multi_user_auth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'building', ?, ?, ?, ?, ?, ?)`).run(exportId, pageId, page.title, page.route_path, containerName, imageName, port, subdomainSlug, authUsername, authPassword, dbType, supabaseUrl || null, supabaseKey || null, multiUserAuth ? 1 : 0);

  // 创建对话记录，让导出过程在对话页面可见
  const { data: conv } = await supabase.from('conversations')
    .insert({ title: `导出：${page.title}` }).select().single();
  const conversationId = conv.id;

  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'user',
    content: `将页面「${page.title}」（${page.route_path}）导出为独立 Docker 容器，子域名：${subdomainSlug}，数据库：${dbType}${multiUserAuth ? '，多用户鉴权' : ''}`
  });

  broadcast({ type: 'export_progress', exportId, pageId, message: '正在准备源文件...' });

  const dbOptions = { dbType, supabaseUrl, supabaseKey, multiUserAuth };

  // 异步执行，不阻塞请求
  doExport(exportId, conversationId, page, buildDir, containerName, imageName, port, authUsername, authPassword, dbOptions).catch(async err => {
    console.error(`[Export] 导出失败 (${containerName}):`, err.message);
    sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = ?, updated_at = datetime(\'now\') WHERE id = ?').run('failed', err.message, exportId);
    broadcast({ type: 'export_failed', exportId, error: err.message });
    // 在对话中记录错误
    try {
      await supabase.from('messages').insert({
        conversation_id: conversationId,
        role: 'system',
        content: `导出失败：${err.message}`
      });
      clearProcessing(conversationId);
      broadcast({ type: 'error', conversationId, message: err.message });
    } catch {}
  });

  const exportDomain = getExportDomain();
  const accessUrl = exportDomain ? `https://${subdomainSlug}.${exportDomain}` : `http://localhost:${port}`;
  return { exportId, containerName, port, subdomain: subdomainSlug, accessUrl, authUsername, authPassword };
}

async function doExport(exportId, conversationId, page, buildDir, containerName, imageName, port, authUsername, authPassword, dbOptions = {}) {
  const supabase = getSupabase();

  // 标记对话为处理中，前端会显示实时输出
  markProcessing(conversationId);
  broadcast({ type: 'processing', conversationId, message: '正在准备源文件...' });

  // 1. 读取页面源文件
  const routerPath = pathResolve(projectRoot, 'app/frontend/src/router/index.js');
  const routerContent = readFileSync(routerPath, 'utf8');
  const routeMap = parseRouterComponents(routerContent);
  const routeInfo = routeMap.get(page.route_path);

  let vueContent = '';
  let vueFileName = 'Page.vue';
  if (routeInfo?.importPath) {
    const vuePath = pathResolve(projectRoot, 'app/frontend/src/router', routeInfo.importPath);
    if (existsSync(vuePath)) {
      vueContent = readFileSync(vuePath, 'utf8');
      vueFileName = routeInfo.importPath.split('/').pop();
    }
  }

  if (!vueContent) {
    throw new Error(`未找到路由 ${page.route_path} 对应的 Vue 组件文件`);
  }

  // 2. 查找后端路由文件
  const serverIndexPath = pathResolve(projectRoot, 'app/server/index.js');
  const serverIndexContent = readFileSync(serverIndexPath, 'utf8');
  const backendRoutes = parseBackendRoutes(serverIndexContent);

  let backendRouteContent = '';
  let backendRouteFileName = '';
  const slug = routeToSlug(page.route_path);
  for (const [, filePath] of backendRoutes) {
    const absPath = pathResolve(projectRoot, 'app/server', filePath);
    const fileName = filePath.split('/').pop().replace('.js', '');
    if (fileName === slug || fileName === slug.replace(/-/g, '') || filePath.includes(slug)) {
      if (existsSync(absPath)) {
        backendRouteContent = readFileSync(absPath, 'utf8');
        backendRouteFileName = filePath.split('/').pop();
      }
      break;
    }
  }

  broadcast({ type: 'export_progress', exportId, message: '正在调用 Claude Code 生成独立项目...' });

  // 3. 构造 prompt 并调用 Claude Code（使用真实 conversationId，输出会实时显示在对话中）
  const prompt = buildExportPrompt(buildDir, page, vueContent, vueFileName, backendRouteContent, backendRouteFileName, authUsername, authPassword, dbOptions);
  const result = await callClaudeCode(prompt, conversationId);

  // 4. 验证 Dockerfile 存在
  const dockerfilePath = pathResolve(buildDir, 'Dockerfile');
  if (!existsSync(dockerfilePath)) {
    throw new Error('Claude Code 未生成 Dockerfile');
  }

  broadcast({ type: 'export_progress', exportId, message: '正在构建 Docker 镜像...' });

  // 5. Docker build
  await execPromise(`docker build -t ${imageName} "${buildDir}"`, { timeout: 300000 });

  broadcast({ type: 'export_progress', exportId, message: '正在启动容器...' });

  // 6. Docker run
  let networkName = '';
  try {
    const inspectJson = execSync(`docker inspect ${process.env.CONTROL_CONTAINER_NAME || 'digital-avatar-control'}`, { encoding: 'utf8' });
    networkName = Object.keys(JSON.parse(inspectJson)[0].NetworkSettings.Networks)[0] || '';
  } catch {}
  const networkFlag = networkName ? `--network ${networkName}` : '';
  let envFlags = `-e EXPORT_AUTH_USERNAME=${authUsername} -e EXPORT_AUTH_PASSWORD=${authPassword}`;
  if (dbOptions.dbType === 'supabase' && dbOptions.supabaseUrl && dbOptions.supabaseKey) {
    envFlags += ` -e SUPABASE_URL=${dbOptions.supabaseUrl} -e SUPABASE_ANON_KEY=${dbOptions.supabaseKey}`;
  }
  envFlags += ` -e DB_TYPE=${dbOptions.dbType || 'sqlite'}`;
  if (dbOptions.multiUserAuth) {
    envFlags += ` -e MULTI_USER_AUTH=true`;
  }
  await execPromise(`docker run -d --name ${containerName} ${networkFlag} -p ${port}:3001 ${envFlags} --restart unless-stopped ${imageName}`);

  // 7. 等待启动
  await waitForContainer(containerName, 30000);

  // 8. 更新状态
  sqliteDb.prepare('UPDATE exported_containers SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run('running', exportId);
  broadcast({ type: 'export_completed', exportId, port, containerName, authUsername, authPassword });

  // 9. 在对话中记录成功结果
  const exportDomain = getExportDomain();
  const accessUrl = exportDomain ? `https://${routeToSlug(page.route_path)}.${exportDomain}` : `http://localhost:${port}`;
  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'assistant',
    content: `导出完成！\n\n- 容器：${containerName}\n- 访问地址：${accessUrl}\n- 用户名：${authUsername}\n- 密码：${authPassword}`
  });
  clearProcessing(conversationId);
  broadcast({ type: 'completed', conversationId });
  console.log(`[Export] 导出成功: ${containerName} → ${accessUrl}`);
}

function buildExportPrompt(buildDir, page, vueContent, vueFileName, backendRouteContent, backendRouteFileName, authUsername, authPassword, dbOptions = {}) {
  const { dbType = 'sqlite', multiUserAuth = false } = dbOptions;
  const dbPackage = dbType === 'supabase' ? '@supabase/supabase-js' : 'sql.js';
  let prompt = `你需要在 ${buildDir} 目录下创建一个完整的、独立运行的 Web 应用项目。
这是从一个大型平台中提取的单个页面「${page.title}」（路由：${page.route_path}）。

## 要生成的项目结构

${buildDir}/
  frontend/
    src/
      App.vue          -- 简单的应用外壳，包含${multiUserAuth ? '注册/登录表单' : '登录表单'}（使用${multiUserAuth ? '数据库用户表' : '环境变量'}验证）
      main.js          -- Vue 3 入口
      style.css        -- @import "tailwindcss"
      views/
        Page.vue       -- 改写后的页面组件
    index.html         -- 标准 HTML 入口
    package.json       -- vue, vue-router, vite, @tailwindcss/vite, @vitejs/plugin-vue
    vite.config.js     -- proxy /api → localhost:3001
  server/
    index.js           -- Express: auth 中间件 + 路由 + 生产环境静态文件服务
    db.js              -- 数据库初始化（${dbType === 'supabase' ? 'Supabase 客户端' : 'SQLite 本地数据库'}）
${backendRouteContent ? `    routes/\n      ${backendRouteFileName}  -- 后端路由\n` : ''}    package.json       -- express, cors, ${dbPackage}${multiUserAuth ? ', bcryptjs' : ''}
  Dockerfile           -- 基于 node:20-alpine，pnpm，构建前端 + 启动后端

## 原始页面源文件

### Vue 组件 (${vueFileName})
\`\`\`vue
${vueContent}
\`\`\`
`;

  if (backendRouteContent) {
    prompt += `
### 后端路由 (${backendRouteFileName})
\`\`\`javascript
${backendRouteContent}
\`\`\`
`;
  }

  // 根据选项生成数据库和鉴权相关的提示
  let dbSection = '';
  if (dbType === 'supabase') {
    dbSection = `
4. **数据库（Supabase）**：
   - server/db.js 使用 @supabase/supabase-js 创建客户端
   - 从环境变量读取：\`SUPABASE_URL\` 和 \`SUPABASE_ANON_KEY\`
   - 导出 supabase 客户端供其他模块使用`;
  } else {
    dbSection = `
4. **数据库（SQLite）**：
   - server/db.js 使用 sql.js（纯 JS SQLite 实现，不需要原生编译）
   - 数据库文件路径：/app/data/data.db（生产环境）或 ./data.db（开发环境）
   - 启动时自动创建表结构
   - 导出 db 实例供其他模块使用`;
  }

  let authSection = '';
  if (multiUserAuth) {
    authSection = `
5. **Auth 实现（多用户账号体系）**：
   - 数据库中创建 users 表（id, username, password_hash, created_at）
   - 使用 bcryptjs 对密码进行哈希
   - POST /api/auth/register：注册新用户（用户名+密码）
   - POST /api/auth/login：登录验证（返回 session cookie）
   - POST /api/auth/logout：登出（清除 cookie）
   - GET /api/auth/check：检查登录状态
   - 前端 App.vue 包含注册/登录两个表单（可切换），调用上述 API
   - Cookie-based session（crypto.randomBytes 生成 token，内存 Map 存储）
   - 默认创建一个管理员账号：用户名 '${authUsername}'，密码 '${authPassword}'（在数据库初始化时 seed）`;
  } else {
    authSection = `
5. **Auth 实现（单用户）**：
   - 后端 auth 使用环境变量 \`EXPORT_AUTH_USERNAME\` (默认: ${authUsername}) 和 \`EXPORT_AUTH_PASSWORD\` (默认: ${authPassword})
   - 前端 App.vue 包含登录表单，调用 POST /api/auth/login 验证
   - Cookie-based session，和原系统类似但独立`;
  }

  prompt += `
## 改写规则（必须严格遵守）

1. **移除** 所有 \`import { useHeartbeat }\` 和 \`useHeartbeat(...)\` 调用
2. **移除** 所有 \`import { useCanvasBridge }\` 和 canvas-bridge 相关代码（但保留页面的业务逻辑和状态变量）
3. **保留** 所有 \`fetch('/api/...')\` 调用（它们会指向独立容器自己的后端）
${dbSection}
${authSection}
6. **后端 server/index.js** 必须：
   - 在端口 3001 监听
   - 包含 auth 中间件（cookie session）
   - 生产模式下服务 frontend/dist 静态文件
   - 注册页面的后端路由（如有）
7. **Dockerfile** 必须使用以下固定模板（直接复制，不要修改）：
   \`\`\`dockerfile
   FROM node:20-alpine
   RUN corepack enable && corepack prepare pnpm@latest --activate
   WORKDIR /app${dbType === 'sqlite' ? '\n   RUN mkdir -p /app/data' : ''}
   COPY frontend/package.json frontend/
   RUN cd frontend && pnpm install --no-frozen-lockfile
   COPY server/package.json server/
   RUN cd server && pnpm install --no-frozen-lockfile
   COPY frontend/ frontend/
   RUN cd frontend && pnpm run build
   COPY server/ server/
   ENV NODE_ENV=production
   EXPOSE 3001${dbType === 'sqlite' ? '\n   VOLUME ["/app/data"]' : ''}
   CMD ["node", "server/index.js"]
   \`\`\`
8. **不要使用 TypeScript**
9. **不要创建或修改 ${buildDir} 目录之外的任何文件**

完成后在回复中输出 [EXPORT_DONE]
`;

  return prompt;
}

function execPromise(command, options = {}) {
  return new Promise((resolve, reject) => {
    exec(command, { timeout: 120000, ...options }, (err, stdout, stderr) => {
      if (err) reject(new Error(`命令失败: ${err.message}\n${stderr}`));
      else resolve(stdout);
    });
  });
}

async function waitForContainer(containerName, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const status = execSync(`docker inspect --format "{{.State.Running}}" ${containerName}`, { encoding: 'utf8' }).trim();
      if (status === 'true') return;
    } catch {}
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('容器启动超时');
}

/**
 * 列出所有导出容器
 */
export function listExports() {
  const rows = sqliteDb.prepare('SELECT * FROM exported_containers ORDER BY created_at DESC').all();
  return rows.map(row => {
    // 检查 Docker 实际运行状态
    if (row.status !== 'building' && row.status !== 'failed') {
      try {
        const running = execSync(`docker inspect --format "{{.State.Running}}" ${row.container_name}`, { encoding: 'utf8' }).trim();
        row.status = running === 'true' ? 'running' : 'stopped';
      } catch {
        row.status = 'removed';
      }
    }
    return row;
  });
}

export function stopExport(id) {
  const row = sqliteDb.prepare('SELECT container_name FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');
  execSync(`docker stop ${row.container_name}`);
  sqliteDb.prepare('UPDATE exported_containers SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run('stopped', id);
}

export function startExport(id) {
  const row = sqliteDb.prepare('SELECT container_name FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');
  execSync(`docker start ${row.container_name}`);
  sqliteDb.prepare('UPDATE exported_containers SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run('running', id);
}

export async function deleteExport(id) {
  const row = sqliteDb.prepare('SELECT container_name, image_name FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');
  try { execSync(`docker stop ${row.container_name} 2>/dev/null`); } catch {}
  try { execSync(`docker rm ${row.container_name} 2>/dev/null`); } catch {}
  try { execSync(`docker rmi ${row.image_name} 2>/dev/null`); } catch {}
  // 清理构建目录
  const buildDir = pathResolve(projectRoot, 'app/temp/_exports', row.container_name);
  try { await rm(buildDir, { recursive: true }); } catch {}
  sqliteDb.prepare('DELETE FROM exported_containers WHERE id = ?').run(id);
}

export function getExportLogs(id, tail = 100) {
  const row = sqliteDb.prepare('SELECT container_name FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');
  try {
    return execSync(`docker logs --tail ${tail} ${row.container_name} 2>&1`, { encoding: 'utf8' });
  } catch (e) {
    return e.message;
  }
}

/**
 * 同步更新已导出容器：Claude Code 读取 app 最新源码和导出项目现有代码，增量更新
 */
export async function syncExport(id) {
  const supabase = getSupabase();
  const row = sqliteDb.prepare('SELECT * FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');

  const { container_name: containerName, image_name: imageName, port, auth_username: authUsername, auth_password: authPassword } = row;
  const buildDir = pathResolve(projectRoot, 'app/temp/_exports', containerName);

  if (!existsSync(buildDir)) throw new Error('导出项目目录不存在，请重新导出');

  // 创建对话记录
  const { data: conv } = await supabase.from('conversations')
    .insert({ title: `同步：${row.page_title}` }).select().single();
  const conversationId = conv.id;

  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'user',
    content: `同步更新已导出的页面「${row.page_title}」（${row.route_path}）`
  });

  sqliteDb.prepare('UPDATE exported_containers SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run('building', id);
  broadcast({ type: 'export_progress', exportId: id, message: '正在同步更新...' });

  // 异步执行
  doSync(id, conversationId, row, buildDir, containerName, imageName, port, authUsername, authPassword).catch(async err => {
    console.error(`[Export] 同步失败 (${containerName}):`, err.message);
    sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = ?, updated_at = datetime(\'now\') WHERE id = ?').run('failed', err.message, id);
    broadcast({ type: 'export_failed', exportId: id, error: err.message });
    try {
      await supabase.from('messages').insert({
        conversation_id: conversationId,
        role: 'system',
        content: `同步失败：${err.message}`
      });
      clearProcessing(conversationId);
      broadcast({ type: 'error', conversationId, message: err.message });
    } catch {}
  });
}

async function doSync(id, conversationId, row, buildDir, containerName, imageName, port, authUsername, authPassword) {
  const supabase = getSupabase();

  markProcessing(conversationId);
  broadcast({ type: 'processing', conversationId, message: '正在同步更新...' });

  // 构造 prompt：让 Claude Code 自己读两边的代码，自己判断差异
  const appSourceDir = pathResolve(projectRoot, 'app');
  const prompt = `你需要同步更新一个已导出的独立 Web 应用项目。

## 背景
这个独立项目位于 ${buildDir}，是从主系统的页面「${row.page_title}」（路由：${row.route_path}）导出的。
主系统的页面源码可能已经更新了，你需要把最新的改动同步到导出项目中。

## 你需要做的
1. 先用 Read 工具读取主系统中该页面的最新源码：
   - 前端页面：查看 ${appSourceDir}/frontend/src/router/index.js 找到路由 ${row.route_path} 对应的 Vue 组件路径，然后读取该组件文件
   - 后端路由：查看 ${appSourceDir}/server/index.js 中 "APP ROUTES START/END" 之间的路由注册，找到与 ${row.route_path} 相关的后端路由文件并读取

2. 再读取导出项目中对应的现有代码：
   - ${buildDir}/frontend/src/views/ 下的 Vue 组件
   - ${buildDir}/server/ 下的路由文件（如有）

3. 对比差异，只修改有变化的文件。如果没有变化就不要改。

## 规则
1. **只修改有变化的文件**，不要重新生成整个项目
2. **保留** 导出项目已有的 auth、Dockerfile、package.json、vite.config.js 等基础设施不动
3. 如果新代码引入了新的 npm 依赖，更新对应的 package.json
4. **移除** heartbeat/canvas-bridge 相关引用（同初次导出规则）
5. **保留** fetch('/api/...') 调用
6. **不要修改 ${buildDir} 目录之外的任何文件**

完成后输出 [SYNC_DONE]
`;

  broadcast({ type: 'export_progress', exportId: id, message: '正在调用 Claude Code 同步代码...' });
  await callClaudeCode(prompt, conversationId);

  broadcast({ type: 'export_progress', exportId: id, message: '正在重新构建镜像...' });
  await execPromise(`docker build -t ${imageName} "${buildDir}"`, { timeout: 300000 });

  broadcast({ type: 'export_progress', exportId: id, message: '正在替换容器...' });
  // 停止并删除旧容器
  try { execSync(`docker stop ${containerName} 2>/dev/null`); } catch {}
  try { execSync(`docker rm ${containerName} 2>/dev/null`); } catch {}

  // 用原来的配置启动新容器
  let networkName = '';
  try {
    const inspectJson = execSync(`docker inspect ${process.env.CONTROL_CONTAINER_NAME || 'digital-avatar-control'}`, { encoding: 'utf8' });
    networkName = Object.keys(JSON.parse(inspectJson)[0].NetworkSettings.Networks)[0] || '';
  } catch {}
  const networkFlag = networkName ? `--network ${networkName}` : '';
  let envFlags = `-e EXPORT_AUTH_USERNAME=${authUsername} -e EXPORT_AUTH_PASSWORD=${authPassword}`;
  envFlags += ` -e DB_TYPE=${row.db_type || 'sqlite'}`;
  if (row.db_type === 'supabase' && row.supabase_url && row.supabase_key) {
    envFlags += ` -e SUPABASE_URL=${row.supabase_url} -e SUPABASE_ANON_KEY=${row.supabase_key}`;
  }
  if (row.multi_user_auth) {
    envFlags += ` -e MULTI_USER_AUTH=true`;
  }
  await execPromise(`docker run -d --name ${containerName} ${networkFlag} -p ${port}:3001 ${envFlags} --restart unless-stopped ${imageName}`);

  await waitForContainer(containerName, 30000);

  sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = NULL, updated_at = datetime(\'now\') WHERE id = ?').run('running', id);
  broadcast({ type: 'export_completed', exportId: id, port, containerName });

  // 在对话中记录成功结果
  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'assistant',
    content: `同步完成！容器 ${containerName} 已重新启动。`
  });
  clearProcessing(conversationId);
  broadcast({ type: 'completed', conversationId });
  console.log(`[Export] 同步成功: ${containerName}`);
}

/**
 * 继续导出：复用已有代码重试失败的导出
 */
export async function retryExport(id) {
  const supabase = getSupabase();
  const row = sqliteDb.prepare('SELECT * FROM exported_containers WHERE id = ?').get(id);
  if (!row) throw new Error('记录不存在');
  if (row.status !== 'failed') throw new Error('只能对失败的导出执行继续操作');

  const { container_name: containerName, image_name: imageName, port, auth_username: authUsername, auth_password: authPassword } = row;
  const buildDir = pathResolve(projectRoot, 'app/temp/_exports', containerName);

  // 创建对话记录
  const { data: conv } = await supabase.from('conversations')
    .insert({ title: `继续导出：${row.page_title}` }).select().single();
  const conversationId = conv.id;

  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'user',
    content: `继续导出页面「${row.page_title}」（${row.route_path}），复用已有代码\n\n上次失败原因：${row.error_message || '未知'}`
  });

  sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = NULL, updated_at = datetime(\'now\') WHERE id = ?').run('building', id);
  broadcast({ type: 'export_progress', exportId: id, message: '正在继续导出...' });

  doRetry(id, conversationId, row, buildDir, containerName, imageName, port, authUsername, authPassword).catch(async err => {
    console.error(`[Export] 继续导出失败 (${containerName}):`, err.message);
    sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = ?, updated_at = datetime(\'now\') WHERE id = ?').run('failed', err.message, id);
    broadcast({ type: 'export_failed', exportId: id, error: err.message });
    try {
      await supabase.from('messages').insert({
        conversation_id: conversationId,
        role: 'system',
        content: `继续导出失败：${err.message}`
      });
      clearProcessing(conversationId);
      broadcast({ type: 'error', conversationId, message: err.message });
    } catch {}
  });
}

async function doRetry(id, conversationId, row, buildDir, containerName, imageName, port, authUsername, authPassword) {
  const supabase = getSupabase();
  markProcessing(conversationId);
  broadcast({ type: 'processing', conversationId, message: '正在继续导出...' });

  const dockerfilePath = pathResolve(buildDir, 'Dockerfile');
  const hasDockerfile = existsSync(dockerfilePath);

  if (!hasDockerfile) {
    // buildDir 中没有 Dockerfile，需要调用 Claude Code 补全
    // 先读取页面信息，构造补全 prompt
    const page = { title: row.page_title, route_path: row.route_path };

    const routerPath = pathResolve(projectRoot, 'app/frontend/src/router/index.js');
    const routerContent = readFileSync(routerPath, 'utf8');
    const routeMap = parseRouterComponents(routerContent);
    const routeInfo = routeMap.get(row.route_path);

    let vueContent = '';
    let vueFileName = 'Page.vue';
    if (routeInfo?.importPath) {
      const vuePath = pathResolve(projectRoot, 'app/frontend/src/router', routeInfo.importPath);
      if (existsSync(vuePath)) {
        vueContent = readFileSync(vuePath, 'utf8');
        vueFileName = routeInfo.importPath.split('/').pop();
      }
    }

    if (!vueContent) {
      throw new Error(`未找到路由 ${row.route_path} 对应的 Vue 组件文件`);
    }

    const serverIndexPath = pathResolve(projectRoot, 'app/server/index.js');
    const serverIndexContent = readFileSync(serverIndexPath, 'utf8');
    const backendRoutes = parseBackendRoutes(serverIndexContent);

    let backendRouteContent = '';
    let backendRouteFileName = '';
    const slug = routeToSlug(row.route_path);
    for (const [, filePath] of backendRoutes) {
      const absPath = pathResolve(projectRoot, 'app/server', filePath);
      const fileName = filePath.split('/').pop().replace('.js', '');
      if (fileName === slug || fileName === slug.replace(/-/g, '') || filePath.includes(slug)) {
        if (existsSync(absPath)) {
          backendRouteContent = readFileSync(absPath, 'utf8');
          backendRouteFileName = filePath.split('/').pop();
        }
        break;
      }
    }

    const retryDbOptions = { dbType: row.db_type || 'sqlite', supabaseUrl: row.supabase_url, supabaseKey: row.supabase_key, multiUserAuth: !!row.multi_user_auth };
    const prompt = buildExportPrompt(buildDir, page, vueContent, vueFileName, backendRouteContent, backendRouteFileName, authUsername, authPassword, retryDbOptions);
    await callClaudeCode(prompt, conversationId);

    if (!existsSync(dockerfilePath)) {
      throw new Error('Claude Code 未生成 Dockerfile');
    }
  } else {
    // Dockerfile 已存在，让 Claude Code 检查并修复可能的问题
    const prompt = `在 ${buildDir} 目录下有一个之前导出失败的项目。

上次失败原因：${row.error_message || '未知'}

请检查该目录中的文件，特别是 Dockerfile 和 package.json，修复导致构建失败的问题。

常见问题：
- Dockerfile 中使用了 --frozen-lockfile 但没有 lockfile
- package.json 中依赖版本有误
- 缺少必要文件

修复完成后输出 [RETRY_DONE]
不要创建或修改 ${buildDir} 目录之外的任何文件。`;

    await callClaudeCode(prompt, conversationId);
  }

  broadcast({ type: 'export_progress', exportId: id, message: '正在构建 Docker 镜像...' });

  // 清理可能残留的旧容器
  try { execSync(`docker stop ${containerName} 2>/dev/null`); } catch {}
  try { execSync(`docker rm ${containerName} 2>/dev/null`); } catch {}

  await execPromise(`docker build -t ${imageName} "${buildDir}"`, { timeout: 300000 });

  broadcast({ type: 'export_progress', exportId: id, message: '正在启动容器...' });

  let networkName = '';
  try {
    const inspectJson = execSync(`docker inspect ${process.env.CONTROL_CONTAINER_NAME || 'digital-avatar-control'}`, { encoding: 'utf8' });
    networkName = Object.keys(JSON.parse(inspectJson)[0].NetworkSettings.Networks)[0] || '';
  } catch {}
  const networkFlag = networkName ? `--network ${networkName}` : '';
  let envFlags = `-e EXPORT_AUTH_USERNAME=${authUsername} -e EXPORT_AUTH_PASSWORD=${authPassword}`;
  envFlags += ` -e DB_TYPE=${row.db_type || 'sqlite'}`;
  if (row.db_type === 'supabase' && row.supabase_url && row.supabase_key) {
    envFlags += ` -e SUPABASE_URL=${row.supabase_url} -e SUPABASE_ANON_KEY=${row.supabase_key}`;
  }
  if (row.multi_user_auth) {
    envFlags += ` -e MULTI_USER_AUTH=true`;
  }
  await execPromise(`docker run -d --name ${containerName} ${networkFlag} -p ${port}:3001 ${envFlags} --restart unless-stopped ${imageName}`);

  await waitForContainer(containerName, 30000);

  sqliteDb.prepare('UPDATE exported_containers SET status = ?, error_message = NULL, updated_at = datetime(\'now\') WHERE id = ?').run('running', id);
  broadcast({ type: 'export_completed', exportId: id, port, containerName });

  const exportDomain = getExportDomain();
  const accessUrl = exportDomain ? `https://${row.subdomain}.${exportDomain}` : `http://localhost:${port}`;
  await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'assistant',
    content: `导出完成！\n\n- 容器：${containerName}\n- 访问地址：${accessUrl}\n- 用户名：${authUsername}\n- 密码：${authPassword}`
  });
  clearProcessing(conversationId);
  broadcast({ type: 'completed', conversationId });
  console.log(`[Export] 继续导出成功: ${containerName} → ${accessUrl}`);
}
