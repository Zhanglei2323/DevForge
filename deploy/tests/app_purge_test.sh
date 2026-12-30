#!/usr/bin/env bash
# =============================================================================
#  “彻底删除应用”的集成测试：在一次性容器里直接调用控制服务里的删除模块，把删除走完并核对结果
#  （TASK-12-FINAL；用例与原因见 app_purge_test.mjs 的文件头）。
#
#  容器不联网；代码目录（/app/app）与数据目录（/app/data）都是容器里的临时文件系统，容器删除即消失，
#  里面没有任何真实数据，也挂不到正式实例的卷上。被测代码取自镜像里的 control/server（不是工作区）。
#  测试脚本自己还有一道闸：这两个目录不是 tmpfs 就拒绝运行。
#
#  用法：
#    bash deploy/tests/app_purge_test.sh                   # 测试当前安装的控制镜像（名称按 .env 推导）
#    bash deploy/tests/app_purge_test.sh <镜像>            # 测试指定镜像
#  退出码：0 全部通过；否则是失败的用例数（node --test 的约定）。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导，不写死某一台机器上的项目名
IMAGE=${1:-$(project_image "$ROOT" control):latest}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
dc run --rm --network none --memory 400m \
    --tmpfs /app/app:rw,size=64m,mode=1777 \
    --tmpfs /app/data:rw,size=64m,mode=1777 \
    -v "$ROOT/deploy/tests/app_purge_test.mjs":/tests/app_purge_test.mjs:ro \
    --entrypoint node "$IMAGE" --no-warnings --test /tests/app_purge_test.mjs
