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

VS Code 的 Remote-SSH 可以在 `forwardPorts` 里填同样的端口。模型与 API Key 不在 `.env` 中配置：保持原始设计，由网页「设置 → 模型配置」管理（TASK-05 起支持多份配置，原来的配置自动迁移为"默认配置"），写入 SQLite 与持久化卷。

从 TASK-05 起，**打开应用的 DEV / PROD 页面不再需要控制台密码**（控制台仍然必须登录）。需要挡住访客时，在控制台给应用单独设置"访问密码"；见下面「TASK-05（DevForge）」一节。

## `.env` 中的安全相关变量

| 变量 | 说明 |
|---|---|
| `AUTH_USERNAME` / `AUTH_PASSWORD` | **控制台**登录鉴权（TASK-05 起不再用于应用页面）。任一为空则控制台不鉴权，`03-up.sh` 会拒绝启动 |
| `INTERNAL_API_TOKEN` | 内部令牌（TASK-05）：应用容器向控制端查询"页面访问密码"时使用，三个容器共用同一个随机值（`openssl rand -hex 32`）。留空时"访问密码"功能不生效，应用页面照常可以直接打开 |
| `APP_AUTH_USERNAME` / `APP_AUTH_PASSWORD` | 可选的**应用级登录**（TASK-05）：设置后打开任何应用页面前要先登录。默认留空 = 不需要登录 |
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
- `tests/server_unit_test.sh`（含 `server_unit_test.mjs`）：服务端单元测试——文本块拼接、任务进程回收、应用验证结果、重启互斥、页面口令不外泄。在 control 镜像的一次性容器里执行，不碰真实数据。
- `tests/stability_test.py`、`tests/fake-claude.sh`：稳定性回归——用 CLI 替身在隔离实例上重现任务取消、遗留进程回收、验证失败、服务停顿等场景，不调用模型。
- `tests/task_flow_test.py`：在正式实例上真实调用模型，串起取消、断线重连、进程回收、并发重启的完整任务流程；修复前后各跑一次做对照。
- `tests/payload_probe.py`：只读探针——历史消息的加载体积、页面口令是否经接口外泄。
- `tests/deploy_verify.sh`：部署核对——运行中的控制容器里是不是测试过的那一份代码。
- `KNOWN-ISSUES.md`：原始项目里已存在的问题，以及 TASK-04B 期间新发现、尚未修改的问题（现象、复现、缓解、最小修复方向）。
- `bin/dkr`：当前会话早于加入 docker 组时，以 docker 组身份执行 docker。
- `bin/resource-monitor.sh`、`bin/oom-watch.sh`：资源采样与 OOM 事件记录。
- `tests/git-secret-scan.py`：提交前扫描 Git 暂存区的敏感信息（先运行 `--selftest`）。
- `tests/regen-check.sh`：验证未入库的构建产物可以由源码重新生成。
- `tests/security_test.py`、`tests/security-lab.sh`、`tests/markdown_xss_test.sh`（含 `markdown_xss_test.mjs`、`frontend_bundle_test.mjs`、`frontend_behavior_test.mjs`、`frontend_harness.mjs`）、`tests/chat_stream_test.py`、`tests/skill_chat_test.py`：安全回归测试，见「安全回归测试」一节。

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
加 `--cleanup` 会在结束后删除测试登记的页面记录和测试会话（先删页面记录再删会话：会话删除后页面记录上的会话 ID 会被清空），并用产品自带的回滚接口把应用代码还原到测试前的提交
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
它依次执行这些脚本：渲染模块、构建产物的登录与设置流程、前端行为（长会话渲染开销、回看历史时的滚动位置、断线重连、执行日志按需加载、图标上传失败提示、收尾阶段中断时的提示），
TASK-05 新增的模型配置与任务中心、版本与发布、可视化编辑、会话管理与项目，以及 TASK-06 新增的品牌与登录、全局布局、对话工作区、
新增页面、主题变量、内嵌页面的沙箱（`frontend_brand_ui_test.mjs`）—— 共 9 个，另加可视化编辑消息协议的纯 node 单测（见「TASK-05」「TASK-06」两节）。
这些脚本在 jsdom 里启动构建出的前端，能证明界面操作走通了、发出了什么请求、渲染出什么 DOM，但不是浏览器测试，页面观感仍需人工确认。

## 稳定性回归测试（TASK-04C）

修复前后的对照用的是同一套脚本和同一套判定标准：把镜像换成修复前的那个再跑一遍，失败的那些行就是这次修复解决的问题。
修复前的镜像保留为 `self-system-control:task-04b`（TASK-04C 之前）和 `self-system-control:task-04c`（TASK-04C 收尾修复之前）。

```bash
# 1. 服务端单元测试：一次性容器，docker 命令换成替身，不碰真实数据
bash deploy/tests/server_unit_test.sh self-system-control:latest

# 2. 隔离实例 + CLI 替身：任务取消、遗留进程回收（含看护进程、两个任务同时运行）、验证失败不显示成完成、
#    收尾阶段中断、服务停顿（不调用模型，十分钟以内）
bash deploy/tests/security-lab.sh start self-system-control:latest deploy/tests/fake-claude.sh
python3 -I -B deploy/tests/stability_test.py --label 修复后 --json deploy/.run/stability-after.json
bash deploy/tests/security-lab.sh stop

# 3. 正式实例 + 真实模型：完整任务流程（约 20 分钟、十几次模型调用；会重启应用容器，并强制结束测试自己的两个模型进程，
#    请在没有人使用系统时运行）
python3 -I -B deploy/tests/task_flow_test.py --label 修复后 --control http://127.0.0.1:42617 --json deploy/.run/task-flow-after.json

# 4. 只读探针：历史消息的加载体积（F6）、页面口令是否经接口外泄（U12）
python3 -I -B deploy/tests/payload_probe.py --label 修复后 --control http://127.0.0.1:42617

# 5. 前端三个脚本（见上一节）；部署之后核对运行中的容器
bash deploy/tests/markdown_xss_test.sh self-system-control:latest
bash deploy/tests/deploy_verify.sh
```

`stability_test.py` 只能在隔离实例上运行（脚本会核对容器标签，并确认它挂载了 CLI 替身、没有挂载 docker.sock）。
CLI 替身按 Claude Code 的实际做法留后台进程：工具命令在一个单独的新会话里执行，命令返回后后台进程就成了孤儿。
正式环境里 CLI 经由镜像自带的 python3 启动器拉起（让它成为"收养孤儿的进程"，任务里启动的进程才认得出来、回收得掉）；
镜像里没有 python3 时退回到直接执行，这时只能回收与 CLI 同会话的进程。
回收时连同这些进程此刻的下级进程一起处理：任务留下的如果是看护进程（`node --watch`、nodemon 这类工具，子进程没了就再拉起一个），
它在收尾期间新拉起的子进程不在跟踪记录里，先把它停住再一并结束，才不会留下孤儿进程。

**收尾阶段的中断（TASK-04C-FINAL）**：模型回复完之后任务还有几步收尾（登记页面、重启并验证应用、提交版本、保存回复）。
这期间点中断不会强行打断正在进行的那一步（已经开始的重启、提交照常做完），界面提示"正在收尾：当前步骤完成后停止"；
任务在下一个可以停下的位置结束，写入一条说明停在了哪一步的系统消息，不保存回复、不显示完成。
应用验证没有通过时，任务显示为"完成（应用验证失败）"，回复下面有一条带原因的系统提示。

`task_flow_test.py` 和 `model_test.py` 一样会真实调用模型：临时对话在结束时删除，后台进程只按测试自己的标记清理，
前后比对应用仓库、临时目录和控制容器的进程列表。`deploy_verify.sh` 把容器里的前端构建产物与
`deploy/.run/dist-sums-final.txt` 逐文件比对，这份清单取自测试过的镜像；重新构建后要用下面的命令重新生成：

```bash
docker run --rm --network none --entrypoint sh self-system-control:latest \
    -c 'cd /app/control/frontend/dist && find . -type f | sort | xargs sha256sum' | cut -c1-16,65- > deploy/.run/dist-sums-final.txt
```
加上 `SS_MARKDOWN_SAMPLE=<回复文件>` 可以把 `chat_stream_test.py` 保存的一条真实回复再渲染一遍。

## TASK-05（DevForge）

### 访问与鉴权的三层

| 层 | 保护什么 | 怎么配置 | 位置 |
|---|---|---|---|
| 控制台登录 | 控制台的全部功能（对话、任务、模型配置、代码回退、发布等高权限操作） | `.env` 的 `AUTH_USERNAME` / `AUTH_PASSWORD` | `control/server/modules/auth.js` |
| 平台页面访问密码 | 打开某个应用的页面（按应用路由单独设置，可随时修改或关闭） | 控制台 → 应用卡片「更多」→ 访问密码；密码以 scrypt 哈希保存，校验在控制端，应用容器经内部接口询问结果 | `control/server/modules/page-access.js`、`app/server/routes/page-access.js` |
| 应用自己的业务鉴权 | 应用里的数据和功能 | 由应用自己实现（账号校验放在后端）；可选的应用级登录见上表 `APP_AUTH_*` | 应用代码 |

- PROD（后端直接返回页面）：受保护的应用在没有有效凭证时返回"需要访问密码"的页面（HTTP 401），表单提交正确密码后签发 HttpOnly、SameSite=Lax 的凭证再进入。
- DEV（页面由 Vite 开发服务器返回）：由应用前端调用 `/api/page-access/status` 做同样的拦截。**DEV 仍然只应在 SSH 隧道 / 可信网络下使用**，这一层拦截不是给 DEV 做安全边界的。
- 页面访问密码只拦"打开页面"：应用自己的接口（`/api/…`）和前端静态资源不在它的范围内，需要保护的数据要靠应用自己的业务鉴权。
- 从 v0.1.1 升级时：升级前**没有**页面内登录的应用，如果当时依靠控制台登录挡住访客，会被标记为"升级后锁定"（HTTP 403，页面说明要到控制台处理），直到给它们设置访问密码或明确关闭保护；自带页面内登录的应用保持原样，不会被锁定。

### 应用端代码的同步（从 v0.1.1 升级时）

应用代码在数据卷 `self-system_app-data` 里（卷根对应仓库的 `app/`），镜像升级**不会**自动覆盖它。全新安装不需要处理（卷为空时由应用容器复制初始代码）；
从 v0.1.1 升级时要把 TASK-05 改动的应用端文件同步进卷，否则"访问密码"和"可视化编辑"在已有应用上不生效：

- 直接复制 8 个文件：`frontend/index.html`、`frontend/src/App.vue`、`frontend/src/cocreate-inspector.js`、`frontend/src/main.js`、`frontend/src/views/HomePage.vue`、
  `server/auth.js`、`server/routes/pwa.js`、`server/routes/page-access.js`（新增）；
- `server/index.js` 只合并三处改动（引入并挂载 `page-access.js`、`trust proxy`），**不要整个覆盖** —— 应用自己的接口登记在这个文件的 `APP ROUTES` 区里；
- 文件属主保持 `1001:1001`；同步完在应用仓库里提交一次（不推送）。

### 回归测试

| 命令 | 验证内容 |
|---|---|
| `bash deploy/tests/task05_server_unit_test.sh [镜像]`（加 `--tree` 测工作区代码） | 服务端单元测试（一次性容器，不碰数据）：数据库扩展的重复执行与回滚语句、模型配置、任务环境、连接测试分类、任务中心、页面访问密码、会话管理、版本与发布 |
| `bash deploy/tests/security-lab.sh start <镜像> deploy/tests/fake-claude.sh` → `python3 -I -B deploy/tests/task05_lab_test.py --label <名称> --json <文件>` → `bash deploy/tests/security-lab.sh stop` | 隔离实例 + CLI 替身（不调用模型）：鉴权边界、命名、项目、多模型配置与密钥脱敏、连接测试、并发任务各用各的密钥、任务中心、页面访问密码、会话搜索与大数据量耗时、版本与回退、发布记录。`SECURITY_LAB_DATA_MB=192` 给灌入测试数据用 |
| `python3 -I -B deploy/tests/task05_real_test.py --label <名称> --json <文件>` | **正式实例 + 真实模型 + 真实 CLI**：迁移结果、接口与 CLI 连接测试、并发任务各用各的密钥（无效密钥的任务不会成功）、换配置后的会话恢复与恢复不了时的提示、DEV/PROD 打开页面不需要控制台密码、访问密码在 PROD / DEV 上的实际拦截、可视化编辑（真实模型改真实代码 + Vite 热更新）、真实发布一次、搜索耗时、清理与密钥不外泄。会在应用里放一个临时页面并让模型修改它，结束时删除；`--skip visual,publish` 可跳过指定部分 |
| `deploy/tests/frontend_*_test.mjs`（由 `markdown_xss_test.sh` 一起执行） | 前端脚本（jsdom，不是浏览器）：新增 `profiles_tasks`（模型配置与任务中心）、`publish`（版本与发布）、`visual_edit`（可视化编辑页面）、`task05_workspace`（会话管理、项目、访问密码弹窗） |

`deploy/tests/security_test.py`、`stability_test.py`、`task_flow_test.py`、`model_test.py` 等原有脚本继续适用，用来确认 TASK-04 的核心与安全修复没有被 TASK-05 破坏。
部署之后核对运行中的容器时，前端产物的清单换成本次镜像的：
`DIST_SUMS=deploy/.run/dist-sums-task05.txt bash deploy/tests/deploy_verify.sh`（清单按上一节的命令从 `self-system-control:latest` 重新生成）。
`selfsystem_test.py` 里关于应用访问的两项按 TASK-05 的新行为判定（不登录能打开页面、控制台账号不能登录应用、访问密码闸门已接入）。

## TASK-06（界面、品牌与交互）

控制台整体换成 DevForge 品牌与 Forge Dark 深色主题：登录页、顶栏（品牌、项目切换、DEV / PROD 入口、用户菜单）、可折叠的左侧导航
（项目、开发对话、任务中心、文件管理、终端与日志、发布与版本；低频的智创、画板收在“更多工具”里）、右侧按需展开的会话上下文。
文件管理、终端与日志原来是“应用”页里的区块，发布与版本原来在设置弹窗里；现在各自是独立页面（`/files`、`/terminal`、`/release`）。
应用端只改了默认品牌：默认标题 `DevForge · DEV` / `DevForge · PROD`、默认 favicon（右下角小圆点区分环境）、默认 PWA 图标与清单默认值；
应用自己设置的标题、图标、主题色优先。访问方式、端口、鉴权与 TASK-05 相同。

### 已有实例升级到 TASK-06 时的两个额外步骤

1. **同步应用端文件。** 与 TASK-05 相同，应用代码在数据卷里，镜像升级不会覆盖它。TASK-06 改了应用端的 11 个文件，要复制进卷
   （卷根对应仓库的 `app/`，应用容器里挂在 `/app`）：`frontend/index.html`、`frontend/src/App.vue`、`frontend/src/main.js`、`server/routes/pwa.js`
   和 `frontend/public/` 下的 `favicon.svg`、`favicon-dev.svg`、`favicon-prod.svg`、`apple-touch-icon.png`、`pwa-192x192.png`、`pwa-512x512.png`、
   `pwa-maskable-512x512.png`。其中 `App.vue`、`main.js`、`pwa.js` 是整文件替换（同步前先确认卷里的这三个文件与上一个检查点一致），
   文件属主保持 `1001:1001`，同步完在应用仓库里提交一次（不推送）。全新安装不需要处理。
2. **更新 Nginx 站点配置（经 Nginx 访问时必须做）。** 控制台会核对请求的来源（KNOWN-ISSUES 第 10 项），浏览器的实时连接握手只带 `Origin`，
   要与“控制台自己的主机名和端口”比较。Nginx 转给控制台的 `Host` 不带端口，所以模板里控制台的 `location /` 新增了
   `proxy_set_header X-Forwarded-Host $http_host;`（原始主机名和端口）。服务器上已安装的站点配置要重新渲染并安装一次才会生效：

   ```bash
   bash deploy/04-nginx-enable.sh --check          # 预检（不需要 root）
   sudo bash deploy/04-nginx-enable.sh             # 渲染模板 → 安装 → nginx -t → reload
   ```

   更新之前经 Nginx（非标准端口）访问时，控制台页面能打开，但实时连接连不上（没有流式输出、终端和实时状态）；这时可以先用 Docker 直连端口。
   使用自己写的反向代理（宝塔等）时，同样要在控制台的 location 里加上这一行。

### 浏览器检查与界面测试

| 命令 | 验证内容 |
|---|---|
| `bash deploy/tests/browser/run.sh <输出目录名> [宽] [高] [--pages …] [--fixtures]` | 真实浏览器里的截图与布局检查（一次性容器里的 Chromium；见 `deploy/tests/browser/README.md`）。`--fixtures` 时接口和实时连接用模拟数据，不改真实数据。每张截图后检查：图标名是否存在、只有图标的按钮是否画出了图标、抽屉式的导航和会话列表有没有打开它们的按钮 |
| `bash deploy/tests/browser/matrix.sh <标签>` | 整套截图矩阵：真实数据 1440 / 1280 / 1920 / 700 / 390 五档宽度，模拟数据 1440 / 1280 / 1920 / 820 / 390 五档宽度，滚动跟随，长对话耗时（约 20 分钟） |
| `SHOT_SCRIPT=brand-check.mjs bash deploy/tests/browser/run.sh <输出目录名>`（带 `SHOT_APP_DEV` / `SHOT_APP_PROD`） | 品牌检查：控制台与应用的默认标题、favicon、PWA 清单；PNG 图标与 Logo 路径逐像素比较；应用自己的图标不被覆盖 |
| `SHOT_SCRIPT=nginx-ws-check.mjs bash deploy/tests/browser/run.sh <输出目录名> --base http://127.0.0.1:8080` | 经 Nginx 访问时真实浏览器的实时连接、靠 Cookie 的写请求是否被来源校验误拒 |
| `python3 -I -B deploy/tests/task06_ui_real_test.py --label <名称> --json <文件>` | **正式实例 + 真实浏览器 + 真实模型**：在界面上真的做一遍登录、文件管理、终端、对话（流式输出、任务执行中切换、中断、断网重连、搜索、归档）、项目、模型连接测试、发布、可视化编辑。测试数据带标记，结束时清理并逐个核对已有数据没有变化；每跑一次会真实发布一次，并在应用仓库里留 2 个提交（可视化编辑的修改与清理，只在本地） |

浏览器检查需要 Playwright 镜像（约 3.6 GB）和 `playwright-core`（第一次运行时自动装到 `deploy/.run/pw/`），都需要联网拉取一次；
`task06_ui_real_test.py` 的写操作只在带测试标记的新建数据上进行，清理时只删“测试开始时不存在、且带标记”的记录。

部署之后核对运行中的容器：`DIST_SUMS=deploy/.run/dist-sums-task06.txt bash deploy/tests/deploy_verify.sh`
（清单按「稳定性回归测试」一节的命令从 `self-system-control:latest` 重新生成）。
回滚点是镜像标签 `:task-05`（控制台、应用开发、应用生产三个镜像都有），见 `reports/TASK-06-UI-ACCEPTANCE.md`。

## Claude Code CLI 版本

`Dockerfile` 把 CLI 固定为 **2.1.350**（TASK-04B 批准；这是本部署已经用真实模型任务验证通过的版本），重新构建镜像不会改变它。
升级步骤：改 `Dockerfile` 里的版本号 → `bash deploy/02-build.sh` → `bash deploy/03-up.sh` →
`docker exec digital-avatar-control claude --version` 确认 → 运行 `deploy/tests/model_test.py` 做模型链路回归。
