#!/usr/bin/env bash
# =============================================================================
#  渲染公网模式（域名 + HTTPS）的 Nginx 站点模板
#  （读取仓库根目录的 .env，只取端口、域名和应用地址，不输出 .env 的其他内容）
#
#  用法：bash deploy/nginx/render-public.sh <输出文件>
#  可选环境变量（私有实例试跑时用来替换系统路径和端口；正式启用时不设置）：
#      LISTEN_HTTP / LISTEN_HTTPS   监听写法，默认 80 / "443 ssl"
#      CERT_DIR                     证书目录，默认 /etc/letsencrypt/live/<控制台域名>
#      ACME_WEBROOT                 ACME 验证目录，默认 /var/www/letsencrypt
#      HTTP_ONLY=1                  只输出 HTTP（80）部分：首次申请证书前先用它启动，证书申请完再换成完整配置
#
#  同时被以下两处使用，保证“试跑”与“正式启用”用的是同一份渲染结果：
#      deploy/05-public-https-enable.sh            安装到系统 Nginx（需要 sudo）
#      deploy/tests/nginx-public-dryrun.sh         以当前用户启动一个私有 Nginx 实例试跑（不需要 sudo）
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TEMPLATE="$ROOT/deploy/nginx/self-system-public.conf"
OUT=${1:?用法: render-public.sh <输出文件>}
LISTEN_HTTP=${LISTEN_HTTP:-80}
LISTEN_HTTPS=${LISTEN_HTTPS:-443 ssl}
ACME_WEBROOT=${ACME_WEBROOT:-/var/www/letsencrypt}

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }

# 三个域名：只在 .env 的 PUBLIC_DOMAIN_* 里配置（非敏感的部署配置）
for k in PUBLIC_DOMAIN_CONTROL PUBLIC_DOMAIN_APP_DEV PUBLIC_DOMAIN_APP_PROD; do
    [ -n "$(getenv "$k")" ] || { echo ".env 中缺少 $k（公网域名）" >&2; exit 1; }
done
DC=$(getenv PUBLIC_DOMAIN_CONTROL); DD=$(getenv PUBLIC_DOMAIN_APP_DEV); DP=$(getenv PUBLIC_DOMAIN_APP_PROD)
for d in "$DC" "$DD" "$DP"; do
    [[ "$d" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || { echo "域名格式不正确: $d（只允许小写字母、数字、连字符）" >&2; exit 1; }
done
[ "$DC" != "$DD" ] && [ "$DC" != "$DP" ] && [ "$DD" != "$DP" ] || { echo "三个域名不能相同" >&2; exit 1; }
CERT_DIR=${CERT_DIR:-/etc/letsencrypt/live/$DC}

# Docker 映射端口（与 compose 的默认值一致）
port() { local v; v="$(getenv "$1")"; [ -n "$v" ] || v="$2"; echo "$v"; }
CP=$(port CONTROL_PORT 42617); ADP=$(port APP_FRONTEND_PORT 53781); APP=$(port APP_PROD_PORT 53780)
for v in "$CP" "$ADP" "$APP"; do
    [[ "$v" =~ ^[0-9]+$ ]] || { echo "端口值不是数字: $v" >&2; exit 1; }
done

# /api/config 里应用地址的改写：控制台返回的是 .env 的 APP_EXTERNAL_URL（留空时是 compose 的默认值），
# 这里换成对应的正式域名。地址只取 scheme://host[:port]，不带头尾斜杠
app_url() {   # $1=.env 变量名  $2=留空时的默认端口
    local v
    v="$(getenv "$1")"
    if [[ "$v" =~ ^[A-Za-z]+://[^/]+ ]]; then
        echo "${BASH_REMATCH[0]}"
    else
        echo "http://localhost:$2"
    fi
}
DEV_FROM=$(app_url APP_EXTERNAL_URL 53781);  DEV_TO="https://$DD"
PROD_FROM=$(app_url APP_PROD_EXTERNAL_URL 53780); PROD_TO="https://$DP"

# 这些值会原样写进配置文件：不能含有会破坏 Nginx 语法的字符
for v in "$LISTEN_HTTP" "$LISTEN_HTTPS" "$CERT_DIR" "$ACME_WEBROOT" "$DEV_FROM" "$DEV_TO" "$PROD_FROM" "$PROD_TO"; do
    case "$v" in *[|\;\{\}\"\'\$\<\>\\]*) echo "配置值里含有不允许的字符: $v" >&2; exit 1 ;; esac
done

mkdir -p "$(dirname "$OUT")"
sed -e "s|__PORT_CONTROL__|$CP|g" -e "s|__PORT_APP_DEV__|$ADP|g" -e "s|__PORT_APP_PROD__|$APP|g" \
    -e "s|__DOMAIN_CONTROL__|$DC|g" -e "s|__DOMAIN_APP_DEV__|$DD|g" -e "s|__DOMAIN_APP_PROD__|$DP|g" \
    -e "s|__CERT_DIR__|$CERT_DIR|g" -e "s|__ACME_WEBROOT__|$ACME_WEBROOT|g" \
    -e "s|__LISTEN_HTTP__|$LISTEN_HTTP|g" -e "s|__LISTEN_HTTPS__|$LISTEN_HTTPS|g" \
    -e "s|__APP_DEV_URL_FROM__|$DEV_FROM|g" -e "s|__APP_DEV_URL_TO__|$DEV_TO|g" \
    -e "s|__APP_PROD_URL_FROM__|$PROD_FROM|g" -e "s|__APP_PROD_URL_TO__|$PROD_TO|g" \
    "$TEMPLATE" > "$OUT"

# 首次申请证书前：去掉全部 HTTPS（443）站点，只留 HTTP 部分
if [ "${HTTP_ONLY:-0}" = "1" ]; then
    sed -i '/^# @@TLS-BEGIN@@$/,/^# @@TLS-END@@$/d' "$OUT"
fi

if grep -qE '__[A-Z_]+__' "$OUT"; then
    echo "模板中仍有未渲染的占位符: $(grep -oE '__[A-Z_]+__' "$OUT" | sort -u | tr '\n' ' ')" >&2
    exit 1
fi
echo "已渲染: $OUT（域名 $DC / $DD / $DP；上游 $CP/$ADP/$APP；监听 $LISTEN_HTTP、$LISTEN_HTTPS）"
