#!/usr/bin/env bash
# =============================================================================
#  免 sudo 试跑公网模式（域名 + HTTPS）的 Nginx 站点：以当前用户启动一个私有的 Nginx 实例
#
#  用法：bash deploy/tests/nginx-public-dryrun.sh start|stop|status
#  可选环境变量（start 时生效）：
#      HTTP_PORT=18080           私有实例的 HTTP 端口（只监听 127.0.0.1）
#      HTTPS_PORT=18443          私有实例的 HTTPS 端口（只监听 127.0.0.1）
#
#  用途：在正式启用系统 Nginx（需要 sudo）之前，对着正在运行的容器验证公网模式的行为。
#  渲染结果与正式启用用的是同一个模板、同一个渲染脚本（deploy/nginx/render-public.sh），
#  只有下面几处不同：监听地址和端口、证书目录（这里是自签证书）、ACME 目录。
#  start 时会列出与正式渲染结果之间的差异行，方便确认只有这几处不同。
#  授权流程要用到控制端的新接口，所以试跑要在控制容器换到 TASK-08 的镜像之后进行。
#
#  访问私有实例时要指定解析（SNI 和 Host 必须是正式域名，站点才会命中）：
#      curl --resolve <控制台域名>:18443:127.0.0.1 -k https://<控制台域名>:18443/api/health
#      python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1 --insecure --https-port 18443 --http-port 18080
#
#  私有实例的 pid / 日志 / 证书 / 临时文件都写在 deploy/.run/nginx-public-dryrun/（已被 Git 忽略）。
#  它不是守护进程：用 stop 停止；机器重启后不会自动运行。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
RUN="$ROOT/deploy/.run/nginx-public-dryrun"
NGINX_BIN=$(command -v nginx 2>/dev/null || echo /usr/sbin/nginx)
CMD=${1:-status}
HTTP_PORT=${HTTP_PORT:-18080}
HTTPS_PORT=${HTTPS_PORT:-18443}
[ -x "$NGINX_BIN" ] || { echo "找不到 nginx 可执行文件（先执行 deploy/01-install-host.sh）" >&2; exit 1; }
mkdir -p "$RUN/tmp"

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }

# pid 文件存在、进程还在、而且确实是本私有实例（防止 pid 被别的进程复用后误判、误发信号）
is_running() {
    local p
    [ -f "$RUN/nginx.pid" ] || return 1
    p=$(cat "$RUN/nginx.pid" 2>/dev/null) || return 1
    { [[ "$p" =~ ^[0-9]+$ ]] && [ -r "/proc/$p/cmdline" ] && kill -0 "$p" 2>/dev/null; } || return 1
    tr '\0' ' ' < "/proc/$p/cmdline" | grep -q "nginx-public-dryrun"
}

stop_instance() {
    local p i
    p=$(cat "$RUN/nginx.pid")
    "$NGINX_BIN" -p "$RUN/" -c "$RUN/nginx.conf" -s quit 2>/dev/null || kill -QUIT "$p" 2>/dev/null || true
    for i in $(seq 1 30); do is_running || return 0; sleep 0.5; done
    echo "平滑停止超过 15 秒（仍有连接未关闭），改为强制结束 pid $p 及其子进程" >&2
    pkill -KILL -P "$p" 2>/dev/null || true
    kill -KILL "$p" 2>/dev/null || true
    sleep 1
}

prepare() {
    local domains d san
    # shellcheck disable=SC2207
    domains=($(getenv PUBLIC_DOMAIN_CONTROL) $(getenv PUBLIC_DOMAIN_APP_DEV) $(getenv PUBLIC_DOMAIN_APP_PROD))
    san=
    for d in "${domains[@]}"; do san="${san}DNS:$d,"; done
    san=${san%,}
    # 自签证书（只给私有实例用，2 天有效；超过 10 小时后重新生成，留足剩余有效期）
    if [ ! -s "$RUN/cert/fullchain.pem" ] || [ "$(find "$RUN/cert/fullchain.pem" -mmin +600 2>/dev/null | wc -l)" -gt 0 ]; then
        mkdir -p "$RUN/cert"
        openssl req -x509 -newkey rsa:2048 -nodes -days 2 -sha256 \
            -keyout "$RUN/cert/privkey.pem" -out "$RUN/cert/fullchain.pem" \
            -subj "/CN=${domains[0]}" -addext "subjectAltName=$san" >/dev/null 2>&1
        chmod 600 "$RUN/cert/privkey.pem"
    fi
    # ACME 目录里放一个验证文件，用来确认 HTTP 上的验证路径没有被跳转挡住
    mkdir -p "$RUN/acme/.well-known/acme-challenge"
    echo "self-system-public-dryrun-probe" > "$RUN/acme/.well-known/acme-challenge/dryrun-probe"

    # 与正式启用相同的渲染；只替换监听、证书目录和 ACME 目录
    LISTEN_HTTP="127.0.0.1:$HTTP_PORT" LISTEN_HTTPS="127.0.0.1:$HTTPS_PORT ssl" \
        CERT_DIR="$RUN/cert" ACME_WEBROOT="$RUN/acme" \
        bash "$ROOT/deploy/nginx/render-public.sh" "$RUN/site.conf" | sed 's/^/  /'
    bash "$ROOT/deploy/nginx/render-public.sh" "$RUN/site.production.conf" >/dev/null

    cat > "$RUN/nginx.conf" <<EOF
# 私有试跑实例的主配置（非 root 运行，所有可写路径都在 $RUN 下）
pid $RUN/nginx.pid;
error_log $RUN/error.log warn;
worker_processes 1;
# 平滑退出时，长连接（控制台 WebSocket / HMR）最多保留 10 秒，避免 stop 一直等待
worker_shutdown_timeout 10s;
events { worker_connections 256; }
http {
    access_log off;
    default_type application/octet-stream;
    client_body_temp_path $RUN/tmp/client_body;
    proxy_temp_path $RUN/tmp/proxy;
    fastcgi_temp_path $RUN/tmp/fastcgi;
    uwsgi_temp_path $RUN/tmp/uwsgi;
    scgi_temp_path $RUN/tmp/scgi;
    include $RUN/site.conf;
}
EOF
}

case "$CMD" in
    start)
        # 已在运行：先停掉，再按当前模板重新启动（改了模板之后直接再执行一次 start）
        if is_running; then stop_instance; echo "已停止之前运行的私有实例，按当前配置重新启动"; fi
        rm -f "$RUN/nginx.pid"
        prepare
        echo "  与正式启用时的渲染结果相比，不同的行（应当只有监听、证书、ACME 目录及其注释）:"
        diff "$RUN/site.production.conf" "$RUN/site.conf" | grep -E '^[<>]' | sed -E 's/^/      /' || true
        "$NGINX_BIN" -t -p "$RUN/" -c "$RUN/nginx.conf" 2>&1 | sed 's/^/  /'
        "$NGINX_BIN" -t -p "$RUN/" -c "$RUN/nginx.conf" >/dev/null 2>&1 || { echo "nginx -t 未通过，私有实例没有启动" >&2; exit 1; }
        "$NGINX_BIN" -p "$RUN/" -c "$RUN/nginx.conf" || { sleep 1; echo "启动失败:" >&2; tail -5 "$RUN/error.log" >&2; exit 1; }
        sleep 1
        is_running || { echo "启动后进程不存在:" >&2; tail -5 "$RUN/error.log" >&2; exit 1; }
        echo "私有实例已启动（pid $(cat "$RUN/nginx.pid")）：HTTP 127.0.0.1:$HTTP_PORT，HTTPS 127.0.0.1:$HTTPS_PORT（自签证书）"
        echo "  日志: $RUN/error.log"
        ;;
    stop)
        if is_running; then stop_instance; echo "私有实例已停止"; else echo "私有实例未在运行"; fi
        rm -f "$RUN/nginx.pid"
        ;;
    status)
        if is_running; then echo "运行中（pid $(cat "$RUN/nginx.pid")）：HTTP 127.0.0.1:$HTTP_PORT，HTTPS 127.0.0.1:$HTTPS_PORT"; else echo "未运行"; fi
        ;;
    *)
        echo "用法: $0 start|stop|status" >&2; exit 2 ;;
esac
