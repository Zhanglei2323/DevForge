#!/usr/bin/env bash
# =============================================================================
#  启用 DevForge 的公网访问：域名 + HTTPS 证书 + 自动续期（部署第 5 步，需要 root）
#
#  用法（在服务器终端中执行；按提示在终端里输入 sudo 密码。密码只输入到终端，本脚本不读取、不记录、不传递密码）：
#      bash deploy/05-public-https-enable.sh --check      # 预检，不需要 root，不改任何东西
#      sudo bash deploy/05-public-https-enable.sh            # 安装 Certbot → 申请证书 → 安装站点 → nginx -t → reload → 续期演练
#      sudo bash deploy/05-public-https-enable.sh --reapply  # 模板或 .env 里的域名、端口更新后重新套用站点（不碰证书）；同时输出验收信息与日志副本
#      sudo bash deploy/05-public-https-enable.sh --disable  # 停用公网站点（回环站点 127.0.0.1:8080/8081/8082 与 SSH 转发不受影响）
#      sudo bash deploy/05-public-https-enable.sh --logs     # 把 Nginx 最近的错误 / 访问日志另存到 deploy/.run/ 供普通用户查看
#
#  域名取自 .env（PUBLIC_DOMAIN_*，非敏感）。开发环境整站和生产环境里要求登录的应用，用的是“控制台登录 → 一次性令牌 →
#  应用主机名自己的授权 Cookie”，不需要 IP 白名单（见 deploy/nginx/self-system-public.conf 文件头第 9 点）。
#  站点配置由 deploy/nginx/render-public.sh 按 deploy/nginx/self-system-public.conf 渲染 ——
#  与 deploy/tests/nginx-public-dryrun.sh 的试跑用的是同一份模板和渲染逻辑。
#
#  对系统的改动：
#      /etc/nginx/sites-available/self-system-public.conf（新增）、sites-enabled 中的同名链接（新增）
#      apt 安装 certbot；/etc/letsencrypt/（账号、证书、续期配置、续期后重载 Nginx 的钩子）；/var/www/letsencrypt（ACME 验证目录）
#      服务器防火墙（ufw）处于启用状态、且没有放行 80/443 时，会在终端里询问是否放行
#  --reapply 只改写 /etc/nginx/sites-available/self-system-public.conf 这一个文件（改写前的那一份保存在
#  backups/task08-public-https-<时间>/self-system-public.conf.before-reapply），新配置没有通过 nginx -t 时自动换回。
#  不做：不改 SSH 配置、不改 Docker 与容器、不动回环站点 self-system.conf、不清理任何数据。
#
#  备份与回滚：改动前把 /etc/nginx 打包到 backups/task08-public-https-<时间>/；任何一步失败都会撤回公网站点链接，
#  系统 Nginx 回到改动前的运行状态。手动回滚：sudo bash deploy/05-public-https-enable.sh --disable
#  （证书与 Certbot 可以留着：不生效，也不影响别的服务）。
# =============================================================================
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l      # 如有库需要升级，只列出受影响的服务，不自动重启

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SITE="/etc/nginx/sites-available/self-system-public.conf"
LINK="/etc/nginx/sites-enabled/self-system-public.conf"
ACME_ROOT="/var/www/letsencrypt"
PROBE_TEXT="self-system-acme-probe"   # 自检用的验证文件内容
PROBE_REASON=""
HOOK="/etc/letsencrypt/renewal-hooks/deploy/nginx-reload.sh"
LOG_DIR="$ROOT/deploy/.run"
NGINX_BIN=$(command -v nginx 2>/dev/null || echo /usr/sbin/nginx)
TARGET_USER="${SUDO_USER:-$(stat -c %U "$ROOT")}"
MODE=""; SKIP_DNS=0
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_DIR="$ROOT/backups/task08-public-https-$STAMP"
LOG="$LOG_DIR/public-https-$STAMP.log"
INSTALLED=0            # 本次是否已经把公网站点链接装上（失败时据此撤回）
STEPS=0; STEP_NAME=""
RELOADED=0            # 本次是否已经走到“重载 Nginx”这一步（出错时据此说明线上有没有变化）
# 有没有可以交互的终端：必须在重定向日志之前判断（重定向之后标准输出不再是终端）
INTERACTIVE=0
if [ -t 0 ] && { : </dev/tty; } 2>/dev/null; then INTERACTIVE=1; fi

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[1;32mOK\033[0m  %s\n' "$*"; }
info() { printf '         %s\n' "$*"; }
warn() { printf '    \033[1;33m注意\033[0m  %s\n' "$*" >&2; }
usage() { sed -n '4,12p' "$0" | sed -E 's/^#( |$)//'; }

. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ROOT/.env"; }
port() { local v; v="$(getenv "$1")"; [ -n "$v" ] || v="$2"; echo "$v"; }
valid_ip() {   # IPv4 / IPv6，可带 /掩码长度
    [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?$ || "$1" =~ ^([0-9A-Fa-f]{0,4}:)([0-9A-Fa-f]{0,4}:)*[0-9A-Fa-f]{0,4}(/[0-9]{1,3})?$ ]]
}

# 撤回：去掉公网站点链接，系统 Nginx 回到改动前的运行状态（配置文件保留在 sites-available 供检查）
withdraw() {
    INSTALLED=0
    rm -f "$LINK"
    if systemctl is-active --quiet nginx; then nginx -t >/dev/null 2>&1 && systemctl reload nginx || true; fi
    echo "已撤回公网站点链接；回环站点与 Docker 直连端口不受影响。配置文件保留在 $SITE 供检查。" >&2
}
die() {
    printf '\n\033[1;31m失败: %s\033[0m\n' "$*" >&2
    [ "$INSTALLED" = "1" ] && withdraw
    [ -f "$LOG" ] && [ -s "$LOG" ] && echo "日志: $LOG" >&2
    exit 1
}
on_error() {
    local rc=$?
    trap - ERR
    # 出错处理只在主流程里生效。命令替换（$(…)）里的命令失败时，这个函数是在子进程里被调用的：
    # 那里只结束子进程，不撤回站点，也不打印“没有完成”——真正的失败由紧跟其后的显式检查来报告
    [ "${BASH_SUBSHELL:-0}" -eq 0 ] || exit "$rc"
    warn "第 $STEPS 步（${STEP_NAME:-初始化}）没有完成，详见上面的输出。"
    if [ "$MODE" = reapply ]; then
        if [ "$RELOADED" = "1" ]; then warn "站点配置文件已换成新渲染的那一份；如果线上有异常，用上面的回滚命令换回。"
        else warn "站点配置文件没有被改动，Nginx 也没有重载，线上仍是重新套用之前的状态。"; fi
    fi
    [ "$INSTALLED" = "1" ] && withdraw
    [ -f "$LOG" ] && echo "日志: $LOG" >&2
    exit "$rc"
}
step() { STEPS=$((STEPS + 1)); STEP_NAME="$1"; say "$STEPS. $1"; }

# 终端里的一次确认（只读 /dev/tty；没有终端时一律当作“否”）
confirm() {
    local answer=""
    [ "$INTERACTIVE" = "1" ] || { warn "没有可以交互的终端，按“否”处理：$*"; return 1; }
    read -r -p "    $* [y/N] " answer </dev/tty || true
    [[ "$answer" =~ ^[Yy] ]]
}

# 控制端是否已经带上“应用访问授权”的接口（TASK-08 的控制镜像）。公网入口的授权跳转要用到它：
# 没有这个接口就启用公网站点的话，开发环境与受保护的应用谁也打不开
control_has_dev_access() {
    local code
    code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H "X-Devforge-Entry: https://$DC" \
        "http://127.0.0.1:$(port CONTROL_PORT 42617)/__devforge/check" || true)
    [ "$code" = "401" ]
}

# 重载是异步的：reload 命令返回时，新加的监听端口往往还没就绪（实测要再过最多约 100 毫秒）。
# 所以重载之后要等端口真正开始监听再继续，否则紧接着的自检会连到一个还没打开的端口。
wait_listening() {   # $@ = 端口；最多等 15 秒
    local p i ready
    for i in $(seq 1 150); do
        ready=1
        for p in "$@"; do
            ss -ltnH | awk -v suf=":$p" 'substr($4, length($4) - length(suf) + 1) == suf && $4 !~ /^127\.0\.0\.1:/ {f=1} END {exit !f}' || ready=0
        done
        [ "$ready" = "1" ] && return 0
        sleep 0.1
    done
    return 1
}

reload_nginx() {   # $@ = 重载后应当开始监听的端口
    nginx -t 2>&1 | sed 's/^/         /'
    systemctl is-active --quiet nginx || systemctl enable --now nginx >/dev/null 2>&1
    systemctl reload nginx
    [ $# -eq 0 ] && return 0
    wait_listening "$@" && return 0
    nginx_diagnostics
    die "重载之后端口 $* 没有在 15 秒内开始监听（现场信息见上）"
}

# 证书文件是否存在、能否解析、是否覆盖三个域名
cert_ok() {   # $1=live 目录
    [ -s "$1/fullchain.pem" ] && [ -s "$1/privkey.pem" ] || return 1
    openssl x509 -in "$1/fullchain.pem" -noout >/dev/null 2>&1 || return 1
    openssl pkey -in "$1/privkey.pem" -noout >/dev/null 2>&1 || return 1     # 私钥是 PKCS#8 格式，不能用 x509 去读
    openssl x509 -in "$1/fullchain.pem" -noout -ext subjectAltName 2>/dev/null | grep -q "DNS:$DP"
}

# 排查用的现场信息：监听、服务状态、最近日志
nginx_diagnostics() {
    # 只是给排查提供信息：其中任何一条命令失败都不能让脚本在这里中断
    echo "----- Nginx 现场信息（用于排查）-----"
    echo "  监听 80/443: $(ss -ltnpH 2>/dev/null | awk '$4 ~ /:(80|443)$/ {print $4 " " $6}' | sed 's/users:((//; s/,fd=[0-9]*))*//g' | tr '\n' ';' | sed 's/;$//')" || true
    echo "  服务状态: $(systemctl is-active nginx 2>/dev/null || echo 未知)；已启用的站点: $(ls /etc/nginx/sites-enabled/ 2>/dev/null | tr '\n' ' ')" || true
    echo "  nginx 服务最近日志:"
    { journalctl -u nginx -n 6 --no-pager 2>/dev/null || true; } | tail -n 6 | sed 's/^/    /' || true
    echo "  error.log 最后几行:"
    { tail -n 6 /var/log/nginx/error.log 2>/dev/null || true; } | cut -c1-220 | sed 's/^/    /' || true
    echo "  验证目录: $(ls -la "$ACME_ROOT/.well-known/acme-challenge/" 2>/dev/null | tail -n +2 | awk '{print $1, $3, $9}' | tr '\n' ';')" || true
    echo "  完整日志: $LOG"
    echo "------------------------------------"
    return 0
}

# 请求一次验证路径，按结果说明原因。$1=连接地址 $2=Host 头 $3=说明（本机回环 / 经公网地址）
# 通过返回 0；不通过返回 1，原因放在 PROBE_REASON 里。无论成败都打印状态码和 curl 退出码，不笼统地说“取到空”
acme_probe() {
    local addr=$1 host=$2 label=$3 body code rc=0 reason
    body=$(mktemp)
    code=$(curl -s --noproxy '*' -m 10 -o "$body" -w '%{http_code}' -H "Host: $host" "http://$addr/.well-known/acme-challenge/$probe" 2>/dev/null) || rc=$?
    # 去掉首尾空白再比较（验证文件末尾有换行）
    local got; got=$(head -c 200 "$body" 2>/dev/null | tr -d '\r\n' )
    rm -f "$body"
    if [ "$code" = "200" ] && [ "${got%% *}" = "$PROBE_TEXT" ] && [ "$(echo "$got" | tr -d '[:space:]')" = "$PROBE_TEXT" ]; then
        echo "    OK    $label  Host=$host → HTTP 200，内容正确"
        return 0
    fi
    case "$rc:$code" in
        7:000)  reason="连接被拒绝（curl 退出码 7）：这个地址的 80 端口上没有监听" ;;
        28:000) reason="连接超时（curl 退出码 28）：被防火墙丢弃，或地址不可达" ;;
        52:000|56:000) reason="连接被对端断开、没有应答（curl 退出码 $rc）：请求落到了默认站点，Host 没有匹配到站点配置" ;;
        0:301|0:302|0:307|0:308) reason="被跳转（HTTP $code）：验证路径被 HTTP→HTTPS 跳转规则截住" ;;
        0:403) reason="HTTP 403：文件存在但无权读取（目录或文件权限）" ;;
        0:404) reason="HTTP 404：Nginx 已应答，但读不到验证文件（webroot 路径或权限不一致，或文件不存在）" ;;
        0:200) reason="HTTP 200 但内容不对：请求被转给了上游，没有由 Nginx 的验证目录应答（取到: ${got:-空}）" ;;
        *)     reason="HTTP ${code}（curl 退出码 $rc）" ;;
    esac
    echo "    失败  $label  Host=$host → $reason"
    PROBE_REASON="$label（Host=$host）：$reason"
    return 1
}

# 渲染站点配置到临时文件（root 属主，不往仓库目录里写文件）。渲染失败时不改动 $1，也不留下临时文件
render_site() {   # $1=输出文件  $2=1 时只输出 HTTP 部分
    local tmp rc=0
    tmp=$(mktemp)
    HTTP_ONLY=${2:-0} LISTEN_HTTP=80 LISTEN_HTTPS="443 ssl" bash "$ROOT/deploy/nginx/render-public.sh" "$tmp" | sed 's/^/         /' || rc=$?
    if [ "$rc" = 0 ]; then
        cat "$tmp" > "$1"
        [ "$1" = /dev/null ] || chmod 0644 "$1"
    fi
    rm -f "$tmp"
    return "$rc"
}

dns_check() {   # $1=是否允许与本机公网 IP 不一致
    local d pub r
    pub=$(curl -s -m 4 http://100.100.100.200/latest/meta-data/eipv4 2>/dev/null || true)
    [[ "$pub" =~ ^[0-9.]+$ ]] || pub=$(curl -s -m 4 http://100.100.100.200/latest/meta-data/public-ipv4 2>/dev/null || true)
    [[ "$pub" =~ ^[0-9.]+$ ]] || pub=""
    PUBLIC_IP="$pub"
    [ -n "$pub" ] && info "本机公网 IP（阿里云元数据）: $pub" || warn "没有从元数据取得本机公网 IP，下面只列出解析结果"
    for d in "$DC" "$DD" "$DP"; do
        r=$(getent ahostsv4 "$d" | awk '{print $1}' | sort -u | tr '\n' ' ' | sed 's/ *$//')
        [ -n "$r" ] || die "域名 $d 解析不到 A 记录"
        if [ "$1" != "1" ] && [ -n "$pub" ] && [ "$r" != "$pub" ]; then
            die "域名 $d 解析到 [$r]，不是本机公网 IP $pub。请先在 DNS 里改好（确认无误可加 --skip-dns-check）"
        fi
        info "$d → $r"
    done
    ok "三个域名都解析到本机"
}

# ---------------------------------------------------------------- 只读预检
precheck() {
    local bad=0 k v d
    echo "=== DevForge 公网访问预检（只读）==="
    for k in PUBLIC_DOMAIN_CONTROL PUBLIC_DOMAIN_APP_DEV PUBLIC_DOMAIN_APP_PROD; do
        [ -n "$(getenv "$k")" ] || { echo "  .env 中缺少 $k（公网域名）" >&2; bad=1; }
    done
    [ "$bad" = "0" ] || { echo "=== 预检未通过 ===" >&2; return 1; }
    DC=$(getenv PUBLIC_DOMAIN_CONTROL); DD=$(getenv PUBLIC_DOMAIN_APP_DEV); DP=$(getenv PUBLIC_DOMAIN_APP_PROD)
    echo "  域名: 控制台 $DC；开发环境 $DD；生产环境 $DP"
    if render_site /dev/null >/dev/null 2>&1; then echo "  站点模板渲染: 通过"
    else echo "  站点模板渲染: 未通过:" >&2; render_site /dev/null >&2 || true; bad=1; fi
    echo "  系统 Nginx: $(nginx -v 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')，服务 $(systemctl is-active nginx 2>/dev/null || echo 未知)"
    if [ -L "$LINK" ]; then echo "  公网站点: 已启用"; else echo "  公网站点: 未启用"; fi
    if command -v certbot >/dev/null 2>&1; then echo "  Certbot: $(certbot --version 2>&1)"; else echo "  Certbot: 未安装"; fi
    if [ -r "/etc/letsencrypt/live/$DC/fullchain.pem" ]; then
        echo "  证书: $(openssl x509 -in "/etc/letsencrypt/live/$DC/fullchain.pem" -noout -enddate)"
    else
        echo "  证书: 尚未申请（已申请的话需要 root 才能读取）"
    fi
    echo "  监听 80/443: $(ss -ltnH 2>/dev/null | awk '$4 ~ /:(80|443)$/ {print $4}' | tr '\n' ' ' | sed 's/ *$//')（未启用时应为空）"
    for v in CONTROL_PORT APP_FRONTEND_PORT APP_BACKEND_PORT APP_PROD_PORT; do
        d=$(port "$v" 0)
        if ss -ltnH 2>/dev/null | awk -v p=":$d" '$4 ~ p"$" && $4 !~ /^127\.0\.0\.1:/ {f=1} END {exit !f}'; then
            echo "  端口 $d（$v）监听在回环地址以外 —— Docker 端口会直接暴露到公网。执行前先把 .env 的 BIND_HOST 设为 127.0.0.1 并重新 up" >&2; bad=1
        fi
    done
    echo "  Docker 端口监听: $(ss -ltnH 2>/dev/null | awk '$4 ~ /^127\.0\.0\.1:42617$/ || $4 ~ /^127\.0\.0\.1:5378[0-9]$/ {print $4}' | tr '\n' ' ' | sed 's/ *$//')"
    if dns_check 1; then :; else bad=1; fi
    echo "  服务器防火墙: $(command -v ufw >/dev/null && echo '已安装 ufw（状态需要 root 才能读取）' || echo '未安装 ufw')"
    if control_has_dev_access; then echo "  控制端的授权接口: 已就绪（/__devforge/check 未授权返回 401）"
    else echo "  控制端的授权接口: 没有 —— 运行中的控制容器还不是 TASK-08 的镜像，先部署控制镜像再启用公网站点" >&2; bad=1; fi
    [ "$bad" = "0" ] || { echo "=== 预检未通过 ===" >&2; return 1; }
    echo "=== 预检通过。正式启用: sudo bash $ROOT/deploy/05-public-https-enable.sh ==="
    echo "启用前可以先免 sudo 试跑: bash deploy/tests/nginx-public-dryrun.sh start"
}

# ---------------------------------------------------------------- 保存日志的副本
save_logs() {
    local out="$LOG_DIR/nginx-logs-$STAMP.txt"
    mkdir -p "$LOG_DIR"
    {
        echo "# Nginx 日志副本  $(date '+%F %T %Z')"
        echo "## error.log（最后 200 行）"
        tail -n 200 /var/log/nginx/error.log 2>/dev/null || echo "(没有 error.log)"
        echo "## access.log（最后 60 行；只保留时间、方法与路径、状态码）"
        tail -n 60 /var/log/nginx/access.log 2>/dev/null | awk '{print $4, $6, $7, $9}' || true
    } > "$out"
    chown "$TARGET_USER" "$out" 2>/dev/null || true
    echo "Nginx 日志副本: $out"
    echo "--- error.log 最后 40 行 ---"
    tail -n 40 /var/log/nginx/error.log 2>/dev/null || echo "(没有 error.log)"
}

# ---------------------------------------------------------------- 自检（启用、重新套用之后共用）
# 每条都只是输出信息：任何一条失败都不应中断流程
show_verification() {
    local d out rc
    echo "         公网监听: $(ss -ltnH | awk '$4 ~ /:(80|443)$/ {print $4}' | tr '\n' ' ' | sed 's/ *$//')"
    echo "         回环监听（未改动）: $(ss -ltnH | awk '$4 ~ /^127\.0\.0\.1:(8080|8081|8082)$/ {print $4}' | tr '\n' ' ' | sed 's/ *$//')"
    http_code() {   # $@ = curl 参数；输出状态码，连接层面失败时说明原因
        out=$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$@" 2>/dev/null); rc=$?
        case "$rc" in 0) echo "$out" ;; 7) echo "连接被拒绝" ;; 35) echo "握手被拒绝" ;; 52|56) echo "连接被断开" ;; *) echo "失败（curl $rc）" ;; esac
    }
    for d in "$DC" "$DD" "$DP"; do
        echo "         http://$d/   → $(curl -s -o /dev/null -m 8 -w '%{http_code} → %{redirect_url}' -H "Host: $d" http://127.0.0.1/ || true)"
        echo "         https://$d/  → HTTP $(http_code --resolve "$d:443:127.0.0.1" "https://$d/")；证书校验结果码 $(curl -s -o /dev/null -m 8 -w '%{ssl_verify_result}' --resolve "$d:443:127.0.0.1" "https://$d/" 2>/dev/null || true)（0 = 通过）"
    done
    if [ -n "${PUBLIC_IP:-}" ]; then
        echo "         直接用 IP 访问 http://$PUBLIC_IP/  → $(http_code "http://$PUBLIC_IP/")（连接被断开 = 默认站点拒绝）"
        echo "         直接用 IP 访问 https://$PUBLIC_IP/ → $(http_code "https://$PUBLIC_IP/")（握手被拒绝 = 默认站点拒绝）"
    fi
    echo "         回环入口: $(for p in 8080 8081 8082; do printf '127.0.0.1:%s → %s   ' "$p" "$(curl -s -o /dev/null -m 8 -w '%{http_code}' "http://127.0.0.1:$p/" || echo 失败)"; done)"
    free -h | sed 's/^/         /'
    df -h / | sed -n '2p' | sed 's/^/         磁盘 /'
}

# ---------------------------------------------------------------- 正式启用
apply() {
    local k d p tmp cert_dir probe loop_ok pub_ok
    local -a mail_args
    [ "$(id -u)" -eq 0 ] || die "请用 sudo 运行本脚本（预检可加 --check，不需要 root）"
    [ -x "$NGINX_BIN" ] || die "未安装 nginx（先执行 deploy/01-install-host.sh）"
    mkdir -p "$LOG_DIR" "$BACKUP_DIR"
    chown "$TARGET_USER" "$LOG_DIR" "$BACKUP_DIR" 2>/dev/null || true
    chmod 700 "$BACKUP_DIR"
    exec > >(tee -a "$LOG") 2>&1
    trap on_error ERR
    echo "======================================================================"
    echo " DevForge 公网访问（域名 + HTTPS）  $(date '+%F %T %Z')   仓库: $ROOT"
    echo "======================================================================"

    # ---- 1. 读取配置 ----
    step "读取配置"
    for k in PUBLIC_DOMAIN_CONTROL PUBLIC_DOMAIN_APP_DEV PUBLIC_DOMAIN_APP_PROD; do
        [ -n "$(getenv "$k")" ] || die ".env 中缺少 $k（公网域名）"
    done
    DC=$(getenv PUBLIC_DOMAIN_CONTROL); DD=$(getenv PUBLIC_DOMAIN_APP_DEV); DP=$(getenv PUBLIC_DOMAIN_APP_PROD)
    CP=$(port CONTROL_PORT 42617); ADP=$(port APP_FRONTEND_PORT 53781); ABP=$(port APP_BACKEND_PORT 53783); APP=$(port APP_PROD_PORT 53780)
    info "控制台 https://$DC → 127.0.0.1:$CP；开发环境 https://$DD → 127.0.0.1:$ADP；生产环境 https://$DP → 127.0.0.1:$APP"

    # ---- 2. 运行环境 ----
    step "检查运行环境"
    for p in "$CP" "$ADP" "$APP"; do
        ss -ltnH | awk -v suf=":$p" 'index($4, "127.0.0.1" suf) == 1 {f=1} END {exit !f}' \
            || die "127.0.0.1:$p 没有在监听（容器没有启动？先执行 deploy/03-up.sh --with-prod）"
    done
    for p in "$CP" "$ADP" "$ABP" "$APP"; do
        if ss -ltnH | awk -v suf=":$p" '$4 !~ /^127\.0\.0\.1:/ && substr($4, length($4) - length(suf) + 1) == suf {print $4; f=1} END {exit !f}' | grep -q .; then
            die "Docker 端口 $p 还监听在回环地址以外，会直接暴露到公网。先把 .env 的 BIND_HOST 设为 127.0.0.1，再重新执行 deploy/03-up.sh"
        fi
    done
    control_has_dev_access || die "运行中的控制容器没有带“应用访问授权”的接口（TASK-08）。先部署 TASK-08 的控制镜像，再启用公网站点"
    ok "Docker 端口只监听 127.0.0.1（$CP / $ADP / $ABP / $APP）；控制端的授权接口已就绪"
    if ss -ltnH | awk '$4 ~ /:(80|443)$/ {f=1} END {exit !f}'; then
        # 已有监听：必须都是系统 Nginx 的进程（非 root 看不到归属，所以这里一定是 root 在执行）
        # 筛不到进程号时 grep 返回 1：不是失败，不能让 pipefail 把它当成错误
        tmp=$(ss -ltnpH | awk '$4 ~ /:(80|443)$/ {print $NF}' | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true)
        [ -n "$tmp" ] || die "80/443 已有监听，但读不到是哪个进程（ss 没有给出进程信息）。请在服务器终端里用 sudo 执行本脚本"
        for p in $tmp; do
            tr '\0' ' ' < "/proc/$p/cmdline" | grep -q nginx || die "80/443 被其他进程占用（pid $p: $(tr '\0' ' ' < "/proc/$p/cmdline" | cut -c1-60)），请先处理"
        done
        ok "80/443 由 Nginx 监听（站点已启用，将按当前模板更新）"
    else
        ok "80/443 空闲"
    fi

    # ---- 3. DNS ----
    step "核对 DNS"
    dns_check "$SKIP_DNS"

    # ---- 4. 备份 ----
    step "备份当前配置"
    tar -C /etc -czf "$BACKUP_DIR/etc-nginx.tar.gz" nginx
    for p in "$HOOK"; do
        if [ -f "$p" ]; then cp -p "$p" "$BACKUP_DIR/$(basename "$p")"; fi
    done
    chown -R "$TARGET_USER" "$BACKUP_DIR" 2>/dev/null || true
    ok "/etc/nginx 已备份到 $BACKUP_DIR/etc-nginx.tar.gz"
    ok "回滚命令: sudo bash $ROOT/deploy/05-public-https-enable.sh --disable"

    # ---- 6. 防火墙 ----
    step "检查服务器防火墙"
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | head -1 | grep -qi '^Status: active'; then
        info "ufw 已启用，当前规则："
        ufw status numbered 2>/dev/null | sed -n '1,40p' | sed 's/^/         /'
        if ufw status 2>/dev/null | grep -qE '^(80|443)(/(tcp|udp))?[[:space:]]|^Nginx (Full|HTTPS|HTTP)[[:space:]]'; then
            ok "ufw 已放行 80/443"
        elif confirm "服务器防火墙（ufw）没有放行 80/443，而证书申请与公网访问都需要这两个端口。现在放行吗？"; then
            ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
            ok "已放行: ufw allow 80/tcp、443/tcp"
        else
            die "没有放行 80/443，公网访问无法工作；未做任何改动"
        fi
    else
        info "ufw 未启用（以阿里云防火墙为准：需要在那里放行 TCP 22、80、443）"
        info "iptables INPUT 链: $(iptables -S INPUT 2>/dev/null | sed -n '2,16p' | tr '\n' ';' | cut -c1-400)"
    fi

    # ---- 7. Certbot ----
    step "安装 Certbot（Let's Encrypt ACME 客户端，Ubuntu 官方源）"
    if command -v certbot >/dev/null 2>&1; then
        ok "已安装: $(certbot --version 2>&1)"
    else
        apt-get -o DPkg::Lock::Timeout=300 -qq update
        apt-get -o DPkg::Lock::Timeout=300 -qq install -y certbot
        ok "已安装: $(certbot --version 2>&1)"
    fi

    # ---- 8. 证书 ----
    step "申请证书（三个域名共用一张，HTTP-01 验证）"
    cert_dir="/etc/letsencrypt/live/$DC"
    if [ -s "$cert_dir/fullchain.pem" ] && openssl x509 -in "$cert_dir/fullchain.pem" -noout -checkend 86400 >/dev/null 2>&1 \
       && openssl x509 -in "$cert_dir/fullchain.pem" -noout -ext subjectAltName 2>/dev/null | grep -q "DNS:$DP"; then
        ok "已有覆盖三个域名的有效证书，这次不重新申请（到期 $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -enddate | cut -d= -f2)）"
    else
        # 申请之前先把“HTTP 上的验证路径”逐项核对清楚；每一层失败的原因不同，分开报告
        info "先安装只有 HTTP（80）部分的配置，让验证路径可以访问；申请到证书后再换成完整配置"
        rm -f "$ACME_ROOT"/.well-known/acme-challenge/self-system-probe-*      # 上一次运行留下的探测文件
        render_site "$SITE" 1
        ln -sfn "$SITE" "$LINK"; INSTALLED=1
        reload_nginx 80
        ok "公网 HTTP 配置已加载，Nginx 已在 80 端口监听"
        mkdir -p "$ACME_ROOT/.well-known/acme-challenge"
        chmod 755 /var/www "$ACME_ROOT" "$ACME_ROOT/.well-known" "$ACME_ROOT/.well-known/acme-challenge"
        probe="self-system-probe-$STAMP"
        echo "$PROBE_TEXT" > "$ACME_ROOT/.well-known/acme-challenge/$probe"; chmod 644 "$ACME_ROOT/.well-known/acme-challenge/$probe"
        info "验证文件: $ACME_ROOT/.well-known/acme-challenge/$probe（内容: $PROBE_TEXT）"

        # (a) 本机回环自检：连接 127.0.0.1，Host 分别用三个域名。只说明本机的 Nginx 配置是否正确
        loop_ok=1
        for d in "$DC" "$DD" "$DP"; do acme_probe 127.0.0.1 "$d" "本机回环自检" || loop_ok=0; done
        if [ "$loop_ok" != "1" ]; then
            nginx_diagnostics
            # 只含验证路径的 HTTP 配置先留着（它不代理任何内容），方便手工核对；排查后用 --disable 撤掉
            INSTALLED=0
            die "本机回环自检没有通过 —— $PROBE_REASON。这是本机配置或时序的问题，与公网、防火墙无关；还没有联系 Let's Encrypt。
    可以手工核对: curl -H 'Host: $DC' http://127.0.0.1/.well-known/acme-challenge/$probe
    排查之后撤掉: sudo bash $ROOT/deploy/05-public-https-enable.sh --disable"
        fi
        ok "本机回环自检通过：三个域名的验证路径都返回了预期内容"

        # (b) 经公网地址自测：从本机连到自己的公网 IP。能说明 80 端口在本机确实对外打开；
        #     但有些云网络不允许实例访问自己的公网地址，所以这一项不通过时不能直接断定公网不可达
        if [ -n "${PUBLIC_IP:-}" ]; then
            pub_ok=1
            for d in "$DC" "$DD" "$DP"; do acme_probe "$PUBLIC_IP" "$d" "经公网地址自测" || pub_ok=0; done
            if [ "$pub_ok" = "1" ]; then
                ok "经公网地址自测通过：从本机连 $PUBLIC_IP 的 80 端口，三个域名都返回了预期内容"
            else
                warn "经公网地址自测没有通过（$PROBE_REASON）"
                warn "可能的原因：阿里云防火墙没有放行 TCP 80；或者云网络不允许从实例内部访问自己的公网地址。本机区分不了这两种情况"
                confirm "是否仍然让 Let's Encrypt 测试环境试一次？它从真正的外部网络来验证，不占用正式证书的失败次数；测试环境也失败就会停下" \
                    || { INSTALLED=0; die "已按你的选择停下，没有联系 Let's Encrypt。请先在阿里云防火墙确认已放行 TCP 80，或从外部网络打开 http://$DC/.well-known/acme-challenge/$probe 核对（应当显示 $PROBE_TEXT）。
    只含验证路径的 HTTP 配置先留着；撤掉: sudo bash $ROOT/deploy/05-public-https-enable.sh --disable"; }
            fi
        fi

        if [ -n "${CERTBOT_EMAIL:-}" ]; then mail_args=(-m "$CERTBOT_EMAIL"); else mail_args=(--register-unsafely-without-email); fi
        # (c) 先用 Let's Encrypt 测试环境走一遍真实的 HTTP-01 验证：由它的服务器从公网来取验证文件，
        #     与正式申请完全同一条路径，但失败次数的限制宽得多，不会消耗正式证书的额度
        info "Let's Encrypt 测试环境：从公网验证三个域名（不是正式证书）…"
        certbot certonly --staging --webroot -w "$ACME_ROOT" --cert-name "$DC-staging" -d "$DC" -d "$DD" -d "$DP" \
            --non-interactive --agree-tos --keep-until-expiring "${mail_args[@]}" \
            || { nginx_diagnostics; INSTALLED=0
                 die "测试环境验证失败 —— Let's Encrypt 的服务器没能从公网取到验证文件。常见原因：阿里云防火墙没有放行 TCP 80；域名没有解析到本机；本机防火墙拦截。还没有申请正式证书。
    可以在自己的浏览器里打开核对: http://$DC/.well-known/acme-challenge/$probe   （应当显示 $PROBE_TEXT）
    排查之后撤掉: sudo bash $ROOT/deploy/05-public-https-enable.sh --disable"; }
        rm -f "$ACME_ROOT/.well-known/acme-challenge/$probe"
        ok "测试环境验证通过：三个域名的 HTTP-01 验证从公网可达"

        # (d) 正式申请。上一步已经用同样的方式验证过，这一步一般不会再因为公网可达性失败
        info "正式申请证书…"
        certbot certonly --webroot -w "$ACME_ROOT" --cert-name "$DC" -d "$DC" -d "$DD" -d "$DP" \
            --non-interactive --agree-tos --keep-until-expiring "${mail_args[@]}" \
            || die "正式申请没有成功（测试环境那一步是通过的，所以不是公网可达性的问题）。请把上面的输出贴回来排查"
        # 显式核对：证书文件确实存在、能解析、覆盖三个域名（不依赖命令替换里的失败来报错）
        cert_ok "$cert_dir" || die "certbot 报告成功，但 $cert_dir 里没有可用的证书文件"
        ok "证书已签发，有效期到 $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -enddate | cut -d= -f2)"
        # 测试环境的证书用完就删，免得自动续期时再去续它
        certbot delete --cert-name "$DC-staging" --non-interactive >/dev/null 2>&1 \
            || warn "测试环境的证书 $DC-staging 没有删掉（不被任何站点使用）；可以执行: certbot delete --cert-name $DC-staging"
    fi
    info "证书域名: $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -ext subjectAltName | grep -oE 'DNS:[^,]+' | sed 's/DNS://' | tr '\n' ' ' | sed 's/ *$//')"
    info "签发者: $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -issuer | sed 's/^issuer=//')"

    # ---- 9. 站点 ----
    step "安装站点配置（nginx -t 通过后平滑重载）"
    render_site "$SITE"
    ln -sfn "$SITE" "$LINK"; INSTALLED=1
    RELOADED=1
    reload_nginx 80 443
    (umask 077; cat "$SITE" > "$BACKUP_DIR/self-system-public.conf.installed")
    ok "公网站点已启用: $SITE"

    # ---- 10. 续期 ----
    step "配置自动续期"
    install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
    cat > "$HOOK" <<'EOF'
#!/bin/sh
# 证书续期或重新申请之后让 Nginx 重新加载（由 Certbot 调用）。配置校验不通过时不重载，Certbot 会把错误报告出来。
nginx -t && systemctl reload nginx
EOF
    chmod 0755 "$HOOK"
    systemctl enable --now certbot.timer >/dev/null 2>&1 || true
    ok "续期后重载 Nginx 的钩子: $HOOK"
    ok "定时器 certbot.timer: $(systemctl is-enabled certbot.timer 2>/dev/null || echo 未知) / $(systemctl is-active certbot.timer 2>/dev/null || echo 未知)（每天两次检查，到期前 30 天内续期）"
    systemctl list-timers certbot.timer --no-pager 2>/dev/null | sed -n '2p' | sed 's/^/         下次运行: /' || true
    info "续期模拟测试（certbot renew --dry-run，连接 Let's Encrypt 的测试环境，不改动现有证书）…"
    if certbot renew --dry-run --cert-name "$DC" 2>&1 | grep -vE '^\s*$' | tail -n 12 | sed 's/^/         /'; then
        ok "续期模拟测试通过"
    else
        warn "续期模拟测试没有通过（不影响当前证书的使用，但需要排查：80 端口上的 ACME 路径要一直保持可访问）"
    fi

    # ---- 11. 验证 ----
    step "验证"
    trap - ERR
    INSTALLED=0
    show_verification
    echo
    echo "======================================================================"
    echo " 完成。"
    echo "   控制台      https://$DC"
    echo "   开发环境    https://$DD   （需要控制台登录；从控制台打开时自动授权）"
    echo "   生产环境    https://$DP   （公开；/todo-list 及其接口需要控制台登录）"
    echo "   SSH 转发    127.0.0.1:8080 / 8081 / 8082 不变"
    echo " 下一步: python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1"
    echo " 日志: $LOG"
    echo "======================================================================"
    sleep 1      # 等日志副本写完
}

# ---------------------------------------------------------------- 重新套用站点模板
# 站点模板（deploy/nginx/self-system-public.conf）或 .env 里的域名、端口更新之后使用。只做：
# 备份当前站点文件 → 按当前模板重新渲染 → nginx -t 通过后平滑重载 → 自检；最后输出验收要用的信息。
# 不碰证书（不申请、不续期）、不改防火墙、不动回环站点、不碰 Docker 与容器。
reapply() {
    local cert_dir before k nginx_test_out
    [ "$(id -u)" -eq 0 ] || die "请用 sudo 运行本脚本"
    [ -L "$LINK" ] && [ -f "$SITE" ] || die "公网站点还没有启用，不能用 --reapply。先执行: sudo bash $ROOT/deploy/05-public-https-enable.sh"
    mkdir -p "$LOG_DIR" "$BACKUP_DIR"
    chown "$TARGET_USER" "$LOG_DIR" "$BACKUP_DIR" 2>/dev/null || true
    chmod 700 "$BACKUP_DIR"
    exec > >(tee -a "$LOG") 2>&1
    trap on_error ERR
    echo "======================================================================"
    echo " DevForge 公网站点：按当前模板重新套用  $(date '+%F %T %Z')   仓库: $ROOT"
    echo "======================================================================"
    for k in PUBLIC_DOMAIN_CONTROL PUBLIC_DOMAIN_APP_DEV PUBLIC_DOMAIN_APP_PROD; do
        [ -n "$(getenv "$k")" ] || die ".env 中缺少 $k（公网域名）"
    done
    DC=$(getenv PUBLIC_DOMAIN_CONTROL); DD=$(getenv PUBLIC_DOMAIN_APP_DEV); DP=$(getenv PUBLIC_DOMAIN_APP_PROD)
    cert_dir="/etc/letsencrypt/live/$DC"
    before="$BACKUP_DIR/self-system-public.conf.before-reapply"

    step "核对证书（本模式不申请、不续期）"
    cert_ok "$cert_dir" || die "没有可用的证书（$cert_dir）。先检查: sudo certbot certificates"
    ok "证书可用，有效期到 $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -enddate | cut -d= -f2)，覆盖 $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -ext subjectAltName | grep -oE 'DNS:[^,]+' | sed 's/DNS://' | tr '\n' ' ' | sed 's/ *$//')"

    step "备份当前站点配置"
    cp -p "$SITE" "$before"
    chown -R "$TARGET_USER" "$BACKUP_DIR" 2>/dev/null || true
    ok "已备份到 $before"
    info "回滚命令: sudo cp $before $SITE && sudo nginx -t && sudo systemctl reload nginx"

    step "按当前模板重新渲染站点（nginx -t 通过后平滑重载）"
    render_site "$SITE"
    if ! nginx_test_out=$(nginx -t 2>&1); then
        # 新配置没有通过校验：换回重新渲染之前的那一份（运行中的 Nginx 一直没有重载，用的仍是旧配置）
        cat "$before" > "$SITE"
        printf '%s\n' "$nginx_test_out" | sed 's/^/         /'
        nginx -t >/dev/null 2>&1 || true
        die "新渲染的站点配置没有通过 nginx -t（校验输出见上，可能是模板有误），已换回之前的那一份。Nginx 没有重载，线上没有变化"
    fi
    RELOADED=1
    reload_nginx 80 443
    sleep 2      # 重载是异步的：等新的工作进程接手之后再自检
    (umask 077; cat "$SITE" > "$BACKUP_DIR/self-system-public.conf.installed")
    ok "公网站点已按当前模板更新: $SITE"
    control_has_dev_access && ok "控制端的授权接口已就绪" || warn "控制端的授权接口没有就绪（/__devforge/check）：开发环境与受保护的应用会打不开，请确认控制容器的镜像"

    step "自检"
    trap - ERR
    show_verification

    step "验收信息（只有 root 能读取的部分）"
    info "Nginx $(nginx -v 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+')，服务 $(systemctl is-active nginx 2>/dev/null || echo 未知)；nginx -t: $(nginx -t 2>&1 | tail -n 1)"
    info "已启用的站点: $(ls /etc/nginx/sites-enabled/ 2>/dev/null | tr '\n' ' ')"
    info "全部监听端口（TCP）: $(ss -ltnH | awk '{print $4}' | sort -u | tr '\n' ' ')"
    info "签发者: $(openssl x509 -in "$cert_dir/fullchain.pem" -noout -issuer | sed 's/^issuer=//')"
    info "续期定时器 certbot.timer: $(systemctl is-enabled certbot.timer 2>/dev/null || echo 未知) / $(systemctl is-active certbot.timer 2>/dev/null || echo 未知)（每天两次检查，到期前 30 天内续期）"
    info "下次运行: $(systemctl list-timers certbot.timer --no-pager 2>/dev/null | sed -n '2p' | sed 's/  */ /g')"
    info "续期后重载 Nginx 的钩子 $HOOK: $([ -x "$HOOK" ] && tr '\n' ' ' < "$HOOK" || echo '（没有安装）')"
    info "续期配置: $(grep -E '^(authenticator|installer|webroot_path|pref_challs|renew_hook|deploy_hook|server) ' "/etc/letsencrypt/renewal/$DC.conf" 2>/dev/null | tr '\n' ';' || true)"
    info "续期后自动执行的钩子目录 /etc/letsencrypt/renewal-hooks/deploy/: $(ls /etc/letsencrypt/renewal-hooks/deploy/ 2>/dev/null | tr '\n' ' ' || true)"
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | head -1 | grep -qi '^Status: active'; then
        info "服务器防火墙 ufw 已启用，当前规则："
        ufw status numbered 2>/dev/null | sed -n '1,40p' | sed 's/^/         /'
    else
        info "服务器防火墙: ufw 未启用（以阿里云防火墙为准：只放行 TCP 22、80、443）"
        info "iptables INPUT 链: $(iptables -S INPUT 2>/dev/null | sed -n '2,16p' | tr '\n' ';' | cut -c1-400)"
    fi
    save_logs
    echo
    echo "======================================================================"
    echo " 已按当前模板重新套用公网站点。"
    echo "   控制台      https://$DC"
    echo "   开发环境    https://$DD   （需要控制台登录；从控制台打开时自动授权）"
    echo "   生产环境    https://$DP   （公开；/todo-list 及其接口需要控制台登录）"
    echo "   SSH 转发    127.0.0.1:8080 / 8081 / 8082 不变"
    echo " 下一步: python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1"
    echo " 日志: $LOG"
    echo "======================================================================"
    sleep 1      # 等日志副本写完
}

# ---------------------------------------------------------------- 入口
while [ $# -gt 0 ]; do
    case "$1" in
        --check) MODE=check ;;
        --disable) MODE=disable ;;
        --logs) MODE=logs ;;
        --reapply) MODE=reapply ;;
        --skip-dns-check) SKIP_DNS=1 ;;
        --help|-h) usage; exit 0 ;;
        --allow-ip) die "已经不使用 IP 白名单：开发环境改为“控制台登录后自动授权”，不需要 --allow-ip（--help 查看用法）" ;;
        *) die "未知参数: $1（--help 查看用法）" ;;
    esac
    shift
done
MODE=${MODE:-apply}

case "$MODE" in
    check) precheck ;;
    disable)
        [ "$(id -u)" -eq 0 ] || die "请用 sudo 运行本脚本"
        rm -f "$LINK"
        nginx -t 2>&1 | sed 's/^/  /'
        systemctl is-active --quiet nginx && systemctl reload nginx
        echo "已停用公网站点（配置文件保留在 $SITE；证书与自动续期保留；回环站点与 Docker 直连端口不受影响）"
        ss -ltnH | awk '$4 ~ /:(80|443)$/ {print "  仍在监听: " $4}'
        ;;
    logs)
        [ "$(id -u)" -eq 0 ] || die "请用 sudo 运行本脚本"
        mkdir -p "$LOG_DIR"; chown "$TARGET_USER" "$LOG_DIR" 2>/dev/null || true
        save_logs ;;
    reapply) reapply ;;
    apply) apply ;;
esac
