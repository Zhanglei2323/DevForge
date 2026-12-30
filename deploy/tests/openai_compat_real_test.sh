#!/usr/bin/env bash
# =============================================================================
#  用真实的 Claude Code CLI + 真实的 OpenAI 兼容服务验证“OpenAI 兼容接口”这条链路 —— 会调用真实模型，有费用
#
#  在 control 镜像的一次性容器里运行 openai_compat_real_test.mjs：
#     真实 CLI（claude 用户） → 协议转换网关（被测代码） → 真实的 OpenAI 兼容服务
#  两次 CLI 调用（模型请求大约 3–6 次）：纯文字回复一次；工具调用往返一次（模型要支持工具调用）。
#  容器需要联网（要访问模型服务）；不挂载数据卷，不碰正在运行的容器。
#
#  用法：
#    DEVFORGE_TEST_OPENAI_BASE_URL=<接口地址> DEVFORGE_TEST_OPENAI_MODEL=<模型> DEVFORGE_TEST_API_KEY=<密钥> \
#      bash deploy/tests/openai_compat_real_test.sh <镜像>
#    SS_RUN_DIR=<目录> …   过程文件（CLI 的输出）放在这个目录下，默认 deploy/.run
#  密钥只从环境变量读，只交给这次运行的容器，不输出、不落盘。退出码 = 失败数。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/deploy/bin/envget.sh"
IMAGE=${1:-$(project_image "$ROOT" control):latest}
RUN_ROOT=${SS_RUN_DIR:-$ROOT/deploy/.run}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
mkdir -p "$RUN_ROOT"
OUT=$(mktemp -d "$RUN_ROOT/openai-compat-real.XXXXXX")
set +e
# 被测代码取自工作区的 control/server；容器不开放任何端口入站，只主动访问模型服务
dc run --rm --init --memory 900m \
    -v "$ROOT/deploy/tests":/tests:ro \
    -v "$ROOT/control/server":/server:ro \
    -v "$OUT":/work \
    -e HARNESS_OUT=/work/out -e HARNESS_OUT_UID="$(id -u)" -e HARNESS_OUT_GID="$(id -g)" \
    -e DEVFORGE_TEST_OPENAI_BASE_URL -e DEVFORGE_TEST_OPENAI_MODEL -e DEVFORGE_TEST_API_KEY \
    --entrypoint node "$IMAGE" --no-warnings /tests/openai_compat_real_test.mjs
STATUS=$?
set -e
echo
echo "过程文件：$OUT/out"
exit "$STATUS"
