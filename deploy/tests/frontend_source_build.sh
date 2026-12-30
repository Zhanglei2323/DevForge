#!/usr/bin/env bash
# =============================================================================
#  用工作区里的控制台前端源码构建一份前端（TASK-11）
#
#    bash deploy/tests/frontend_source_build.sh <输出目录> [镜像]
#
#  在一次性容器里用 control 镜像自带的 node_modules 执行 vite build：
#    - 不联网、不改工作区（源码只读挂载）、不打包镜像、不动正在运行的容器；
#    - 只把 control/frontend 的 src、public、index.html 换成工作区里的那一份，依赖仍用镜像里已安装的（锁文件没变时结果与正式构建一致）；
#    - 产物写到 <输出目录>（属于当前用户），供 SS_DIST_DIR=<输出目录> bash deploy/tests/markdown_xss_test.sh 使用，
#      用来在打包镜像之前验证前端的修改。镜像默认按 .env 推导（<项目名>-control:latest）。
#  这不是正式构建：正式发布仍然走 deploy/02-build.sh。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
OUT=${1:?用法：bash deploy/tests/frontend_source_build.sh <输出目录> [镜像]}
IMAGE=${2:-}
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导
IMAGE=${IMAGE:-$(project_image "$ROOT" control):latest}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
mkdir -p "$OUT"
OUT=$(readlink -f "$OUT")
echo "用工作区源码构建控制台前端 → $OUT（依赖来自镜像 $IMAGE）"
start=$(date +%s)
# 内存与 CPU 留了上限：在正式实例所在的机器上运行时不去挤占正在运行的容器
dc run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e CI= \
    --memory 1100m --memory-swap 1600m --cpus 1.5 -w /app/control/frontend \
    -v "$ROOT/control/frontend/src":/app/control/frontend/src:ro \
    -v "$ROOT/control/frontend/public":/app/control/frontend/public:ro \
    -v "$ROOT/control/frontend/index.html":/app/control/frontend/index.html:ro \
    -v "$OUT":/app/control/frontend/dist \
    --entrypoint node "$IMAGE" /app/control/frontend/node_modules/vite/bin/vite.js build
echo "完成，用时 $(( $(date +%s) - start ))s"
ls -la "$OUT/assets" | sed -n '1,40p'
