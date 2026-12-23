#!/usr/bin/env bash
# =============================================================================
#  串行构建 DevForge 镜像
#
#  用法：bash deploy/02-build.sh            # 依次构建 control → app-dev → app-prod
#
#  control 镜像包含两套 pnpm install、前端构建和原生模块编译，内存占用较高；
#  为避免多个构建任务同时争用内存，这里始终一个服务构建完再构建下一个
#  （app-prod 与 app-dev 使用同一个 Dockerfile 和构建上下文，第二次构建直接命中缓存）。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

# 以 docker 组身份执行 docker（当前会话早于加组时自动改用 sg）
dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

[ -f .env ] || { echo "缺少 .env（请参考 .env.example 创建）" >&2; exit 1; }
mkdir -p deploy/.run
dc ps -q >/dev/null
# compose 的镜像名：<COMPOSE_PROJECT_NAME 或目录名（小写）>-<服务名>
. "$ROOT/deploy/bin/envget.sh"   # envget：按 Docker Compose 的规则读取 .env（去掉行内注释）
PROJECT=$(envget COMPOSE_PROJECT_NAME .env); PROJECT=$(echo "${PROJECT:-$(basename "$ROOT")}" | tr 'A-Z' 'a-z')

for svc in control app-dev app-prod; do
    log "构建 $svc（$(date '+%H:%M:%S')）"
    start=$(date +%s)
    # shellcheck disable=SC2086
    dc compose --env-file .env build --progress=plain "$svc" > "deploy/.run/build-$svc.log" 2>&1 || {
        tail -40 "deploy/.run/build-$svc.log"
        echo "构建 $svc 失败，完整日志: deploy/.run/build-$svc.log" >&2
        exit 1
    }
    image="$PROJECT-$svc:latest"
    size=$(dc image inspect --format '{{.Size}}' "$image" 2>/dev/null | awk '{printf "%.2f GB", $1/1024/1024/1024}')
    echo "    完成，用时 $(( $(date +%s) - start ))s；镜像: $image ${size:+($size)}"
done

log "镜像清单"
dc images --format 'table {{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.Size}}' | grep -E 'REPOSITORY|'"$PROJECT"'-' || true
