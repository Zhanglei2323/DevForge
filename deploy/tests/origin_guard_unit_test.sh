#!/usr/bin/env bash
# =============================================================================
#  S9 安全收尾的服务端单元测试：在 control 镜像里运行 origin_guard_unit_test.mjs（TASK-06）
#
#  运行环境是一次性的容器（--rm）：不挂载数据卷、不联网；不会读写用户数据，不会调用模型，
#  也不会碰真实的应用容器（WebSocket 一节在容器里临时起一个只监听回环地址的服务）。
#
#  用法：
#    bash deploy/tests/origin_guard_unit_test.sh <镜像> --tree    # 测工作区里的 control/server（把它覆盖进容器里的副本；不用先构建镜像）
#    bash deploy/tests/origin_guard_unit_test.sh [镜像]           # 测镜像自带的代码（构建之后的回归）
#  退出码 = 失败数。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导（<项目名>-control），不写死某一台机器上的项目名
IMAGE=${1:-$(project_image "$ROOT" control):latest}
MODE=${2:-}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
set +e
if [ "$MODE" = "--tree" ]; then
    # 容器里的 /app/control/server 带有依赖（node_modules）：把工作区的源文件覆盖到这份副本上再测
    dc run --rm --init --network none --memory 1200m \
        -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/server:/src:ro" \
        --entrypoint sh "$IMAGE" -c 'cp -R /src/. /app/control/server/ && exec node --no-warnings /tests/origin_guard_unit_test.mjs'
else
    dc run --rm --init --network none --memory 1200m \
        -v "$ROOT/deploy/tests":/tests:ro \
        --entrypoint node "$IMAGE" --no-warnings /tests/origin_guard_unit_test.mjs
fi
exit $?
