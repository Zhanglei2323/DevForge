# 部署脚本

在一台 Ubuntu 24.04 服务器上以 Docker 方式部署 Self-System。按顺序执行；
标 **sudo** 的脚本需要 root，请由管理员在终端中运行并在终端里输入密码（密码不要写入任何文件）。

| 步骤 | 命令 | 作用 | 权限 |
|---|---|---|---|
| 0 | `cp .env.example .env`，填写鉴权 | 本机配置，含密钥，已被 Git 和 Docker 构建上下文排除。密码可用 `openssl rand -base64 18` 生成；保留示例账号会被 `03-up.sh` 拒绝 | — |
| 1 | `sudo bash deploy/01-install-host.sh` | Docker Engine + Compose、Nginx、4 GB Swap、docker 组 | sudo |
| 2 | `bash deploy/02-build.sh` | 串行构建 control / app-dev / app-prod 镜像 | docker 组 |
| 3 | `bash deploy/03-up.sh [--with-prod]` | 按 app-dev → control → app-prod 的顺序启动 | docker 组 |
| 4 | `python3 -I -B deploy/tests/selfsystem_test.py --label 直连 --control http://127.0.0.1:42617 --app http://127.0.0.1:53781` | 冒烟测试 | — |
| 5 | `bash deploy/tests/nginx-dryrun.sh start` | 免 sudo：用私有 Nginx 实例试跑反向代理 | — |
| 6 | `bash deploy/04-nginx-enable.sh --check` | 启用前预检（只读：模板语法、端口占用、服务状态） | — |
| 7 | `sudo bash deploy/04-nginx-enable.sh` | 正式启用系统 Nginx 站点（只监听 127.0.0.1；会先停掉私有实例；`--disable` 停用） | sudo |

## 迁移到新服务器

```bash
git clone <仓库地址> self-system && cd self-system
cp .env.example .env        # 填写鉴权；BIND_HOST=127.0.0.1；GIT_AUTO_PUSH=false
sudo bash deploy/01-install-host.sh
bash deploy/02-build.sh
bash deploy/restore.sh <备份目录>        # 仅迁移时：恢复应用代码、对话数据库、模型配置（必须在启动容器之前）
bash deploy/03-up.sh --with-prod
python3 -I -B deploy/tests/selfsystem_test.py --label 直连 --control http://127.0.0.1:42617 --app http://127.0.0.1:53781 --app-prod http://127.0.0.1:53780 --allow-restart
bash deploy/tests/nginx-dryrun.sh start && bash deploy/tests/nginx-dryrun.sh stop     # 可选：先试跑反向代理
sudo bash deploy/04-nginx-enable.sh
```

全新安装不需要 `restore.sh`：共享卷为空时，`03-up.sh` 会由应用容器复制初始代码。
恢复出的模型配置在数据卷里，网页无需重新填写；`.env` 中的登录账号需要在新服务器上重新填写（或从旧服务器手工复制）。

## 备份与恢复

```bash
bash deploy/backup.sh                       # 四个数据卷 → backups/<时间戳>/
bash deploy/restore.sh backups/<时间戳>      # 恢复到数据卷（容器在运行、或目标卷非空时拒绝；--yes 表示清空后恢复）
```

- 备份不停止容器、不需要 root；任务队列为空时备份最可靠。脚本会校验数据库完整性并打印各表行数。
- 内容：`app-data`（应用代码与内部 Git 仓库）、`control-data`（对话、页面记录、模型配置）、`claude-home`（含 API Key 与会话）、`claude-data`。不含 `.env`。
- 备份含密钥与对话内容：目录 700、文件 600，已被 Git 忽略；异地保存用 scp/rsync over SSH，不要放进仓库或公开存储。
- 服务器到期前，把 `backups/` 整个目录和 `.env` 复制到服务器之外。

## 访问方式

容器端口和 Nginx 端口都只监听服务器本机的回环地址，在自己的电脑上经 SSH 端口转发访问：

```bash
# 经 Nginx（推荐）：控制台 http://127.0.0.1:8080，应用 http://127.0.0.1:8081，应用(生产) http://127.0.0.1:8082
ssh -N -L 8080:127.0.0.1:8080 -L 8081:127.0.0.1:8081 -L 8082:127.0.0.1:8082 <用户>@<服务器>
# Docker 直连（排障用）：控制台 http://127.0.0.1:42617，应用 http://127.0.0.1:53781，应用(生产) http://127.0.0.1:53780
ssh -N -L 42617:127.0.0.1:42617 -L 53781:127.0.0.1:53781 -L 53780:127.0.0.1:53780 <用户>@<服务器>
```

VS Code 的 Remote-SSH 可以在 `forwardPorts` 里填同样的端口。模型与 API Key 不在 `.env` 中配置：保持原始设计，由网页「设置 → Claude Code」管理，写入 SQLite 与持久化卷。

## `.env` 中的安全相关变量

| 变量 | 说明 |
|---|---|
| `AUTH_USERNAME` / `AUTH_PASSWORD` | 登录鉴权。任一为空则整个系统不鉴权，`03-up.sh` 会拒绝启动 |
| `BIND_HOST` | 宿主机监听地址。经 Nginx 或 SSH 端口转发访问时设为 `127.0.0.1`（默认 `0.0.0.0`） |
| `GIT_AUTO_PUSH` / `GIT_REMOTE_URL` | 应用代码内部仓库的自动推送。建议 `false` 且不填远程地址 |
| `NGINX_CONTROL_PORT` / `NGINX_APP_DEV_PORT` / `NGINX_APP_PROD_PORT` | 反向代理监听端口，默认 8080 / 8081 / 8082 |

## 反向代理的两种模式

| 模式 | 模板 | 监听 | 适用 |
|---|---|---|---|
| 回环 | `nginx/self-system.conf`（由 `nginx/render.sh` 渲染） | `127.0.0.1:8080/8081/8082` | 测试与日常使用，外部访问经 SSH 端口转发；Docker 直连端口同时保留 |
| 公网 | `nginx/public-sites.conf.example` | `80/443`，按域名分流 | 对外开放；原生 Nginx 或宝塔面板，步骤见文件末尾 |

两种模式都在代理层拦截了未登录的 Shell 调试接口（`/shell-debug-ws`、`/api/shell/debug/register`、`heartbeat`、`machines`），
并隐藏 Nginx 版本号与后端的 `X-Powered-By` 响应头。
代理规则没有覆盖 `/api/shell/debug/bridge.js`；自 TASK-04B 起这些接口与调试中继在后端也要求登录（未登录返回 401），
代理层的拦截只是多一层防护。
回环模式下还会把 `/api/config` 返回的应用预览地址改写为 Nginx 端口，使 iframe 预览也经过代理；
公网模式改为直接设置 `.env` 的 `APP_EXTERNAL_URL`。

## 其他文件

- `nginx/render.sh`：渲染站点模板（试跑与正式启用共用同一份渲染逻辑）。
- `backup.sh` / `restore.sh`：数据卷的备份与恢复（迁移、重大操作前留底）。
- `tests/nginx_checks.py`：Nginx 专项检查（根路径 WebSocket 长连接、HMR、调试接口拦截、缓存头、上传体积、iframe、版本与框架标识、延迟）。
- `tests/model_test.py`：模型链路对照测试（对话、流式输出、工具调用、会话恢复、创建与修改应用），同一组任务分别走直连与 Nginx。
- `KNOWN-ISSUES.md`：原始项目里已存在的问题，以及 TASK-04B 期间新发现、尚未修改的问题（现象、复现、缓解、最小修复方向）。
- `bin/dkr`：当前会话早于加入 docker 组时，以 docker 组身份执行 docker。
- `bin/resource-monitor.sh`、`bin/oom-watch.sh`：资源采样与 OOM 事件记录。
- `tests/git-secret-scan.py`：提交前扫描 Git 暂存区的敏感信息（先运行 `--selftest`）。
- `tests/regen-check.sh`：验证未入库的构建产物可以由源码重新生成。
- `tests/security_test.py`、`tests/security-lab.sh`、`tests/markdown_xss_test.sh`（含 `markdown_xss_test.mjs`、`frontend_bundle_test.mjs`）、`tests/chat_stream_test.py`、`tests/skill_chat_test.py`：安全回归测试，见「安全回归测试」一节。

`selfsystem_test.py` 支持 `--non-disruptive`：不创建数据、不改动文件、不重启容器，适合有人在用系统时验证代理路径。
运行期产生的日志与 PID 写在 `deploy/.run/`，已被 Git 忽略。

## 模型链路对照测试

会真实调用模型并创建一个测试应用，请在没有人使用系统时运行。先预检（只读），再依次走直连与 Nginx：

```bash
python3 -I -B deploy/tests/model_test.py --precheck --control http://127.0.0.1:42617 --app http://127.0.0.1:53781
python3 -I -B deploy/tests/model_test.py --label direct --control http://127.0.0.1:42617 --app http://127.0.0.1:53781
python3 -I -B deploy/tests/model_test.py --label nginx  --control http://127.0.0.1:8080  --app http://127.0.0.1:8081
```

两次输出的最后一行 `METRICS` 是各项耗时，直接对比即可。默认保留测试会话与测试应用以便在网页中查看；
加 `--cleanup` 会在结束后删除测试会话与页面记录，并用产品自带的回滚接口把应用代码还原到测试前的提交
（仅当测试开始时工作区干净、且测试期间的提交全部由测试产生时才还原），这样第二次运行与第一次的初始状态一致。
不加 `--cleanup` 时，第二次运行的初始代码里会多出第一次生成的测试页面，模型的产出会受它影响。

不调用模型的 Nginx 专项检查（WebSocket 长连接、热更新握手、调试接口拦截、缓存头、上传体积、iframe、延迟等）：

```bash
python3 -I -B deploy/tests/nginx_checks.py --nginx http://127.0.0.1:8080 --direct http://127.0.0.1:42617 --nginx-app http://127.0.0.1:8081 --nginx-prod http://127.0.0.1:8082
```

## 安全回归测试（TASK-04B）

| 命令 | 验证内容 |
|---|---|
| `python3 -I -B deploy/tests/security_test.py`（用法见下） | 接口层：登录、密钥脱敏、路径边界、调试接口鉴权、文件管理命令注入，以及正常功能不受影响 |
| `bash deploy/tests/markdown_xss_test.sh` | 模型输出的渲染安全，分两步（都在 control 镜像里执行）：① 应用自己的渲染模块——攻击写法被消毒、正常写法输出不变；② 构建出的前端——在 jsdom 里启动界面，走一遍登录（成功 / 密码错误）、设置弹窗（读取脱敏后的密钥、不改密钥保存、输入新密钥保存）、对话页的渲染（一条带攻击写法的回复和一条流式输出），检查界面发出的请求和渲染出的 DOM。这不是浏览器测试，页面观感仍需人工确认 |
| `python3 -I -B deploy/tests/chat_stream_test.py --label 直连 --control http://127.0.0.1:42617` | 真实调用一次模型：发送 → 流式输出 → 完成 → 落库；结束后删除临时对话并核对没有留下改动 |
| `python3 -I -B deploy/tests/skill_chat_test.py --label 直连 --control http://127.0.0.1:42617` | 真实调用一次模型：经接口创建一个临时 Skill，发起带该 Skill 的对话，核对提示词文件和回复里都有 Skill 的内容；结束后删除临时对话和临时 Skill 并核对没有留下改动 |

`security_test.py` 有两种跑法。涉及创建、覆盖、删除文件的用例只允许在隔离实例上执行，
脚本会核对容器标签并确认它没有挂载 docker.sock，对正式实例自动只跑不改动的用例：

```bash
# 1. 隔离实例（全部用例）：独立的 control 容器，数据在内存卷里，使用随机测试账号，不挂载 docker.sock
bash deploy/tests/security-lab.sh start self-system-control:latest
python3 -I -B deploy/tests/security_test.py --label 隔离实例 --control http://127.0.0.1:42690 \
    --env-file deploy/.run/security-lab.env --lab-container self-system-security-lab
bash deploy/tests/security-lab.sh stop

# 2. 正式实例：直连；加 --app-files 会验证文件管理接口（在应用根目录建一个随机名测试目录并清理）
python3 -I -B deploy/tests/security_test.py --label 直连 --control http://127.0.0.1:42617 \
    --app-files --control-container digital-avatar-control
#    经 Nginx：URL 路径段里的 ../ 编码会被 Nginx 规范化，相关用例只在直连时验证，这里显示为 SKIP
python3 -I -B deploy/tests/security_test.py --label Nginx --control http://127.0.0.1:8080 \
    --via-proxy --app-files --control-container digital-avatar-control
```

四个脚本都以退出码表示失败数；`security_test.py --json <文件>`、`chat_stream_test.py --json <文件>`、`skill_chat_test.py --json <文件>` 另存结果。
`markdown_xss_test.sh` 首次运行会把测试专用的 jsdom 装到 `deploy/.run/test-deps/`（不进入项目依赖和镜像）。
加上 `SS_MARKDOWN_SAMPLE=<回复文件>` 可以把 `chat_stream_test.py` 保存的一条真实回复再渲染一遍。

## Claude Code CLI 版本

`Dockerfile` 把 CLI 固定为 **2.1.350**（TASK-04B 批准；这是本部署已经用真实模型任务验证通过的版本），重新构建镜像不会改变它。
升级步骤：改 `Dockerfile` 里的版本号 → `bash deploy/02-build.sh` → `bash deploy/03-up.sh` →
`docker exec digital-avatar-control claude --version` 确认 → 运行 `deploy/tests/model_test.py` 做模型链路回归。
