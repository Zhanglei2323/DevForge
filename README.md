<div align="center">

<img src="docs/images/logo.svg" alt="DevForge" width="88" height="88">

# DevForge

### 开发万物并实时预览

**从一个想法，到一个真正可以运行的应用。**

[![Ubuntu 24.04](https://img.shields.io/badge/Ubuntu-24.04-E95420?logo=ubuntu&logoColor=white)](docs/DEPLOY.md)
[![Docker](https://img.shields.io/badge/Docker-Required-2496ED?logo=docker&logoColor=white)](docs/DEPLOY.md)
[![Node.js](https://img.shields.io/badge/Node.js-20-5FA04E?logo=nodedotjs&logoColor=white)](#系统架构)
[![Vue.js](https://img.shields.io/badge/Vue.js-3-4FC08D?logo=vuedotjs&logoColor=white)](#系统架构)

**[English](README_EN.md) | 简体中文**

[是什么](#devforge-是什么) · [核心功能](#核心功能) · [系统架构](#系统架构) · [环境要求](#环境要求) · [快速开始](#快速开始) · [模型配置](#模型配置) · [第一个应用](#第一个应用) · [版本管理与应用删除](#版本管理与应用删除) · [域名与 HTTPS](#域名与-https) · [运维命令](#常用运维命令) · [常见问题](#常见问题) · [安全说明](#安全说明)

</div>

---

## DevForge 是什么

**DevForge 是一个 AI 驱动的应用开发平台，通过自然语言即可完成应用开发、可视化编辑、实时预览、版本管理及生产发布。**

从一个想法，到一个真正可以运行的应用。

DevForge 可以部署在自己的服务器上：你用自然语言描述需求，AI 负责写代码、安装依赖、启动服务；你在旁边看实时预览，不满意就继续说，满意就发布。

它解决的是这样一类问题：

- 有一个应用的想法，但不想（或不会）从零搭工程、配环境、写前后端；
- 用通用 AI 聊天工具写代码，还得自己把代码搬进项目、装依赖、跑起来、看到效果；
- 改到一半想退回上一个能用的版本，却没有现成的版本管理。

DevForge 把这几件事放在同一个界面里：**对话 → 代码 → 实时预览 → 版本 → 发布**。

适合谁：

- 想快速做出内部工具、活动页、数据面板、个人应用的人；
- 会写一点代码，希望 AI 打底、自己再精修的开发者。

## 核心功能

| 功能 | 说明 |
|---|---|
| AI 对话式开发 | 在对话里描述需求，AI（Claude Code CLI）直接在应用代码里工作：写文件、装依赖、运行命令，过程实时显示 |
| 自然语言生成应用 | 从一句话开始生成页面与后端接口，新页面自动登记到应用列表 |
| 项目管理 | 按项目组织应用，项目下可以有多个会话 |
| 多会话管理 | 同一个项目可以开多个会话并行讨论不同需求；支持搜索、置顶、归档 |
| 多模型配置 | 保存多份模型配置（接口地址、密钥、模型名、附加参数），按需切换，每个会话可以单独选用。支持 Anthropic 兼容接口，也支持 OpenAI 兼容接口（各家网关、中转、本地的 Ollama / LM Studio 等） |
| 模型连接测试 | 保存前后都能测试：一次是直接请求接口，一次是用 Claude Code CLI 真实调用 |
| 全局任务中心 | 所有会话里正在执行、排队的任务集中查看和取消 |
| 实时预览与热更新 | 开发环境（DEV）保存即生效，AI 每改一处都能马上看到 |
| 可视化编辑 | 在应用页面里点选元素、写下要求，AI 修改对应的真实代码 |
| 项目文件管理 | 浏览和编辑应用代码卷里的文件、上传、下载 |
| 终端与日志 | 查看应用与控制台的实时日志，在应用容器里打开终端 |
| Git 版本管理与回退 | AI 每次真正改动了代码都会自动提交一个版本（没有改动就不产生版本）；可以搜索提交历史、整体回退到某一版，回退前自动留恢复点 |
| 发布历史 | 每次发布都有记录：基于哪个提交、是否成功、失败原因 |
| DEV / PROD 环境隔离 | 开发环境运行源码，生产环境运行构建后的版本，互不影响 |
| 应用发布 | 一键把当前版本构建并发布到生产环境 |
| 删除应用 | 两种方式：只移除控制台里的登记（代码不动），或者连同这个应用独占的代码一起彻底删除（先看影响范围，再确认；业务数据默认不删） |
| 应用访问权限 | 控制台账号密码登录；可以给单个应用设置访问密码；也可以给整个应用再加一层登录 |
| Skills | 用 Markdown 写的能力说明，AI 开发时会参考；在设置里管理 |

> 没有做的事：DevForge 不提供应用代码的在线托管（代码在你自己的服务器上），也不替你的应用实现业务级的登录与权限——AI 写出来的应用接口默认没有鉴权，需要在使用时明确要求 AI 加上，或者用平台提供的访问密码挡在前面。

## 系统架构

```mermaid
flowchart LR
    U[浏览器] -->|HTTP / WebSocket| N[Nginx<br/>可选：域名 + HTTPS]
    N --> C
    U -.SSH 端口转发.-> C

    subgraph host[你的服务器 · Docker]
        C[控制台容器 control<br/>Vue 3 前端 · Express 接口 · SQLite]
        E[AI 执行引擎<br/>Claude Code CLI]
        D[应用容器 · 开发环境 DEV<br/>Vite + 热更新]
        P[应用容器 · 生产环境 PROD<br/>构建后的静态文件 + 接口]
        V[(共享代码卷<br/>应用代码 + 版本库)]
        S[(控制台数据卷<br/>对话 · 项目 · 配置)]
        C --> E
        E -->|读写代码| V
        C -->|发布：构建| P
        C -->|Docker API 管理容器| D
        C -->|Docker API 管理容器| P
        V --- D
        V --- P
        C --- S
    end

    E -->|调用模型| M[模型服务<br/>Anthropic 兼容接口等]
    D -->|内部接口| C
    P -->|内部接口| C
```

- **控制台**：页面、接口、实时通信（WebSocket）、任务队列、版本管理和发布都在这里；数据存在自带的 SQLite 里，不需要外部数据库。
- **AI 执行引擎**：控制台容器里预装了 Claude Code CLI，由控制台按你配置的模型启动它去改代码。
- **DEV 与 PROD**：两个应用容器共用同一个代码卷。DEV 直接运行源码（改了就生效），PROD 在每次发布时重新构建。
- **Nginx**：可选。不用域名时通过 SSH 端口转发直接访问；要用域名和 HTTPS 时由 Nginx 反向代理。

## 环境要求

| 项目 | 最低 | 推荐 | 说明 |
|---|---|---|---|
| 操作系统 | Ubuntu 24.04 | Ubuntu 24.04 LTS | 只在 Ubuntu 24.04 上做过完整验证；其他 Ubuntu / Debian 版本未验证 |
| CPU 架构 | x86_64 | x86_64 | 只在 x86_64 上构建并实测过；ARM64 没有构建过，也没有实测，安装脚本遇到 ARM64 会给出提醒 |
| CPU | 2 核 | 4 核 | |
| 内存 | 2 GB + 4 GB Swap | 4 GB 及以上 | 实测 2 核 / 1.6 GB 内存 + 4 GB Swap 可以完成安装并正常运行，但构建镜像时内存基本用满 |
| 磁盘 | 12 GB 可用 | 40 GB | 首次安装从零构建，一次完整构建实测占用约 9.3 GB（镜像 4.6 GB + 构建缓存）；之后再次执行安装脚本（镜像已存在）只需 3 GB 可用；应用代码和数据还会继续增长 |
| Docker | Docker Engine（含 BuildKit） | 最新稳定版 | 实测 Docker 29.10.2 |
| Docker Compose | v2 插件（`docker compose` 命令） | 最新稳定版 | 实测 v5.8.1 |
| 网络 | 构建时能访问 Docker Hub、Ubuntu 软件源、NodeSource、npm 仓库；运行时能访问模型服务 | | 国内服务器拉取缓慢时见「常见问题」 |
| 模型服务 | 兼容 Anthropic Messages API（`/v1/messages`）或 OpenAI Chat Completions API（`/v1/chat/completions`）、并支持工具调用的模型服务 | | 见「模型配置」 |

没有 sudo 权限、内存不足（物理内存小于 1.5 GB，或内存较小时 Swap 不足 3 GB）、或磁盘可用空间不足（首次安装 12 GB，镜像已存在后再次执行 3 GB）时，安装脚本会停下并说明原因。

## 快速开始

在一台全新的 Ubuntu 24.04 服务器上，用有 sudo 权限的账号（或 root）执行：

```bash
# 1. 克隆仓库
git clone https://github.com/Zhanglei2323/DevForge.git
cd DevForge

# 2. 一键安装（首次需要几分钟到十几分钟，主要是构建镜像）
bash install.sh
```

安装过程中会提示输入 sudo 密码（用来安装 Docker、配置 Swap 和 Nginx）和管理员密码。安装完成后服务只监听服务器的 `127.0.0.1`。

在自己的电脑上建立端口转发（保持这个窗口开着）：

```bash
ssh -N -L 42617:127.0.0.1:42617 -L 53781:127.0.0.1:53781 -L 53780:127.0.0.1:53780 用户名@服务器地址
```

然后在浏览器里打开 <http://127.0.0.1:42617>，用刚才设置的管理员账号登录。

> 也可以用 IP 直接访问：把安装目录里 `.env`（安装时生成，不在 Git 仓库里）的 `BIND_HOST` 改成 `0.0.0.0`，再执行 `bash deploy/03-up.sh --with-prod`。这样开发环境也会对外暴露，只建议在可信网络里这样做。要长期使用，请按[域名与 HTTPS](docs/DEPLOY.md)配置。

`install.sh` 可以重复执行：已存在的 `.env` 和数据不会被改动；它适用于安装中断后重试。用 `deploy/release.sh` 发布过之后，这个目录检出的提交不包含线上最近一次发布的提交时，`install.sh` 会拒绝重新构建（那会把线上换回旧版本；确实要这样做加 `--allow-other-commit`）。实例已经在运行时要换版本，用 `bash deploy/release.sh <提交号>`（见下面「日常运维」里的更新版本）。全部参数见 `bash install.sh --help`。

## 模型配置

安装时不需要配置模型，控制台可以照常启动；在配置好模型之前不能执行开发任务。

### 在控制台里配置（推荐）

打开 **设置 → 模型配置**，点「新增配置」，填写：

| 字段 | 说明 |
|---|---|
| 名称 | 自己看的名字 |
| 提供方 | 决定鉴权方式和默认接口地址（见下表） |
| 接口地址 | 模型服务的 Base URL。Anthropic 兼容接口：以 `/v1` 的上一级结尾，例如 `https://open.bigmodel.cn/api/anthropic`；OpenAI 兼容接口：填到 `/v1` 这一级，例如 `https://api.openai.com/v1` |
| API Key | 模型服务的密钥，只保存在你自己的服务器上。选「OpenAI 兼容接口」连接本地服务（Ollama、LM Studio 等）时可以留空 |
| 模型 | 模型名称，例如 `glm-5.3-flash` |
| 其他参数 | 可选，附加给 CLI 的环境变量 |

保存后点「测试接口」和「测试 CLI」确认可用，再点「设为默认」。

| 提供方 | 接口地址 | 鉴权 | 本次发布是否实测 |
|---|---|---|---|
| Anthropic 兼容接口 | 自己填写 | `x-api-key` | **已实测**：智谱 `https://open.bigmodel.cn/api/anthropic` + `glm-5.3-flash` |
| OpenAI 兼容接口 | 自己填写，留空用 `https://api.openai.com/v1` | Bearer | **已实测**：智谱的 OpenAI 兼容接口 + `glm-5.3`（其他服务未实测） |
| 通义千问 Qwen（Coding Plan） | 固定 `https://coding.dashscope.aliyuncs.com/apps/anthropic` | Bearer | 未实测（沿用上游实现） |
| MiniMax | 固定 `https://api.minimaxi.com/anthropic` | Bearer | 未实测（沿用上游实现） |
| 智谱 GLM（官方安装脚本） | 由脚本配置 | — | 未实测（沿用上游实现） |
| 代理模式（安装脚本） | 自己填写 | 代理密钥 | 未实测（沿用上游实现） |

任何兼容 Anthropic Messages API 的服务都可以选「Anthropic 兼容接口」接入；只提供 OpenAI Chat Completions 格式（`/v1/chat/completions`）的服务——各家网关、中转，以及本地的 Ollama、LM Studio、vLLM——选「OpenAI 兼容接口」。

「OpenAI 兼容接口」的工作方式：Claude Code 只会说 Anthropic 协议，所以控制台在容器内部把 CLI 的请求转换成 OpenAI 格式再转发到你填的接口地址（转换服务只监听容器内的 `127.0.0.1`，不对外；上游地址只取自已保存的模型配置）。使用时要知道的几点：

- 模型必须支持工具调用（function calling），否则无法执行开发任务。
- 模型的思考过程（`reasoning_content`）不会显示；思考强度（effort）也不会传给上游。
- 不同服务的参数写法有差异。接口地址少写了 `/v1`、`max_tokens` 的名称或上限不被接受、不支持 `stream_options` / `temperature` 这类情况，控制台会在这一次请求里调整后重试，并记住这家服务的写法；其他原因的拒绝会把上游的原话显示出来。
- 模型的上下文窗口如果比 Claude 小，建议在「其他参数」里设置 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`（CLI 按这个值决定何时压缩上下文）。

### 也可以写进 `.env`

安装前在 `.env` 里预置一个模型（见 `.env.example` 里「模型服务」一段）。控制台里保存过模型配置后，以控制台里的为准。

### Claude Code CLI 的角色

- AI 开发任务由 **Claude Code CLI** 执行，它预装在控制台镜像里（固定为 2.1.350），不需要你另外安装或登录。
- 控制台把你配置的接口地址和密钥写进 CLI 的运行环境，所以不需要 Anthropic 官方账号，也不走订阅登录。
- 兼容性取决于模型服务：必须是 Anthropic Messages API 兼容接口（或通过「OpenAI 兼容接口」接入的 OpenAI Chat Completions 兼容接口），并且模型要支持工具调用（function calling）。不同模型写代码的质量差异很大。
- CLI 版本固定，是因为版本变化会改变模型的工具行为。升级方法见 `Dockerfile` 里的注释。

## 第一个应用

1. **登录控制台**：打开 <http://127.0.0.1:42617>，输入管理员账号。
2. **配置模型**：打开「设置 → 模型配置」，按上一节新增一份配置，两项测试都通过后设为默认。
3. **创建项目**：在首页点「新建项目」，起一个名字。
4. **输入开发需求**：进入项目，在这个项目下新建对话，例如输入：

   > 做一个极简的记账页面：可以添加一笔支出并显示列表和合计，页面要能在手机上正常显示。

5. **AI 生成应用**：右侧会实时显示 AI 的执行过程。完成后，新页面会出现在应用列表里。
6. **查看效果**：在应用列表里打开这个页面的 DEV 版本，就是当前代码的实时效果。
7. **修改应用**：继续在对话里说需求；或者在「可视化编辑」里打开页面，点选元素直接提要求。
8. **发布到 PROD**：打开「发布与版本」，点发布。DevForge 会构建当前代码并发布到生产环境。
9. **查看发布历史**：同一页面上能看到每次发布基于哪个提交、是否成功。
10. **查看版本、回退**：AI 每次真正改动了代码，DevForge 都会自动提交一个版本。想退回某个版本，在「发布与版本」的提交历史里点「整体回退」，先看影响范围再确认（详见下一节）。
11. **删除应用**：在应用列表里删除应用时可以选「仅移除控制台登记」或「彻底删除」（详见下一节）。

## 版本管理与应用删除

所有应用共用一个代码仓库。下面是 DevForge 替你管理这个仓库的方式。

**什么时候产生版本**

- AI 任务结束时，如果代码真的变了（新建、修改、删除文件，改后端接口，改数据库结构，一次改多个文件），DevForge 自动提交一个版本；代码没变的任务（只是回答问题、只读了文件）不产生版本。
- 每个版本记一份版本记录：它来自哪条对话、哪个项目，当时控制台里登记了哪些应用。
- 彻底删除应用、整体回退也各留下一次提交。
- 应用运行时写进代码目录的数据（例如 `server/data/` 下的文件）、上传文件、`.env`、密钥不会被当成“代码变化”；回退时它们保持现状，不会被旧版本覆盖。

**整体回退**

在「发布与版本」里对某个版本点「整体回退」：

1. 先显示影响范围：会还原哪些文件、移除哪些文件（目标版本之后新增的）、哪些应用的登记会撤销或补回、哪些内容保持不动。
2. 确认后执行：先自动保存没提交的改动并留一个**恢复点**，再把代码恢复成目标版本，应用登记跟着代码走（目标版本里已经没有的页面从列表里消失，代码里有而列表里没有的补回来）。
3. 任何一步出错，都会恢复成回退之前的样子；也可以随时回退到恢复点。

回退针对**整个代码仓库**，会影响所有应用，不只是某一个项目的。它只管代码和登记，不动业务数据；数据库结构随代码恢复，但数据库里的数据不恢复。回退之后开发环境会重启，生产环境要重新发布才更新。

**删除应用**

在应用列表里删除一个应用时，有两种方式：

| 方式 | 做什么 | 适合 |
|---|---|---|
| 仅移除控制台登记 | 只把它从应用列表里去掉，代码保持原样 | 页面还要留着、只是不想让它出现在列表里 |
| 彻底删除 | 先显示影响范围：会删除哪些文件和接口、哪些内容会保留；确认后删除**只属于这个应用**的代码（从它的路由入口沿着引用关系找出来的），并提交一个版本 | 这个应用不要了 |

彻底删除是保守的：凡是证明不了“只属于这个应用”的文件（共享的组件、动态引用的文件、静态资源）都不会删，分析不可靠时会拒绝并说明原因，这时仍然可以只移除登记。业务数据默认不删，要删需要在确认时单独勾选。删除出错时代码会恢复成删除前的样子。

## 域名与 HTTPS

不配置域名也能完整使用（SSH 端口转发）。要用域名对外提供访问：

1. 把三个域名解析到服务器，例如 `console.example.com`、`dev.example.com`、`app.example.com`。
2. 在 `.env` 里填写 `PUBLIC_DOMAIN_CONTROL`、`PUBLIC_DOMAIN_APP_DEV`、`PUBLIC_DOMAIN_APP_PROD`，并把 `APP_EXTERNAL_URL`、`APP_PROD_EXTERNAL_URL` 改成对应的 `https://` 地址。
3. 执行 `sudo bash deploy/05-public-https-enable.sh`，自动申请 Let's Encrypt 证书、配置自动续期和 Nginx 站点。

完整说明、访问权限规则和排错方法见 [docs/DEPLOY.md](docs/DEPLOY.md)。

## 常用运维命令

以下命令都在仓库目录里执行。需要 Docker 权限（`docker` 组或 sudo）。

```bash
# 启动（按依赖顺序：应用开发环境 → 控制台 → 应用生产环境）
bash deploy/03-up.sh --with-prod

# 停止 / 重启（数据在数据卷里，不受影响）
docker compose --env-file .env stop
docker compose --env-file .env restart

# 查看状态
docker compose --env-file .env ps

# 查看日志（control / app-dev / app-prod）
docker compose --env-file .env logs -f --tail=100 control

# 更新版本：实例已经在运行时用安全发布。在独立的目录里构建，健康检查通过后才切换；切换后有问题自动回滚
git pull
bash deploy/release.sh HEAD            # 发布刚拉下来的提交
bash deploy/release.sh status          # 现在运行的是哪个镜像、有哪些发布和回滚点
bash deploy/release.sh rollback <发布编号>   # 回到这次发布之前的版本

# 备份数据（对话、项目、应用代码与版本历史、模型配置）；备份里有密钥，注意保管
bash deploy/backup.sh backups/$(date +%Y%m%d)

# 恢复备份（只能在容器启动之前执行；--yes 会清空目标数据卷里现有的数据）
bash deploy/restore.sh backups/<备份目录>
```

升级需要的资源：`release.sh` 要求可用磁盘不少于 8 GB（新镜像和线上正在用的镜像同时留着）；构建新镜像期间内存会比较紧张，机器内存小时挑没人使用的时候升级。

更新说明：平台（控制台和镜像）随更新一起升级；你已有的应用代码不会被安装脚本改动。如果新版本修改了 `app/` 目录下平台一侧的文件（应用后端的通用接口），已有实例需要手动同步一次，方法见 [deploy/README.md](deploy/README.md)。

**卸载**（三种方式都会保留仓库目录和 `.env`）：

```bash
bash deploy/uninstall.sh             # 停止并删除容器；保留数据卷，重新执行 install.sh 可恢复
bash deploy/uninstall.sh --images    # 同上，并删除镜像（释放约 5 GB）
bash deploy/uninstall.sh --purge     # 危险：连同数据卷一起删除，所有对话、应用代码和版本历史都无法恢复
```

`--purge` 执行时要求输入项目名确认。执行前想留一份：`bash deploy/backup.sh <目录>`。

## 项目目录结构

```
DevForge/
├── install.sh              一键安装（安装中断后可以重复执行；升级已安装的实例用 deploy/release.sh）
├── docker-compose.yml      三个容器的定义
├── Dockerfile              控制台镜像
├── .env.example            本机配置示例（安装脚本用它生成 .env）
├── app/                    应用的初始代码（AI 在它的基础上开发）
│   ├── frontend/           Vue 3 + Vite
│   ├── server/             Express 后端
│   └── docker/             应用容器的启动脚本
│   └── Dockerfile          应用镜像
├── control/                控制台
│   ├── frontend/           Vue 3 界面
│   └── server/             接口、任务队列、版本管理、发布、模型配置
├── deploy/                 部署与运维脚本
│   ├── 01-install-host.sh  … 05-public-https-enable.sh（install.sh 会按需调用）
│   ├── backup.sh / restore.sh / uninstall.sh
│   ├── nginx/              Nginx 站点模板
│   └── tests/              部署验证与回归脚本
├── docs/                   文档
└── website/                项目主页（静态站点，不参与安装）
```

运行时的数据不在仓库里，而在 Docker 数据卷中：

| 数据卷 | 内容 |
|---|---|
| `<项目名>_app-data` | 应用代码、应用自己的 Git 版本库、应用产生的数据 |
| `<项目名>_control-data` | SQLite 数据库：对话、项目、应用记录、发布记录、模型配置 |
| `<项目名>_claude-home` | AI 执行引擎的配置（含模型密钥）与会话 |
| `<项目名>_claude-data` | AI 执行引擎的运行数据 |

## 常见问题

**安装脚本一开始就停下了**
看停在哪一步：磁盘可用空间不足（首次安装需要 12 GB）、物理内存不足 1.5 GB、Swap 不够，都会给出具体数值。修复后直接重新执行 `bash install.sh`。

镜像已经装好、只是磁盘紧张时，可以加 `--skip-build` 跳过构建直接启动（需要 1.5 GB 可用）。

**没有 sudo 权限**
安装 Docker、配置 Swap 和 Nginx 需要 root。请让管理员先执行 `sudo bash deploy/01-install-host.sh`，再由普通用户执行 `bash install.sh`。

**构建镜像时拉取失败或非常慢（国内服务器）**
构建需要访问 Docker Hub、Ubuntu 软件源、NodeSource 和 npm 仓库。先给 Docker 配置镜像加速（编辑 `/etc/docker/daemon.json` 的 `registry-mirrors`，然后 `sudo systemctl restart docker`），再重新执行 `bash install.sh`。构建日志在 `deploy/.run/build-<服务名>.log`。

**提示端口被占用**
`42617`、`53781`、`53783`、`53780` 中至少一个已被其他程序使用。按提示修改 `.env` 里对应的大写变量，重新执行安装脚本。

**执行 `docker` 命令提示 permission denied**
当前用户不在 `docker` 组。执行 `sudo usermod -aG docker $USER` 后**重新登录**。仓库里的脚本会自动以 docker 组的身份执行，不受这个影响。

**模型调用失败**
在「设置 → 模型配置」里依次点「测试接口」「测试 CLI」，结果会说明是密钥无效、模型不存在、地址不通还是超时。两项都通过仍失败时，查看控制台日志：`docker compose --env-file .env logs --tail=100 control`。

**页面能打开，但 AI 对话没有实时输出（WebSocket 连不上）**
经 Nginx 等反向代理访问时，必须转发 `Upgrade` 和 `Connection` 头；仓库自带的 Nginx 模板已经配置好，自己写代理配置时请对照 `deploy/nginx/` 下的模板。直接用 SSH 端口转发访问不会遇到这个问题。

**内存不足，任务或构建被中断**
2 GB 以下内存的机器必须有 Swap（安装脚本会检查）。可以降低 `deploy/03-up.sh` 启动生产环境时的构建压力：任务排队时不要同时发布。条件允许时升级到 4 GB 内存。

**配置了域名，但证书申请失败**
`05-public-https-enable.sh` 会分层自检并说明是哪一层的问题：本机 Nginx、公网可达性、防火墙，还是 Let's Encrypt 验证。三个域名必须都已解析到这台服务器，80 端口必须能从公网访问。

**忘记了管理员密码**
编辑服务器上的 `.env`，修改 `AUTH_PASSWORD`，然后执行 `bash deploy/03-up.sh --with-prod`。

## 安全说明

DevForge 让 AI 在你的服务器上执行命令，请按下面的要点部署。

- **控制台登录是唯一的边界。** 控制台容器挂载了 Docker Socket（等同 root 权限），谁能登录控制台，谁就能在这台服务器上执行任意命令。使用强密码，不要把 `42617` 端口直接开放到公网；需要远程访问时用 SSH 端口转发，或按 [docs/DEPLOY.md](docs/DEPLOY.md) 配置域名 + HTTPS。
- **AI 的执行权限。** AI 以容器内的非 root 用户运行，并跳过了逐条确认。它能读写应用代码、安装依赖、运行命令。不要在承载重要业务的服务器上运行不受信任的需求。
- **开发环境会暴露源码。** DEV 是 Vite 开发服务器，直接提供源码和调试接口。用域名访问时，公网入口默认要求先登录控制台。
- **应用接口默认没有鉴权。** AI 写出的应用如果包含数据接口，要让 AI 加上登录与权限校验；在它补上之前，用「应用访问密码」或 `.env` 里的应用级登录（`APP_AUTH_*`）挡在前面。公网入口对自带的示例应用 `/todo-list` 已经这样做。
- **保护密钥。** `.env`（管理员密码、内部令牌）、`claude-home` 数据卷（模型密钥）和 `deploy/backup.sh` 生成的备份都含敏感信息：权限保持最小，不要提交到 Git，不要经明文通道传输。

