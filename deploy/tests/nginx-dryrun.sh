#!/usr/bin/env bash
# =============================================================================
#  免 sudo 试跑 Nginx 反向代理：以当前用户启动一个私有的 Nginx 实例
#
#  用法：bash deploy/tests/nginx-dryrun.sh test|start|stop|status
#
#  用途：在正式启用系统 Nginx（需要 sudo）之前，用与正式部署完全相同的渲染结果，
#  对着正在运行的容器实际验证代理行为。监听地址与端口即 .env 中的 NGINX_*_PORT（默认
#  127.0.0.1:8080/8081/8082），所以如果系统 Nginx 的站点已经启用，会因端口占用而无法启动。
#
#  私有实例的 pid / 日志 / 临时文件都写在 deploy/.run/nginx-dryrun/（已被 Git 忽略）。
#  它不是守护进程：用 stop 停止；机器重启后不会自动运行。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
RUN="$ROOT/deploy/.run/nginx-dryrun"
NGINX_BIN=$(command -v nginx 2>/dev/null || echo /usr/sbin/nginx)
CMD=${1:-status}
[ -x "$NGINX_BIN" ] || { echo "找不到 nginx 可执行文件（先执行 deploy/01-install-host.sh）" >&2; exit 1; }
mkdir -p "$RUN/tmp"

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }
port() { local v; v="$(getenv "$1")"; [ -n "$v" ] || v="$2"; echo "$v"; }
NC=$(port NGINX_CONTROL_PORT 8080); NA=$(port NGINX_APP_DEV_PORT 8081); NP=$(port NGINX_APP_PROD_PORT 8082)

# pid 文件存在、进程还在、而且确实是本私有实例（防止 pid 被别的进程复用后误判、误发信号）
is_running() {
    local p
    [ -f "$RUN/nginx.pid" ] || return 1
    p=$(cat "$RUN/nginx.pid" 2>/dev/null) || return 1
    { [[ "$p" =~ ^[0-9]+$ ]] && [ -r "/proc/$p/cmdline" ] && kill -0 "$p" 2>/dev/null; } || return 1
    tr '\0' ' ' < "/proc/$p/cmdline" | grep -q "nginx-dryrun"
}

# 只显示这组端口上的监听套接字
show_ports() {
    ss -ltnpH 2>/dev/null | awk -v a=":$NC" -v b=":$NA" -v c=":$NP" '$4 ~ a"$" || $4 ~ b"$" || $4 ~ c"$" {print "  " $4}'
}

prepare() {
    LISTEN_HOST=127.0.0.1 bash "$ROOT/deploy/nginx/render.sh" "$RUN/site.conf"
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

stop_instance() {
    local p i
    p=$(cat "$RUN/nginx.pid")
    "$NGINX_BIN" -p "$RUN/" -c "$RUN/nginx.conf" -s quit 2>/dev/null || kill -QUIT "$p" 2>/dev/null || true
    for i in $(seq 1 30); do is_running || return 0; sleep 0.5; done
    echo "平滑停止超过 15 秒（仍有连接未关闭），改为强制结束 pid $p 及其子进程" >&2
    pkill -KILL -P "$p" 2>/dev/null || true
    kill -KILL "$p" 2>/dev/null || true
    sleep 1
    if is_running; then echo "无法停止私有实例（pid $p），请手工检查" >&2; return 1; fi
    return 0
}

case "$CMD" in
    test)
        prepare
        "$NGINX_BIN" -t -p "$RUN/" -c "$RUN/nginx.conf" 2>&1 | sed 's/^/  /'
        ;;
    start)
        if is_running; then echo "私有实例已在运行（pid $(cat "$RUN/nginx.pid")）"; show_ports; exit 0; fi
        rm -f "$RUN/nginx.pid"
        prepare
        "$NGINX_BIN" -t -p "$RUN/" -c "$RUN/nginx.conf" >/dev/null 2>&1 || { "$NGINX_BIN" -t -p "$RUN/" -c "$RUN/nginx.conf"; exit 1; }
        # 端口被占用时 nginx 会报错退出（例如系统 Nginx 的站点已启用，或别的进程占着端口）
        "$NGINX_BIN" -p "$RUN/" -c "$RUN/nginx.conf" || { sleep 1; echo "启动失败:" >&2; tail -5 "$RUN/error.log" >&2; exit 1; }
        sleep 1
        if ! is_running; then echo "启动后进程不存在:" >&2; tail -5 "$RUN/error.log" >&2; exit 1; fi
        if [ -z "$(show_ports)" ]; then echo "进程已启动但没有监听任何端口:" >&2; tail -5 "$RUN/error.log" >&2; exit 1; fi
        echo "私有 Nginx 实例已启动（pid $(cat "$RUN/nginx.pid")），监听："
        show_ports
        ;;
    stop)
        if is_running; then
            stop_instance
            echo "私有 Nginx 实例已停止"
        else
            echo "私有实例未在运行"
        fi
        rm -f "$RUN/nginx.pid"
        ;;
    status)
        if is_running; then
            echo "运行中（pid $(cat "$RUN/nginx.pid")）"
            show_ports
        else
            echo "未运行"
        fi
        ;;
    *)
        echo "用法: $0 test|start|stop|status" >&2; exit 2
        ;;
esac
