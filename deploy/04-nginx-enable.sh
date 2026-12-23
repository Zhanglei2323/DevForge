#!/usr/bin/env bash
# =============================================================================
#  启用 / 停用 DevForge 的 Nginx 反向代理站点（系统 Nginx）
#
#  用法（在服务器终端中执行；需要 sudo 的两种操作按提示在终端里输入密码，密码只输入到终端）：
#      bash deploy/04-nginx-enable.sh --check            # 预检，不需要 root，不改任何东西
#      sudo bash deploy/04-nginx-enable.sh               # 渲染模板 → 安装 → nginx -t → reload → 验证监听
#      sudo bash deploy/04-nginx-enable.sh --disable     # 停用站点（保留 sites-available 中的文件）
#
#  站点只监听 127.0.0.1（Docker 直连端口保持不变，两种访问方式并存）：
#      NGINX_CONTROL_PORT（默认 8080）→ 控制台
#      NGINX_APP_DEV_PORT（默认 8081）→ 应用（开发）
#      NGINX_APP_PROD_PORT（默认 8082）→ 应用（生产）
#  端口取自 .env；渲染逻辑与免 sudo 的 deploy/tests/nginx-dryrun.sh 完全相同（deploy/nginx/render.sh）。
#
#  对系统的改动：/etc/nginx/sites-available/self-system.conf（新增）、sites-enabled 中的同名链接（新增）、
#  Nginx 设为开机自启并重载。校验不通过时会撤回链接并返回非 0，不会留下半启用状态。
#  仓库目录内不会产生 root 属主的文件（渲染结果先写在 /tmp）。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
TEMPLATE="$ROOT/deploy/nginx/self-system.conf"
SITE="/etc/nginx/sites-available/self-system.conf"
LINK="/etc/nginx/sites-enabled/self-system.conf"
DRYRUN_DIR="$ROOT/deploy/.run/nginx-dryrun"
MODE=${1:-}
NGINX_BIN=$(command -v nginx 2>/dev/null || echo /usr/sbin/nginx)

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }
port() { local v; v="$(getenv "$1")"; [ -n "$v" ] || v="$2"; echo "$v"; }
NC=$(port NGINX_CONTROL_PORT 8080); NA=$(port NGINX_APP_DEV_PORT 8081); NP=$(port NGINX_APP_PROD_PORT 8082)

nginx_master() { systemctl show -p MainPID --value nginx 2>/dev/null | grep -E '^[0-9]+$' || echo 0; }

# 私有试跑实例的 pid（仅当 pid 文件指向的进程确实是它时才输出，避免 pid 被复用后误判）
dryrun_pid() {
    local p=""
    [ -f "$DRYRUN_DIR/nginx.pid" ] && p=$(cat "$DRYRUN_DIR/nginx.pid" 2>/dev/null || true)
    if [[ "${p:-}" =~ ^[0-9]+$ ]] && [ -r "/proc/$p/cmdline" ] && kill -0 "$p" 2>/dev/null \
       && tr '\0' ' ' < "/proc/$p/cmdline" | grep -q "nginx-dryrun"; then
        echo "$p"
    fi
}

# 不算作"端口冲突"的进程：系统 Nginx 的主进程及其工作进程、私有试跑实例及其工作进程。
# 输出形如 |pid|pid|…，便于用子串判断成员
skip_list() {
    local m d p out="|"
    m=$(nginx_master); d=$(dryrun_pid)
    for p in $m $(pgrep -P "$m" 2>/dev/null || true) ${d:-0} $(pgrep -P "${d:-0}" 2>/dev/null || true); do
        [[ "$out" == *"|$p|"* ]] || out="$out$p|"
    done
    echo "$out"
}

# 这组端口上正在监听、且会让系统 Nginx 无法绑定的其他进程（pid，去重）
port_holders() {
    local skip pids p
    skip=$(skip_list)
    pids=$(ss -ltnpH 2>/dev/null | awk -v a=":$NC" -v b=":$NA" -v c=":$NP" '$4 ~ a"$" || $4 ~ b"$" || $4 ~ c"$" {print $NF}' \
           | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true)
    for p in $pids; do
        [[ "$skip" == *"|$p|"* ]] || echo "$p"
    done
}

# 系统主配置是否加载 sites-enabled（宝塔等面板通常不加载）
includes_sites_enabled() { grep -rqE 'include\s+(/etc/nginx/sites-enabled/\*|/etc/nginx/sites-enabled)' /etc/nginx/nginx.conf /etc/nginx/conf.d 2>/dev/null; }

precheck() {
    local bad=0 p
    echo "=== DevForge Nginx 站点预检（只读）==="
    if [ -x "$NGINX_BIN" ]; then echo "  nginx 可执行文件: $NGINX_BIN（$(nginx -v 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')）"; else echo "  未安装 nginx（先执行 deploy/01-install-host.sh）" >&2; return 1; fi
    [ -f "$TEMPLATE" ] || { echo "  缺少模板 $TEMPLATE" >&2; return 1; }
    [ -f "$ROOT/.env" ] || { echo "  缺少 $ROOT/.env" >&2; return 1; }
    if includes_sites_enabled; then echo "  主配置会加载 /etc/nginx/sites-enabled: 是"; else echo "  主配置会加载 /etc/nginx/sites-enabled: 否 —— 站点安装后不会被读取；宝塔环境请改用 deploy/nginx/public-sites.conf.example" >&2; bad=1; fi
    if [ -e "$SITE" ]; then echo "  站点配置文件: 已存在 $SITE（将按当前模板覆盖）"; else echo "  站点配置文件: 尚未安装"; fi
    if [ -L "$LINK" ]; then echo "  站点链接: 已启用"; else echo "  站点链接: 未启用"; fi
    p=$(dryrun_pid)
    if [ -n "$p" ]; then echo "  私有试跑实例: 运行中（pid $p），正式启用时会先停止它"; else echo "  私有试跑实例: 未运行"; fi
    echo "  系统 Nginx 服务: $(systemctl is-active nginx 2>/dev/null || true) / 开机自启 $(systemctl is-enabled nginx 2>/dev/null || true)"
    TMPDIR_PRECHECK=$(mktemp -d)
    trap 'rm -rf "${TMPDIR_PRECHECK:-}"' EXIT
    local tmpdir="$TMPDIR_PRECHECK"
    mkdir -p "$tmpdir/tmp"
    LISTEN_HOST=127.0.0.1 bash "$ROOT/deploy/nginx/render.sh" "$tmpdir/site.conf" | sed 's/^/  /'
    cat > "$tmpdir/nginx.conf" <<EOF
pid $tmpdir/nginx.pid;
error_log $tmpdir/error.log warn;
events { worker_connections 128; }
http {
    access_log off;
    client_body_temp_path $tmpdir/tmp/c; proxy_temp_path $tmpdir/tmp/p; fastcgi_temp_path $tmpdir/tmp/f;
    uwsgi_temp_path $tmpdir/tmp/u; scgi_temp_path $tmpdir/tmp/s;
    include $tmpdir/site.conf;
}
EOF
    if "$NGINX_BIN" -t -p "$tmpdir/" -c "$tmpdir/nginx.conf" >/dev/null 2>&1; then
        echo "  渲染结果语法检查（nginx -t）: 通过"
        echo "  监听地址与端口: $(grep -E '^\s*listen ' "$tmpdir/site.conf" | awk '{print $2}' | tr '\n' ' ')"
        echo "  上游（容器映射）端口: $(grep -oE 'server 127\.0\.0\.1:[0-9]+' "$tmpdir/site.conf" | sed 's/server //' | sort -u | tr '\n' ' ')"
    else
        echo "  渲染结果语法检查（nginx -t）: 未通过" >&2; "$NGINX_BIN" -t -p "$tmpdir/" -c "$tmpdir/nginx.conf" 2>&1 | sed 's/^/    /' >&2; bad=1
    fi
    local holders listeners
    listeners=$(ss -ltnH 2>/dev/null | awk -v a=":$NC" -v b=":$NA" -v c=":$NP" '$4 ~ a"$" || $4 ~ b"$" || $4 ~ c"$"' | wc -l)
    holders=$(port_holders | tr '\n' ' ')
    if [ -n "${holders// /}" ]; then
        for p in $holders; do
            echo "  端口 $NC/$NA/$NP: 被其他进程占用（pid $p: $(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | cut -c1-80)），启用会失败，请先处理" >&2; bad=1
        done
    elif [ "$listeners" -eq 0 ]; then
        echo "  端口 $NC/$NA/$NP: 空闲"
    elif [ -n "$(dryrun_pid)" ]; then
        echo "  端口 $NC/$NA/$NP: 目前只有私有试跑实例在用，没有其他占用"
    elif [ "$(id -u)" -eq 0 ]; then
        echo "  端口 $NC/$NA/$NP: 由系统 Nginx 监听（站点已启用，将按当前模板更新）"
    else
        # 非 root 看不到系统 Nginx 的进程归属；用监听是否存在 + 站点是否已启用来判断
        if [ -L "$LINK" ] && systemctl is-active --quiet nginx; then
            echo "  端口 $NC/$NA/$NP: 已有监听，站点已启用且系统 Nginx 在运行（应是系统 Nginx；非 root 无法核对进程归属）"
        else
            echo "  端口 $NC/$NA/$NP: 已有监听，但站点尚未启用——可能被其他进程占用，启用会失败（用 sudo 运行可核对）" >&2; bad=1
        fi
    fi
    if [ "$bad" -eq 0 ]; then echo "=== 预检通过，可以执行: sudo bash $ROOT/deploy/04-nginx-enable.sh ==="; return 0; fi
    echo "=== 预检未通过 ===" >&2; return 1
}

case "$MODE" in
    --check) precheck; exit $? ;;
    ""|--disable) ;;
    *) echo "用法: $0 [--check | --disable]" >&2; exit 2 ;;
esac
[ "$(id -u)" -eq 0 ] || { echo "请用 sudo 运行本脚本（预检可加 --check，不需要 root）" >&2; exit 1; }
command -v nginx >/dev/null 2>&1 || { echo "未安装 nginx（先执行 deploy/01-install-host.sh）" >&2; exit 1; }
[ -f "$TEMPLATE" ] || { echo "缺少模板 $TEMPLATE" >&2; exit 1; }
[ -f "$ROOT/.env" ] || { echo "缺少 $ROOT/.env" >&2; exit 1; }
includes_sites_enabled || { echo "提示：当前 Nginx 的主配置没有加载 /etc/nginx/sites-enabled，站点文件已安装但不会被读取。" >&2; echo "      宝塔环境请改用 deploy/nginx/public-sites.conf.example 的做法（在面板站点配置中粘贴）。" >&2; }

if [ "$MODE" = "--disable" ]; then
    rm -f "$LINK"
    nginx -t
    systemctl is-active --quiet nginx && systemctl reload nginx
    echo "已停用 self-system 站点（配置文件保留在 $SITE；Docker 直连端口不受影响）"
    exit 0
fi

# 免 sudo 试跑的私有实例如果还在运行，会占用同一组端口，必须先停掉
p=$(dryrun_pid)
if [ -n "$p" ]; then
    echo "检测到私有试跑实例（pid $p），正在停止…"
    kill -QUIT "$p" 2>/dev/null || true
    for _ in $(seq 1 40); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
    if kill -0 "$p" 2>/dev/null; then
        echo "  平滑停止超过 20 秒（仍有连接未关闭），改为强制结束"
        pkill -KILL -P "$p" 2>/dev/null || true
        kill -KILL "$p" 2>/dev/null || true
        sleep 1
    fi
    if kill -0 "$p" 2>/dev/null; then
        echo "无法停止私有试跑实例（pid $p），为避免端口冲突，未做任何改动。可先执行: bash deploy/tests/nginx-dryrun.sh stop" >&2
        exit 1
    fi
    rm -f "$DRYRUN_DIR/nginx.pid"
fi

# 这些端口上如果还有别的进程在监听，后面一定失败，提前说明
holders=$(port_holders | tr '\n' ' ')
if [ -n "${holders// /}" ]; then
    echo "以下进程已占用 $NC/$NA/$NP 端口（pid: $holders），系统 Nginx 无法绑定。请先停止它们再重试。" >&2
    exit 1
fi

# 渲染结果先写到 /tmp（root 属主），不往仓库目录里写文件
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
chown root:root "$tmp"; chmod 0644 "$tmp"
LISTEN_HOST=127.0.0.1 bash "$ROOT/deploy/nginx/render.sh" "$tmp" | sed 's/^/  /'

withdraw() {
    rm -f "$LINK"
    systemctl is-active --quiet nginx && systemctl reload nginx || true
    echo "已撤回站点链接；配置文件保留在 $SITE 供检查。" >&2
}

install -m 0644 "$tmp" "$SITE"
ln -sfn "$SITE" "$LINK"
if ! nginx -t 2>&1 | sed 's/^/  /'; then
    withdraw
    echo "nginx -t 未通过，系统 Nginx 的运行配置未改变。" >&2
    exit 1
fi
systemctl enable --now nginx >/dev/null 2>&1 || { withdraw; echo "无法启动 nginx 服务" >&2; exit 1; }
systemctl reload nginx
master=$(nginx_master)

# 验证：这组端口确实由系统 Nginx（主进程或其工作进程）在监听，且没有意外监听 80/443
ok=0
for _ in $(seq 1 20); do
    ok=1
    for p in "$NC" "$NA" "$NP"; do
        line=$(ss -ltnpH 2>/dev/null | awk -v p=":$p" '$4 ~ p"$"' || true)
        grep -qE "pid=($master|$(pgrep -P "$master" 2>/dev/null | tr '\n' '|' | sed 's/|$//' || true))[(),]" <<<"$line" || ok=0
    done
    [ "$ok" -eq 1 ] && break
    sleep 0.5
done
if [ "$ok" -ne 1 ]; then
    withdraw
    echo "站点没有在预期端口上监听（原因见 nginx 的报错: journalctl -u nginx 或 /var/log/nginx/error.log）。" >&2
    exit 1
fi

echo
echo "Nginx 已启用 self-system 站点（仅回环地址；Docker 直连端口保持不变）："
echo "  控制台      http://127.0.0.1:$NC"
echo "  应用(开发)  http://127.0.0.1:$NA"
echo "  应用(生产)  http://127.0.0.1:$NP"
ss -ltnH 2>/dev/null | awk -v a=":$NC" -v b=":$NA" -v c=":$NP" '$4 ~ a"$" || $4 ~ b"$" || $4 ~ c"$" {print "  监听: " $4}'
echo "  监听 80/443 的套接字数: $(ss -ltnH 2>/dev/null | grep -cE ':(80|443)[[:space:]]' || true)（回环模式下应为 0）"
