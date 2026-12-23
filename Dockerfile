# syntax=docker/dockerfile:1
FROM ubuntu:24.04

# 避免 apt 交互提示
ENV DEBIAN_FRONTEND=noninteractive

# 安装 Node.js 20 和必要工具
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends \
    nodejs \
    git \
    bash \
    openssh-client \
    python3 \
    make \
    g++ \
    jq \
    iproute2 \
    lsof \
    unzip \
    p7zip-full \
    locales \
    && rm -rf /var/lib/apt/lists/*

# 安装 Docker CLI
RUN curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /usr/share/keyrings/docker-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/docker-archive-keyring.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list && \
    apt-get update && apt-get install -y --no-install-recommends docker-ce-cli && \
    rm -rf /var/lib/apt/lists/*

# 安装 GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list && \
    apt-get update && apt-get install -y --no-install-recommends gh && \
    rm -rf /var/lib/apt/lists/*

# UTF-8 locale 支持（含中文）
RUN sed -i 's/# en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && \
    sed -i 's/# zh_CN.UTF-8/zh_CN.UTF-8/' /etc/locale.gen && \
    locale-gen
ENV LANG=en_US.UTF-8
ENV LC_ALL=en_US.UTF-8

# 安装 pnpm、serve（静态文件服务）、Claude Code CLI
# pnpm 固定到 10.x：项目通过 package.json 的 pnpm.onlyBuiltDependencies 批准原生模块构建，
# pnpm 11+ 不再读取该字段并把被忽略的构建脚本视为错误（ERR_PNPM_IGNORED_BUILDS），会导致安装失败
# Claude Code CLI 固定为已在本部署实际验证通过的版本：CLI 版本变化会改变模型的工具行为。
# 升级方法：改下面的版本号 → bash deploy/02-build.sh 重新构建 → bash deploy/03-up.sh 重建 control 容器
# → docker exec digital-avatar-control claude --version 确认 → 运行 deploy/tests/model_test.py 做模型链路回归
RUN --mount=type=cache,target=/root/.npm \
    npm install -g pnpm@10 serve @anthropic-ai/claude-code@2.1.350

# 创建非 root 用户（--dangerously-skip-permissions 不允许 root）
RUN useradd -m -d /home/claude -s /bin/bash claude

# CI 模式避免 pnpm 交互提示
ENV CI=true

WORKDIR /app

# ---- 复制控制项目的 package.json 与锁文件（这两类文件没变时，下面一层依赖安装直接用缓存）----
# 依赖版本由 pnpm-lock.yaml 锁定：--frozen-lockfile 下锁文件与 package.json 对不上会直接报错，而不是悄悄装别的版本
COPY control/server/package.json control/server/pnpm-lock.yaml /app/control/server/
COPY control/frontend/package.json control/frontend/pnpm-lock.yaml /app/control/frontend/

# ---- 预下载 node-gyp 所需的 Node.js headers ----
RUN npx node-gyp install

# ---- 安装控制项目依赖 ----
RUN cd /app/control/server && pnpm install --frozen-lockfile && \
    cd /app/control/frontend && pnpm install --frozen-lockfile

# ---- 复制控制项目源码 ----
COPY control/ /app/control/
COPY .env* /app/

# 构建控制前端
WORKDIR /app/control/frontend
RUN pnpm run build

WORKDIR /app

# 环境变量
ENV NODE_ENV=production

# Claude Code 配置（通过 docker-compose 覆盖，优先级从高到低）
# 模式零：Anthropic 官方 API
ENV ANTHROPIC_API_KEY=
# 模式一：智谱 GLM5
ENV ZHIPU_API_KEY=
# 模式二：MiniMax
ENV MINIMAX_API_KEY=
# 模式三：通义千问 Coding Plan
ENV QWEN_API_KEY=
# 模式四：代理模式
ENV CLAUDE_CODE_URL=
ENV CLAUDE_CODE_KEY=
# Claude Code 模型名称（可选，默认 opus）
ENV CLAUDE_MODEL=

# 应用容器名称
ENV APP_CONTAINER_NAME=digital-avatar-app

# 端口：3000 控制服务（API + WebSocket + 静态前端）
EXPOSE 3000

# 启动脚本
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod +x /app/entrypoint.sh

# 在构建阶段将 /app 所有权交给 claude 用户，避免 entrypoint 中 chown -R 导致启动缓慢
RUN chown -R claude:claude /app

ENTRYPOINT ["/app/entrypoint.sh"]
