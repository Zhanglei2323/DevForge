# 独立交付包：构建、启动、升级、回退（预研原型）

这个包里是一个应用（一个项目下的若干应用端）的完整代码和运行它所需的一切：前端源码、后端源码、`Dockerfile`、`docker-compose.yml`。
它不依赖原来的 DevForge 平台：目标服务器上只需要 Docker 和 Docker Compose（v2）。

## 目录内容

```
frontend/            前端源码（只包含这个项目的页面）
server/              后端源码（只挂载这个项目的接口）
server/data/         这个项目的数据文件（没有则目录为空；运行时放在数据卷里）
Dockerfile           构建应用镜像：安装依赖、编译前端
docker-compose.yml   启动：一个应用容器 + 一个数据卷
.env.example         配置模板
PROJECT.txt          这个包包含哪些页面路由
```

## 第一次部署

```bash
# 1. 把整个目录拷到目标服务器（例如通过 scp / rsync over SSH）
rsync -av --exclude .env ./user@target:/opt/my-app/

# 2. 在目标服务器上
ssh user@target
cd /opt/my-app
cp .env.example .env && chmod 600 .env
vi .env                      # 端口、是否启用应用自己的登录

# 3. 构建并启动（需要联网安装 npm 依赖）
docker compose up -d --build

# 4. 确认
docker compose ps            # STATUS 应为 healthy
curl -s http://127.0.0.1:8080/api/app/health
```

对外访问：在 Nginx 里把域名反代到 `127.0.0.1:8080`，HTTPS 证书在 Nginx 这一层配置。
WebSocket 不需要（应用没有长连接）；如果有，按常规加 `Upgrade` 头。

## 升级

```bash
# 在开发机上：用新代码重新导出，构建出新版本的镜像并打上版本标签
IMAGE_TAG=2026-12-20 docker compose build
docker save standalone-app:2026-12-20 | gzip > app-2026-12-20.tar.gz     # 或者推到私有镜像仓库

# 在目标服务器上
docker load < app-2026-12-20.tar.gz
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=2026-12-20/' .env
docker compose up -d          # 只替换应用容器，数据卷不动
docker compose ps && curl -s http://127.0.0.1:8080/api/app/health
```

升级前先备份数据：

```bash
docker run --rm -v my-app_app-data:/data -v "$PWD":/backup alpine tar czf /backup/app-data-$(date +%F).tgz -C /data .
```

（数据卷的名字是 `<项目名>_app-data`，项目名默认是目录名，可用 `docker volume ls` 确认。）

## 回退

只要旧版本的镜像还在，回退就是换回旧标签 —— 不改代码、不动数据：

```bash
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=2026-12-19/' .env
docker compose up -d
```

如果新版本改过数据文件的格式，回退代码后还要把备份的数据恢复回去：

```bash
docker compose down                      # 先停应用，避免写入
docker run --rm -v my-app_app-data:/data -v "$PWD":/backup alpine sh -c 'rm -rf /data/* && tar xzf /backup/app-data-2026-12-19.tgz -C /data'
docker compose up -d
```

## 这个原型没有包含的

- 一键安装脚本、自动备份、日志轮转、监控告警；
- 把镜像推到私有仓库 / 从私有仓库拉取（示例用的是 `docker save` / `docker load`）；
- 数据文件格式变化时的迁移脚本；
- 平台上的"页面访问密码"不会随导出带走：需要访问控制时，在 `.env` 里配置应用自己的登录，或在反向代理层做。
