#!/usr/bin/env bash
# =============================================================================
#  按安全顺序启动 DevForge
#
#  用法：bash deploy/03-up.sh [--with-prod]
#
#  启动顺序（首次启动时共享代码卷为空，必须这样做）：
#    1. app-dev   —— 先由它把初始应用代码复制进共享卷；两个应用容器同时启动会并发复制同一份文件
#    2. control   —— 它启动时会在共享卷里初始化应用代码的 Git 仓库，需要卷内已有代码
#    3. app-prod  —— 可选（--with-prod）：启动时在共享卷内执行前端生产构建，内存占用较高
#
#  本脚本不构建镜像（见 02-build.sh），不修改任何配置。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
WITH_PROD=0
[ "${1:-}" = "--with-prod" ] && WITH_PROD=1

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" .env; }

[ -f .env ] || { echo "缺少 .env（请参考 .env.example 创建）" >&2; exit 1; }
U=$(getenv AUTH_USERNAME); P=$(getenv AUTH_PASSWORD)
if [ -z "$U" ] || [ -z "$P" ]; then
    echo "拒绝启动：.env 中 AUTH_USERNAME / AUTH_PASSWORD 未配置，系统将处于无鉴权状态。" >&2
    exit 1
fi
if [ "$U" = "yourname" ] || [ "$P" = "yourpassword" ]; then
    echo "拒绝启动：.env 里还是 .env.example 的示例账号。请改成自己的账号和强密码（生成: openssl rand -base64 18）。" >&2
    exit 1
fi
HOST=$(getenv BIND_HOST); HOST=${HOST:-0.0.0.0}
CP=$(getenv CONTROL_PORT); CP=${CP:-42617}
AFP=$(getenv APP_FRONTEND_PORT); AFP=${AFP:-53781}
ABP=$(getenv APP_BACKEND_PORT); ABP=${ABP:-53783}
APP=$(getenv APP_PROD_PORT); APP=${APP:-53780}
[ "$HOST" = "127.0.0.1" ] || [ "$HOST" = "localhost" ] || echo "提示：BIND_HOST=$HOST，端口将对外直接开放（建议 127.0.0.1 + Nginx）"

wait_url() {   # $1=名称 $2=URL $3=最长秒数
    local i=0
    until curl -fsS -m 5 -o /dev/null "$2" 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -ge "$3" ]; then
            echo "$1 在 $3 秒内未就绪（$2）。最近日志：" >&2
            dc compose --env-file .env logs --tail=40 "$1" >&2 || true
            exit 1
        fi
        sleep 1
    done
    echo "    $1 就绪（${i}s）: $2"
}

dc ps -q >/dev/null
log "1/3 启动 app-dev"
dc compose --env-file .env up -d --no-build app-dev
wait_url app-dev "http://127.0.0.1:${AFP}/@vite/client" 240
wait_url app-dev "http://127.0.0.1:${ABP}/api/app/health" 60

log "2/3 启动 control"
dc compose --env-file .env up -d --no-build control
wait_url control "http://127.0.0.1:${CP}/api/health" 120

if [ "$WITH_PROD" = "1" ]; then
    log "3/3 启动 app-prod（启动时构建前端，需要一些时间）"
    dc compose --env-file .env up -d --no-build app-prod
    wait_url app-prod "http://127.0.0.1:${APP}/api/app/health" 420
else
    echo
    echo "（未启动 app-prod；需要时执行：bash deploy/03-up.sh --with-prod）"
fi

log "容器状态"
dc compose --env-file .env ps --format 'table {{.Name}}\t{{.Service}}\t{{.Status}}\t{{.Ports}}'
echo
echo "控制台:   http://127.0.0.1:${CP}"
echo "应用(开发): http://127.0.0.1:${AFP}"
[ "$WITH_PROD" = "1" ] && echo "应用(生产): http://127.0.0.1:${APP}"
exit 0
