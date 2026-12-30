#!/usr/bin/env bash
# =============================================================================
#  用真实的 Claude Code CLI 验证“OpenAI 兼容接口”的协议转换（TASK-12 期间追加的服务提供方）—— 不调用模型
#
#  在 control 镜像的一次性容器里运行 openai_compat_cli_harness.mjs：
#     真实 CLI（claude 用户） → 记录用的中继 → 协议转换网关（被测代码） → 假的 OpenAI 兼容服务
#  容器不联网、不挂载数据卷；上游是脚本里的假服务，没有密钥，也不产生费用。
#  验证的内容：CLI 发出的真实请求经转换后是否正确；转换回来的应答 CLI 能否正常使用（执行工具、把结果带进下一轮）；
#  上游鉴权失败时 CLI 拿到的原因是否准确、密钥是否不出现在任何输出里。
#  不能证明：真实模型的代码能力、某一家真实服务的行为（那要用真实接口另外验证）。
#
#  用法：
#    bash deploy/tests/openai_compat_cli_test.sh <镜像>            # 被测代码取自工作区的 control/server（不用先构建镜像）
#    SS_RUN_DIR=<目录> bash deploy/tests/openai_compat_cli_test.sh <镜像>   # 过程文件（CLI 的请求与输出）放在这个目录下，默认 deploy/.run
#    HARNESS_ERRORS=1 bash deploy/tests/openai_compat_cli_test.sh <镜像>   # 再加上 429 / 500 / 503 三种会重试的出错场景（每种约 45 秒）
#    HARNESS_ONLY=TOOL,PLAIN bash deploy/tests/openai_compat_cli_test.sh <镜像>   # 只跑指定的几组：TOOL、PLAIN、ERRORS
#  退出码 = 失败数。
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
OUT=$(mktemp -d "$RUN_ROOT/openai-compat-cli.XXXXXX")
set +e
dc run --rm --init --network none --memory 900m \
    -v "$ROOT/deploy/tests":/tests:ro \
    -v "$ROOT/control/server":/server:ro \
    -v "$OUT":/work \
    -e HARNESS_OUT=/work/out -e HARNESS_OUT_UID="$(id -u)" -e HARNESS_OUT_GID="$(id -g)" \
    -e HARNESS_ONLY -e HARNESS_ERRORS -e HARNESS_CLI_TIMEOUT_MS \
    --entrypoint node "$IMAGE" --no-warnings /tests/openai_compat_cli_harness.mjs
STATUS=$?
set -e
echo
echo "过程文件：$OUT/out"
exit "$STATUS"
