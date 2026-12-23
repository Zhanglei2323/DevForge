# syntax=docker/dockerfile:1
FROM node:20-alpine

# 安装必要工具（含编译工具，以支持原生 npm 模块）
RUN apk add --no-cache bash curl dos2unix python3 make g++

# 安装 pnpm（固定到 10.x，与 control 镜像及项目锁文件 lockfileVersion 9.0 保持一致）
RUN --mount=type=cache,target=/root/.npm \
    npm install -g pnpm@10

# CI 模式避免 pnpm 交互提示
ENV CI=true

WORKDIR /opt/app-init

# ---- 复制 package.json 与锁文件（依赖版本由 pnpm-lock.yaml 锁定，见 control 镜像的说明）----
COPY app/server/package.json app/server/pnpm-lock.yaml /opt/app-init/server/
COPY app/frontend/package.json app/frontend/pnpm-lock.yaml /opt/app-init/frontend/

# ---- 安装依赖 ----
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    cd /opt/app-init/server && pnpm install --frozen-lockfile && \
    cd /opt/app-init/frontend && pnpm install --frozen-lockfile

# ---- 复制应用项目源码到备份目录（volume 挂载路径之外） ----
COPY app/server/ /opt/app-init/server/
COPY app/frontend/ /opt/app-init/frontend/

# 启动脚本（放在 volume 挂载路径之外）
COPY app/docker/entrypoint.sh /entrypoint.sh
COPY app/docker/entrypoint-prod.sh /entrypoint-prod.sh
RUN dos2unix /entrypoint.sh && chmod +x /entrypoint.sh && \
    dos2unix /entrypoint-prod.sh && chmod +x /entrypoint-prod.sh

WORKDIR /app

# 端口：3001 应用后端，5174 应用前端
EXPOSE 3001 5174

ENTRYPOINT ["/entrypoint.sh"]
