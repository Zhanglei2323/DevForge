# 部署脚本

在一台 Ubuntu 24.04 服务器上以 Docker 方式部署 DevForge。

**一般不需要手动走下面的步骤**：仓库根目录的 `bash install.sh` 会按顺序完成第 0–3 步（生成 `.env`、按需调用第 1 步、构建、启动、
验证登录），安装中断后重复执行就是修复；**已经在运行的实例换版本用 `deploy/release.sh`**（见下一节）；卸载用 `deploy/uninstall.sh`。下面是每个脚本各自的说明，供手动部署、排障和启用公网访问时查阅。
标 **sudo** 的脚本需要 root，请由管理员在终端中运行并在终端里输入密码（密码不要写入任何文件）。

> **关于镜像名**：下文的示例命令里出现的镜像名写作 `self-system-control:…`，那是本项目研发服务器上的项目名（`COMPOSE_PROJECT_NAME=self-system`）。
> 在你自己的安装里，镜像名是 `<COMPOSE_PROJECT_NAME>-control`（全新安装默认是 `devforge-control`）。测试脚本不带镜像参数时，
> 会按安装目录里的 `.env` 自动取这个名称，所以这些脚本在自己的安装上直接执行即可。

| 步骤 | 命令 | 作用 | 权限 |
|---|---|---|---|
| 0 | `cp .env.example .env`，填写管理员账号、密码和内部令牌（`install.sh` 会自动生成） | 本机配置，含密钥，已被 Git 和 Docker 构建上下文排除。密码可用 `openssl rand -base64 18` 生成；账号或密码留空、或保留示例值，会被 `03-up.sh` 拒绝 | — |
| 1 | `sudo bash deploy/01-install-host.sh` | Docker Engine + Compose、Nginx、4 GB Swap、docker 组 | sudo |
| 2 | `bash deploy/02-build.sh` | 串行构建 control / app-dev / app-prod 镜像 | docker 组 |
| 3 | `bash deploy/03-up.sh [--with-prod]` | 按 app-dev → control → app-prod 的顺序启动 | docker 组 |
| 4 | `python3 -I -B deploy/tests/selfsystem_test.py --label 直连 --control http://127.0.0.1:42617 --app http://127.0.0.1:53781` | 冒烟测试 | — |
| 5 | `bash deploy/tests/nginx-dryrun.sh start` | 免 sudo：用私有 Nginx 实例试跑反向代理 | — |
| 6 | `bash deploy/04-nginx-enable.sh --check` | 启用前预检（只读：模板语法、端口占用、服务状态） | — |
| 7 | `sudo bash deploy/04-nginx-enable.sh` | 正式启用系统 Nginx 站点（只监听 127.0.0.1；会先停掉私有实例；`--disable` 停用） | sudo |

## 升级已安装的实例：安全发布与回滚

给已经在运行的实例换版本时用 `deploy/release.sh`，在安装目录里执行。`install.sh` 重复执行仍然可用（安装中断后重试、修复），
但它把构建结果直接盖到 `latest` 上，切换之前不做健康检查：

```bash
bash deploy/release.sh <提交号>                 # 发布这个提交：可以写分支名、HEAD；只用已经提交的内容
bash deploy/release.sh status                  # 现在运行的是哪个镜像、有哪些发布和回滚点
bash deploy/release.sh rollback <发布编号>      # 回到这次发布之前的版本
```

它按下面的顺序做，任何一步没有通过，线上都保持原来的服务：

1. 把提交用 `git archive` 导出到 `deploy/.run/releases/<发布编号>/src/`，在那里构建：不带未提交的改动，不带 `.env`，不在线上正在使用的目录里构建。
2. 构建出的镜像先另起名字（`candidate-<发布编号>`），线上的 `latest` 这时不动。
3. 健康检查：用候选镜像另起临时容器（不挂线上的数据卷、不挂 docker.sock）。控制台要能启动、登录页能打开、用临时账号能登录并读到
   需要登录的接口；应用镜像要能把开发环境跑起来（复制模板、安装依赖、前端和后端都有响应），生产入口要能完成前端构建、
   以生产模式启动、页面能打开。应用镜像的两个入口各起一个临时容器，依次检查，检查完一个就清掉一个（不同时占内存）。
4. 给线上正在使用的镜像各打一个回滚点（`rollback-<发布编号>`）。
5. 切换：先确认控制台里没有正在执行或排队的 AI 任务、没有发布在进行（重建控制台容器会打断它们）：有就等，最多等 10 分钟
   （环境变量 `DEVFORGE_IDLE_WAIT` 改秒数），超时就不切换，候选镜像留着，空闲后用 `--images` 直接发布。然后把候选镜像改成
   `latest`，按 app-dev → control → app-prod 的顺序重建之前在运行的服务（镜像没有变的不重建），等每一个都就绪，确认生产环境的
   页面能打开，再用 `.env` 里的管理员账号实际登录一次。
6. 切换之后有服务没有就绪，或者切换之前能打开的生产页面打不开：自动回到回滚点，等它就绪，如实报告。

回滚（自动的和手动的）用安装目录里现在的 `docker-compose.yml` 重建容器，不是这次发布的提交里那一份；回滚只换回镜像。

它不删除任何镜像、回滚点、数据卷、备份和安装目录里的文件；不改 `.env` 和 Nginx；日志里没有密钥。没有发布成功时只清掉这一次自己建的
临时容器、临时数据卷和候选镜像的标签（加 `--keep-candidate` 可以把候选镜像留下来排查，构建日志始终保留）。

- 发布不会改动安装目录里的文件。发布成功后，部署的提交号记在 `deploy/.run/releases/CURRENT`；之后再在这个目录里执行 `install.sh`，
  它会核对这个目录检出的提交是否包含最近一次发布的那一个：不包含就拒绝（否则会把线上换回旧版本）；记录里没有提交号（见下一条）时也拒绝，
  因为没法判断会不会降级。确实要按当前检出的内容重建，加 `--allow-other-commit`。
- 安装目录不是 Git 仓库，或者要发布别的检出里的提交：`DEVFORGE_SOURCE_REPO=<仓库路径> bash deploy/release.sh <提交>`。
  安装目录不是 Git 检出时，`install.sh` 没有办法核对版本（它不知道自己是不是旧版本），所以之后**不要**在这样的目录里执行
  `install.sh`：换版本一律用 `release.sh`。
- 已经有构建好的镜像（在别的机器上构建好再导入的、以前某次发布留下的）：`bash deploy/release.sh --images <control 镜像> <app 镜像>`。
  加 `--commit <提交号>` 说明这两个镜像是从哪个提交构建的，它会记进发布记录，`install.sh` 的防降级检查要用它。没给 `--commit` 时，
  两个镜像带的要是同一次发布留下的 `candidate-<发布编号>` / `release-<发布编号>` 标签，就沿用那次发布记下的提交；其余情况记成“-”，
  之后再在这个目录里执行 `install.sh` 要加 `--allow-other-commit`。
- “线上正在运行的是哪个镜像”按内容判断（平台清单的摘要），不按 `docker images` 里的镜像 ID：同一份内容每构建一次镜像 ID 都会变。
  内容没有变化的服务在切换时不会被重建；回滚点标签打在一份内容相同、现在还存在的镜像上。
- 内存紧张的机器可以加 `--skip-app-check` 跳过应用镜像的健康检查（控制台的检查仍然做）。
- 控制台已经没法正常使用、里面的任务结束不了的时候，发布可以加 `--ignore-running-tasks`：不等控制台空闲，正在执行的任务会被打断
  （脚本会提示）。除此之外没有绕过“等控制台空闲”的办法。
- 回滚（`rollback`）是紧急操作：控制台里有任务在执行也照做，只提示这些任务会被打断。只有切换过线上的发布才能回滚；
  没有通过健康检查、或者因为控制台一直忙而没有切换的发布，线上本来就是发布之前的版本，回滚会拒绝。
- 发布之前生产环境的页面就打不开（与镜像无关）：发布不会因此判失败，会提示“切换之前就是这样”。应用的生产入口
  （`app/docker/entrypoint-prod.sh`）在前端构建失败时会沿用上一次构建成功的 `dist`，所以代码卷里的前端有一处语法错误并不会让页面打不开，
  只是线上暂时还是上一次的页面（容器日志里写着“沿用上一次构建成功的前端”）；从来没有构建成功过时页面才会打不开。
- 升级不会改动应用代码卷里的模板文件；平台一侧的应用端文件有变化时，按下面「应用端代码的同步」手动同步一次。
- 每次构建都会给 Docker 的构建缓存增加一些占用（完全命中缓存时很小；改动到安装依赖之前的步骤时，一次可能多出 2 GB 左右）。
  发布结束时会打印构建缓存现在的占用；磁盘紧张时用 `docker builder prune` 清理，不影响已经构建好的镜像和回滚点。

回归测试：`deploy/tests/release_unit_test.sh`（几处安全判断的单测，不需要 Docker；健康检查的临时容器用一个假的 docker 测）；
`deploy/tests/release_test.sh`（对着一个可以随便折腾的实例跑，例如隔离沙盒；健康检查通不过、应用镜像两个入口的健康检查、
安装目录不是 Git 检出时的发布、切换失败自动回滚、来回回滚、重复安装、前端构建失败时沿用上一次的页面等 26 组场景，见脚本开头的说明）。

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
| 公网 | `nginx/self-system-public.conf`（由 `nginx/render-public.sh` 渲染，`05-public-https-enable.sh` 启用） | `80/443`，按三个域名分流 | 正式上线：HTTPS 证书、自动续期、控制台登录后访问开发环境，见下面「公网访问」一节。旧的 `nginx/public-sites.conf.example` 只是示例，不再推荐 |

两种模式并存：回环站点与公网站点各自独立，互不影响。

两种模式都在代理层拦截了未登录的 Shell 调试接口（`/shell-debug-ws`、`/api/shell/debug/register`、`heartbeat`、`machines`），
并隐藏 Nginx 版本号与后端的 `X-Powered-By` 响应头。
代理规则没有覆盖 `/api/shell/debug/bridge.js`；自 TASK-04B 起这些接口与调试中继在后端也要求登录（未登录返回 401），
代理层的拦截只是多一层防护。
回环模式会把 `/api/config` 返回的应用预览地址改写为 Nginx 端口；公网模式把这两个地址改写为正式域名
（`https://<开发环境域名>`、`https://<生产环境域名>`）。两种改写都在代理层完成，`.env` 的 `APP_EXTERNAL_URL` 保持回环地址不变，
所以 SSH 转发访问与公网访问可以并存，改域名也不需要重建容器。

## 其他文件

- `nginx/render.sh`：渲染站点模板（试跑与正式启用共用同一份渲染逻辑）。
- `backup.sh` / `restore.sh`：数据卷的备份与恢复（迁移、重大操作前留底）。
- `uninstall.sh`：卸载。默认只删除容器并保留数据卷；`--images` 连镜像一起删；`--purge` 连数据卷一起删（要输入项目名确认）。
- `tests/fresh_install_test.py`：全新安装功能验证——对刚装好、没有数据的实例，从登录、配置模型、创建项目，到执行 AI 任务、发布、回退走一遍。
- `tests/via_domain.py`：让现有的回归脚本经正式域名运行（自动带上开发环境的授权）。
- `tests/envget_test.sh`：`bin/envget.sh` 的回归测试（各脚本读取 `.env` 时如何处理行内注释与引号），不依赖 Docker。
- `tests/nginx_checks.py`：Nginx 专项检查（根路径 WebSocket 长连接、HMR、调试接口拦截、缓存头、上传体积、iframe、版本与框架标识、延迟）。
- `tests/model_test.py`：模型链路对照测试（对话、流式输出、工具调用、会话恢复、创建与修改应用），同一组任务分别走直连与 Nginx。
- `tests/server_unit_test.sh`（含 `server_unit_test.mjs`）：服务端单元测试——文本块拼接、任务进程回收、应用验证结果、重启互斥、页面口令不外泄。在 control 镜像的一次性容器里执行，不碰真实数据。
- `tests/version_rollback_test.mjs`（由 `markdown_xss_test.sh` 一起执行）：版本管理的单元测试——整体回退（在临时 Git 仓库 + 内存里的“应用登记”上跑：还原 / 移除文件、同步登记、不碰业务数据 / 密钥 / 配置、任何一步失败都回到回退之前）、版本记录的存取、回退与“彻底删除应用”的互斥、工作区指纹、只提交指定路径。不联网、不调用模型。
- `tests/app_purge_test.sh`（含 `app_purge_test.mjs`）：**彻底删除应用**的集成测试——在一次性容器里（代码目录和数据目录都是临时文件系统，不联网）直接调用控制服务里的删除模块，把“只有前端的页面”“带后端接口和业务数据的页面”“确认信息不对”三种情况走完，核对磁盘、Git、数据库三处的结果（TASK-12-FINAL；已知问题第 104 项）。
- `tests/stability_test.py`、`tests/fake-claude.sh`：稳定性回归——用 CLI 替身在隔离实例上重现任务取消、遗留进程回收、验证失败、服务停顿等场景，不调用模型。
- `tests/task_flow_test.py`：在正式实例上真实调用模型，串起取消、断线重连、进程回收、并发重启的完整任务流程；修复前后各跑一次做对照。
- `tests/payload_probe.py`：只读探针——历史消息的加载体积、页面口令是否经接口外泄。
- `tests/deploy_verify.sh`：部署核对——运行中的控制容器里是不是测试过的那一份代码。
- `KNOWN-ISSUES.md`：原始项目里已存在的问题，以及 TASK-04B 期间新发现、尚未修改的问题（现象、复现、缓解、最小修复方向）。
- `bin/dkr`：当前会话早于加入 docker 组时，以 docker 组身份执行 docker。
- `bin/resource-monitor.sh`、`bin/oom-watch.sh`：资源采样与 OOM 事件记录。
- `tests/git-secret-scan.py`：提交前扫描敏感信息：`index` 暂存区、`head` 当前提交、`history` 全部分支与标签可达的历史（先运行 `--selftest`）。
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
| `bash deploy/tests/task05_server_unit_test.sh [镜像]`（加 `--tree` 测工作区代码） | 服务端单元测试（一次性容器，不碰数据）：数据库扩展的重复执行与回滚语句、模型配置、任务环境、连接测试分类、任务中心、页面访问密码、会话管理、版本与发布、版本回退在正式环境里的接线（真实数据库 + 临时代码仓库 + 路由：影响范围与确认、登记同步、恢复点、记录文件、与任务 / 发布 / 彻底删除的互斥） |
| `deploy/tests/version_rollback_test.mjs`（由 `markdown_xss_test.sh` 第 17 个脚本一起执行） | 版本管理的单元测试（一次性容器，不联网、不调用模型）：整体回退引擎在临时 Git 仓库上的全部步骤与失败恢复、文件与目录互换位置、应用登记的撤销与补回、做到一半时服务退出的提示、版本记录、互斥、工作区指纹（任务有没有真的改动代码）、只提交指定路径 |
| `bash deploy/tests/app_purge_test.sh [镜像]` | 彻底删除应用的集成测试（一次性容器，不联网，不调用模型）：直接调用 `control/server/modules/app-removal.js` 的删除模块，核对只删了这个应用独占的文件、路由与后端登记已改写、控制台里的登记已删除、代码仓库里多了一个“删除应用”的提交、业务数据文件按勾选与否处理、确认信息不对时什么都不动（TASK-12-FINAL） |
| `deploy/tests/openai_compat_test.mjs`（由 `markdown_xss_test.sh` 第 15 个脚本一起执行） | “OpenAI 兼容接口”的协议转换（一次性容器，不联网）：请求与应答两个方向的转换、工具调用与结果配对、各家服务“写法”被拒绝后的调整与记住，以及用回环 HTTP 跑协议转换网关本身（鉴权、流式 / 非流式、客户端中断、上游中途断线后继续可用） |
| `bash deploy/tests/openai_compat_cli_test.sh [镜像]`（由 `markdown_xss_test.sh` 第 16 个脚本一起执行；`HARNESS_ERRORS=1` 再加上会重试的 429 / 500 / 503） | 镜像里**真实的 Claude Code CLI** → 协议转换网关 → 假的 OpenAI 兼容服务（一次性容器，不联网、不调用模型）：CLI 的真实请求经转换后上游收到的内容、CLI 执行工具并把结果带进下一轮、用量、上游 401 / 400 / 403 / 404 时 CLI 多快结束与显示的原因、密钥不出现在输出里 |
| `DEVFORGE_TEST_OPENAI_BASE_URL=… DEVFORGE_TEST_OPENAI_MODEL=… DEVFORGE_TEST_API_KEY=… bash deploy/tests/openai_compat_real_test.sh [镜像]` | **真实 CLI + 真实的 OpenAI 兼容服务**（会调用模型，两次 CLI 调用）：纯文字回复一次、工具调用往返一次。密钥只从环境变量读，不输出、不落盘 |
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

## 公网访问（TASK-08：域名 + HTTPS）

三个域名都指向本机，各自的访问要求：

| 入口 | 域名（`.env`） | 访问要求 |
|---|---|---|
| 控制台 | `PUBLIC_DOMAIN_CONTROL` | 控制台账号密码登录（原有鉴权不变） |
| 开发环境 | `PUBLIC_DOMAIN_APP_DEV` | 需要控制台登录；从控制台打开时自动授权，不用再输密码 |
| 生产环境 | `PUBLIC_DOMAIN_APP_PROD` | 公开；应用按自己的需要设置登录。后端接口没有鉴权的应用（目前是 `/todo-list`）单独要求控制台登录 |

启用与维护（都需要 sudo，在服务器终端里输入密码）：

```bash
bash deploy/05-public-https-enable.sh --check            # 只读预检
sudo bash deploy/05-public-https-enable.sh               # 安装 Certbot → 申请证书 → 安装站点 → nginx -t → 平滑重载 → 续期模拟测试
sudo bash deploy/05-public-https-enable.sh --reapply     # 模板或 .env 里的域名、端口更新后重新套用站点（不碰证书）；同时输出验收信息与日志副本
sudo bash deploy/05-public-https-enable.sh --logs        # 把 Nginx 日志另存到 deploy/.run/ 供普通用户查看
sudo bash deploy/05-public-https-enable.sh --disable     # 回滚：停用公网站点（回环站点、SSH 转发不受影响；证书保留）
```

- 证书：三个域名共用一张 Let's Encrypt 证书（`/etc/letsencrypt/live/<控制台域名>/`），Certbot 每天检查两次、到期前 30 天内续期，
  续期后自动重载 Nginx（`/etc/letsencrypt/renewal-hooks/deploy/nginx-reload.sh`）。HTTP 只保留 `/.well-known/acme-challenge/`，其余 301 到 HTTPS。
- 只允许 TLS 1.2 / 1.3；不发 HSTS；未知域名和直接用 IP 访问会被直接断开，不会落到控制台或内部服务上。
- Docker 端口（42617、53780–53783）仍然只监听 127.0.0.1。Nginx 站点里 `Host`、`X-Forwarded-*` 全部写死，客户端带来的会被覆盖。
- 控制台登录 Cookie 经 HTTPS 访问时由 Nginx 补上 `Secure`（`proxy_cookie_flags`）；登录接口按来源 IP 限速（每分钟 10 次，突发 6 次）。
- 改了站点模板或 `.env` 里的域名、端口之后，执行 `--reapply`：先把当前的站点文件备份到 `backups/task08-public-https-<时间>/`，再重新渲染、
  `nginx -t`、平滑重载；新配置没有通过 `nginx -t` 时自动换回原来那一份。重新执行不带参数的启用命令也可以（证书还有效时不会重新申请）。
- 站点里某个 `location` 自己写了 `proxy_hide_header` 或 `proxy_set_header` 之后，就不再继承站点级的同名指令，需要的要在这个 `location` 里重复写
  （`/assets/` 两处就是为了改缓存头而重写了 `proxy_hide_header` 的例子）。
- 申请证书之前脚本会逐层核对，哪一层失败就报哪一层，并给出 HTTP 状态码、curl 退出码和原因：
  ① 重载后等 80 端口真正开始监听（重载是异步的）；② 本机回环自检——连 127.0.0.1、Host 分别用三个域名取验证文件；
  ③ 经公网地址自测——从本机连自己的公网 IP（云网络不一定允许，不通过时会询问是否继续）；④ 先用 Let's Encrypt 测试环境做一次真实的
  HTTP-01 验证（不占正式证书的失败次数）；⑤ 正式申请。前四层任何一层失败都不会申请正式证书。
  自检或测试环境验证失败时，只含验证路径的 HTTP 配置会保留，方便用浏览器核对；用 `--disable` 撤掉。

**开发环境怎么做到“登录控制台后自动授权”**（实现在 `control/server/modules/dev-access.js`、`routes/dev-access.routes.js`，挂在 `routes/page-access.routes.js` 上；没有改动原有的鉴权代码和 WebSocket 协议）：

1. 未授权地访问开发环境（或 `/todo-list`）→ Nginx 把请求 302 到 `https://<控制台>/__devforge/entry-dev/<原路径>`（`/todo-list` 是 `entry-prod`），原路径和查询串都带着。
2. 控制台已登录 → 签发一个 60 秒内有效、只能用一次的令牌，302 到 `https://<应用域名>/__devforge/auth/<原路径>?devforge_token=…`；未登录 → 回到控制台首页（登录页）。
3. 应用域名核对令牌，发一个 HttpOnly、Secure、不带 Domain 的 Cookie（`devforge_access`，只属于这个主机名），302 回原路径。
4. 之后每个请求（包括 Vite HMR 的 WebSocket 握手）由 Nginx 用 `auth_request` 调控制台的 `/__devforge/check` 核对这个 Cookie。

所以控制台的登录 Cookie 从不发给应用；应用主机名上的授权最长 12 小时，并且只在签发它的那次控制台登录有效期间有用（退出登录、登录过期、控制服务重启后自动失效，再访问时会重新走上面的跳转）。开发环境和生产环境上的授权互相不能通用。从控制台里点开应用、或在画板 / 可视化编辑的 iframe 里加载应用，都会自动完成这几跳。

这类应用要补上后端鉴权之后，把 `deploy/nginx/self-system-public.conf` 里对应的 `location` 段删掉、重新执行启用命令即可对公开放。

免 sudo 的验证工具：

```bash
bash deploy/tests/nginx-public-dryrun.sh start     # 用同一个模板起一个私有实例（18080 / 18443，自签证书）
python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1 --insecure --https-port 18443 --http-port 18080
bash deploy/tests/nginx-public-dryrun.sh stop
bash deploy/tests/dev_access_unit_test.sh          # 授权模块的单元测试（control 镜像的一次性容器里）
# 正式上线后（专项检查：跳转、证书、鉴权、授权流程、长连接、登录限速、可视化编辑的 iframe 与页面资源）：
python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1            # 经本机的 Nginx
python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to <服务器公网 IP>       # 经公网地址（延迟数字含公网往返）
# 现有的回归脚本经正式域名运行（脚本会自动带上开发环境的授权；放最后会让本机登录在一分钟内被限速）：
python3 -I -B deploy/tests/via_domain.py deploy/tests/selfsystem_test.py --label 公网域名 \
    --control https://console.example.com --app https://dev.example.com --app-prod https://app.example.com   # 换成 .env 里的域名
python3 -I -B deploy/tests/via_domain.py deploy/tests/security_test.py --control https://console.example.com --via-proxy
python3 -I -B deploy/tests/history_resume_test.py --label 公网域名 --control https://console.example.com   # 多轮会话与刷新后恢复（真实模型；临时对话，测完即删）
```

经 Nginx 运行 `security_test.py` 时，URL 路径段里的越界写法会被 Nginx 规范化，这些用例按设计只在直连时验证（`--via-proxy` 会标为跳过）；
“控制台账号不能用来登录应用”“页面访问密码在 DEV / PROD 上生效”的实测在 `task05_real_test.py` 的 `access` 部分（用一条临时页面记录，测完即删），
可以用 `--skip migrated,apitest,clitest,isolation,resume,boundary,visual,publish,search,cleanup` 只跑这一部分，并把它经 `via_domain.py` 运行。

控制镜像要带上这两个新文件才具备授权接口（镜像里没有时启用脚本会拒绝启用公网站点）。已有实例升级时，在上一版镜像之上叠加文件即可，不需要完整重建：

```bash
# 1) 先给上一版打回滚标签，再构建、切换
docker tag self-system-control:latest self-system-control:<上一版标签>
#    构建上下文只放 Dockerfile 和 control/server 下的三个文件（COPY --chown=claude:claude ...），FROM 上一版标签
docker build -t self-system-control:task-08 <上下文目录> && docker tag self-system-control:task-08 self-system-control:latest
docker compose --env-file .env up -d --no-build control      # 会重启控制服务（约 15 秒），进行中的任务会被打断
```

## Claude Code CLI 版本

`Dockerfile` 把 CLI 固定为 **2.1.350**（TASK-04B 批准；这是本部署已经用真实模型任务验证通过的版本），重新构建镜像不会改变它。
升级步骤：改 `Dockerfile` 里的版本号 → `bash deploy/02-build.sh` → `bash deploy/03-up.sh` →
`docker exec digital-avatar-control claude --version` 确认 → 运行 `deploy/tests/model_test.py` 做模型链路回归。
