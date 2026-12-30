#!/usr/bin/env bash
# =============================================================================
#  DevForge 安全发布与回滚
#
#  给已经在运行的实例换版本时用它，在安装目录里执行（目录里要有 .env）。全新安装仍然用 install.sh。
#
#      bash deploy/release.sh <提交号>                            发布这个提交（也可以写分支名、HEAD；只用已经提交的内容）
#      bash deploy/release.sh --images <control 镜像> <app 镜像> [--commit <提交号>]
#                                                                    不构建：用已经构建好的两个候选镜像走后面的流程
#      bash deploy/release.sh rollback <发布编号>                 回到这次发布之前的版本
#      bash deploy/release.sh status                               现在运行的是哪个镜像、有哪些发布和回滚点
#      bash deploy/release.sh --help
#
#  发布的步骤（任何一步没有通过，线上都保持原来的服务）：
#    1. 把提交导出到一个独立的目录，在那里构建：不带未提交的改动，不带 .env，不在线上正在使用的目录里构建
#    2. 构建出的候选镜像先另起名字（candidate-<发布编号>），线上的 latest 这时不动
#    3. 健康检查：用候选镜像另起临时容器（不挂线上的数据卷、不挂 docker.sock）
#         控制台：能启动，登录页能打开，用临时账号能登录并读到需要登录的接口
#         应用镜像：能把开发环境跑起来（复制模板、安装依赖，前端和后端都有响应）；生产入口能完成构建并以生产模式启动
#    4. 给线上正在运行的镜像各打一个回滚点（rollback-<发布编号>）
#    5. 切换：先确认控制台里没有正在执行或排队的 AI 任务、没有发布在进行（重建控制台容器会打断它们），
#       然后把候选镜像改成 latest，按安全顺序重建容器（app-dev → control → app-prod），等每一个都就绪，
#       再确认生产环境的页面能打开，并用 .env 里的管理员账号实际登录一次
#    6. 切换之后有服务起不来、页面打不开：自动回到回滚点，等它就绪，如实报告
#
#  “线上正在运行的是哪个镜像”按内容判断（平台清单的摘要，见 deploy/bin/image-id.sh），不按 docker images 里的镜像 ID：
#  同一份内容每构建一次，镜像 ID 都会变。内容没有变化的服务在切换时不会被重建。
#
#  不会做的事：不删除任何镜像、回滚点、数据卷、备份和安装目录里的文件；不改 .env 和 Nginx；
#  不输出任何密钥（日志里也没有）。没有发布成功时，只清掉这一次自己建的临时容器、临时数据卷和候选镜像的标签。
#
#  发布时的可选参数：
#      --yes              不询问，直接执行（没有终端时自动按这种方式运行）
#      --skip-app-check   跳过应用镜像的健康检查（内存紧张的机器）。控制台的检查仍然做
#      --keep-candidate   没有发布成功时保留候选镜像的标签（默认去掉它，释放磁盘；构建日志保留）
#      --ignore-running-tasks   不等控制台空闲：正在执行和排队的 AI 任务会被打断，发布到生产环境也会被打断。
#                             只在控制台已经没法正常使用、里面的任务结束不了的时候用
#      --commit <提交号>  与 --images 一起用：这两个镜像是从哪个提交构建的。记进发布记录；install.sh 的防降级检查靠它（见下面最后一段）
#
#  环境变量：
#      DEVFORGE_SOURCE_REPO   从哪个 Git 仓库导出提交（默认：安装目录自己）。安装目录不是 Git 仓库，
#                             或者要发布别的检出里的提交时用它
#      DEVFORGE_INSTALL_DIR   安装目录在别处时用它指定（默认：这个脚本所在目录的上一级）
#      DEVFORGE_IDLE_WAIT     切换前控制台里一直有 AI 任务在执行时，最多等多少秒（默认 600）。超过就不切换，
#                             候选镜像留着，等控制台空闲后用 --images 直接发布
#
#  发布不会改动安装目录里的文件。发布成功后，部署的提交号记在 deploy/.run/releases/CURRENT：之后再在这个目录里执行
#  install.sh，它会核对这个目录检出的提交是不是包含最近一次发布的那个，不包含就拒绝（否则 install.sh 会按旧检出重新构建，
#  把线上换回旧版本）。
#  用 --images 发布时提交号这样来：给了 --commit 就记它；没给时，两个镜像带的要是同一次发布留下的 candidate-<编号> 或
#  release-<编号> 标签，就沿用那次发布记下的提交；都没有时记成“-”——之后在这个目录里执行 install.sh 要加 --allow-other-commit
#  （install.sh 不知道线上是哪个提交，不敢直接重新构建）。
# =============================================================================
set -Eeuo pipefail

ROOT=$(cd "${DEVFORGE_INSTALL_DIR:-$(dirname "${BASH_SOURCE[0]}")/..}" && pwd)      # 安装目录（.env 在这里）；默认是这个脚本所在目录的上一级
ENV_FILE="$ROOT/.env"
RUN_DIR="$ROOT/deploy/.run/releases"
SOURCE_REPO=${DEVFORGE_SOURCE_REPO:-$ROOT}
SERVICES="control app-dev app-prod"
MIN_DISK_MB=8000         # 构建模式下需要的可用空间：候选镜像与线上的镜像同时留着（基础层共用，变化的那几层各占一份）

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[1;32mOK\033[0m   %s\n' "$*"; }
info() { printf '         %s\n' "$*"; }
warn() { printf '    \033[1;33m注意\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31m停止\033[0m  %s\n\n' "$*" >&2; exit 1; }
usage() { sed -n '3,49p' "$0" | sed -E 's/^#( |$)//'; }
# 看用法不需要 .env：先于下面的检查处理
case "${1:-}" in
    -h|--help) usage; exit 0 ;;
    '') usage >&2; exit 2 ;;
esac

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
[ -f "$ENV_FILE" ] || die "当前目录没有 .env（$ROOT）：这里不像是一个安装过的 DevForge。全新安装请用 bash install.sh"
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行首行尾的空白和行内注释）
getenv() { envget "$1" "$ENV_FILE"; }
# 纯字符串判断的两个函数（control_busy_reason、prod_entry_problem）和这个脚本放在一起发布，不从安装目录里取
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/bin" && pwd)/release-lib.sh"
# 镜像身份的三个函数（image_manifest、running_manifest、rollback_source）要从 docker 读，也和这个脚本放在一起发布
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/bin" && pwd)/image-id.sh"

PROJECT=$(getenv COMPOSE_PROJECT_NAME); PROJECT=$(echo "${PROJECT:-$(basename "$ROOT")}" | tr 'A-Z' 'a-z')      # 与 deploy/02-build.sh 相同的规则
PREFIX=$(getenv CONTAINER_PREFIX); PREFIX=${PREFIX:-digital-avatar}
BIND=$(getenv BIND_HOST); BIND=${BIND:-0.0.0.0}; [ "$BIND" != "localhost" ] || BIND=127.0.0.1
HOST=127.0.0.1; case "$BIND" in 0.0.0.0|'::'|'*') ;; *) HOST=$BIND ;; esac      # 从宿主机访问容器端口用的地址
IMAGE_PROBE="${PREFIX}-release-probe"     # 读一个镜像的内容时临时建的容器（不运行，读完就删）
PORT_CONTROL=$(getenv CONTROL_PORT); PORT_CONTROL=${PORT_CONTROL:-42617}
PORT_DEV_WEB=$(getenv APP_FRONTEND_PORT); PORT_DEV_WEB=${PORT_DEV_WEB:-53781}
PORT_DEV_API=$(getenv APP_BACKEND_PORT); PORT_DEV_API=${PORT_DEV_API:-53783}
PORT_PROD=$(getenv APP_PROD_PORT); PORT_PROD=${PORT_PROD:-53780}

image_of() { printf '%s-%s' "$PROJECT" "$1"; }                 # compose 给这个服务的镜像起的名字
short() { printf '%s' "${1#sha256:}" | cut -c1-12; }
running_cid() { dc ps -q --filter "name=^/${PREFIX}-$1\$" | head -n1; }              # 正在运行的容器 ID；没有在运行时为空
running_id() { local cid; cid=$(running_cid "$1"); running_manifest "$cid"; }     # 它正在运行的镜像内容（平台清单的摘要）

# compose：始终显式给项目名（不依赖目录名）。$1 是 compose 文件所在的目录：发布时是导出的快照，其余时候是安装目录
compose() {
    local ctx=$1; shift
    dc compose -p "$PROJECT" --env-file "$ENV_FILE" --project-directory "$ctx" -f "$ctx/docker-compose.yml" "$@"
}

# 每秒试一次，直到 URL 能访问；超过秒数返回 1（怎么办由调用方决定）
wait_url() {
    local i=0
    until curl -fsS -m 5 -o /dev/null "http://$1" 2>/dev/null; do
        i=$((i + 1))
        [ "$i" -lt "$2" ] || return 1
        sleep 1
    done
    return 0
}

# 生产环境的首页能不能打开（返回的是一个 HTML 页面）。能打开返回 0。$1=主机:端口
page_ok() {
    local out
    out=$(curl -s -m 10 -o /dev/null -w '%{http_code} %{content_type}' "http://$1/" 2>/dev/null || true)
    case "$out" in '200 text/html'*) return 0 ;; esac
    return 1
}

# ---- 与控制台接口通信 -------------------------------------------------------------------------------
# 用 .env 里的管理员账号登录（与 install.sh 最后验证登录用的是同一个账号）。账号、密码和会话只在内存里用，不输出、不写文件；
# 每次登录之后都会注销
COOKIE=''
api_login() {     # 成功返回 0，会话放在 COOKIE 里
    local u p
    u=$(getenv AUTH_USERNAME); p=$(getenv AUTH_PASSWORD)
    COOKIE=$(printf '{"username":"%s","password":"%s"}' "$u" "$p" | curl -s -m 10 -D - -o /dev/null -H 'Content-Type: application/json' --data-binary @- "http://$HOST:$PORT_CONTROL/api/auth/login" 2>/dev/null \
        | tr -d '\r' | awk 'tolower($1)=="set-cookie:" { print substr($0, index($0, " ") + 1); exit }' | cut -d';' -f1)
    [ -n "$COOKIE" ]
}
api_get() { curl -s -m 10 -H "Cookie: $COOKIE" "http://$HOST:$PORT_CONTROL$1" 2>/dev/null || true; }
api_logout() {
    if [ -n "$COOKIE" ]; then curl -s -m 10 -o /dev/null -X POST -H "Cookie: $COOKIE" "http://$HOST:$PORT_CONTROL/api/auth/logout" 2>/dev/null || true; fi
    COOKIE=''
}

# 控制台里此刻有没有不能被打断的事：AI 任务正在执行或排队、正在发布到生产环境。有就输出原因，没有就输出空（要先 api_login）。
# 判断在 release-lib.sh 的 control_busy_reason 里
busy_reason() {
    control_busy_reason "$(api_get /api/queue/status)" "$(api_get /api/publish/status)"
}

# 等控制台空闲，最多等 $1 秒。空闲返回 0；一直有人在用（或者一直读不到状态）返回 1，原因在 BUSY_REASON 里（要先 api_login）
wait_until_idle() {
    local limit=$1 waited=0 reason
    while :; do
        if api_login; then reason=$(busy_reason); else reason='读不到控制台的任务状态（控制台没有应答，或者用 .env 里的管理员账号登录不上）'; fi
        [ -z "$reason" ] && return 0
        if [ "$waited" = 0 ]; then info "控制台里${reason}：切换会重建控制台容器、打断这些任务，先等它结束（最多等 ${limit} 秒）"
        elif [ $((waited % 30)) = 0 ]; then info "还在等：${reason}（已经等了 ${waited} 秒）"; fi
        case "$reason" in 读不到*) if [ "$waited" -ge 30 ]; then BUSY_REASON=$reason; return 1; fi ;; esac
        if [ "$waited" -ge "$limit" ]; then BUSY_REASON=$reason; return 1; fi
        sleep 5; waited=$((waited + 5))
    done
}

# 这一次自己建的临时资源，退出时一律清掉（只按记下来的确切名字删）
ID='' STATE='' KEEP_CANDIDATE=0 RELEASE_OK=0 BUSY_REASON='' PROD_PAGE_BEFORE=0
SWITCHED=()               # switch_images 里：这次已经（或正在）按新镜像重建容器的服务。失败时给它们的候选镜像留 failed-<发布编号> 标签
CLEAN=()
remove_candidate_tags() {     # 只删这一次建的候选标签；镜像的其他标签、latest 和回滚点都不受影响
    [ -n "$ID" ] || return 0
    local svc
    for svc in $SERVICES; do dc image rm "$(image_of "$svc"):candidate-$ID" >/dev/null 2>&1 || true; done
}
cleanup_temp() {     # 清掉这一次自己建的临时容器、临时数据卷和临时文件（只按记下来的确切名字删）。健康检查之后就可以清
    local c
    dc rm -f "$IMAGE_PROBE" >/dev/null 2>&1 || true
    for c in ${CLEAN[@]+"${CLEAN[@]}"}; do eval "$c" >/dev/null 2>&1 || true; done
    CLEAN=()
}
cleanup() {           # 退出时：先清临时资源；没有发布成功时再去掉候选镜像的标签（没有加 --keep-candidate 时）。构建日志和发布记录都留着
    cleanup_temp
    if [ "$RELEASE_OK" != 1 ] && [ "$KEEP_CANDIDATE" != 1 ]; then remove_candidate_tags; fi
}
trap cleanup EXIT

show_status() {
    local svc cid id tags d
    echo "项目 $PROJECT     安装目录 $ROOT"
    echo
    printf '  %-9s %-8s %-13s %s\n' "服务" "状态" "镜像内容" "内容相同的镜像的标签"
    for svc in $SERVICES; do
        cid=$(running_cid "$svc")
        if [ -n "$cid" ]; then
            id=$(running_id "$svc"); tags=''
            # 标签从一份内容相同、现在还存在的镜像上读：容器创建时用的那个镜像可能已经被清理，标签挪到了重新构建出来的新镜像上
            d=$(rollback_source "$(image_of "$svc")" "$cid" "$id")
            if [ -n "$d" ]; then
                tags=$(dc image inspect --format '{{join .RepoTags " "}}' "$d" 2>/dev/null | tr ' ' '\n' | sed -n "s/^$(image_of "$svc")://p" | sort | tr '\n' ' ' || true)
            fi
            [ -n "$tags" ] || tags='（没有指向这个内容的标签）'
            printf '  %-9s %-8s %-13s %s\n' "$svc" "运行中" "$(short "$id")" "$tags"
        else
            printf '  %-9s %-8s %-13s %s\n' "$svc" "没有在运行" "-" "-"
        fi
    done
    echo
    if api_login; then
        local r; r=$(busy_reason)
        if [ -z "$r" ]; then info "控制台：没有正在执行的 AI 任务，也没有发布在进行"; else info "控制台：${r}"; fi
        api_logout
    else
        info "控制台：读不到任务状态（控制台没有在运行，或者用 .env 里的管理员账号登录不上）"
    fi
    echo
    if [ -f "$RUN_DIR/CURRENT" ]; then
        cur_commit=''; cur_id=''
        read -r cur_commit cur_id < "$RUN_DIR/CURRENT" || true
        if [ -n "$cur_commit" ] && [ "$cur_commit" != "-" ]; then info "最近一次发布：$cur_id（提交 ${cur_commit:0:12}）"
        else info "最近一次操作是回滚：$cur_id"; fi
    else
        info "这个目录还没有用 release.sh 发布过"
    fi
    echo
    echo "发布记录（$RUN_DIR/<发布编号>/）："
    for d in "$RUN_DIR"/*/; do
        [ -f "${d}release.env" ] || continue
        REL_ID=''; REL_RESULT=''; REL_COMMIT=''; REL_IMAGES=''
        . "${d}release.env"
        printf '  %s  %-30s %s\n' "$REL_ID" "$REL_RESULT" "${REL_COMMIT:+提交 ${REL_COMMIT:0:12}}${REL_IMAGES:+镜像 $REL_IMAGES}"
    done | sort
    echo
    echo "回到某一次发布之前的版本: bash deploy/release.sh rollback <发布编号>"
}

# 切换：把 <kind>-<发布编号> 这一组镜像打成 latest，按安全顺序重建之前在运行的服务，等它们就绪。
# $1=发布编号  $2=rollback 或 candidate  $3=compose 文件所在的目录。三个服务都在用指定的镜像运行时返回 0
switch_images() {
    local id=$1 kind=$2 ctx=$3 svc want have
    SWITCHED=()
    for svc in $SERVICES; do
        dc tag "$(image_of "$svc"):$kind-$id" "$(image_of "$svc"):latest" || { warn "给 $(image_of "$svc") 打 latest 标签失败"; return 1; }
    done
    for svc in app-dev control app-prod; do
        want=$(image_manifest "$(image_of "$svc"):$kind-$id")
        [ -n "$want" ] || { warn "读不到镜像 $(image_of "$svc"):$kind-$id 的内容（镜像不存在，或者是给别的 CPU 架构构建的）"; return 1; }
        if [ "${WAS_RUNNING[$svc]:-0}" != 1 ]; then info "$svc 发布之前没有在运行，保持停止（latest 已经换成 $(short "$want")）"; continue; fi
        local before; before=$(running_cid "$svc")
        SWITCHED+=("$svc")     # 从这里起这个服务算“动过了”：就算下面的 up 没有成功，失败时也要按它的候选镜像留标签、回到回滚点
        if ! compose "$ctx" up -d --no-build "$svc" > "$STATE/up-$svc.$kind.log" 2>&1; then tail -20 "$STATE/up-$svc.$kind.log" >&2; return 1; fi
        if [ -n "$before" ] && [ "$(running_cid "$svc")" = "$before" ]; then info "${PREFIX}-${svc}：镜像没有变化，不重建"
        else say "重建 ${PREFIX}-${svc}"; fi
        # 容器一起来就退出的，不用干等超时：直接按失败处理，把它的日志留在这次发布的目录里
        sleep 3
        local state; state=$(dc inspect --format '{{.State.Status}}' "${PREFIX}-${svc}" 2>/dev/null || true)
        if [ "$state" != running ]; then
            { echo "===== $(date '+%F %T') ${PREFIX}-${svc} 一起来就退出了（$state）"; dc logs --tail 60 "${PREFIX}-${svc}" 2>&1 || true; } >> "$STATE/up-failed.log"
            warn "${PREFIX}-${svc} 一起来就退出了（$state）；日志摘要在 deploy/.run/releases/$ID/up-failed.log"; return 1
        fi
        case "$svc" in
            control)  wait_url "$HOST:$PORT_CONTROL/api/health" 120 || { warn "${PREFIX}-${svc} 在 120 秒内没有就绪"; return 1; } ;;
            app-dev)  { wait_url "$HOST:$PORT_DEV_WEB/@vite/client" 240 && wait_url "$HOST:$PORT_DEV_API/api/app/health" 90; } || { warn "${PREFIX}-${svc} 在 5 分钟内没有就绪"; return 1; } ;;
            app-prod) wait_url "$HOST:$PORT_PROD/api/app/health" 420 || { warn "${PREFIX}-${svc} 在 7 分钟内没有就绪"; return 1; } ;;
        esac
        have=$(running_id "$svc")
        if [ "$have" != "$want" ]; then warn "${PREFIX}-${svc} 正在运行的镜像是 $(short "${have:-无}")，不是 $(short "$want")"; return 1; fi
        ok "${PREFIX}-${svc} 已就绪（镜像 $(short "$want")）"
    done
    # 生产环境的页面必须能打开。打不开时和切换之前比：切换之前就打不开（多半是代码卷里的前端代码构建失败，
    # 不是这次换镜像造成的，换回去也解决不了）就只提示、不当作失败；切换之前能打开而现在打不开，才算这次切换失败
    if [ "${WAS_RUNNING[app-prod]:-0}" = 1 ] && ! page_ok "$HOST:$PORT_PROD"; then
        if [ "$PROD_PAGE_BEFORE" = 0 ]; then
            warn "${PREFIX}-app-prod 的页面打不开（http://$HOST:$PORT_PROD/ 没有返回页面）。切换之前就是这样：多半是代码卷里的前端代码构建失败，与这次换的镜像无关，没有因为这次操作变坏"
        else
            { echo "===== $(date '+%F %T') ${PREFIX}-app-prod 页面打不开，切换之后的日志"; dc logs --tail 80 "${PREFIX}-app-prod" 2>&1 || true; } >> "$STATE/up-failed.log"
            warn "${PREFIX}-app-prod 已经启动，但页面打不开（http://$HOST:$PORT_PROD/ 没有返回页面）；日志摘要在 deploy/.run/releases/$ID/up-failed.log"
            return 1
        fi
    fi
    [ "${WAS_RUNNING[control]:-0}" = 1 ] || return 0
    # 用 .env 里的管理员账号实际登录一次（与 install.sh 相同）
    api_login || { warn "控制台已启动，但用管理员账号登录没有成功"; return 1; }
    api_logout
    return 0
}

fail_check() {     # $1=原因 $2=容器名：把容器最后的日志写进本次发布的日志，供排查
    { echo "===== $(date '+%F %T') $1"; dc logs --tail 60 "$2" 2>&1 || true; } >> "$STATE/check-failed.log"
    warn "$1（最近的容器日志在 deploy/.run/releases/$ID/check-failed.log）"
}

# 健康检查：候选控制台。临时容器用自己的临时数据目录，不挂线上的任何数据卷
check_control() {
    local img=$1 name="${PREFIX}-release-check-$ID" base port code cookie pw token
    pw=$(openssl rand -hex 16); token=$(openssl rand -hex 16)
    ( umask 077; printf 'AUTH_USERNAME=release-check\nAUTH_PASSWORD=%s\nINTERNAL_API_TOKEN=%s\nGIT_AUTO_PUSH=false\nAPP_CONTAINER_NAME=none\nAPP_PROD_CONTAINER_NAME=none\n' "$pw" "$token" > "$STATE/check-control.env" )
    CLEAN+=("rm -f '$STATE/check-control.env'" "rm -f '$STATE/check-headers.txt'" "dc rm -f $name")
    # 启动命令本身失败了（例如同名容器还在）就按“没有启动”处理，不往下查端口和日志 —— 那样会把别的容器的状态当成它的
    dc run -d --name "$name" --label "devforge.release-check=$ID" --env-file "$STATE/check-control.env" \
        -p 127.0.0.1::3000 --tmpfs /app/app:rw,size=16m,mode=1777 --tmpfs /app/data:rw,size=64m,mode=1777 "$img" >/dev/null \
        || { fail_check "候选控制台没有启动：启动它的命令没有成功，原因见上面 docker 的报错" "$name"; return 1; }
    port=$(dc port "$name" 3000/tcp 2>/dev/null | head -n1); port=${port##*:}
    [ -n "$port" ] || { fail_check "候选控制台没有启动（没有映射出端口）" "$name"; return 1; }
    base="127.0.0.1:$port"
    wait_url "$base/api/health" 120 || { fail_check "候选控制台在 120 秒内没有就绪" "$name"; return 1; }
    code=$(curl -s -m 10 -o "$STATE/check-index.html" -w '%{http_code}' "http://$base/" || echo 000)
    if [ "$code" != "200" ] || ! grep -qi '<div id="app"' "$STATE/check-index.html"; then fail_check "候选控制台的登录页没有正常返回（HTTP $code）" "$name"; return 1; fi
    rm -f "$STATE/check-index.html"
    code=$(printf '{"username":"release-check","password":"%s"}' "$pw" | curl -s -m 10 -D "$STATE/check-headers.txt" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- "http://$base/api/auth/login" || echo 000)
    [ "$code" = "200" ] || { fail_check "用临时账号登录候选控制台失败（HTTP $code）" "$name"; return 1; }
    cookie=$(tr -d '\r' < "$STATE/check-headers.txt" | awk 'tolower($1)=="set-cookie:" { print substr($0, index($0, " ") + 1); exit }' | cut -d';' -f1)
    rm -f "$STATE/check-headers.txt"
    [ -n "$cookie" ] || { fail_check "登录候选控制台后没有拿到会话" "$name"; return 1; }
    code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Cookie: $cookie" "http://$base/api/model-profiles" || echo 000)
    [ "$code" = "200" ] || { fail_check "登录后读取需要登录的接口失败（HTTP $code）" "$name"; return 1; }
    ok "候选控制台：能启动，登录页正常，能登录并读到需要登录的接口"
}

# 健康检查：候选应用镜像。$2=dev（开发入口）或 prod（生产入口）。
# 每检查完一个入口，就把它的临时容器和数据卷清掉：两个入口不同时占内存（小内存的机器上两个候选容器一起跑会挤）；
# 没通过时的日志在这之前已经写进 check-failed.log
check_app() {
    local rc=0 name="${PREFIX}-release-check-app-$ID-$2" vol="${PROJECT}-release-check-app-$ID-$2"
    check_app_one "$@" || rc=$?
    dc rm -f "$name" >/dev/null 2>&1 || true
    dc volume rm "$vol" >/dev/null 2>&1 || true
    return $rc
}
# 起一个临时容器检查一个入口，用临时数据卷，不挂线上的代码卷。
# 开发入口和生产入口各起一个，容器名和数据卷名都带上入口（TASK-12 验收时遇到：两次检查用同一个名字，第二次启动失败，
# 发布永远过不了健康检查）
check_app_one() {
    local img=$1 mode=$2 web api name vol
    # （分两行写：同一条 local 里右边的赋值看不到左边刚赋的值）
    name="${PREFIX}-release-check-app-$ID-$mode"; vol="${PROJECT}-release-check-app-$ID-$mode"
    CLEAN+=("dc rm -f $name" "dc volume rm $vol")
    dc volume create --label "devforge.release-check=$ID" "$vol" >/dev/null
    if [ "$mode" = "prod" ]; then
        dc run -d --name "$name" --label "devforge.release-check=$ID" --memory 900m -v "$vol:/app" \
            -e CONTROL_BACKEND_URL=http://127.0.0.1:9 -p 127.0.0.1::3001 --entrypoint /entrypoint-prod.sh "$img"
    else
        dc run -d --name "$name" --label "devforge.release-check=$ID" --memory 900m -v "$vol:/app" \
            -e CONTROL_BACKEND_URL=http://127.0.0.1:9 -p 127.0.0.1::5174 -p 127.0.0.1::3001 "$img"
    fi >/dev/null || { fail_check "候选应用容器（$mode）没有启动：启动它的命令没有成功，原因见上面 docker 的报错" "$name"; return 1; }
    api=$(dc port "$name" 3001/tcp 2>/dev/null | head -n1); api=${api##*:}
    [ -n "$api" ] || { fail_check "候选应用容器没有启动（没有映射出端口）" "$name"; return 1; }
    if [ "$mode" = "dev" ]; then
        web=$(dc port "$name" 5174/tcp 2>/dev/null | head -n1); web=${web##*:}
        { wait_url "127.0.0.1:$web/@vite/client" 420 && wait_url "127.0.0.1:$api/api/app/health" 120; } \
            || { fail_check "候选应用（开发模式）在 9 分钟内没有就绪（复制模板、安装依赖、启动前端和后端）" "$name"; return 1; }
        ok "候选应用镜像（开发模式）：模板已复制，依赖装好，前端和后端都有响应"
    else
        wait_url "127.0.0.1:$api/api/app/health" 600 || { fail_check "候选应用（生产模式）在 10 分钟内没有就绪（安装依赖、构建前端）" "$name"; return 1; }
        # （不用"命令 | grep -q"：pipefail 下 grep 找到就退出，前面的命令会因管道关闭而报错）
        local problem; problem=$(prod_entry_problem "$(dc logs "$name" 2>&1 || true)")
        [ -z "$problem" ] || { fail_check "候选应用的生产入口${problem}" "$name"; return 1; }
        page_ok "127.0.0.1:$api" || { fail_check "候选应用的生产入口没有返回页面（首页不是 HTML）" "$name"; return 1; }
        ok "候选应用镜像（生产模式）：前端构建完成，以生产模式启动，页面能打开"
    fi
}

write_record() { printf 'REL_ID=%s\nREL_RESULT=%s\nREL_COMMIT=%s\nREL_IMAGES=%s\n' "$1" "$2" "${3:-}" "${4:-}" > "$STATE/release.env"; }

# -------------------------------------------------------------------------------------------------
do_release() {
    local REV='' GIVEN_COMMIT='' YES=0 SKIP_APP=0 CONTROL_IMAGE='' APP_IMAGE='' USE_IMAGES=0 IGNORE_BUSY=0
    while [ $# -gt 0 ]; do
        case "$1" in
            --images) USE_IMAGES=1; shift; [ $# -ge 2 ] || die "--images 后面要给两个镜像：control 镜像、app 镜像"; CONTROL_IMAGE=$1; APP_IMAGE=$2; shift 2 ;;
            --yes|-y) YES=1; shift ;;
            --skip-app-check) SKIP_APP=1; shift ;;
            --keep-candidate) KEEP_CANDIDATE=1; shift ;;
            --ignore-running-tasks) IGNORE_BUSY=1; shift ;;
            --commit) shift; [ $# -ge 1 ] || die "--commit 后面要给一个提交号：--images <control 镜像> <app 镜像> --commit <提交号>"; GIVEN_COMMIT=$1; shift ;;
            -h|--help) usage; exit 0 ;;
            -*) die "未知参数: $1（--help 查看用法）" ;;
            *) [ -z "$REV" ] || die "只能给一个提交：已经给了 $REV，又出现 $1"; REV=$1; shift ;;
        esac
    done
    [ "$USE_IMAGES" = 1 ] || [ -z "$GIVEN_COMMIT" ] || die "--commit 只和 --images 一起用：按提交发布（bash deploy/release.sh <提交号>）时提交号本来就记在发布记录里"
    if [ "$USE_IMAGES" = 0 ] && [ -z "$REV" ]; then die "要发布哪个提交？用法: bash deploy/release.sh <提交号>（--help 查看全部用法）"; fi
    IDLE_WAIT=${DEVFORGE_IDLE_WAIT:-600}
    [[ "$IDLE_WAIT" =~ ^[0-9]+$ ]] || die "DEVFORGE_IDLE_WAIT 要是秒数（现在是：$IDLE_WAIT）"
    if [ ! -t 0 ] || [ ! -t 1 ]; then YES=1; fi      # 没有终端时无法询问：按 --yes 运行（靠退出码报告成败）
    local c; for c in curl git openssl; do command -v "$c" >/dev/null 2>&1 || die "缺少命令 $c"; done
    dc ps -q >/dev/null 2>&1 || die "Docker 不可用（或当前用户没有权限）"
    dc compose version >/dev/null 2>&1 || die "没有 Docker Compose 插件"

    local COMMIT='' CTX="$ROOT" svc avail start status want have answer healthy cur rel
    # --commit 给的提交号要真的存在：在任何东西被改名之前就核对
    [ -z "$GIVEN_COMMIT" ] || COMMIT=$(git -C "$SOURCE_REPO" rev-parse --verify --quiet "$GIVEN_COMMIT^{commit}" 2>/dev/null) \
        || die "在 $SOURCE_REPO 里找不到提交：$GIVEN_COMMIT（--commit 要给这个仓库里有的提交号、分支名或 HEAD）。没有做任何改动"
    ID=$(date +%Y%m%d-%H%M%S)
    STATE="$RUN_DIR/$ID"
    [ ! -e "$STATE" ] || die "发布编号 $ID 已经存在：请过一秒再试"
    mkdir -p "$STATE"; chmod 700 "$STATE"

    # 线上现在的版本：以正在运行的容器为准（没有在运行的，用 latest 标签）
    declare -A BEFORE=() WAS_RUNNING=() CANDIDATE=()
    for svc in $SERVICES; do
        BEFORE[$svc]=$(running_id "$svc")
        if [ -n "${BEFORE[$svc]}" ]; then WAS_RUNNING[$svc]=1; else WAS_RUNNING[$svc]=0; BEFORE[$svc]=$(image_manifest "$(image_of "$svc"):latest"); fi
        [ -n "${BEFORE[$svc]}" ] || die "找不到 $(image_of "$svc") 的镜像（既没有在运行，也没有标着 latest）：这个目录还没有安装过 DevForge？请先用 bash install.sh"
    done

    echo "======================================================================"
    echo " DevForge 安全发布        发布编号 $ID"
    echo "----------------------------------------------------------------------"
    info "安装目录   $ROOT（这里的文件不会被改动）"
    info "项目       $PROJECT（容器 ${PREFIX}-control / -app-dev / -app-prod）"
    if [ "$USE_IMAGES" = 1 ]; then info "候选镜像   control: $CONTROL_IMAGE；app: $APP_IMAGE（不构建）${COMMIT:+；按提交 ${COMMIT:0:12} 记入发布记录}"
    else info "要发布     $REV（来自 $SOURCE_REPO，只用已经提交的内容）"; fi
    for svc in $SERVICES; do info "现在的 $svc：镜像 $(short "${BEFORE[$svc]}")，$([ "${WAS_RUNNING[$svc]}" = 1 ] && echo 正在运行 || echo 没有在运行)"; done
    echo
    if [ "$YES" != 1 ]; then
        read -r -p " 确认开始？构建和健康检查期间线上不受影响，切换时服务会重启一次 [y/N] " answer
        [ "$answer" = y ] || [ "$answer" = Y ] || die "已取消，没有做任何改动"
    fi

    # ---- 1、2：在独立的目录里构建候选镜像，另起名字 ------------------------------------------------------------------
    if [ "$USE_IMAGES" = 1 ]; then
        dc image inspect "$CONTROL_IMAGE" >/dev/null 2>&1 || die "找不到 control 镜像：$CONTROL_IMAGE"
        dc image inspect "$APP_IMAGE" >/dev/null 2>&1 || die "找不到 app 镜像：$APP_IMAGE"
        for svc in $SERVICES; do
            if [ "$svc" = control ]; then dc tag "$CONTROL_IMAGE" "$(image_of "$svc"):candidate-$ID"; else dc tag "$APP_IMAGE" "$(image_of "$svc"):candidate-$ID"; fi
            CANDIDATE[$svc]=$(image_manifest "$(image_of "$svc"):candidate-$ID")
        done
        for svc in $SERVICES; do [ -n "${CANDIDATE[$svc]}" ] || die "读不到镜像 $(image_of "$svc"):candidate-$ID 的内容（镜像不存在，或者是给别的 CPU 架构构建的）。没有做任何改动"; done
        ok "使用已有的镜像作为候选：control $(short "${CANDIDATE[control]}")，app-dev / app-prod $(short "${CANDIDATE[app-dev]}")"
        # 没给 --commit：两个镜像带的是同一次发布留下的 candidate-<编号> / release-<编号> 标签时，沿用那次发布记下的提交（判断在 release-lib.sh）
        if [ -z "$COMMIT" ]; then
            COMMIT=$(recorded_commit_for_images "$RUN_DIR" "$CONTROL_IMAGE" "$APP_IMAGE") || true
            [ -z "$COMMIT" ] || { rel=${CONTROL_IMAGE##*:}; info "这组镜像带的是发布 ${rel#*-} 的标签（${rel}）：按那次的发布记录，它们构建自提交 ${COMMIT:0:12}"; }
        fi
    else
        COMMIT=$(git -C "$SOURCE_REPO" rev-parse --verify --quiet "$REV^{commit}" 2>/dev/null) || die "在 $SOURCE_REPO 里找不到提交：$REV"
        avail=$(df -Pm "$ROOT" | awk 'NR==2{print $4}')
        [ "$avail" -ge "$MIN_DISK_MB" ] || die "可用磁盘空间只有 $((avail / 1024)) GB：构建候选镜像时它要和线上的镜像同时留着，至少需要 $((MIN_DISK_MB / 1024)) GB。清理后再试"
        CTX="$STATE/src"
        mkdir -p "$CTX"
        say "1/5 导出提交 ${COMMIT:0:12} 到独立的目录"
        git -C "$SOURCE_REPO" archive --format=tar "$COMMIT" | tar -x -C "$CTX"
        chmod -R go-w "$CTX"     # git archive 导出的文件是 664 / 775，检出的是 644 / 755：改回检出的权限，构建才能用上已有那一层的缓存
        for c in Dockerfile docker-compose.yml app/Dockerfile control/server/package.json; do
            [ -f "$CTX/$c" ] || die "导出的内容里没有 $c：$REV 不像是 DevForge 的提交。没有构建任何东西"
        done
        # Dockerfile 里有一条 COPY .env*：构建上下文里绝不能有真实的 .env
        [ ! -e "$CTX/.env" ] || die "导出的内容里有 .env，它会被带进镜像。已停止，没有构建任何东西"
        cat > "$STATE/candidate.yml" <<EOF
# 由 deploy/release.sh 生成：让这次构建出的镜像另起名字，不占用线上的 latest 标签
services:
  control:
    image: $(image_of control):candidate-$ID
  app-dev:
    image: $(image_of app-dev):candidate-$ID
  app-prod:
    image: $(image_of app-prod):candidate-$ID
EOF
        say "2/5 构建候选镜像（日志 deploy/.run/releases/$ID/build-<服务>.log）"
        for svc in control app-dev; do
            start=$(date +%s); status=0
            info "构建 $svc …"
            compose "$CTX" -f "$STATE/candidate.yml" build --progress=plain "$svc" > "$STATE/build-$svc.log" 2>&1 || status=$?
            if [ "$status" != 0 ]; then tail -30 "$STATE/build-$svc.log" >&2; die "构建 $svc 失败（退出码 $status）。线上没有任何变化；完整日志 deploy/.run/releases/$ID/build-$svc.log"; fi
            ok "$svc 构建完成，用时 $(( $(date +%s) - start )) 秒"
        done
        # app-prod 与 app-dev 用的是同一个 Dockerfile 和同一份内容：直接给同一镜像再打一个名字
        dc tag "$(image_of app-dev):candidate-$ID" "$(image_of app-prod):candidate-$ID"
        cache_now=$(dc system df --format '{{.Type}}:{{.Size}}' 2>/dev/null | sed -n 's/^Build Cache://p' | head -n1 || true)
        [ -z "$cache_now" ] || info "Docker 的构建缓存现在占 $cache_now（每次构建都会留下一些；磁盘紧张时可以用 docker builder prune 清理，不影响已经构建好的镜像）"
        for svc in $SERVICES; do CANDIDATE[$svc]=$(image_manifest "$(image_of "$svc"):candidate-$ID"); done
    fi

    # ---- 3：健康检查 ------------------------------------------------------------------------------------------------
    say "3/5 健康检查（临时容器，不挂线上的数据卷）"
    healthy=1
    check_control "$(image_of control):candidate-$ID" || healthy=0
    if [ "$SKIP_APP" != 1 ]; then
        [ "$healthy" = 1 ] && { check_app "$(image_of app-dev):candidate-$ID" dev || healthy=0; }
        [ "$healthy" = 1 ] && { check_app "$(image_of app-prod):candidate-$ID" prod || healthy=0; }
    else
        info "按 --skip-app-check 跳过应用镜像的健康检查"
    fi
    cleanup_temp
    if [ "$healthy" != 1 ]; then
        write_record "$ID" "health-check-failed" "$COMMIT"
        die "候选镜像没有通过健康检查，线上没有任何变化。记录和日志在 deploy/.run/releases/$ID/"
    fi

    # ---- 4：回滚点 --------------------------------------------------------------------------------------------------
    say "4/5 给线上正在使用的镜像打回滚点（rollback-$ID）"
    for svc in $SERVICES; do
        # BEFORE 里记的是内容。打标签要一份现在还存在的镜像：容器创建时用的那个，或者同一个仓库里内容相同的那个
        src=$(rollback_source "$(image_of "$svc")" "$(running_cid "$svc")" "${BEFORE[$svc]}")
        [ -n "$src" ] || die "找不到线上正在运行的 $(image_of "$svc") 现存的镜像（内容 $(short "${BEFORE[$svc]}")）：这个镜像的所有标签都被去掉了、只剩容器还在运行，没法给它打回滚点。所以没有切换，线上没有任何变化。先给它补一个标签再发布：docker tag <那个镜像> $(image_of "$svc"):rollback-manual"
        dc tag "$src" "$(image_of "$svc"):rollback-$ID"
    done
    # 发布之前的版本是哪个提交（上一次发布的记录；回退过、或是用现成镜像发布的就不知道，记成 -）。回滚时据此恢复 CURRENT
    local prev_commit; prev_commit=$(awk 'NR==1 && $1 != "-" { print $1 }' "$RUN_DIR/CURRENT" 2>/dev/null || true)
    # 服务名里的“-”换成“_”才能当变量名（app-dev → BEFORE_app_dev）
    for svc in $SERVICES; do printf 'BEFORE_%s=%s\n' "$(printf '%s' "$svc" | tr '-' '_')" "${BEFORE[$svc]}"; done > "$STATE/before.env"
    printf 'BEFORE_COMMIT=%s\n' "${prev_commit:--}" >> "$STATE/before.env"
    ok "回滚点：$(for svc in $SERVICES; do printf '%s=%s ' "$svc" "$(short "${BEFORE[$svc]}")"; done)"

    # ---- 5：切换 ----------------------------------------------------------------------------------------------------
    say "5/5 切换：候选镜像改成 latest，按顺序重建容器"
    # 控制台里有人正在用 AI 改代码时不切换：重建控制台容器会打断正在执行和排队的任务；发布到生产环境时也在重建应用容器
    if [ "$IGNORE_BUSY" = 1 ]; then
        warn "按 --ignore-running-tasks：不等控制台空闲。正在执行和排队的 AI 任务、正在进行的发布都会被打断"
    elif [ "${WAS_RUNNING[control]:-0}" = 1 ] && ! wait_until_idle "$IDLE_WAIT"; then
        api_logout
        write_record "$ID" "not-switched-busy" "$COMMIT"
        KEEP_CANDIDATE=1      # 构建和健康检查都通过了：候选镜像留着，控制台空闲后用 --images 直接发布，不用重新构建
        die "控制台里${BUSY_REASON}：等了 ${IDLE_WAIT} 秒仍在进行，所以没有切换。线上没有任何变化。
可以等控制台空闲（在控制台的任务中心结束这些任务）之后，用已经构建好的候选镜像直接发布，不用重新构建：
    bash deploy/release.sh --images $(image_of control):candidate-$ID $(image_of app-dev):candidate-$ID"
    fi
    api_logout
    # 切换之前生产环境的页面能不能打开（切换之后拿它比：之前就打不开的不算这次发布造成的）
    PROD_PAGE_BEFORE=0
    if [ "${WAS_RUNNING[app-prod]:-0}" = 1 ]; then PROD_PAGE_BEFORE=1; page_ok "$HOST:$PORT_PROD" || PROD_PAGE_BEFORE=0; fi
    if ! switch_images "$ID" candidate "$CTX"; then
        warn "切换之后没有通过检查：回到回滚点 rollback-$ID"
        # 切换已经动过的服务（app-dev 起了、控制台没起来时是这两个），给它们没发成的候选镜像各留一个 failed-<发布编号> 标签，方便排查。
        # 按发布时记下的 SWITCHED 和候选标签来打，不看容器现在的状态：起不来的容器多半在反复重启，docker ps 里列不出来
        for svc in ${SWITCHED[@]+"${SWITCHED[@]}"}; do dc tag "$(image_of "$svc"):candidate-$ID" "$(image_of "$svc"):failed-$ID" 2>/dev/null || true; done
        # 回滚按安装目录里现在的 docker-compose.yml 重建容器（不是这次发布的提交里那一份）
        if switch_images "$ID" rollback "$ROOT"; then
            write_record "$ID" "switched-then-rolled-back" "$COMMIT"
            die "发布没有成功，已经回到发布之前的版本（服务都已就绪）。没有通过的候选镜像保留为 failed-$ID，日志在 deploy/.run/releases/$ID/"
        fi
        write_record "$ID" "rolled-back-not-healthy" "$COMMIT"
        die "发布没有成功，自动回滚之后仍然有服务没有就绪：请立刻查看 deploy/.run/releases/$ID/up-*.log 和容器日志。发布之前的镜像标着 rollback-$ID"
    fi
    RELEASE_OK=1
    # 发布成功：候选标签改名为 release-<发布编号>（与 latest 指向同一个镜像，status 里能看出是哪一次发布的）
    for svc in $SERVICES; do
        dc tag "$(image_of "$svc"):candidate-$ID" "$(image_of "$svc"):release-$ID"
        dc image rm "$(image_of "$svc"):candidate-$ID" >/dev/null 2>&1 || true
    done
    write_record "$ID" "switched" "$COMMIT" "$(short "${CANDIDATE[control]}")/$(short "${CANDIDATE[app-dev]}")"
    printf '%s %s\n' "${COMMIT:--}" "$ID" > "$RUN_DIR/CURRENT"
    echo
    echo "======================================================================"
    echo " 发布成功   $ID"
    echo "----------------------------------------------------------------------"
    for svc in $SERVICES; do info "$svc：$(short "${BEFORE[$svc]}") → $(short "${CANDIDATE[$svc]}")"; done
    if [ -n "$COMMIT" ]; then info "部署的提交：$COMMIT"
    else info "这次发布没有记下提交号（用 --images 发布时可以加 --commit <提交号>）：之后在这个目录里执行 install.sh 要加 --allow-other-commit"; fi
    info "安装目录里的文件没有改动"
    # 安装目录里检出的提交不包含这次发布的提交时提醒一句：那个目录里的 install.sh 如果是没有防降级检查的旧版本，
    # 以后在那里执行它，会按旧检出重新构建，把线上换回旧版本
    if [ -n "$COMMIT" ] && git -C "$ROOT" rev-parse --verify --quiet HEAD >/dev/null 2>&1 && ! git -C "$ROOT" merge-base --is-ancestor "$COMMIT" HEAD >/dev/null 2>&1; then
        warn "安装目录里检出的提交不包含这次发布的提交：以后在这个目录里执行 install.sh（如果它还是没有防降级检查的旧版本）会把线上换回旧版本。发布完成后把这个目录也更新到这次发布的提交：git -C \"$ROOT\" checkout ${COMMIT:0:12}"
    fi
    echo
    echo " 回到发布之前的版本: bash deploy/release.sh rollback $ID"
    echo "======================================================================"
}

# 回到某一次发布之前的版本。回滚本身也留回滚点：可以再回去
do_rollback() {
    local RID=${1:?用法: bash deploy/release.sh rollback <发布编号>（已有的发布编号见 bash deploy/release.sh status）}
    [ -f "$RUN_DIR/$RID/before.env" ] || die "找不到发布 $RID 的记录（$RUN_DIR/$RID/before.env）。已有的发布编号见 bash deploy/release.sh status"
    dc ps -q >/dev/null 2>&1 || die "Docker 不可用（或当前用户没有权限）"
    local svc want bad=0 cur name src
    # 只有切换过线上的发布才能回滚。没有通过健康检查、或者因为控制台忙而没有切换的发布，线上本来就是发布之前的版本，
    # 再“回滚”只会把三个容器白重启一遍
    RESULT_OF=$(sed -n 's/^REL_RESULT=//p' "$RUN_DIR/$RID/release.env" 2>/dev/null || true)
    case "$RESULT_OF" in switched|rollback-to-*) ;; *) die "发布 $RID 没有切换过线上（记录：${RESULT_OF:-没有}），不需要回滚。没有做任何改动" ;; esac
    # 这两个数组要以服务名为下标：必须是关联数组（不声明的话会当成普通数组，app-dev 这样的下标全被算成 0）
    declare -A BEFORE=() WAS_RUNNING=()
    . "$RUN_DIR/$RID/before.env"
    for svc in $SERVICES; do name="BEFORE_$(printf '%s' "$svc" | tr '-' '_')"; BEFORE[$svc]=${!name:-}; done
    for svc in $SERVICES; do
        want=$(image_manifest "$(image_of "$svc"):rollback-$RID")
        [ -n "$want" ] || { warn "回滚点 $(image_of "$svc"):rollback-$RID 已经不存在"; bad=1; continue; }
        [ "$want" = "${BEFORE[$svc]:-}" ] || { warn "回滚点 rollback-$RID 指向的镜像（$(short "$want")）与这次发布记录的不一致（$(short "${BEFORE[$svc]:-无}")）"; bad=1; }
    done
    [ "$bad" = 0 ] || die "回滚点不完整，没有做任何改动"
    ID=$(date +%Y%m%d-%H%M%S); STATE="$RUN_DIR/$ID"; mkdir -p "$STATE"; chmod 700 "$STATE"
    # 回滚之前正在运行的镜像也留一个回滚点（rollback-<这次的编号>）
    for svc in $SERVICES; do
        cur=$(running_id "$svc")
        if [ -n "$cur" ]; then
            WAS_RUNNING[$svc]=1
            src=$(rollback_source "$(image_of "$svc")" "$(running_cid "$svc")" "$cur")
            if [ -n "$src" ]; then dc tag "$src" "$(image_of "$svc"):rollback-$ID"
            else warn "线上正在运行的 $(image_of "$svc") 已经没有现存的镜像可以打标签（内容 $(short "$cur")）：回滚之后没法用 rollback $ID 直接回到现在这个版本"; fi
        else WAS_RUNNING[$svc]=0; fi
    done
    # 回滚是用来紧急恢复的：控制台里有任务在执行也照做（不等人），但先说清楚这些任务会被打断
    if api_login; then
        local reason; reason=$(busy_reason)
        [ -z "$reason" ] || warn "控制台里${reason}：回滚会重建控制台容器、打断这些任务（回滚不等待）"
        api_logout
    fi
    PROD_PAGE_BEFORE=0
    if [ "${WAS_RUNNING[app-prod]:-0}" = 1 ]; then PROD_PAGE_BEFORE=1; page_ok "$HOST:$PORT_PROD" || PROD_PAGE_BEFORE=0; fi
    say "回到发布 $RID 之前的版本（回滚点 rollback-$RID）"
    if switch_images "$RID" rollback "$ROOT"; then
        write_record "$ID" "rollback-to-$RID" ""
        printf '%s %s\n' "${BEFORE_COMMIT:--}" "$ID" > "$RUN_DIR/CURRENT"      # 现在线上的是那次发布之前的版本：提交号沿用那时记下的
        echo
        echo " 已回到发布 $RID 之前的版本。回滚前的镜像保留为 rollback-$ID，要再回去: bash deploy/release.sh rollback $ID"
    else
        warn "回滚之后有服务没有就绪，正在回到回滚之前的版本"
        if switch_images "$ID" rollback "$ROOT"; then
            write_record "$ID" "rollback-failed-restored"
            die "回滚没有成功，已经恢复到回滚之前的版本（服务都已就绪）。日志在 deploy/.run/releases/$ID/"
        fi
        write_record "$ID" "rollback-failed-not-healthy"
        die "回滚没有成功，恢复之后仍然有服务没有就绪：请立刻查看 deploy/.run/releases/$ID/ 下的日志和容器日志"
    fi
}

# -------------------------------------------------------------------------------------------------
case "${1:-}" in
    status) show_status ;;
    rollback) shift; do_rollback "${1:-}" ;;
    *) do_release "$@" ;;
esac
