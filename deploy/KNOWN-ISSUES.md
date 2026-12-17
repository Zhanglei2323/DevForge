# 已知的上游问题（未修改源码)

以下问题在原始项目中已经存在。v0.1.0-stable 没有改动任何业务源码，这里只做记录；
每一项的修复都涉及被冻结的核心模块（见项目 `CLAUDE.md`），需要单独评估并批准后才能实施。

| # | 问题 | 影响范围 | 当前缓解 |
|---|---|---|---|
| 1 | 未鉴权的 Shell 调试接口 | Docker 直连端口（仅服务器本机可达） | Nginx 代理层返回 403 |
| 2 | 不存在的 `GET /api/auth/*` 请求不应答 | 无功能影响，占用连接直到客户端超时 | 无 |
| 3 | HTTPS 反向代理后登录 Cookie 不带 `Secure` | 公网 HTTPS 部署 | 公网模板把 HTTP 全部跳转到 HTTPS |
| 4 | 模型任务留下的后台进程不会回收 | 控制容器内存只增不减 | 重启控制容器即清除 |
| 5 | 模型任务会改动共享卷里的非目标内容 | 应用生产模式、依赖目录 | 做重大操作前先备份 |
| 6 | Claude Code CLI 版本未固定 | 不同时间构建的镜像行为可能不同 | 需要时在 Dockerfile 里固定版本 |
| 7 | 智谱 provider 使用未固定版本的远程安装脚本 | 仅选择 `provider=zhipu` 时 | 改用「anthropic 兼容接口 + 自定义地址」的配置方式 |

## 1. 未鉴权的 Shell 调试接口

- 位置：`control/server/routes/shell.routes.js`、`control/server/index.js`（`/shell-debug-ws` 的 upgrade 分支）。
- 现象：`/api/shell/debug/register` 无需登录即可把任意 `IP:端口` 登记为“调试机”；`/shell-debug-ws` 无需登录即可握手，
  控制容器随后主动连接被登记的地址并双向转发消息。
- 复现（直连端口）：未登录请求 `GET /api/shell/debug/machines` 返回 200；对 `/shell-debug-ws` 发起 WebSocket 升级返回 101，
  随后因没有已登记的调试机被关闭（code 4003）。
- 影响：控制台网页不使用这些接口（仅桌面壳的远程调试功能使用）。直连端口只监听服务器回环地址，经 SSH 转发的人才能访问。
- 最小修复方向：给上述路由与 upgrade 分支加上与会话校验（`validateSession`）一致的鉴权判断。

## 2. 不存在的 `GET /api/auth/*` 请求不应答

- 位置：`control/server/index.js`，静态前端之后的兜底路由：只对非 `/api/` 路径返回 `index.html`，对 `/api/` 路径既不响应也不返回 404。
- 复现：`curl -m 5 http://127.0.0.1:42617/api/auth/me` 超时无响应（HTTP 000）；而真实接口 `/api/auth/check` 约 3 ms 返回 200。
  已登录的用户请求其他不存在的 `/api/...` 路径同样会挂起。
- 影响：没有功能影响（前端不请求这些路径）；挂起的请求会占用一个连接直到客户端自己超时。
- 最小修复方向：兜底路由中对 `/api/` 路径返回 `404`。

## 3. HTTPS 反向代理后登录 Cookie 不带 `Secure`

- 位置：`control/server/routes/auth.routes.js`、`app/server/auth.js`：用 `req.secure` 决定是否加 `Secure`，而服务端不信任代理传来的 `X-Forwarded-Proto`。
- 影响：经 HTTPS 访问时，Cookie 没有 `Secure` 标记，浏览器在同域的 HTTP 请求里也会携带。功能不受影响。
- 最小修复方向：仅在回环地址上信任代理（`app.set('trust proxy', …)`），或按 `X-Forwarded-Proto` 判断。

## 4. 模型任务留下的后台进程不会回收

- 现象：模型在任务中用 Bash 工具启动的开发服务器，在任务结束后仍在控制容器里运行。实测一次待办事项应用开发任务结束 9 小时后，
  控制容器内仍有它启动的应用后端（`node index.js`）和 Vite 开发服务器（`pnpm dev`），共 7 个进程、约 161 MB 常驻内存，
  监听容器内的 3001 / 5174 端口（未映射到宿主机，只在容器网络内可达）。
- 影响：控制容器长期运行，内存只增不减；这些进程还会占用容器内端口，可能干扰之后的模型任务。重启控制容器即清除。
- 最小修复方向（涉及 Claude Code CLI 驱动机制，属冻结范围）：每次任务结束后清理该次 CLI 子进程留下的进程组。

## 5. 模型任务会改动共享卷里的非目标内容

- 现象：实测中，模型在完成页面需求之外还自行执行了依赖安装和生产构建，改写了共享卷里的 `node_modules/.pnpm-workspace-state-*.json`
  并重新生成了 `frontend/dist/`。应用生产模式直接使用这个目录，所以新构建立即生效。
- 影响：目标页面之外没有文件被删除或改坏（已逐文件比对确认）；但如果某次自行构建失败，生产模式可能无法访问，直到下次成功构建。
- 建议：这类风险由部署侧的备份（`deploy/backup.sh`）兜底；是否限制模型执行构建，属于产品策略，另行决定。

## 6. Claude Code CLI 版本未固定

- 位置：`Dockerfile` 中 `npm install -g … @anthropic-ai/claude-code` 没有写版本号，构建时安装当时的最新版（本次构建为 2.1.350）。
- 影响：不同时间构建的镜像，驱动模型的 CLI 版本可能不同，行为随之变化。
- 最小修复方向：固定版本号。这会改变上游的依赖声明，需要确认目标版本的兼容性后再做。

## 7. 智谱 provider 使用未固定版本的远程安装脚本

- 位置：`control/server/modules/claude.js` 的配置写入逻辑：`provider=zhipu` 时每次启动都从 `cdn.bigmodel.cn` 下载并执行一个安装脚本，
  没有校验和或版本固定。
- 影响：只影响选择 `provider=zhipu` 的配置方式。当前部署使用「anthropic 兼容接口 + 自定义地址」，不经过该脚本。
- 最小修复方向：把脚本内容固定在仓库里，或校验其哈希后再执行。
