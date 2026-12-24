#!/usr/bin/env bash
# =============================================================================
#  部署核对：运行中的控制容器里跑的，是不是测试过的那一份代码
#
#  检查四件事（全部只读）：
#    1. 控制容器正在使用的镜像 = <项目名>-control:latest（按 .env 推导）（= 刚构建并测试过的镜像）
#    2. 容器里的服务端文件 与 工作区里本次改动的服务端文件 逐个校验和一致
#    3. 容器里的前端构建产物 与 记录下来的那份（dist-sums，从测试过的镜像里取的）逐文件一致
#    4. 服务健康，模型 CLI 版本正确
#
#  用法：
#    bash deploy/tests/deploy_verify.sh                    # 核对正式环境
#    bash deploy/tests/deploy_verify.sh <控制容器名>
#  DIST_SUMS 环境变量指定前端产物校验和清单（默认 deploy/.run/dist-sums-final.txt，可用下面的命令重新生成）；
#  容器里实际在用的那份另存为 deploy/.run/dist-sums-live.txt。
#  退出码 = 不一致的项数。
# =============================================================================
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
CONTROL=${1:-${CONTROL_CONTAINER:-digital-avatar-control}}
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导（<项目名>-control），不写死某一台机器上的项目名
IMAGE=$(project_image "$ROOT" control):latest
DIST_SUMS=${DIST_SUMS:-$ROOT/deploy/.run/dist-sums-final.txt}
PORT=${CONTROL_PORT:-42617}

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
short() { cut -c8-19; }
BAD=0
ok() { echo "一致  $*"; }
bad() { echo "不一致 $*"; BAD=$((BAD + 1)); }

running=$(dc inspect -f '{{.Image}}' "$CONTROL" | short)
built=$(dc image inspect -f '{{.Id}}' "$IMAGE" | short)
echo "控制容器 $CONTROL"
[ "$running" = "$built" ] && ok "容器使用的镜像 $running = $IMAGE（$built）" || bad "容器使用的镜像 $running ≠ $IMAGE（$built）"

# 本次改动或新增的服务端文件（工作区里相对 HEAD 有变化的，以及未跟踪的新文件）
files=$(git status --short -- control/server | awk '{print $2}' | grep -E '\.js$' | sort)
n=0
for f in $files; do
    a=$(sha256sum "$f" | cut -c1-64)
    b=$(dc exec "$CONTROL" sha256sum "/app/control/${f#control/}" 2>/dev/null | cut -c1-64)
    n=$((n + 1))
    if [ -n "$b" ] && [ "$a" = "$b" ]; then ok "$f"; else bad "$f（容器内 ${b:0:16}…）"; fi
done
[ "$n" -gt 0 ] || { echo "工作区的 control/server 下没有改动，跳过文件核对"; }

# 前端构建产物：容器里的 与 记录的
if [ -f "$DIST_SUMS" ]; then
    LIVE_SUMS=$ROOT/deploy/.run/dist-sums-live.txt        # 容器里实际在用的那份（每次覆盖，留作记录）
    dc exec "$CONTROL" sh -c 'cd /app/control/frontend/dist && find . -type f | sort | xargs sha256sum' | cut -c1-16,65- > "$LIVE_SUMS" 2>/dev/null
    if cmp -s "$LIVE_SUMS" "$DIST_SUMS"; then
        ok "前端构建产物与测试过的那份逐文件一致（$(wc -l < "$DIST_SUMS") 个文件）"
    else
        bad "前端构建产物与测试过的那份不同（$(diff "$LIVE_SUMS" "$DIST_SUMS" | grep -c '^[<>]') 行差异）"
    fi
else
    echo "没有前端产物校验和清单（$DIST_SUMS），跳过"
fi

health=$(curl -s -m 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)
[ "$health" = "200" ] && ok "服务健康检查 HTTP $health" || bad "服务健康检查 HTTP ${health:-无响应}"

version=$(dc exec "$CONTROL" claude --version 2>/dev/null | head -1)
case "$version" in *2.1.350*) ok "模型 CLI 版本：$version";; *) bad "模型 CLI 版本：${version:-读不到}（应为 2.1.350）";; esac

echo
[ "$BAD" = 0 ] && echo "RESULT 部署核对通过" || echo "RESULT 部署核对有 $BAD 项不一致"
exit "$BAD"
