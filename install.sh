#!/usr/bin/env bash
# =============================================================================
#  DevForge 一键安装
#
#      git clone <仓库地址> DevForge
#      cd DevForge
#      bash install.sh
#
#  在一台全新的 Ubuntu 24.04 服务器上从零装好 DevForge。安装中断后重复执行就是“修复”：
#  重新构建镜像（没变化的层直接用缓存）并按新配置重建容器。已有的 .env 和数据不会被改动。
#  实例已经在运行、要换版本时，用 bash deploy/release.sh <提交号>：先在独立的目录里构建、健康检查通过后才切换，可以回滚。
#
#  它做的事（每一步失败都会说明原因和处理办法）：
#    1. 检查操作系统、CPU、内存、Swap、磁盘
#    2. Docker 与 Docker Compose：没有就安装（调用 deploy/01-install-host.sh，需要 sudo）
#    3. 生成 .env：管理员账号、内部令牌、只监听本机的端口。已经存在的 .env 不覆盖
#    4. 检查端口是否被占用
#    5. 从源码构建镜像（deploy/02-build.sh）
#    6. 启动容器并等待就绪（deploy/03-up.sh）
#    7. 用管理员账号实际登录一次，确认可用
#    8. 显示访问地址
#
#  不会做的事：不开放防火墙端口，不改 SSH 配置，不清空任何数据，不把密码写进任何日志文件。
#  安装完成时服务只监听 127.0.0.1，通过 SSH 端口转发访问；要用域名和 HTTPS，见 docs/DEPLOY.md。
#
#  可选参数：
#      --skip-build   不重新构建镜像（镜像已经存在时使用）
#      --skip-host    不执行 deploy/01-install-host.sh（Docker、Swap、Nginx 都已经自己配置好时使用）
#      --yes          不询问，全部取默认值（管理员账号取环境变量 DEVFORGE_ADMIN_USERNAME / DEVFORGE_ADMIN_PASSWORD，
#                     没有就随机生成，并在最后显示一次密码）。没有终端时自动按这种方式运行
#      --allow-other-commit   最近一次用 deploy/release.sh 发布的提交不在这个目录的检出里，或者发布记录里没有提交号
#                             （那一次是用现成镜像发布的，或者是一次回滚）时，仍然按当前检出的内容重新构建。
#                             默认这两种情况都拒绝：前一种会把线上换回旧版本，后一种没法判断
#      -h, --help     显示这份说明
# =============================================================================
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$ROOT/.env"
RUN_DIR="$ROOT/deploy/.run"
DC="$ROOT/deploy/bin/dkr"
MIN_DISK_MB=12000        # 从零构建镜像需要的可用空间：一次完整构建实测占用约 9.3 GB（镜像 4.6 GB + 构建缓存 4.7 GB），再留出余量
REBUILD_DISK_MB=3000     # 三个镜像已存在、重新构建（缓存命中）时需要的可用空间
RUN_DISK_MB=1500         # 加 --skip-build、不构建镜像时需要的可用空间（数据卷与日志会持续增长，注意留余量）
LOW_MEM_MB=3500          # 物理内存低于这个数（MB）时，要求有足够的 Swap
MIN_SWAP_MB=3000
SKIP_BUILD=0 SKIP_HOST=0 YES=0 ALLOW_OTHER_COMMIT=0
STEP="开始"

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[1;32mOK\033[0m   %s\n' "$*"; }
info() { printf '         %s\n' "$*"; }
warn() { printf '    \033[1;33m注意\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31m失败\033[0m  %s\n\n' "$*" >&2; exit 1; }
usage() { sed -n '3,34p' "$0" | sed -E 's/^#( |$)//'; }

on_error() {
    local rc=$?
    # 命令替换 $(…) 里的命令失败时，这个函数是在子进程里被调用的：那里只结束子进程，由主流程紧接着的检查来报告
    [ "${BASH_SUBSHELL:-0}" -eq 0 ] || exit "$rc"
    trap - ERR
    printf '\n\033[1;31m失败\033[0m  第 %s 步（%s）没有完成（退出码 %s）。\n' "$STEP_NO" "$STEP" "$rc" >&2
    case "$STEP_NO" in
        2) info '安装 Docker 需要 root：请用有 sudo 权限的账号运行，或直接以 root 运行。' ;;
        5) info '构建日志在 deploy/.run/build-<服务名>.log。常见原因：网络拉不到基础镜像或软件包（稍后重试，或给 Docker 配置镜像加速）、内存不足、磁盘不足。' ;;
        6) info "查看容器日志：$DC compose --env-file .env logs --tail=80 app-dev control app-prod" ;;
    esac
    info '修复后直接重新执行  bash install.sh  即可，已完成的部分不会重做，数据不会丢。'
    exit "$rc"
}

# docker 命令：当前会话还不在这个组里时，以 docker 组的身份执行
dc() { "$DC" "$@"; }
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" "$ENV_FILE"; }
set_env() {   # $1=变量名 $2=值：已有就替换，没有就追加（值里不含换行）
    K="$1" V="$2" awk -F= 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]; done=0}
        { if ($1==k && !done) { print k "=" v; done=1 } else print }
        END { if (!done) print k "=" v }' "$ENV_FILE" > "$ENV_FILE.tmp" && cat "$ENV_FILE.tmp" > "$ENV_FILE" && rm -f "$ENV_FILE.tmp"
}
random_token() {   # 只含字母和数字的随机串，$1=长度
    local n=${1:-24} s
    if command -v openssl >/dev/null 2>&1; then s=$(openssl rand -base64 $((n + 12)) | tr -dc 'A-Za-z0-9')
    else s=$(head -c $((n + 40)) /dev/urandom | base64 | tr -dc 'A-Za-z0-9'); fi
    printf '%s' "${s:0:$n}"
}
docker_usable() { dc ps -q >/dev/null 2>&1 && dc compose version >/dev/null 2>&1; }
as_root() {   # 需要 root 的命令：已经是 root 就直接执行，否则用 sudo
    if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

while [ $# -gt 0 ]; do
    case "$1" in
        --skip-build) SKIP_BUILD=1 ;;
        --skip-host) SKIP_HOST=1 ;;
        --yes|-y) YES=1 ;;
        --allow-other-commit) ALLOW_OTHER_COMMIT=1 ;;
        -h|--help) usage; exit 0 ;;
        *) die "未知参数: $1（--help 查看用法）" ;;
    esac
    shift
done

INTERACTIVE=0
if [ "$YES" != "1" ] && [ -t 0 ] && [ -t 1 ]; then INTERACTIVE=1; fi
if [ -f "$ENV_FILE" ]; then FIRST_INSTALL=0; else FIRST_INSTALL=1; fi
cd "$ROOT"
[ -f docker-compose.yml ] && [ -f .env.example ] || die "请在 DevForge 仓库目录里运行本脚本（当前目录缺少 docker-compose.yml 或 .env.example）"
mkdir -p "$RUN_DIR"
trap on_error ERR

# 以 root 运行时，安装产生的文件最后交还给仓库的属主，普通用户以后才能直接管理
RUN_AS_USER="$(id -un)"
if [ "$(id -u)" -eq 0 ]; then OWNER="${SUDO_USER:-$(stat -c %U "$ROOT")}"; else OWNER="$(id -un)"; fi

echo "======================================================================"
echo " DevForge 安装   $(date '+%F %T')   目录: $ROOT"
echo "======================================================================"

# ---------------------------------------------------------------- 1. 系统检查
STEP_NO=1; STEP="系统检查"; say "1. $STEP"
SUPPORTED_OS=1
if [ -r /etc/os-release ]; then
    . /etc/os-release
    case "${ID:-}:${VERSION_ID:-}" in
        ubuntu:24.04) ok "操作系统 ${PRETTY_NAME}（已验证）" ;;
        ubuntu:2[0-9].*) warn "操作系统 ${PRETTY_NAME}：只在 Ubuntu 24.04 上做过完整验证，其他版本未经验证"; SUPPORTED_OS=0 ;;
        *) warn "操作系统 ${PRETTY_NAME}：只在 Ubuntu 24.04 上做过完整验证，其他系统未经验证（脚本按 Ubuntu / Debian 的方式安装依赖）"; SUPPORTED_OS=0 ;;
    esac
else
    warn "无法识别操作系统（缺少 /etc/os-release）；脚本按 Ubuntu / Debian 的方式安装依赖"; SUPPORTED_OS=0
fi
case "$(uname -m)" in
    x86_64) ok "CPU 架构 x86_64" ;;
    aarch64) warn "CPU 架构 aarch64（ARM64）：镜像只在 x86_64 上构建并实测过，ARM64 没有验证过，安装可能在构建镜像时失败" ;;
    *) die "不支持的 CPU 架构 $(uname -m)：镜像只在 x86_64 上构建并验证过" ;;
esac
CORES=$(nproc 2>/dev/null || echo 1)
[ "$CORES" -ge 2 ] && ok "CPU ${CORES} 核" || warn "只有 ${CORES} 核：构建镜像和运行 AI 任务会很慢，建议至少 2 核"
MEM_MB=$(awk '/^MemTotal:/{printf "%d", $2/1024}' /proc/meminfo)
ok "物理内存 $((MEM_MB / 1024)) GB $((MEM_MB % 1024)) MB"
AVAIL_MB=$(df -Pm "$ROOT" | awk 'NR==2{print $4}')
# 磁盘门槛按这次要不要构建镜像来定。三个镜像已经装好后再执行（升级、中断后恢复）时，
# 构建缓存命中、几乎不占新空间，不能再按“从零构建”的 12 GB 要求——否则刚好满足最低配置的机器
# 装完一次以后就再也执行不了本脚本
images_exist() {   # 本项目的三个镜像是否都已存在（Docker 还不可用或还没有 .env 时一律视为不存在）
    local p
    docker_usable || return 1
    p=$(getenv COMPOSE_PROJECT_NAME); p=$(echo "${p:-$(basename "$ROOT")}" | tr 'A-Z' 'a-z')
    local s
    for s in control app-dev app-prod; do dc image inspect "${p}-${s}:latest" >/dev/null 2>&1 || return 1; done
}
IMAGES_HERE=0
if [ "$SKIP_BUILD" = "1" ]; then
    NEED_DISK_MB=$RUN_DISK_MB
elif images_exist; then
    NEED_DISK_MB=$REBUILD_DISK_MB; IMAGES_HERE=1
else
    NEED_DISK_MB=$MIN_DISK_MB
fi
if [ "$AVAIL_MB" -lt "$NEED_DISK_MB" ]; then
    if [ "$IMAGES_HERE" = "1" ]; then
        die "可用磁盘空间不足：${AVAIL_MB} MB，重新构建镜像至少需要 ${NEED_DISK_MB} MB。三个镜像都还在，不重新构建可以直接启动：加 --skip-build 重新执行本脚本；或者先清理磁盘"
    fi
    [ "$SKIP_BUILD" = "1" ] && die "可用磁盘空间不足：${AVAIL_MB} MB，不构建镜像、直接启动至少需要 ${NEED_DISK_MB} MB。请清理磁盘后重新执行本脚本"
    die "可用磁盘空间不足：${AVAIL_MB} MB，构建镜像需要至少 ${NEED_DISK_MB} MB。请清理磁盘或换更大的数据盘"
fi
if [ "$IMAGES_HERE" = "1" ]; then ok "可用磁盘 $((AVAIL_MB / 1024)) GB（三个镜像已存在，这次重新构建命中缓存，占用很小）"
elif [ "$SKIP_BUILD" = "1" ]; then ok "可用磁盘 $((AVAIL_MB / 1024)) GB（按 --skip-build 不构建镜像）"
else ok "可用磁盘 $((AVAIL_MB / 1024)) GB"; fi
for c in curl git; do command -v "$c" >/dev/null 2>&1 || die "缺少命令 $c：请先安装（Ubuntu：sudo apt-get install -y curl git）"; done
command -v ss >/dev/null 2>&1 || die "缺少命令 ss（iproute2）：请先安装（Ubuntu：sudo apt-get install -y iproute2）"
ok "基础命令齐全"

# ---------------------------------------------------------------- 2. Docker 与宿主机
STEP_NO=2; STEP="Docker 与宿主机环境"; say "2. $STEP"
if [ "$SKIP_HOST" = "0" ]; then
    if [ -f "$RUN_DIR/host-install.done" ]; then
        ok "宿主机已经初始化过"
    else
        HOST_REASON=""
        if ! docker_usable; then
            [ "$SUPPORTED_OS" = "1" ] || die "这台机器上还没有可用的 Docker，而自动安装只支持 Ubuntu 24.04。请先按 Docker 官方文档安装 Docker Engine 与 Compose 插件，再重新执行本脚本"
            HOST_REASON="没有检测到可用的 Docker，现在安装 Docker Engine / Compose 插件（需要 root，可能要求输入密码）"
        elif [ "$INTERACTIVE" = "1" ]; then
            HOST_REASON="首次安装，配置 Swap、Nginx 与容器日志上限（Docker 已可用；需要 root，可能要求输入密码）"
        else
            info "Docker 已可用；非交互运行，跳过 Swap / Nginx / 容器日志上限的配置（需要时手动执行: sudo bash deploy/01-install-host.sh）"
        fi
        if [ -n "$HOST_REASON" ]; then
            if [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; then
                info "$HOST_REASON…"
                as_root env TARGET_USER="$OWNER" bash deploy/01-install-host.sh
                touch "$RUN_DIR/host-install.done" 2>/dev/null || true
            else
                warn "没有 root 权限，跳过宿主机初始化。请稍后手动执行: sudo bash deploy/01-install-host.sh"
            fi
        fi
    fi
else
    info "按 --skip-host 跳过宿主机初始化"
fi
docker_usable || die "Docker 不可用（或当前用户没有权限）。请确认 Docker Engine 与 Compose 插件已安装、当前用户在 docker 组里（加组后要重新登录），再重新执行本脚本"
ok "$(dc compose version | head -n 1)"
SWAP_MB=$(awk '/^SwapTotal:/{printf "%d", $2/1024}' /proc/meminfo)
if [ "$MEM_MB" -lt "$LOW_MEM_MB" ] && [ "$SWAP_MB" -lt "$MIN_SWAP_MB" ]; then
    die "物理内存 $((MEM_MB / 1024)) GB，Swap 只有 $((SWAP_MB / 1024)) GB：构建镜像时内存不够用，会被系统强行终止。请先把 Swap 加到 ${MIN_SWAP_MB} MB 以上（sudo bash deploy/01-install-host.sh 会配置 4 GB），或使用内存更大的服务器"
fi
[ "$SWAP_MB" -gt 0 ] && ok "Swap $((SWAP_MB / 1024)) GB" || info "没有配置 Swap（内存充足时可以不配）"

# ---------------------------------------------------------------- 3. 配置文件
STEP_NO=3; STEP="生成配置文件 .env"; say "3. $STEP"
ADMIN_USER="" ADMIN_PASS="" GENERATED_PASS=""
if [ "$FIRST_INSTALL" = "1" ]; then
    ADMIN_USER="${DEVFORGE_ADMIN_USERNAME:-}"
    ADMIN_PASS="${DEVFORGE_ADMIN_PASSWORD:-}"
    if [ "$INTERACTIVE" = "1" ]; then
        echo
        info "设置控制台的管理员账号。密码要求 8 位以上，只能包含字母、数字和 _ . / : + = @ % , -"
        info "（直接回车 = 账号 admin、随机密码，安装完成时显示一次）"
        read -r -p "         管理员账号 [admin]: " ADMIN_USER < /dev/tty || ADMIN_USER=""
        [ -n "$ADMIN_USER" ] || ADMIN_USER=admin
        while :; do
            read -r -s -p "         管理员密码 [回车 = 随机生成]: " ADMIN_PASS < /dev/tty || ADMIN_PASS=""; echo
            if [ -z "$ADMIN_PASS" ]; then ADMIN_PASS=""; break; fi
            if ! printf '%s' "$ADMIN_PASS" | grep -qE '^[A-Za-z0-9_./:+=@%,-]{8,128}$'; then info "  密码不符合要求，请重新输入"; continue; fi
            read -r -s -p "         再输入一次: " ADMIN_PASS2 < /dev/tty || ADMIN_PASS2=""; echo
            [ "$ADMIN_PASS" = "$ADMIN_PASS2" ] && break
            info "  两次输入不一致，请重新输入"
        done
    fi
    [ -n "$ADMIN_USER" ] || ADMIN_USER=admin
    if [ -z "$ADMIN_PASS" ]; then ADMIN_PASS=$(random_token 24); GENERATED_PASS=1; fi
    printf '%s' "$ADMIN_USER" | grep -qE '^[A-Za-z0-9_.@-]{1,64}$' || die "管理员账号只能是字母、数字和 _ . @ -，长度 1 到 64"
    printf '%s' "$ADMIN_PASS" | grep -qE '^[A-Za-z0-9_./:+=@%,-]{8,128}$' || die "管理员密码不符合要求：8 位以上，只能包含字母、数字和 _ . / : + = @ % , -（通过 DEVFORGE_ADMIN_PASSWORD 传入时注意不要带引号或空格）"

    (umask 077; cp .env.example "$ENV_FILE")      # 先按只有属主可读的权限建出来，再往里写密码
    set_env AUTH_USERNAME "$ADMIN_USER"
    set_env AUTH_PASSWORD "$ADMIN_PASS"
    set_env INTERNAL_API_TOKEN "$(random_token 48)"
    chmod 600 "$ENV_FILE"
    ok "已生成 $ENV_FILE（权限 600）"
    info "管理员账号: $ADMIN_USER；密码$([ "$GENERATED_PASS" = "1" ] && echo '为随机生成，安装完成时显示一次' || echo '已设置')"
    info "服务只监听 127.0.0.1，通过 SSH 端口转发访问；要用域名和 HTTPS，安装后见 docs/DEPLOY.md"
else
    ok ".env 已存在，保持不变"
    U=$(getenv AUTH_USERNAME); P=$(getenv AUTH_PASSWORD)
    if [ -z "$U" ] || [ -z "$P" ] || [ "$U" = "yourname" ] || [ "$P" = "yourpassword" ]; then
        die ".env 里的 AUTH_USERNAME / AUTH_PASSWORD 没有配置（或是示例值）。没有登录鉴权时服务拒绝启动：请编辑 .env 填好管理员账号和密码后重新执行"
    fi
    if [ -z "$(getenv INTERNAL_API_TOKEN)" ]; then
        set_env INTERNAL_API_TOKEN "$(random_token 48)"
        ok ".env 里缺少内部令牌（应用的访问密码功能要用），已补上一个随机值"
    fi
    if [ -z "$(getenv BIND_HOST)" ]; then
        set_env BIND_HOST 127.0.0.1
        ok ".env 里没有指定监听地址，已按安全默认值补上 BIND_HOST=127.0.0.1（要对外直接开放请自己改成 0.0.0.0）"
    fi
fi

# ---------------------------------------------------------------- 4. 端口
STEP_NO=4; STEP="检查端口"; say "4. $STEP"
BIND=$(getenv BIND_HOST); BIND=${BIND:-0.0.0.0}; [ "$BIND" != "localhost" ] || BIND=127.0.0.1
PREFIX=$(getenv CONTAINER_PREFIX); PREFIX=${PREFIX:-digital-avatar}
PROJECT=$(getenv COMPOSE_PROJECT_NAME); PROJECT=$(echo "${PROJECT:-$(basename "$ROOT")}" | tr 'A-Z' 'a-z')      # 与 deploy/02-build.sh 同样的规则
# 本项目（同一个 COMPOSE_PROJECT_NAME）已有的容器正占着端口：重建容器时会让出来，不算冲突。
# 必须按 compose 项目名判断，不能按容器名前缀——同一台机器上另一套安装往往用着相同的默认前缀，
# 按前缀判断会把它占用的端口当成自己的，端口检查形同虚设
MINE=$(dc ps -a --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}' 2>/dev/null | tr '\n' ' ' || true)   # 空格分隔的容器名列表
OURS=" $(printf '%s\n' $MINE | while read -r n; do
    if [ -n "$n" ]; then dc port "$n" 2>/dev/null | awk -F: '{print $NF}' || true; fi      # 还没有自己的容器时不能让循环以非零结束
done | tr '\n' ' ')"
# 这三个容器名已经属于另一套安装：compose 启动时会因“容器名已存在”失败。在构建镜像之前就说清楚
FOREIGN=""
for s in control app-dev app-prod; do
    n="${PREFIX}-${s}"
    case " $MINE " in *" $n "*) continue ;; esac
    if dc inspect "$n" >/dev/null 2>&1; then FOREIGN="$FOREIGN $n"; fi
done
[ -z "$FOREIGN" ] || die "容器名${FOREIGN} 已经属于这台机器上的另一套安装（不是 compose 项目 $PROJECT 的）。同一台机器上要装第二套，请编辑 .env：把 CONTAINER_PREFIX 换成别的前缀、COMPOSE_PROJECT_NAME 换成别的项目名，并把四个端口换成空闲的，然后重新执行本脚本"
taken() {   # $1=端口：有人在这个端口上监听，并且会挡住 BIND 地址上的监听
    ss -ltnH 2>/dev/null | awk -v p="$1" -v b="$BIND" '{
        a=$4; n=split(a, ch, ":"); if (ch[n] != p) next
        host=substr(a, 1, length(a) - length(ch[n]) - 1)
        # 对方监听在任意地址，或正好与 BIND 同地址，或 BIND 自己就是任意地址（此时同一端口的任何监听都会挡住它）
        if (host=="0.0.0.0" || host=="[::]" || host=="*" || host==b || b=="0.0.0.0" || b=="[::]" || b=="*") f=1
    } END {exit !f}'
}
BUSY=""
for pair in "控制台:CONTROL_PORT:42617" "开发环境前端:APP_FRONTEND_PORT:53781" "开发环境后端:APP_BACKEND_PORT:53783" "生产环境:APP_PROD_PORT:53780"; do
    name=${pair%%:*}; rest=${pair#*:}; key=${rest%%:*}; def=${rest#*:}
    port=$(getenv "$key"); port=${port:-$def}
    # 值必须是 1–65535 的整数。不做这一步的话，写错的值在占用检查里“查不到”会被当成可用
    if ! [[ "$port" =~ ^[0-9]{1,5}$ ]] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
        die "$key 的值不是有效端口（应为 1–65535 的整数，等号后只写数字）。请编辑 .env 修正后重新执行本脚本"
    fi
    case " $OURS " in *" $port "*) continue ;; esac
    if taken "$port"; then BUSY="$BUSY $name($key=$port)"; fi
done
[ -z "$BUSY" ] || die "端口已被其他程序占用：$BUSY。请编辑 .env 换成空闲的端口（对应的大写变量名已列出），然后重新执行本脚本。查看谁在占用: ss -ltnp | grep <端口>"
ok "四个端口都可用（监听地址 $BIND）"

# ---------------------------------------------------------------- 5. 构建
# 防降级检查（TASK-12）：用 deploy/release.sh 发布过之后，线上跑的是那次发布的提交，而 install.sh 的构建结果是直接盖成 latest 的。
# 所以重新构建之前先看 deploy/.run/releases/CURRENT 里记的提交号，两种情况不直接构建：
#   · 这个目录检出的提交不包含最近一次发布部署的提交（还停在旧的分支或提交）：重新构建会把线上换回旧版本
#   · 记录里没有提交号（最近一次是用现成镜像发布的，或者是一次回滚）：没法判断是不是降级
# 两种情况都先拒绝并说清楚怎么办；确实要按现在检出的内容重新构建，加 --allow-other-commit
# 这个函数只用到 git，单独取出来就能测（deploy/tests/release_unit_test.sh）。它放在 install.sh 里、不放进 deploy/bin/：
# 新的 install.sh 被单独拷到一个旧的检出里时（那里面还没有 deploy/bin/ 下的新文件），检查也要在
install_refusal() {     # $1=安装目录。要操作者确认才能重新构建时输出原因；可以直接构建时什么都不输出
    local root=$1 rel_commit='' rel_id='' head
    [ -f "$root/deploy/.run/releases/CURRENT" ] || return 0                 # 这个目录还没有用 release.sh 发布过
    git -C "$root" rev-parse --verify --quiet HEAD >/dev/null 2>&1 || return 0        # 不是 Git 检出（解压的源码包）：没有提交号可比
    read -r rel_commit rel_id _ < "$root/deploy/.run/releases/CURRENT" || true
    head=$(git -C "$root" rev-parse --short=12 HEAD 2>/dev/null || echo '?')
    if [ -z "$rel_commit" ] || [ "$rel_commit" = "-" ]; then
        printf '不知道线上最近一次发布（%s）部署的是哪个提交：发布记录里没有提交号（那一次是用现成镜像发布的，或者是一次回滚），没法判断在这里重新构建会不会把线上换回旧版本。' "${rel_id:-编号没有记下}"
    elif ! git -C "$root" merge-base --is-ancestor "$rel_commit" HEAD >/dev/null 2>&1; then
        # 记下的提交在本地找不到时 merge-base 也是失败：同样算“不包含”（这个检出里确实没有它）
        printf '这个目录检出的提交是 %s，它不包含线上最近一次发布（%s）部署的提交 %s，在这里重新构建会把线上换回 %s。' \
            "$head" "${rel_id:-编号没有记下}" "${rel_commit:0:12}" "$head"
    fi
}
if [ "$SKIP_BUILD" != "1" ]; then
    REFUSAL=$(install_refusal "$ROOT") || REFUSAL=''
    if [ -n "$REFUSAL" ]; then
        [ "$ALLOW_OTHER_COMMIT" = "1" ] && warn "按 --allow-other-commit：${REFUSAL}按现在检出的内容重新构建" \
            || die "${REFUSAL}要升级线上：先把这个目录更新到要发布的提交（git checkout <提交号>）再执行本脚本，或者 bash deploy/release.sh <提交号>。确实要按现在检出的内容重新构建，加 --allow-other-commit"
    fi
fi
STEP_NO=5; STEP="构建镜像"; say "5. $STEP"
if [ "$SKIP_BUILD" = "1" ]; then
    info "按 --skip-build 跳过构建"
else
    info "从源码构建 control / app-dev / app-prod 三个镜像，首次需要十几分钟（取决于网络），日志在 deploy/.run/build-<服务名>.log"
    bash deploy/02-build.sh
    ok "镜像构建完成"
fi

# ---------------------------------------------------------------- 6. 启动
STEP_NO=6; STEP="启动容器"; say "6. $STEP"
bash deploy/03-up.sh --with-prod
ok "三个容器都已就绪"

# ---------------------------------------------------------------- 7. 验证登录
STEP_NO=7; STEP="验证管理员登录"; say "7. $STEP"
CP=$(getenv CONTROL_PORT); CP=${CP:-42617}
U=$(getenv AUTH_USERNAME); P=$(getenv AUTH_PASSWORD)
CODE=$(printf '{"username":"%s","password":"%s"}' "$U" "$P" | curl -s -o /dev/null -m 10 -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:${CP}/api/auth/login" || echo 000)
[ "$CODE" = "200" ] || die "控制台已启动，但用 .env 里的管理员账号登录失败（HTTP $CODE）。查看日志: $DC compose --env-file .env logs --tail=50 control"
ok "用管理员账号 $U 登录成功"
date '+%F %T' > "$RUN_DIR/installed.at"

# 以 root 运行时把安装产生的文件交还给仓库属主
if [ "$(id -u)" -eq 0 ] && [ "$OWNER" != "root" ]; then chown -R "$OWNER" "$ENV_FILE" "$RUN_DIR" 2>/dev/null || true; fi

# ---------------------------------------------------------------- 8. 完成
AFP=$(getenv APP_FRONTEND_PORT); AFP=${AFP:-53781}
APP=$(getenv APP_PROD_PORT); APP=${APP:-53780}
echo
echo "======================================================================"
echo " 安装完成"
echo "----------------------------------------------------------------------"
if [ "$BIND" = "127.0.0.1" ] || [ "$BIND" = "localhost" ]; then
    echo " 服务只监听服务器的 127.0.0.1。在你自己的电脑上执行下面这条命令（把用户名和服务器地址换成你的）："
    echo
    echo "     ssh -N -L ${CP}:127.0.0.1:${CP} -L ${AFP}:127.0.0.1:${AFP} -L ${APP}:127.0.0.1:${APP} 用户名@服务器地址"
    echo
    echo " 然后在浏览器里打开："
    echo "     控制台        http://127.0.0.1:${CP}"
    echo "     开发环境      http://127.0.0.1:${AFP}      （从控制台打开应用即可，不用单独访问）"
    echo "     生产环境      http://127.0.0.1:${APP}"
    echo
    echo " 要用域名和 HTTPS 对外提供访问，见 docs/DEPLOY.md"
else
    echo " 控制台:   http://<服务器地址>:${CP}      （监听地址 BIND_HOST=$BIND）"
fi
echo
echo " 管理员账号: $U"
if [ "$GENERATED_PASS" = "1" ]; then
    echo " 管理员密码: $ADMIN_PASS      （随机生成，只显示这一次；请立即保存。忘记了的修改办法见 README「常见问题」）"
fi
echo " 下一步: 登录控制台 → 设置 → 模型，配置模型服务后就可以开始开发应用（README「快速开始」）"
echo "======================================================================"
