#!/usr/bin/env bash
# =============================================================================
#  TASK-05 服务端单元测试：在 control 镜像里运行 task05_server_unit_test.mjs
#
#  运行环境是一次性的容器（--rm）：不挂载数据卷、不联网；docker 命令和 claude 命令由脚本换成替身，
#  所以不会读写用户数据、不会调用模型，也不会重启真实的应用容器。
#
#  用法：
#    bash deploy/tests/task05_server_unit_test.sh <镜像> --tree    # 测工作区里的 control/server（把它覆盖进容器里的副本；不用先构建镜像）
#    bash deploy/tests/task05_server_unit_test.sh [镜像]           # 测镜像自带的代码（构建之后的回归）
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
OVERLAY=()
if [ "$MODE" = "--tree" ]; then
    OVERLAY=(-v "$ROOT/control/server:/src:ro")
fi
# 退出码 = node 脚本的失败数
set +e
if [ "$MODE" = "--tree" ]; then
    # 容器里的 /app/control/server 带有依赖（node_modules）：把工作区的源文件覆盖到这份副本上再测
    dc run --rm --init --network none --memory 1200m \
        -v "$ROOT/deploy/tests":/tests:ro "${OVERLAY[@]}" \
        --entrypoint sh "$IMAGE" -c 'cp -R /src/. /app/control/server/ && exec node --no-warnings --experimental-vm-modules /tests/task05_server_unit_test.mjs'
else
    dc run --rm --init --network none --memory 1200m \
        -v "$ROOT/deploy/tests":/tests:ro \
        --entrypoint node "$IMAGE" --no-warnings --experimental-vm-modules /tests/task05_server_unit_test.mjs
fi
exit $?
