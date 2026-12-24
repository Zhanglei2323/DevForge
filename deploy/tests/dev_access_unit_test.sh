#!/usr/bin/env bash
# 公网域名下的应用访问授权（TASK-08）单元测试：在 control 镜像的一次性容器里执行，不碰真实数据、不需要 sudo。
# 用法：bash deploy/tests/dev_access_unit_test.sh [镜像，默认按 .env 推导的 <项目名>-control]
# 镜像参数可以是已构建的新镜像；测试读的是仓库里的 control/server 源码（通过一次性覆盖的方式使用镜像里的依赖）
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导（<项目名>-control），不写死某一台机器上的项目名
IMAGE=${1:-$(project_image "$ROOT" control)}
exec "$ROOT/deploy/bin/dkr" run --rm -v "$ROOT:/repo:ro" --tmpfs /work --entrypoint sh "$IMAGE" -c '
    cp -r /repo/control/server /work/ && ln -s /app/control/server/node_modules /work/server/node_modules &&
    cp /repo/deploy/tests/dev_access_unit_test.mjs /work/server/ && exec node /work/server/dev_access_unit_test.mjs'
