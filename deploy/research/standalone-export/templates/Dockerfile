# syntax=docker/dockerfile:1
# 独立交付包的应用镜像（预研原型）。
# 与平台的应用镜像不同：前端在"构建镜像时"就编译好，镜像标签就是一个版本 —— 升级 = 换新标签，回退 = 换回旧标签。
# 不依赖控制台：不需要 docker.sock、内部令牌、控制后端地址。
FROM node:20-alpine

# 与平台一致：pnpm 固定到 10.x（锁文件是 lockfileVersion 9.0）
RUN npm install -g pnpm@10
ENV CI=true NODE_ENV=production
WORKDIR /app

# ---- 先装依赖（ package.json 没变时这一层走缓存）----
COPY frontend/package.json frontend/pnpm-lock.yaml* frontend/
COPY server/package.json server/pnpm-lock.yaml* server/
RUN cd /app/frontend && pnpm install --frozen-lockfile && cd /app/server && pnpm install --frozen-lockfile

# ---- 再拷源码并编译前端 ----
COPY frontend/ frontend/
COPY server/ server/
RUN cd /app/frontend && npx vite build

# 应用的数据目录（SQLite / JSON 数据文件）放在卷里，升级、回退都不丢
VOLUME ["/app/server/data"]
EXPOSE 3001
CMD ["node", "server/index.js"]
