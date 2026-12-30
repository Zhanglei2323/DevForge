#!/usr/bin/env bash
# =============================================================================
#  deploy/release.sh 的回归测试（TASK-12）
#
#  对着一个可以随便折腾的 DevForge 实例跑：测试会切换它的镜像、故意发布通不过健康检查的版本、来回回滚，
#  最后还会在这个实例的安装目录里执行两遍 install.sh。不要对正式实例跑。
#  推荐放在隔离沙盒里跑（Docker-in-Docker）：那里面的实例与正式实例同名也不相干。
#
#  用法：
#      bash deploy/tests/release_test.sh <安装目录> [--fast] [--skip-install-guard] [--skip-busy]
#
#    安装目录            这套实例的安装目录（里面有 .env，三个服务都在运行）。它必须是 git 检出：
#                        构建模式的用例从它的 HEAD 发布，install.sh 的用例会临时把它检出到上一个提交再切回来
#    --fast              发布时加 --skip-app-check（跳过应用镜像的健康检查，省几分钟；切换之后的检查不变）。R4b 不受影响
#    --skip-install-guard 不跑 R9（安装目录里的 install.sh 是没有防降级检查的旧版本时用）
#    --skip-busy         不跑 R11、R12（控制台里有没有正在执行的 AI 任务）
#
#    被测的 release.sh 取自这个测试脚本所在的检出（用 DEVFORGE_INSTALL_DIR 指向安装目录）。
#    需要这个 docker 守护进程里有一个健康检查一定通不过的镜像：默认 busybox（没有就先拉取）。
#
#    R11、R12 要让一个 AI 任务处于“正在执行”：做法是临时给这个实例保存一份指向假接口的模型配置（不调用任何真实模型），
#    发一条消息，任务就一直等着假接口应答。所以这个实例不能配置过模型（已经配置了的，测试一开始就退出）。
#    测试结束时会删掉这些测试会话、清除这份模型配置。
#
#  检查的内容：
#    R1  status：三个服务都在运行
#    R2  健康检查通不过（控制台的候选镜像起不来）：发布失败，线上没有任何变化；临时容器、临时数据卷、候选标签都清掉了
#    R3  同上，加 --keep-candidate：候选标签保留着
#    R4  用已有的镜像发布成功：回滚点、发布记录、CURRENT、status 都对；发布之前创建的数据还在
#    R4b 不跳过应用镜像的健康检查（--fast 也不跳过这一步）：开发入口、生产入口各起一个临时容器检查，都通过；临时资源都清掉了
#        （TASK-12 验收时发现两次检查用同一个容器名，第二次启动失败，不跳过的发布从来过不了这一步）
#    R5  构建模式：把 HEAD 导出到独立的目录（里面没有 .env）再构建，发布成功，记录里的提交号对得上
#    R5b 安装目录不是 Git 检出：用 DEVFORGE_SOURCE_REPO 指定仓库，按 HEAD 构建并发布成功，记录写在这个安装目录里
#    R6  发布另一个版本的镜像，再 rollback：三个容器都回到发布之前的镜像；回滚本身也留了回滚点
#    R7  切换之后有服务一起来就退出：自动回到回滚点，线上恢复；没有通过的候选镜像保留为 failed-<编号>。两种情况：
#        第一个服务（app-dev）一起来就退出；app-dev 已经换成新镜像、控制台起来了又退出（app-dev 也要回到回滚点）
#    R8  回滚点被删掉后再 rollback：拒绝，不做任何改动
#    R9  install.sh 的防降级检查：安装目录检出的提交不包含最近一次发布的提交时拒绝重新构建；发布记录里没有提交号时也拒绝；
#        加 --allow-other-commit 才按现在检出的内容重新构建；切回去之后重复安装能通过，数据还在。
#        顺带验证 deploy/release.sh --images 的提交号：--commit <提交号> 记进发布记录；两个镜像带的是某一次发布留下的
#        release-<编号> 标签时沿用那次的提交；都没给时如实提示
#    R10 全程没有删除任何东西：数据卷、最开始的镜像、各次发布的回滚点都还在，发布之前创建的数据还在
#    R11 控制台里有 AI 任务正在执行：发布先等它结束，任务结束后才切换（切换会重建控制台容器，任务还在时不能切）
#    R12 任务一直不结束（超过最长等待时间）：不切换，线上没有任何变化，记录如实写明，候选镜像留着可以直接再发；
#        这样的发布不能“回滚”
#    R13 代码卷里的前端构建失败时：入口脚本沿用上一次构建成功的前端，页面还是上一次的版本（TASK-12-FINAL 起）；
#        这种情况下发布不会判失败、如实提示；把代码改回来之后重新构建成功
#
#  测试会留下：各次发布的记录和回滚点标签（rollback-*、release-*、failed-*）。退出码 = 失败数。
# =============================================================================
set -uo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
RELEASE="$REPO/deploy/release.sh"
INSTALL=$(cd "${1:?用法: release_test.sh <安装目录> [--fast] [--skip-install-guard]}" 2>/dev/null && pwd) || { sed -n '9,47p' "$0" | sed -E 's/^#( |$)//'; exit 2; }
shift
FAST=0 GUARD=1 BUSY=1
for a in "$@"; do
    case "$a" in
        --fast) FAST=1 ;;
        --skip-install-guard) GUARD=0 ;;
        --skip-busy) BUSY=0; BUSY_SKIP_SEEN=1 ;;
        *) echo "未知参数: $a" >&2; exit 2 ;;
    esac
done
export DEVFORGE_INSTALL_DIR="$INSTALL"

PASS=0 FAIL=0
record() {     # $1=名称 $2=1 或 0 $3=说明（通过时也打印：里面有计数、用时和镜像，写验收报告要用）
    if [ "$2" = 1 ]; then PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"
    else FAIL=$((FAIL + 1)); printf 'FAIL  %s  %s\n' "$1" "$3"; fi
    [ -z "${3:-}" ] || printf '        %s\n' "$3"
}
fin() { printf '\nRESULT pass=%s fail=%s\n' "$PASS" "$FAIL"; exit "$FAIL"; }
dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$REPO/deploy/bin/dkr" "$@"; fi
}
. "$REPO/deploy/bin/envget.sh"
getenv() { envget "$1" "$INSTALL/.env"; }

[ -f "$RELEASE" ] || { echo "找不到被测脚本：$RELEASE" >&2; exit 2; }
[ -f "$INSTALL/.env" ] && [ -f "$INSTALL/docker-compose.yml" ] || { echo "$INSTALL 不像是安装目录（缺少 .env 或 docker-compose.yml）" >&2; exit 2; }
dc ps -q >/dev/null 2>&1 || { echo "Docker 不可用" >&2; exit 2; }
PROJECT=$(getenv COMPOSE_PROJECT_NAME); PROJECT=$(echo "${PROJECT:-$(basename "$INSTALL")}" | tr 'A-Z' 'a-z')
PREFIX=$(getenv CONTAINER_PREFIX); PREFIX=${PREFIX:-digital-avatar}
RUN_DIR="$INSTALL/deploy/.run/releases"
PORT_CONTROL=$(getenv CONTROL_PORT); PORT_CONTROL=${PORT_CONTROL:-42617}
SVC=(control app-dev app-prod)
SERVICES="control app-dev app-prod"
image_of() { printf '%s-%s' "$PROJECT" "$1"; }
# 镜像按内容识别（平台清单的摘要），与 release.sh 用同一组函数。docker images 里的镜像 ID 是索引的摘要：同一份内容每构建一次都不一样，
# 容器创建时用的那个索引还可能被清理掉，按它比较会得出错误的结论
IMAGE_PROBE="${PREFIX}-release-test-probe"
. "$REPO/deploy/bin/image-id.sh"
running() { local cid; cid=$(dc ps -q --filter "name=^/${PREFIX}-$1\$" | head -n1); [ -n "$cid" ] && running_manifest "$cid" || true; }     # 正在运行的镜像内容
latest()  { image_manifest "$(image_of "$1"):latest"; }                                                                            # latest 标签指向的镜像内容
cid_of()  { dc ps -q --filter "name=^/${PREFIX}-$1\$" | head -n1; }                                                               # 正在运行的容器 ID
tags_now() { dc images --format '{{.Repository}}:{{.Tag}}' | grep -c "$1" || true; }      # 标签里含这个字样的个数
release_id() { sed -n 's/.*发布编号 \([0-9-]*\).*/\1/p' <<<"$1" | head -n1; }
record_result() { sed -n 's/^REL_RESULT=//p' "$RUN_DIR/$1/release.env" 2>/dev/null; }
# 每一步执行 release.sh 的完整输出都存一份（去掉颜色码），某一步没有通过时看这里
LOGS="$INSTALL/deploy/.run/release-test-logs"; mkdir -p "$LOGS"
rl() {     # $1=这一步的名字  其余=给 release.sh 的参数。输出放进 out、退出码放进 rc
    local name=$1; shift
    out=$("$RELEASE" "$@" 2>&1); rc=$?
    printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g' > "$LOGS/$name.log"
    return 0
}
APP=""
# 假的模型接口：在 STUB_DELAY_MS 毫秒之内不应答，之后回一个错误让任务失败结束。发一条消息，任务就在这段时间里“正在执行”。
# 它接在控制台所在的 docker 网络上，控制台容器按名字访问它；不对外映射端口，不调用任何真实模型
STUB_NAME="release-test-stub-$(date +%s)"
read -r -d '' STUB_CODE <<'EOF' || true
const http = require("http");
const delay = Number(process.env.STUB_DELAY_MS || 0);
http.createServer((req, res) => {
  req.on("data", () => {});
  req.on("end", () => setTimeout(() => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "release_test stub (not a real model)" } }));
  }, delay));
}).listen(46999);
EOF
start_stub() {     # $1=多少毫秒之后应答
    local net; net=$(dc inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' "${PREFIX}-control" 2>/dev/null | awk '{print $1}')
    [ -n "$net" ] || return 1
    dc rm -f "$STUB_NAME" >/dev/null 2>&1 || true
    dc run -d --name "$STUB_NAME" --label devforge.release-test=stub --network "$net" -e "STUB_DELAY_MS=$1" -e "STUB_CODE=$STUB_CODE" \
        --entrypoint node "$(image_of control):latest" -e 'eval(process.env.STUB_CODE)' >/dev/null
}
BUSY_CONVS=()
busy_start() {     # 新建一个会话、发一条消息，等任务进入“正在执行”。会话 ID 放在 BUSY_CONV 里
    local i
    BUSY_CONV=$(id_of "$(api --data "{\"title\":\"$MARK busy $(date +%s)\"}" "http://127.0.0.1:$PORT_CONTROL/api/conversations")")
    [ -n "$BUSY_CONV" ] || return 1
    BUSY_CONVS+=("$BUSY_CONV")
    api -o /dev/null --data '{"content":"release_test：这条消息会发给一个假的模型接口，只用来让任务处于正在执行的状态"}' \
        "http://127.0.0.1:$PORT_CONTROL/api/conversations/$BUSY_CONV/messages"
    for i in $(seq 1 60); do is_busy && return 0; sleep 1; done
    return 1
}
cancel_conv_tasks() {     # 用任务中心的取消接口，取消这个会话里还没结束的任务
    local id
    for id in $(api "http://127.0.0.1:$PORT_CONTROL/api/tasks?status=active&conversationId=$1" | tr '}' '\n' \
            | sed -n 's/.*"id":"\([^"]*\)","conversation_id":"[^"]*".*/\1/p'); do
        api -o /dev/null -X POST "http://127.0.0.1:$PORT_CONTROL/api/tasks/$id/cancel"
    done
}

# ---- 登录，放一条数据进去：之后每一步都核对它还在 ----------------------------------------------------------------
PORT_PROD=$(getenv APP_PROD_PORT); PORT_PROD=${PORT_PROD:-53780}
U=$(getenv AUTH_USERNAME); P=$(getenv AUTH_PASSWORD)
login() { COOKIE=$(printf '{"username":"%s","password":"%s"}' "$U" "$P" | curl -s -m 15 -D - -o /dev/null -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:$PORT_CONTROL/api/auth/login" \
    | tr -d '\r' | awk 'tolower($1)=="set-cookie:" { print substr($0, index($0, " ") + 1); exit }' | cut -d';' -f1); [ -n "$COOKIE" ]; }
login || { echo "用 .env 里的管理员账号登录失败：实例没有在运行？" >&2; exit 2; }
MARK="release-test-marker-$(date +%s)"
MARK_ID=$(curl -s -m 15 -H "Cookie: $COOKIE" -H 'Content-Type: application/json' --data "{\"title\":\"$MARK\"}" "http://127.0.0.1:$PORT_CONTROL/api/conversations" \
    | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -n1)
marker_there() {     # 控制台重建后会话会失效，每次重新登录
    login || return 1
    local body; body=$(curl -s -m 15 -H "Cookie: $COOKIE" "http://127.0.0.1:$PORT_CONTROL/api/conversations/list?archived=all&limit=500")
    case "$body" in *'"id":"'$MARK_ID'"'*) return 0 ;; esac      # 模式用单引号拼变量：模式末尾要有 *，会话对象后面还有别的字段
    return 1
}
if [ -z "$MARK_ID" ] || ! marker_there; then echo "没能创建用来核对数据的那条会话" >&2; exit 2; fi
echo "测试用的会话已创建；安装目录 $INSTALL；项目 $PROJECT"
echo "每一步的完整输出在 $LOGS/<名字>.log"

# ---- 与控制台接口通信的几个小工具（都用 .env 里的管理员账号） -----------------------------------------------------
api() { curl -s -m 20 -H "Cookie: $COOKIE" -H 'Content-Type: application/json' "$@" 2>/dev/null || true; }
id_of() { sed -n 's/.*"id":"\([^"]*\)".*/\1/p' <<<"$1" | head -n1; }
queue_json() { curl -s -m 10 -H "Cookie: ${1:-$COOKIE}" "http://127.0.0.1:$PORT_CONTROL/api/queue/status" 2>/dev/null || true; }
is_busy() {     # 控制台里有任务正在执行或排队时返回 0（判断方法与 release.sh 相同；读不到状态时按“没有”处理）
    local q; q=$(queue_json "${1:-}" | tr -d ' \n\r')
    case "$q" in *'"success":true'*) ;; *) return 1 ;; esac
    case "$q" in *'"processing":[]'*'"queued":[]'*'"pending":0'*'"running":0'*) return 1 ;; esac
    return 0
}
wait_idle() { local i; for i in $(seq 1 "${1:-120}"); do is_busy || return 0; sleep 1; done; return 1; }
page_ok() {     # 生产环境的首页是不是一个 HTML 页面
    local out; out=$(curl -s -m 10 -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1:$PORT_PROD/" 2>/dev/null || true)
    case "$out" in '200 text/html'*) return 0 ;; esac
    return 1
}
# R11、R12 要临时写入一份指向假接口的模型配置：这个实例已经配置过模型时不能做（会覆盖已保存的密钥）
MODEL_CFG=$(api "http://127.0.0.1:$PORT_CONTROL/api/settings/claude-config" | tr -d ' \n\r' | cut -c1-80)
case "$MODEL_CFG" in *'"data":null'*) MODEL_FREE=1 ;; *) MODEL_FREE=0 ;; esac
if [ "$MODEL_FREE" = 0 ]; then
    [ "${BUSY_SKIP_SEEN:-}" = 1 ] || { echo "这个实例已经配置了模型：R11、R12 需要临时写入一份指向假接口的模型配置，会覆盖已保存的密钥。只对没有配置模型的测试实例运行，或者加 --skip-busy 跳过这两项" >&2; exit 2; }
    BUSY=0
fi

# 另一个版本的镜像：在现有镜像上加一层标签，行为完全一样，只是镜像 ID 不同
BAD=${BAD_IMAGE:-busybox}
dc image inspect "$BAD" >/dev/null 2>&1 || dc pull "$BAD" >/dev/null 2>&1 || { echo "找不到健康检查一定通不过的镜像 $BAD" >&2; exit 2; }
VARIANT="release-test-variant:$(date +%s)"
dc build -q -t "$VARIANT-control" --build-arg BASE="$(image_of control):latest" - >/dev/null 2>&1 <<'EOF' || { echo "构建对照镜像失败" >&2; exit 2; }
ARG BASE
FROM $BASE
LABEL devforge.test.variant=1
EOF
dc build -q -t "$VARIANT-app" --build-arg BASE="$(image_of app-dev):latest" - >/dev/null 2>&1 <<'EOF'
ARG BASE
FROM $BASE
LABEL devforge.test.variant=1
EOF
# 控制台的“切换之后起不来”的版本：健康检查的临时容器里正常启动（那里带着 AUTH_USERNAME=release-check），真正切换时 8 秒后退出。
# 健康检查通过、切换后才出问题——只能带着真实数据卷才会出现的问题（例如数据库迁移失败）就是这个样子
FAILING="release-test-failing-control:$(date +%s)"
FAILDIR="$INSTALL/deploy/.run/release-test-failing-control"; rm -rf "$FAILDIR"; mkdir -p "$FAILDIR"
cat > "$FAILDIR/entrypoint.sh" <<'EOF'
#!/bin/sh
# release_test（TASK-12）专用：健康检查的临时容器（AUTH_USERNAME=release-check）里正常启动；其余情况 8 秒后退出
if [ "${AUTH_USERNAME:-}" = release-check ]; then exec /app/entrypoint.sh "$@"; fi
sleep 8
echo "release_test：模拟切换之后控制台起不来" >&2
exit 1
EOF
cat > "$FAILDIR/Dockerfile" <<'EOF'
ARG BASE
FROM $BASE
LABEL devforge.test.variant=1
COPY --chmod=755 entrypoint.sh /release-test-entrypoint.sh
ENTRYPOINT ["/release-test-entrypoint.sh"]
EOF
dc build -q -t "$FAILING" --build-arg BASE="$(image_of control):latest" "$FAILDIR" >/dev/null 2>&1 || { echo "构建“切换之后起不来”的控制台镜像失败" >&2; exit 2; }
rm -rf "$FAILDIR"
APP=$(getenv APP_FRONTEND_PORT); APP=${APP:-53781}
FASTARG=(); [ "$FAST" = 1 ] && FASTARG=(--skip-app-check)

# 最开始的状态
declare -A START=() START_LATEST=()
for s in $SERVICES; do START[$s]=$(running "$s"); START_LATEST[$s]=$(latest "$s"); done
# 发布脚本给回滚点打标签时，要有一份内容相同、现在还存在的镜像。这里先核对有，并给“最开始的镜像”各留一个测试自己的标签：
# 之后 latest 挪到别的镜像上时它才不会变成没有标签的镜像；R10 靠这个标签核对这一份内容没有被删
for s in $SERVICES; do
    first=$(rollback_source "$(image_of "$s")" "$(cid_of "$s")" "${START[$s]}")
    [ -n "$first" ] || { echo "找不到与 $(image_of "$s") 正在运行的内容（${START[$s]:0:12}）相同、现在还存在的镜像：发布脚本没法给它打回滚点。先给它补一个标签（docker tag <那个镜像> <名字>）再测" >&2; exit 2; }
    dc tag "$first" "release-test-start:$s"
done
VOLS_BEFORE=$(dc volume ls --format '{{.Name}}' | grep -E "^${PROJECT}_(app-data|control-data|claude-home|claude-data)$" | sort | tr '\n' ' ')
TAGS_CAND_BEFORE=$(tags_now ":candidate-")
FAILED_RECORDS_BEFORE=$(cat "$RUN_DIR"/*/release.env 2>/dev/null | grep -c "health-check-failed" || true)

all_running_ids() { local out=''; for s in $SERVICES; do out="${out:+$out }$(running "$s")"; done; printf '%s' "$out"; }      # 空格分隔，首尾不留空格
same_as() {     # $1.. 三个镜像 ID，与现在正在运行的逐个比较
    local want=" $* " have; have=" $(all_running_ids) "; [ "$have" = "$want" ]
}

# ---- R1 ---------------------------------------------------------------------------------------------------------
rl r1 status
ok=1; [ "$rc" = 0 ] || ok=0
for s in $SERVICES; do grep -q "^  $s " <<<"$out" && grep -q "运行中" <<<"$(grep "^  $s " <<<"$out")" || ok=0; done
grep -q "没有正在执行的 AI 任务" <<<"$out" || ok=0
record "R1 status：三个服务都在运行，列出现在用的镜像；控制台空闲" $ok "退出码 $rc；$(grep -c '^  ' <<<"$out") 行服务信息"

# ---- R2 ---------------------------------------------------------------------------------------------------------
rl r2-health-fail --images "$BAD" "$VARIANT-app" --yes "${FASTARG[@]}"
ID2=$(release_id "$out")
same=1; for s in $SERVICES; do [ "$(running "$s")" = "${START[$s]}" ] && [ "$(latest "$s")" = "${START_LATEST[$s]}" ] || same=0; done
left=$(dc ps -a --filter label=devforge.release-check --format '{{.Names}}' | wc -l)
leftvol=$(dc volume ls --format '{{.Name}}' | grep -c "release-check-app" || true)
cand=$(tags_now ":candidate-")
failed=$(cat "$RUN_DIR"/*/release.env 2>/dev/null | grep -c "health-check-failed" || true)
[ -n "$ID2" ] && [ ! -e "$RUN_DIR/$ID2/check-control.env" ] && [ ! -e "$RUN_DIR/$ID2/check-headers.txt" ] || same=0
record "R2 健康检查通不过：发布失败，线上没有任何变化，临时资源都清掉了" "$([ "$rc" != 0 ] && [ "$same" = 1 ] && [ "$left" = 0 ] && [ "$leftvol" = 0 ] && [ "$cand" = "$TAGS_CAND_BEFORE" ] && [ "$failed" = $((FAILED_RECORDS_BEFORE + 1)) ] && [ "$(record_result "$ID2")" = health-check-failed ] && echo 1 || echo 0)" \
    "退出码 $rc；线上没变=$same；残留的临时容器 $left 个、临时数据卷 $leftvol 个；候选标签 $TAGS_CAND_BEFORE → $cand；记录 $(record_result "$ID2")"

# ---- R3 ---------------------------------------------------------------------------------------------------------
rl r3-keep-candidate --images "$BAD" "$VARIANT-app" --yes --keep-candidate "${FASTARG[@]}"
ID3=$(release_id "$out")
kept=1; for s in $SERVICES; do dc image inspect "$(image_of "$s"):candidate-$ID3" >/dev/null 2>&1 || kept=0; done
same=1; for s in $SERVICES; do [ "$(running "$s")" = "${START[$s]}" ] && [ "$(latest "$s")" = "${START_LATEST[$s]}" ] || same=0; done
record "R3 加 --keep-candidate：候选标签保留，线上仍然没有变化" "$([ "$rc" != 0 ] && [ "$kept" = 1 ] && [ "$same" = 1 ] && echo 1 || echo 0)" "退出码 $rc；三个候选标签都在=$kept；线上没变=$same"
for s in $SERVICES; do dc image rm "$(image_of "$s"):candidate-$ID3" >/dev/null 2>&1 || true; done      # 测试自己清掉，免得影响后面数标签

# ---- R4 ---------------------------------------------------------------------------------------------------------
rl r4-release --images "$(image_of control):latest" "$VARIANT-app" "${FASTARG[@]}" --yes
ID4=$(release_id "$out")
rb=1; for s in $SERVICES; do [ "$(image_manifest "$(image_of "$s"):rollback-$ID4")" = "${START[$s]}" ] || rb=0; done
[ "$(record_result "$ID4")" = switched ] && [ -s "$RUN_DIR/CURRENT" ] || rb=0
st=$("$RELEASE" status 2>&1)
case "$st" in *"release-$ID4"*) ;; *) rb=0 ;; esac
marker_there || rb=0
case "$out" in *发布成功*) ;; *) rb=0 ;; esac
record "R4 用已有的镜像发布成功：回滚点、发布记录、CURRENT、status；发布前的数据还在" "$([ "$rc" = 0 ] && [ "$rb" = 1 ] && echo 1 || echo 0)" \
    "退出码 $rc；回滚点、发布记录、CURRENT、status 都对=$rb；记录 $(record_result "$ID4")"

# ---- R4b --------------------------------------------------------------------------------------------------------
# 不跳过应用镜像的健康检查：应用镜像的开发入口和生产入口各起一个临时容器检查。其他用例在 --fast 下跳过这一步，
# 这一个用例始终做（TASK-12 验收时发现：两次检查用同一个容器名，第二次启动失败，不跳过的发布从来过不了这一步）
rl r4b-app-check --images "$(image_of control):latest" "$VARIANT-app" --yes
ID4B=$(release_id "$out")
rb=1; [ "$rc" = 0 ] || rb=0
case "$out" in *'候选应用镜像（开发模式）'*) ;; *) rb=0 ;; esac
case "$out" in *'候选应用镜像（生产模式）'*) ;; *) rb=0 ;; esac
case "$out" in *'跳过应用镜像的健康检查'*) rb=0 ;; esac            # 这一次不能跳过
left=$(dc ps -a --filter label=devforge.release-check --format '{{.Names}}' | wc -l)
leftvol=$(dc volume ls --format '{{.Name}}' | grep -c "release-check" || true)
[ "$left" = 0 ] && [ "$leftvol" = 0 ] || rb=0
[ "$(record_result "$ID4B")" = switched ] || rb=0
marker_there || rb=0
record "R4b 不跳过应用镜像的健康检查：开发入口、生产入口都检查并通过，检查用的临时容器和数据卷都清掉了，发布成功" "$rb" \
    "退出码 $rc；两个入口的检查都做了=$([ "$rb" = 1 ] && echo 1 || echo 0)；残留的临时容器 $left 个、临时数据卷 $leftvol 个；记录 $(record_result "$ID4B")"

# ---- R5 ---------------------------------------------------------------------------------------------------------
HEAD0=$(git -C "$INSTALL" rev-parse HEAD 2>/dev/null || true)
if [ -n "$HEAD0" ]; then
    rl r5-build HEAD --yes "${FASTARG[@]}"
    ID5=$(release_id "$out")
    ctx="$RUN_DIR/$ID5/src"
    ok=1; [ "$rc" = 0 ] || ok=0
    [ -d "$ctx" ] && [ -f "$ctx/Dockerfile" ] && [ ! -e "$ctx/.env" ] || ok=0        # 独立的目录，里面没有 .env
    [ "$(sed -n 's/^REL_COMMIT=//p' "$RUN_DIR/$ID5/release.env" 2>/dev/null)" = "$HEAD0" ] || ok=0
    grep -q "candidate-$ID5" "$RUN_DIR/$ID5/candidate.yml" 2>/dev/null || ok=0
    marker_there || ok=0
    record "R5 构建模式：HEAD 导出到独立的目录（没有 .env）再构建，发布成功，记录的提交号对得上" $ok "退出码 $rc；导出目录=$ctx；记录里的提交 $(sed -n 's/^REL_COMMIT=//p' "$RUN_DIR/$ID5/release.env" 2>/dev/null | cut -c1-12)，HEAD ${HEAD0:0:12}"
else
    info_skip="安装目录不是 git 检出，跳过"
    record "R5 构建模式" 0 "$info_skip"
fi

# ---- R5b --------------------------------------------------------------------------------------------------------
# 安装目录不是 Git 检出（例如解压的源码包）：用 DEVFORGE_SOURCE_REPO 指定从哪个仓库导出提交。
# 这里在 /tmp 下现建一个不是 Git 检出的安装目录（只有 .env、docker-compose.yml 和读 .env 用的脚本），发布记录会写在它里面；
# 用完即删
if [ -n "$HEAD0" ]; then
    before5b=$(all_running_ids)
    NOGIT=$(mktemp -d /tmp/devforge-release-test-nogit.XXXXXX); chmod 700 "$NOGIT"; mkdir -p "$NOGIT/deploy/bin"
    cp "$INSTALL/.env" "$NOGIT/.env"; chmod 600 "$NOGIT/.env"
    cp "$INSTALL/docker-compose.yml" "$NOGIT/"; cp "$REPO/deploy/bin/envget.sh" "$NOGIT/deploy/bin/"
    DEVFORGE_INSTALL_DIR="$NOGIT" DEVFORGE_SOURCE_REPO="$INSTALL" rl r5b-source-repo HEAD --yes "${FASTARG[@]}"
    ID5B=$(release_id "$out")
    nogit_run="$NOGIT/deploy/.run/releases"
    ok=1; [ "$rc" = 0 ] || ok=0
    git -C "$NOGIT" rev-parse --verify --quiet HEAD >/dev/null 2>&1 && ok=0            # 前提：这个目录确实不是 Git 检出
    case "$out" in *"来自 $INSTALL"*) ;; *) ok=0 ;; esac                                  # 提交是从指定的仓库（这里是安装目录）导出的
    [ -f "$nogit_run/$ID5B/src/Dockerfile" ] && [ ! -e "$nogit_run/$ID5B/src/.env" ] || ok=0
    [ "$(sed -n 's/^REL_COMMIT=//p' "$nogit_run/$ID5B/release.env" 2>/dev/null)" = "$HEAD0" ] || ok=0
    [ "$(sed -n 's/^REL_RESULT=//p' "$nogit_run/$ID5B/release.env" 2>/dev/null)" = switched ] || ok=0
    rb=1; for s in $SERVICES; do [ -n "$(image_manifest "$(image_of "$s"):rollback-$ID5B")" ] || rb=0; done
    [ "$rb" = 1 ] || ok=0
    [ "$(all_running_ids)" = "$before5b" ] || ok=0                                       # 镜像内容没变：容器没有被重建
    case "$out" in *'安装目录里检出的提交不包含'*) ok=0 ;; esac                            # 安装目录不是 Git 检出，不做这项核对，也不该有这样的提示
    record "R5b 安装目录不是 Git 检出：用 DEVFORGE_SOURCE_REPO 指定仓库，按 HEAD 构建并发布成功，记录写在这个安装目录里" $ok \
        "退出码 $rc；记录 $(sed -n 's/^REL_RESULT=//p' "$nogit_run/$ID5B/release.env" 2>/dev/null)（提交 $(sed -n 's/^REL_COMMIT=//p' "$nogit_run/$ID5B/release.env" 2>/dev/null | cut -c1-12)）；回滚点标签都在=$rb"
    rm -rf "$NOGIT"
fi
BEFORE6=(); for s in $SERVICES; do BEFORE6+=("$(running "$s")"); done
rl r6-release --images "$VARIANT-control" "$VARIANT-app" --yes "${FASTARG[@]}"
ID6=$(release_id "$out")
want6=(); for s in $SERVICES; do [ "$s" = control ] && want6+=("$(image_manifest "$VARIANT-control")") || want6+=("$(image_manifest "$VARIANT-app")"); done
ok=1; [ "$rc" = 0 ] || ok=0
same_as "${want6[@]}" || ok=0
marker_there || ok=0
rl r6-rollback rollback "$ID6"; out2=$out; rc2=$rc
ID6R=$(sed -n 's/.*回滚前的镜像保留为 rollback-\([0-9-]*\).*/\1/p' <<<"$out2" | head -n1)
same_as "${BEFORE6[@]}" || ok=0
[ "$rc2" = 0 ] && [ "$(record_result "$ID6R")" = "rollback-to-$ID6" ] || ok=0      # 回滚本身也留了回滚点：指向回滚前的（对照）镜像
[ "$(image_manifest "$(image_of control):rollback-$ID6R")" = "${want6[0]}" ] || ok=0
marker_there || ok=0
record "R6 发布另一个版本的镜像再 rollback：容器回到发布之前的镜像；回滚本身也留了回滚点；数据还在" $ok \
    "发布退出码 $rc（切换后用对照镜像=$([ "$rc" = 0 ] && echo 是 || echo 否)）；回滚退出码 $rc2（回到之前的镜像=$(same_as "${BEFORE6[@]}" && echo 是 || echo 否)）；回滚记录 $(record_result "$ID6R")"

# ---- R7 ---------------------------------------------------------------------------------------------------------
# 第一个服务（app-dev，给的镜像一起来就退出）：发布到这里就停了，控制台和 app-prod 还没轮到
BEFORE7=(); for s in $SERVICES; do BEFORE7+=("$(running "$s")"); done
rl r7-switch-fail --images "$VARIANT-control" "$BAD" --yes --skip-app-check
ID7=$(release_id "$out")
ok=1; [ "$rc" != 0 ] || ok=0
same_as "${BEFORE7[@]}" || ok=0
latest_back=1
for i in 0 1 2; do [ "$(latest "${SVC[$i]}")" = "${BEFORE7[$i]}" ] || latest_back=0; done
[ "$(record_result "$ID7")" = switched-then-rolled-back ] || ok=0
grep -q "app-dev 一起来就退出了" <<<"$out" || ok=0
dc image inspect "$(image_of app-dev):failed-$ID7" >/dev/null 2>&1 || ok=0          # 真正换过的那个服务：没发成的候选镜像留 failed-<编号>
untouched=1; for s in control app-prod; do dc image inspect "$(image_of "$s"):failed-$ID7" >/dev/null 2>&1 && untouched=0; done
[ "$untouched" = 1 ] || ok=0                                                          # 还没轮到的两个服务没有被换过：不该有
marker_there || ok=0
record "R7 切换后第一个服务一起来就退出：自动回到回滚点，线上恢复；没发成的候选镜像保留为 failed-*" $ok \
    "退出码 $rc；三个容器回到发布前的镜像=$(same_as "${BEFORE7[@]}" && echo 是 || echo 否)；latest 也回去了=$latest_back；记录 $(record_result "$ID7")"

# app-dev 已经换成新镜像并就绪，控制台起来了又退出：app-dev 也要回到回滚点；动过的两个服务各留一个 failed-<编号>
rl r7b-control-fails --images "$FAILING" "$VARIANT-app" --yes --skip-app-check
ID7B=$(release_id "$out")
ok=1; [ "$rc" != 0 ] || ok=0
same_as "${BEFORE7[@]}" || ok=0
[ "$(record_result "$ID7B")" = switched-then-rolled-back ] || ok=0
grep -q "${PREFIX}-app-dev 已就绪" <<<"$out" && grep -q "${PREFIX}-control 在 120 秒内没有就绪" <<<"$out" || ok=0
tagged=1; for s in app-dev control; do dc image inspect "$(image_of "$s"):failed-$ID7B" >/dev/null 2>&1 || tagged=0; done
dc image inspect "$(image_of app-prod):failed-$ID7B" >/dev/null 2>&1 && tagged=0       # 还没轮到 app-prod：不该有
[ "$tagged" = 1 ] || ok=0
marker_there || ok=0
record "R7 切换到一半控制台起不来（app-dev 已换成新镜像）：app-dev 也一起回到回滚点，线上恢复；动过的两个服务留 failed-*" $ok \
    "退出码 $rc；三个容器回到发布前的镜像=$(same_as "${BEFORE7[@]}" && echo 是 || echo 否)；动过的服务都有 failed-*=$tagged；记录 $(record_result "$ID7B")"

# ---- R8 ---------------------------------------------------------------------------------------------------------
dc image rm "$(image_of control):rollback-$ID4" >/dev/null 2>&1
rl r8-rollback-missing rollback "$ID4"
ok=1; [ "$rc" != 0 ] && grep -q "已经不存在" <<<"$out" || ok=0
same_as "${BEFORE6[@]}" || ok=0
record "R8 回滚点被删掉后再 rollback：拒绝，不做任何改动" $ok "退出码 $rc"
back=$(rollback_source "$(image_of control)" "$(cid_of control)" "${START[control]}"); [ -n "$back" ] && dc tag "$back" "$(image_of control):rollback-$ID4" 2>/dev/null || true      # 补回去，R10 要数它

# ---- R11 --------------------------------------------------------------------------------------------------------
# 临时保存一份指向假接口的模型配置（这个实例原本没有配置模型：开头已经核对过），不调用任何真实模型
STUB_READY=0
if [ "$BUSY" = 1 ]; then
    STUB_VALUE="stub-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')-not-a-real-key"
    code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -H "Cookie: $COOKIE" -H 'Content-Type: application/json' \
        --data "{\"provider\":\"anthropic\",\"apiKey\":\"$STUB_VALUE\",\"model\":\"stub-model\",\"baseUrl\":\"http://$STUB_NAME:46999\"}" \
        "http://127.0.0.1:$PORT_CONTROL/api/settings/claude-config")
    [ "$code" = 200 ] || echo "保存指向假接口的模型配置失败（HTTP $code）：R11、R12 没法做" >&2
    [ "$code" = 200 ] && STUB_READY=1
fi
# 假接口 20 秒之后回一个错误；控制台对失败的新会话会再试，所以任务一共要跑一两分钟。用对照镜像发布：镜像与线上不同，控制台容器一定会被重建，
# 这样才能看出它是“任务结束之后”才重建的（镜像没变的话 compose 不会重建容器）
if [ "$STUB_READY" = 1 ] && start_stub 20000 && busy_start; then
    # 在旁边每秒看一次任务队列，记下任务结束的时刻
    rm -f "$RUN_DIR/release-test-idle.at"
    ( t=0; while [ $t -lt 900 ]; do
        q=$(queue_json "$COOKIE" | tr -d ' \n\r')
        case "$q" in *'"success":true'*'"processing":[]'*) date +%s > "$RUN_DIR/release-test-idle.at"; break ;; esac
        sleep 1; t=$((t + 1))
      done ) &
    WATCHER=$!
    export DEVFORGE_IDLE_WAIT=240; rl r11-busy-then-idle --images "$VARIANT-control" "$VARIANT-app" --yes --skip-app-check; unset DEVFORGE_IDLE_WAIT
    kill "$WATCHER" 2>/dev/null; wait "$WATCHER" 2>/dev/null
    ID11=$(release_id "$out")
    idle_at=$(cat "$RUN_DIR/release-test-idle.at" 2>/dev/null || echo 0)
    started=$(date -u -d "$(dc inspect --format '{{.State.StartedAt}}' "${PREFIX}-control")" +%s 2>/dev/null || echo 0)
    waited=1; case "$out" in *先等它结束*) ;; *) waited=0 ;; esac
    ok=1; [ "$rc" = 0 ] || ok=0
    [ "$waited" = 1 ] || ok=0
    [ "$(record_result "$ID11")" = switched ] || ok=0
    [ "$idle_at" -gt 0 ] && [ "$started" -ge "$idle_at" ] || ok=0      # 控制台容器是在任务结束之后才重建的
    marker_there || ok=0
    record "R11 有 AI 任务正在执行时发布：先等任务结束，之后才切换；发布成功，数据还在" $ok \
        "退出码 $rc；输出里有“先等它结束”=$waited；任务结束于第 $idle_at 秒，控制台容器重建于第 $started 秒；记录 $(record_result "$ID11")"
else
    record "R11 有 AI 任务正在执行时发布：先等任务结束，之后才切换" 0 "$([ "$BUSY" = 1 ] && echo '跳过：假的模型接口或测试任务没有启动起来' || echo '按 --skip-busy 跳过')"
fi

# ---- R12 --------------------------------------------------------------------------------------------------------
CURRENT12=$(cat "$RUN_DIR/CURRENT" 2>/dev/null || true)
if [ "$STUB_READY" = 1 ] && start_stub 600000 && busy_start; then
    BEFORE12=(); LATEST12=(); for s in $SERVICES; do BEFORE12+=("$(running "$s")"); LATEST12+=("$(latest "$s")"); done
    export DEVFORGE_IDLE_WAIT=5; rl r12-busy-give-up --images "$(image_of control):latest" "$(image_of app-dev):latest" --yes --skip-app-check; unset DEVFORGE_IDLE_WAIT
    ID12=$(release_id "$out")
    ok=1; [ "$rc" != 0 ] || ok=0
    case "$out" in *所以没有切换*) ;; *) ok=0 ;; esac
    same_as "${BEFORE12[@]}" || ok=0
    for i in 0 1 2; do [ "$(latest "${SVC[$i]}")" = "${LATEST12[$i]}" ] || ok=0; done
    kept=1; for s in $SERVICES; do dc image inspect "$(image_of "$s"):candidate-$ID12" >/dev/null 2>&1 || kept=0; done
    [ "$kept" = 1 ] || ok=0
    [ "$(record_result "$ID12")" = not-switched-busy ] || ok=0
    [ "$(cat "$RUN_DIR/CURRENT" 2>/dev/null || true)" = "$CURRENT12" ] || ok=0
    rl r12-rollback-refused rollback "$ID12"; out2=$out; rc2=$rc
    refused=0; if [ "$rc2" != 0 ]; then case "$out2" in *没有切换过线上*) refused=1 ;; esac; fi
    [ "$refused" = 1 ] || ok=0
    record "R12 任务一直不结束（超过最长等待时间）：不切换，线上没有任何变化，候选镜像留着；这样的发布不能回滚" $ok \
        "退出码 $rc；三个容器都没变=$(same_as "${BEFORE12[@]}" && echo 是 || echo 否)；候选标签都在=$kept；记录 $(record_result "$ID12")；rollback 被拒绝=$refused"
    # 明确加 --ignore-running-tasks 时不等：留给“控制台已经没法正常使用、任务结束不了”的情况。镜像与线上的相同，所以不会真的重建容器
    rl r12-ignore --images "$(image_of control):latest" "$(image_of app-dev):latest" --ignore-running-tasks --yes --skip-app-check
    case "$out" in *--ignore-running-tasks：不等控制台空闲*) forced=1 ;; *) forced=0 ;; esac
    record "R12 加 --ignore-running-tasks：不等待，直接切换（有提示）" "$([ "$rc" = 0 ] && [ "$forced" = 1 ] && [ "$(record_result "$(release_id "$out")")" = switched ] && echo 1 || echo 0)" \
        "退出码 $rc；有提示=$forced；记录 $(record_result "$(release_id "$out")")"
    # 结束这个测试任务：取消之后还在执行（命令行还在等假接口应答）就重启控制台容器
    cancel_conv_tasks "$BUSY_CONV"
    if ! wait_idle 120; then dc restart "${PREFIX}-control" >/dev/null 2>&1; sleep 3; login; fi
    for s in $SERVICES; do dc image rm "$(image_of "$s"):candidate-$ID12" >/dev/null 2>&1 || true; done      # 测试自己清掉
else
    record "R12 任务一直不结束：不切换，线上没有任何变化" 0 "$([ "$BUSY" = 1 ] && echo '跳过：假的模型接口或测试任务没有启动起来' || echo '按 --skip-busy 跳过')"
fi

# ---- R13 --------------------------------------------------------------------------------------------------------
# 让代码卷里的前端构建失败（在入口文件末尾引用一个不存在的模块），重启生产容器。两件事：
#   ① 入口脚本（TASK-12-FINAL 起）构建失败时沿用上一次构建成功的 dist：线上页面还是上一次的版本，后端以生产模式启动；
#   ② 发布脚本怎么对待“切换之前线上就是这样”：不因为代码卷里的前端构建失败判发布失败（这是发布之前就有的问题，与镜像无关）。
#      候选镜像的生产入口健康检查用的是临时数据卷里的模板代码，不受影响
MAIN=frontend/src/main.js
prod_ready() { local i; for i in $(seq 1 120); do curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$PORT_PROD/api/app/health" 2>/dev/null && return 0; sleep 2; done; return 1; }
T0=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if [ -n "$(dc exec "${PREFIX}-control" sh -c "cd /app/app && printf '\nimport \"./__release-test-missing.js\"\n' >> $MAIN && git status --porcelain -- $MAIN" 2>/dev/null)" ] \
        && dc restart "${PREFIX}-app-prod" >/dev/null 2>&1 && prod_ready; then
    PRE_OK=0; page_ok && PRE_OK=1
    dist_files=$(dc exec "${PREFIX}-app-prod" sh -c 'ls /app/frontend/dist 2>/dev/null | wc -l' 2>/dev/null || echo '?')
    plog=$(dc logs --since "$T0" "${PREFIX}-app-prod" 2>&1 || true)
    KEPT=0; case "$plog" in *沿用上一次构建成功的前端*) KEPT=1 ;; esac
    PROD_MODE=0; case "$plog" in *'应用后端 - 生产模式'*) PROD_MODE=1 ;; esac
    echo "  （生产容器这一次启动的日志：$(printf '%s' "$plog" | grep -E '构建失败|回退|应用后端 - ' | tr '\n' ';' | cut -c1-220)）"
    echo "  （生产环境首页$([ "$PRE_OK" = 1 ] && echo '能打开' || echo '打不开')；dist 里的文件数：$dist_files）"
    record "R13 前端构建失败时沿用上一次构建成功的前端：页面仍然是上一次的版本（能打开），后端以生产模式启动" \
        "$([ "$KEPT" = 1 ] && [ "$PRE_OK" = 1 ] && [ "$PROD_MODE" = 1 ] && echo 1 || echo 0)" \
        "日志里有“沿用上一次构建成功的前端”=$KEPT；页面能打开=$PRE_OK；以生产模式启动=$PROD_MODE；dist 里的文件数：$dist_files"
    rl r13-broken-frontend --images "$(image_of control):latest" "$VARIANT-app" --yes --skip-app-check
    ID13=$(release_id "$out")
    ok=1; [ "$rc" = 0 ] || ok=0
    [ "$(record_result "$ID13")" = switched ] || ok=0
    case "$out" in *切换之前就是这样*) warned=1 ;; *) warned=0 ;; esac
    [ "$PRE_OK" = 1 ] || [ "$warned" = 1 ] || ok=0           # 发布之前页面就打不开：发布后要如实提示，而不是算作这次发布失败
    marker_there || ok=0
    record "R13 发布之前生产环境的前端就构建失败：发布不因此判失败，如实提示“切换之前就是这样”" $ok \
        "退出码 $rc；发布前页面能打开=$PRE_OK；有提示=$warned；记录 $(record_result "$ID13")"
    # 把代码改回来：必须重新构建成功（不再是“沿用”），页面正常，代码卷里没有留下测试的改动和临时目录
    dc exec "${PREFIX}-control" sh -c "cd /app/app && git checkout -- $MAIN" >/dev/null 2>&1
    T1=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    dc restart "${PREFIX}-app-prod" >/dev/null 2>&1; prod_ready
    ok=1; page_ok || ok=0
    case "$(dc logs --since "$T1" "${PREFIX}-app-prod" 2>&1 || true)" in *沿用上一次构建成功的前端*|*前端构建失败*) ok=0 ;; esac
    [ -z "$(dc exec "${PREFIX}-control" sh -c "cd /app/app && git status --porcelain -- $MAIN" 2>/dev/null)" ] || ok=0
    [ -z "$(dc exec "${PREFIX}-app-prod" sh -c 'ls -d /app/frontend/.vite/dist-new /app/frontend/.vite/dist-old 2>/dev/null' 2>/dev/null)" ] || ok=0
    record "R13 把前端代码改回来之后：重新构建成功，生产环境的页面正常，代码卷里没有留下测试的改动和临时目录" $ok
else
    record "R13 前端构建失败时沿用上一次构建成功的前端" 0 "没能让代码卷里的前端构建失败（测试环境的问题）"
    dc exec "${PREFIX}-control" sh -c "cd /app/app && git checkout -- $MAIN" >/dev/null 2>&1
fi

# ---- 清除假的模型配置和测试会话 -------------------------------------------------------------------------------------
dc rm -f "$STUB_NAME" >/dev/null 2>&1 || true
for c in ${BUSY_CONVS[@]+"${BUSY_CONVS[@]}"}; do api -o /dev/null -X DELETE "http://127.0.0.1:$PORT_CONTROL/api/conversations/$c"; done
if [ "$STUB_READY" = 1 ]; then
    api -o /dev/null -X DELETE "http://127.0.0.1:$PORT_CONTROL/api/settings/claude-config"
    after=$(api "http://127.0.0.1:$PORT_CONTROL/api/settings/claude-config" | tr -d ' \n\r' | cut -c1-120)
    case "$after" in *'"data":null'*) echo "指向假接口的模型配置已清除" ;; *) echo "注意：清除之后模型配置是：$after（接口只返回掩码，不含密钥）" ;; esac
fi

# ---- R9 ---------------------------------------------------------------------------------------------------------
# install.sh 的防降级检查 + deploy/release.sh --images 的提交号。场景：安装目录里是带检查的这一版 install.sh，检出的提交还是上一个
if [ "$GUARD" = 1 ] && grep -q "allow-other-commit" "$REPO/install.sh" 2>/dev/null && grep -q -- "--commit" "$RELEASE" 2>/dev/null \
        && [ -n "$HEAD0" ] && git -C "$INSTALL" rev-parse --verify --quiet HEAD~1 >/dev/null 2>&1; then
    OLD_COMMIT=$(git -C "$INSTALL" rev-parse HEAD~1)
    mkdir -p "$INSTALL/deploy/.run"
    # 被测脚本所在的检出（REPO）通常就是安装目录：要在检出上一个提交之前，先把新的 install.sh 另存一份
    cp "$REPO/install.sh" "$INSTALL/deploy/.run/release-test-install.sh"
    on_old_commit() { git -C "$INSTALL" checkout -q -- install.sh; git -C "$INSTALL" checkout -q "$OLD_COMMIT" && cp "$INSTALL/deploy/.run/release-test-install.sh" "$INSTALL/install.sh"; }
    back_to_head()   { git -C "$INSTALL" checkout -q -- install.sh; git -C "$INSTALL" checkout -q "$HEAD0"; }
    run_install() {     # $1=日志的名字  其余=给 install.sh 的参数。只输出退出码
        local name=$1; shift
        (cd "$INSTALL" && bash install.sh --yes --skip-host "$@" > "deploy/.run/release-test-$name.log" 2>&1); echo "$?"
    }
    lates=(); for s in $SERVICES; do lates+=("$(latest "$s")"); done
    newest_rec()    { sed -n 's/^REL_COMMIT=//p' "$RUN_DIR/$1/release.env" 2>/dev/null; }
    current_commit() { read -r c _ < "$RUN_DIR/CURRENT" 2>/dev/null && printf '%s' "$c"; }
    same_latest()   { local i; for i in 0 1 2; do [ "$(latest "${SVC[$i]}")" = "${lates[$i]}" ] || return 1; done; }
    moved_latest()  { local i; for i in 0 1 2; do [ "$(latest "${SVC[$i]}")" != "${lates[$i]}" ] || return 1; done; }
    guard_ok()      { [ "$2" != 0 ] && [ "$2" != 99 ] && grep -q "$1" "$INSTALL/deploy/.run/$3.log" 2>/dev/null; }

    # a. 用现成镜像发布时加 --commit：发布记录和 CURRENT 里记下提交号（镜像与线上的相同，不重建容器）
    rl r9a-images-commit --images "$(image_of control):latest" "$(image_of app-dev):latest" --commit "$HEAD0" --yes --skip-app-check
    ID9A=$(release_id "$out")
    ok=1; [ "$rc" = 0 ] || ok=0
    [ "$(current_commit)" = "$HEAD0" ] && [ "$(newest_rec "$ID9A")" = "$HEAD0" ] || ok=0
    grep -q "按提交 ${HEAD0:0:12} 记入发布记录" <<<"$out" || ok=0
    record "R9 用现成镜像发布时加 --commit <提交号>：发布记录和 CURRENT 里记下提交号" $ok \
        "退出码 $rc；CURRENT 里的提交 $(current_commit | cut -c1-12)（HEAD ${HEAD0:0:12}）；记录 $(record_result "$ID9A")"
    cand_before=$(tags_now ":candidate-")
    rl r9a-bad-commit --images "$(image_of control):latest" "$(image_of app-dev):latest" --commit "no-such-revision-release-test" --yes --skip-app-check
    ok=1; [ "$rc" != 0 ] && grep -q "找不到提交" <<<"$out" || ok=0
    [ "$(tags_now ":candidate-")" = "$cand_before" ] || ok=0            # 给了错的提交号：任何标签都没动
    rl r9a-commit-alone --commit "$HEAD0" --yes --skip-app-check
    [ "$rc" != 0 ] && grep -q "只和 --images 一起用" <<<"$out" || ok=0
    record "R9 --commit 给了仓库里没有的提交号，或者没带 --images：直接拒绝，不做任何改动" $ok "退出码 $rc"

    # b. 检出的提交不包含最近一次发布的提交：拒绝重新构建，latest 没有变
    on_old_commit; rc_b=$(run_install install-guard-old)
    record "R9 install.sh：检出的提交不包含最近一次发布的那一个时拒绝重新构建" "$(guard_ok "不包含线上最近一次发布" "$rc_b" "release-test-install-guard-old" && same_latest && echo 1 || echo 0)" \
        "退出码 $rc_b；latest 没变=$(same_latest && echo 是 || echo 否)；日志里出现“构建镜像”字样 $(grep -c "构建镜像" "$INSTALL/deploy/.run/release-test-install-guard-old.log" 2>/dev/null) 次，0 次说明没有走到构建那一步"

    # c. 用现成镜像发布、没带 --commit：如实提示没有记下提交号；这时 install.sh 不知道线上是哪个提交，也拒绝
    back_to_head
    rl r9c-images-no-commit --images "$(image_of control):latest" "$(image_of app-dev):latest" --yes --skip-app-check
    ID9C=$(release_id "$out")
    ok=1; [ "$rc" = 0 ] && [ "$(current_commit)" = "-" ] || ok=0
    grep -q "没有记下提交号" <<<"$out" || ok=0
    record "R9 用现成镜像发布、没给 --commit：如实提示这次没有记下提交号" $ok "退出码 $rc；CURRENT 里的提交号是“$(current_commit)”；记录 $(record_result "$ID9C")"
    on_old_commit; rc_c=$(run_install install-guard-unknown)
    record "R9 install.sh：发布记录里没有提交号时（不知道线上是哪个提交）也拒绝重新构建" "$(guard_ok "不知道线上最近一次发布" "$rc_c" "release-test-install-guard-unknown" && same_latest && echo 1 || echo 0)" \
        "退出码 $rc_c；latest 没变=$(same_latest && echo 是 || echo 否)；日志里出现“构建镜像”字样 $(grep -c "构建镜像" "$INSTALL/deploy/.run/release-test-install-guard-unknown.log" 2>/dev/null) 次"

    # d. 重新发布某一次发布的镜像（两个镜像带的是同一次发布的 release-<编号> 标签）：不用再给 --commit，提交号从那次的发布记录里沿用
    back_to_head
    rl r9d-reuse-release --images "$(image_of control):release-$ID9A" "$(image_of app-dev):release-$ID9A" --yes --skip-app-check
    ID9D=$(release_id "$out")
    ok=1; [ "$rc" = 0 ] || ok=0
    [ "$(current_commit)" = "$HEAD0" ] && [ "$(newest_rec "$ID9D")" = "$HEAD0" ] || ok=0
    grep -q "按那次的发布记录" <<<"$out" || ok=0
    record "R9 重新发布某一次发布的镜像（带 release-<编号> 标签）：提交号从那次的发布记录里沿用" $ok \
        "退出码 $rc；CURRENT 里的提交 $(current_commit | cut -c1-12)；记录 $(record_result "$ID9D")"

    # e. 明确加 --allow-other-commit：有提示，按现在检出的（旧）内容重新构建，latest 被换掉
    on_old_commit; rc_e=$(run_install install-allow --allow-other-commit)
    ok=1; [ "$rc_e" = 0 ] && grep -q "按 --allow-other-commit" "$INSTALL/deploy/.run/release-test-install-allow.log" 2>/dev/null || ok=0
    moved=1; moved_latest || moved=0          # 上一个提交和最近的提交构建出来的镜像内容相同时（只改了脚本和文档），latest 指向的内容不会变
    record "R9 install.sh 加 --allow-other-commit：有提示，按现在检出的内容重新构建" $ok "退出码 $rc_e；latest 的内容变了=$([ "$moved" = 1 ] && echo 是 || echo 否)（这两个提交构建出来的镜像内容相同，所以没有变是正常的）"

    # f. 回到最近的提交，不加任何参数重复安装：通过，数据还在
    back_to_head; rc_f=$(run_install install-reinstall)
    ok=1; [ "$rc_f" = 0 ] || ok=0
    marker_there || ok=0
    record "R9 切回最近的提交后重复安装（不加参数）：通过，数据还在" $ok "退出码 $rc_f"
    back_to_head; rm -f "$INSTALL/deploy/.run/release-test-install.sh"
    [ "$(git -C "$INSTALL" rev-parse HEAD)" = "$HEAD0" ] || echo "注意：测试结束后安装目录没有回到 ${HEAD0:0:12}"
else
    record "R9 install.sh 防降级检查" 0 "跳过：这一版 install.sh 没有防降级检查，或者安装目录不是 git 检出、没有上一个提交"
fi

# ---- R10 --------------------------------------------------------------------------------------------------------
vols_now=$(dc volume ls --format '{{.Name}}' | grep -E "^${PROJECT}_(app-data|control-data|claude-home|claude-data)$" | sort | tr '\n' ' ')
ok=1; [ "$vols_now" = "$VOLS_BEFORE" ] || ok=0
for s in $SERVICES; do [ "$(image_manifest "release-test-start:$s")" = "${START[$s]}" ] || ok=0; done      # 最开始运行的那份内容还在（测试开始时给它留的标签还指着它）
[ "$(tags_now ":rollback-")" -ge 3 ] || ok=0
marker_there || ok=0
dc image rm "$VARIANT-control" "$VARIANT-app" "$FAILING" release-test-start:control release-test-start:app-dev release-test-start:app-prod >/dev/null 2>&1 || true      # 测试建的标签去掉（镜像层还被 failed-* / rollback-* 用着）
record "R10 全程没有删除任何东西：数据卷、最开始的镜像、回滚点、发布前的数据都在" $ok "数据卷 $vols_now；回滚点标签 $(tags_now ":rollback-") 个"

# ---- 清理测试创建的会话 -------------------------------------------------------------------------------------------
dc rm -f "$STUB_NAME" >/dev/null 2>&1 || true
api -o /dev/null -X DELETE "http://127.0.0.1:$PORT_CONTROL/api/conversations/$MARK_ID"
fin
