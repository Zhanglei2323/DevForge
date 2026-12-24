#!/usr/bin/env bash
# =============================================================================
#  服务端单元测试（TASK-04C）：在 control 镜像里运行 server_unit_test.mjs
#
#  运行环境是一次性的容器（--rm）：不挂载数据卷、不联网，docker 命令由脚本自己换成替身，
#  所以不会读写用户数据，也不会重启真实的应用容器。--init 让 1 号进程负责回收孤儿进程，
#  和"被回收的进程结束之后要从进程表里消失"这一检查的预期一致。
#
#  用法：
#    bash deploy/tests/server_unit_test.sh                    # 测试当前安装的控制镜像（名称按 .env 的 COMPOSE_PROJECT_NAME 推导，默认 devforge-control:latest）
#    bash deploy/tests/server_unit_test.sh <镜像>             # 测试指定镜像
#  退出码 = 失败数。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导（<项目名>-control），不写死某一台机器上的项目名
IMAGE=${1:-$(project_image "$ROOT" control):latest}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
# 退出码 = node 脚本的失败数
set +e
dc run --rm --init --network none \
    -v "$ROOT/deploy/tests":/tests:ro \
    --entrypoint node "$IMAGE" --no-warnings /tests/server_unit_test.mjs
exit $?
