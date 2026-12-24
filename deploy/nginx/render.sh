#!/usr/bin/env bash
# =============================================================================
#  渲染 Nginx 站点模板（读取仓库根目录的 .env，只取端口与地址，不输出 .env 的其他内容）
#
#  用法：bash deploy/nginx/render.sh <输出文件>
#  可选环境变量：LISTEN_HOST（默认 127.0.0.1）
#
#  同时被以下两处使用，保证"试跑"与"正式启用"用的是同一份渲染结果：
#      deploy/04-nginx-enable.sh     正式安装到系统 Nginx（需要 sudo）
#      deploy/tests/nginx-dryrun.sh   以当前用户启动一个私有 Nginx 实例试跑（不需要 sudo）
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TEMPLATE="$ROOT/deploy/nginx/self-system.conf"
OUT=${1:?用法: render.sh <输出文件>}
LISTEN_HOST=${LISTEN_HOST:-127.0.0.1}

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }
port() { local v; v="$(getenv "$1")"; [ -n "$v" ] || v="$2"; echo "$v"; }

for k in CONTROL_PORT APP_FRONTEND_PORT APP_PROD_PORT; do
    [ -n "$(getenv "$k")" ] || { echo ".env 中缺少 $k" >&2; exit 1; }
done
CP=$(port CONTROL_PORT 42617)
ADP=$(port APP_FRONTEND_PORT 53781)
APP=$(port APP_PROD_PORT 53780)
NC=$(port NGINX_CONTROL_PORT 8080)
NA=$(port NGINX_APP_DEV_PORT 8081)
NP=$(port NGINX_APP_PROD_PORT 8082)
for v in "$CP" "$ADP" "$APP" "$NC" "$NA" "$NP"; do
    [[ "$v" =~ ^[0-9]+$ ]] || { echo "端口值不是数字: $v" >&2; exit 1; }
done

# 应用预览地址改写：APP_EXTERNAL_URL 形如 scheme://host:port 时，改写为同 host 的 Nginx 端口；
# 是域名（无端口）时不改写（__NONE__ 不会匹配任何内容，等于关闭改写）
rewrite() {   # $1=.env 变量名  $2=Nginx 端口
    local v
    v="$(getenv "$1")"
    if [[ "$v" =~ ^([A-Za-z]+://[^/]+):([0-9]+)(/.*)?$ ]]; then
        echo "${BASH_REMATCH[1]}:${BASH_REMATCH[2]} ${BASH_REMATCH[1]}:$2"
    else
        echo "__NONE__ __NONE__"
    fi
}
read -r DEV_FROM DEV_TO <<<"$(rewrite APP_EXTERNAL_URL "$NA")"
read -r PROD_FROM PROD_TO <<<"$(rewrite APP_PROD_EXTERNAL_URL "$NP")"

mkdir -p "$(dirname "$OUT")"
sed -e "s|__PORT_CONTROL__|$CP|g" -e "s|__PORT_APP_DEV__|$ADP|g" -e "s|__PORT_APP_PROD__|$APP|g" \
    -e "s|__NGINX_CONTROL__|$NC|g" -e "s|__NGINX_APP_DEV__|$NA|g" -e "s|__NGINX_APP_PROD__|$NP|g" \
    -e "s|__LISTEN_HOST__|$LISTEN_HOST|g" \
    -e "s|__APP_DEV_URL_FROM__|$DEV_FROM|g" -e "s|__APP_DEV_URL_TO__|$DEV_TO|g" \
    -e "s|__APP_PROD_URL_FROM__|$PROD_FROM|g" -e "s|__APP_PROD_URL_TO__|$PROD_TO|g" \
    "$TEMPLATE" > "$OUT"
if grep -qE '__[A-Z_]+__' "$OUT"; then
    echo "模板中仍有未渲染的占位符: $(grep -oE '__[A-Z_]+__' "$OUT" | sort -u | tr '\n' ' ')" >&2
    exit 1
fi
echo "已渲染: $OUT（上游 $CP/$ADP/$APP → 监听 $LISTEN_HOST:$NC/$NA/$NP）"
