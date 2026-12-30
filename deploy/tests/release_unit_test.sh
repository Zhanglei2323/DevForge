#!/usr/bin/env bash
# =============================================================================
#  deploy/bin/release-lib.sh 的单元测试（TASK-12）。纯字符串判断，不需要 Docker、不联网、不读写任何实例（需要 git）。
#  被测的是 deploy/release.sh 和 install.sh 里几处安全判断的核心：
#    control_busy_reason          切换之前“控制台里有没有不能被打断的事”（有 AI 任务在执行就不切换）
#    prod_entry_problem           候选应用镜像的生产入口是不是正常启动的
#    recorded_commit_for_images   用现成镜像发布时，这组镜像是从哪个提交构建的
#    install_refusal（install.sh）  在一个安装目录里重新构建会不会把线上换回旧版本
#    image-id.sh 的三个函数        线上正在运行的是哪个镜像（按内容，即平台清单的摘要）、给回滚点标签找一份现存的镜像；用一个假的 docker 测
#    check_app / check_control（release.sh）  健康检查的临时容器：开发入口和生产入口是两个容器；启动命令失败时如实说“没有启动”；用一个假的 dc 测
#  用法：bash deploy/tests/release_unit_test.sh        退出码 = 失败数
# =============================================================================
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/../bin/release-lib.sh"

PASS=0 FAIL=0
t() {     # $1=名称 $2=期望 $3=实际
    if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); printf 'FAIL  %s：期望「%s」，实际「%s」\n' "$1" "$2" "$3"; fi
}
IDLE=''  TASK='有 AI 任务正在执行或排队'  PUB='正在发布到生产环境'
UNREAD='读不到控制台的任务队列状态'  UNREAD_PUB='读不到控制台的发布状态'
# 下面几段 JSON 的字段和取值是控制台接口的真实形状（GET /api/queue/status、GET /api/publish/status）
Q_IDLE='{"success":true,"data":{"processing":[],"queued":[],"pending":0,"running":0}}'
P_IDLE='{"success":true,"data":{"latest":null,"publishing":false,"prodRunning":true},"statuses":["building","success","degraded","failed","timeout","unknown"]}'
P_DONE='{"success":true,"data":{"latest":{"id":"p1","status":"success","publishing":false,"degraded":false},"publishing":false,"prodRunning":true},"statuses":[]}'
P_RUNNING='{"success":true,"data":{"latest":{"id":"p2","status":"building"},"publishing":true,"prodRunning":true},"statuses":[]}'

# ---- control_busy_reason ------------------------------------------------------------------------------------------------
t '空闲：没有任务、没有发布' "$IDLE" "$(control_busy_reason "$Q_IDLE" "$P_IDLE")"
t '空闲：刚发布过一次（记录还在），现在没有发布在进行' "$IDLE" "$(control_busy_reason "$Q_IDLE" "$P_DONE")"
t '接口输出带空白和换行（美化过的 JSON）' "$IDLE" "$(control_busy_reason '{
  "success": true,
  "data": { "processing": [ ], "queued": [ ], "pending": 0, "running": 0 }
}' "$P_IDLE")"
t '没有传发布状态：读不到发布状态，不当作空闲' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '')"
t '有任务正在执行' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":["c1"],"queued":[],"pending":1,"running":1}}' "$P_IDLE")"
t '有任务排在会话的等待队列里' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":[],"queued":["c2","c3"],"pending":0,"running":0}}' "$P_IDLE")"
t '请求队列里还有排着的' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":[],"queued":[],"pending":2,"running":3}}' "$P_IDLE")"
t '请求队列里还有正在跑的' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":[],"queued":[],"pending":0,"running":1}}' "$P_IDLE")"
t 'processing 里有两位数的数量也不能当成空数组' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":12,"queued":[],"pending":0,"running":0}}' "$P_IDLE")"
t 'pending 是 10：不能按“以 0 开头”当成 0' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":[],"queued":[],"pending":10,"running":0}}' "$P_IDLE")"
t '正在发布到生产环境' "$PUB" "$(control_busy_reason "$Q_IDLE" "$P_RUNNING")"
t '任务和发布同时进行：先说任务' "$TASK" "$(control_busy_reason '{"success":true,"data":{"processing":["c1"],"queued":[],"pending":1,"running":1}}' "$P_RUNNING")"
t '任务读不到时不看发布状态' "$UNREAD" "$(control_busy_reason '' "$P_RUNNING")"
t '没有登录（401 的应答）' "$UNREAD" "$(control_busy_reason '{"success":false,"error":"未登录"}' "$P_IDLE")"
t '接口没有应答（空）' "$UNREAD" "$(control_busy_reason '' "$P_IDLE")"
t '返回的是 HTML 错误页（反向代理的 502）' "$UNREAD" "$(control_busy_reason '<html><head><title>502 Bad Gateway</title></head></html>' "$P_IDLE")"
t '发布记录里的同名字段是 true、顶层的是 false：不算在发布' "$IDLE" "$(control_busy_reason "$Q_IDLE" '{"success":true,"data":{"latest":{"id":"p3","publishing":true},"publishing":false,"prodRunning":true}}')"
t '发布记录里的同名字段是 true、顶层的是 true：算在发布' "$PUB" "$(control_busy_reason "$Q_IDLE" '{"success":true,"data":{"latest":{"id":"p3","publishing":true},"publishing":true,"prodRunning":true}}')"
t '发布状态读不到（没有登录）' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '{"success":false,"error":"未登录"}')"
t '发布状态读不到（空）' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '')"
t '发布状态读不到（反向代理的 502 错误页）' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '<html><body>502 Bad Gateway</body></html>')"
t '只有发布记录里有 publishing:true、顶层没有这个字段：不当作在发布，也不当作空闲' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '{"success":true,"data":{"latest":{"id":"p4","publishing":true},"prodRunning":true}}')"
t '发布状态的格式变了（publishing 和 prodRunning 之间多了别的字段）：不当作空闲' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '{"success":true,"data":{"publishing":false,"other":1,"prodRunning":true}}')"
t '发布状态里只有 publishing、没有 prodRunning：不当作空闲' "$UNREAD_PUB" "$(control_busy_reason "$Q_IDLE" '{"success":true,"data":{"publishing":false}}')"

# ---- prod_entry_problem -------------------------------------------------------------------------------------------------
OK_LOG='==========================================
  DevForge - 应用容器（生产模式）
==========================================
[启动] 安装应用项目依赖...
[构建] 构建前端生产版本...
✓ built in 12.3s
[启动] 应用后端 - 生产模式 (Port 3001)...
  应用服务已启动！（生产模式）'
FAIL_LOG='[构建] 构建前端生产版本...
error during build:
Could not resolve "./missing.js"
[错误] 前端构建失败，退出码: 1
[回退] 将以开发模式启动...
[启动] 应用后端 - 开发模式 (Port 3001)...
[启动] 应用前端 - 回退到开发模式 (Port 5174)...'
t '生产入口：正常' '' "$(prod_entry_problem "$OK_LOG")"
t '生产入口：现在的入口脚本构建失败后退回开发模式（两个问题都报）' '前端构建失败，没有用这次构建出来的前端启动；没有以生产模式启动' "$(prod_entry_problem "$FAIL_LOG")"
t '生产入口：日志里只有“前端构建失败”这一行' '前端构建失败，没有用这次构建出来的前端启动；没有以生产模式启动' "$(prod_entry_problem '[错误] 前端构建失败，退出码: 1')"
t '生产入口：日志里没有“生产模式”那一行（容器一起来就退出了）' '没有以生产模式启动' "$(prod_entry_problem 'DevForge - 应用容器（生产模式）
[启动] 安装应用项目依赖...')"
t '生产入口：构建失败，但以生产模式启动了（以后改成沿用旧 dist 时的样子）：仍然算不正常' '前端构建失败，没有用这次构建出来的前端启动' "$(prod_entry_problem "$FAIL_LOG
[启动] 应用后端 - 生产模式 (Port 3001)...")"
t '生产入口：只有“开发模式”' '没有以生产模式启动' "$(prod_entry_problem '[启动] 应用后端 - 开发模式 (Port 3001)...')"
t '生产入口：没有日志' '没有以生产模式启动' "$(prod_entry_problem '')"

# ---- recorded_commit_for_images ------------------------------------------------------------------------------------------
# 只读发布记录目录里的 <发布编号>/release.env（deploy/release.sh 的 write_record 写的），不碰 Docker
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
REC="$TMP/releases"; mkdir -p "$REC/20270101-000001" "$REC/20270101-000002" "$REC/20270101-000003" "$REC/20270101-000004" "$REC/20270101-000005"
printf 'REL_ID=20270101-000001\nREL_RESULT=not-switched-busy\nREL_COMMIT=aaaa111122223333\nREL_IMAGES=\n' > "$REC/20270101-000001/release.env"    # 控制台忙、没切换，候选镜像留着
printf 'REL_ID=20270101-000002\nREL_RESULT=switched\nREL_COMMIT=bbbb333344445555\nREL_IMAGES=abc/def\n' > "$REC/20270101-000002/release.env"    # 发布成功
printf 'REL_ID=20270101-000003\nREL_RESULT=switched\nREL_COMMIT=\nREL_IMAGES=abc/def\n' > "$REC/20270101-000003/release.env"            # 用现成镜像发布的：没有提交号
printf 'REL_ID=20270101-000004\nREL_RESULT=switched\nREL_COMMIT=-\nREL_IMAGES=abc/def\n' > "$REC/20270101-000004/release.env"
: > "$REC/20270101-000005/release.env"                                                                                                        # 记录是空的（写到一半）
t '镜像提交：控制台忙时留下的候选镜像（candidate-<编号>）：沿用那次发布的提交' 'aaaa111122223333' "$(recorded_commit_for_images "$REC" 'devforge-control:candidate-20270101-000001' 'devforge-app-dev:candidate-20270101-000001')"
t '镜像提交：发布成功的那组镜像（release-<编号>）' 'bbbb333344445555' "$(recorded_commit_for_images "$REC" 'devforge-control:release-20270101-000002' 'devforge-app-prod:release-20270101-000002')"
t '镜像提交：仓库地址带端口时取到的仍是标签' 'aaaa111122223333' "$(recorded_commit_for_images "$REC" 'registry.example:5000/devforge-control:candidate-20270101-000001' 'registry.example:5000/devforge-app-dev:candidate-20270101-000001')"
t '镜像提交：control 和 app 来自不同的发布：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:candidate-20270101-000001' 'devforge-app-dev:release-20270101-000002')"
t '镜像提交：一个带发布标签、一个是 latest：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:candidate-20270101-000001' 'devforge-app-dev:latest')"
t '镜像提交：两个都是 latest（自己构建的镜像）：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:latest' 'devforge-app-dev:latest')"
t '镜像提交：按镜像 ID 给的：不确定' '' "$(recorded_commit_for_images "$REC" '6e3e0ab63b17' '06fea81a15d3')"
t '镜像提交：按摘要给的（sha256:… 里也有冒号）：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control@sha256:1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff' 'devforge-app-dev@sha256:1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff')"
t '镜像提交：标签只是长得像（candidates-…）：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:candidates-20270101-000001' 'devforge-app-dev:candidates-20270101-000001')"
t '镜像提交：那次发布的记录里没有提交号（用现成镜像发布的）：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:release-20270101-000003' 'devforge-app-dev:release-20270101-000003')"
t '镜像提交：记录里的提交号是“-”：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:release-20270101-000004' 'devforge-app-dev:release-20270101-000004')"
t '镜像提交：记录文件是空的：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:release-20270101-000005' 'devforge-app-dev:release-20270101-000005')"
t '镜像提交：那次发布的记录目录已经不在了：不确定' '' "$(recorded_commit_for_images "$REC" 'devforge-control:candidate-20270101-999999' 'devforge-app-dev:candidate-20270101-999999')"
t '镜像提交：没有传参数：不确定，也不报错' '' "$(recorded_commit_for_images)"
# 确定不了时函数必须以 0 退出：调用方在 set -e 下用命令替换取值，非 0 会让发布直接中断。每一条“不确定”的出口都查一遍
rc_images() { local rc; recorded_commit_for_images "$@" >/dev/null; rc=$?; printf '%s' "$rc"; }
t '镜像提交：退出码（两个都是 latest）' 0 "$(rc_images "$REC" 'x:latest' 'y:latest')"
t '镜像提交：退出码（两个镜像来自不同的发布）' 0 "$(rc_images "$REC" 'c:candidate-20270101-000001' 'a:release-20270101-000002')"
t '镜像提交：退出码（记录目录已经不在了）' 0 "$(rc_images "$REC" 'c:candidate-20270101-999999' 'a:candidate-20270101-999999')"
t '镜像提交：退出码（记录里没有提交号）' 0 "$(rc_images "$REC" 'c:release-20270101-000003' 'a:release-20270101-000003')"
t '镜像提交：退出码（能确定）' 0 "$(rc_images "$REC" 'c:candidate-20270101-000001' 'a:candidate-20270101-000001')"
t '镜像提交：退出码（没有参数）' 0 "$(rc_images)"

# ---- install.sh 的防降级检查 ---------------------------------------------------------------------------------------------
# install.sh 的 install_refusal 写在 install.sh 里面（不放进 deploy/bin/，见那边的说明）。这里把这个函数原样取出来执行：
# 取的是真实文件里的定义，不是复制一份。它只用 git
INSTALL_SH="$(cd "$HERE/../.." && pwd)/install.sh"
[ -f "$INSTALL_SH" ] || { echo "找不到 install.sh：$INSTALL_SH" >&2; exit 2; }
eval "$(sed -n '/^install_refusal() {/,/^}/p' "$INSTALL_SH")"
type install_refusal >/dev/null 2>&1 || { echo "没能从 install.sh 里取出 install_refusal 函数" >&2; exit 2; }
grep -q 'REFUSAL=$(install_refusal "$ROOT")' "$INSTALL_SH" || { echo "install.sh 没有调用 install_refusal（检查没有接到构建之前）" >&2; exit 2; }
GIT="git -c user.name=test -c user.email=test@example.invalid -c commit.gpgsign=false"
REPO="$TMP/repo"; mkdir "$REPO"
G() { $GIT -C "$REPO" "$@"; }
# 提交 a → b（分支 main）→ c（分支 new，从 b 分出来）：b 是 c 的父提交
G init -q -b main; echo 1 > "$REPO/f"; G add f; G commit -qm a
echo 2 > "$REPO/f"; G commit -qam b; OLD=$(G rev-parse HEAD)
G checkout -q -b new; echo 3 > "$REPO/f"; G commit -qam c; NEW=$(G rev-parse HEAD)
mkdir -p "$REPO/deploy/.run/releases"
current() { printf '%s\n' "$*" > "$REPO/deploy/.run/releases/CURRENT"; }
checkout() { G checkout -q "$1"; }
checkout main
t '防降级：还没有用 release.sh 发布过（没有 CURRENT）：可以直接构建' '' "$(install_refusal "$REPO")"
current "$OLD 20270101-000001"
t '防降级：检出包含最近一次发布的提交（同一个提交）' '' "$(install_refusal "$REPO")"
checkout new
t '防降级：检出在发布的提交之后（包含它）' '' "$(install_refusal "$REPO")"
current "$OLD 20270101-000001 后面还有别的字段"
t '防降级：CURRENT 后面多出的字段不影响' '' "$(install_refusal "$REPO")"
current "$NEW 20270101-000002"
checkout main
t '防降级：检出停在发布的提交之前：拒绝，说清楚两个提交' "这个目录检出的提交是 ${OLD:0:12}，它不包含线上最近一次发布（20270101-000002）部署的提交 ${NEW:0:12}，在这里重新构建会把线上换回 ${OLD:0:12}。" "$(install_refusal "$REPO")"
current "- 20270101-000003"
t '防降级：记录里没有提交号（用现成镜像发布的，或一次回滚）：拒绝' '不知道线上最近一次发布（20270101-000003）部署的是哪个提交：发布记录里没有提交号（那一次是用现成镜像发布的，或者是一次回滚），没法判断在这里重新构建会不会把线上换回旧版本。' "$(install_refusal "$REPO")"
: > "$REPO/deploy/.run/releases/CURRENT"
t '防降级：CURRENT 是空文件：拒绝' '不知道线上最近一次发布（编号没有记下）部署的是哪个提交：发布记录里没有提交号（那一次是用现成镜像发布的，或者是一次回滚），没法判断在这里重新构建会不会把线上换回旧版本。' "$(install_refusal "$REPO")"
GONE=1234567890abcdef1234567890abcdef12345678        # 这个仓库里没有的提交（不用全 0：git 把全 0 的对象名当成合法的写法）
current "$GONE 20270101-000004"
t '防降级：记下的提交在本地找不到：按“不包含”拒绝' "这个目录检出的提交是 ${OLD:0:12}，它不包含线上最近一次发布（20270101-000004）部署的提交 ${GONE:0:12}，在这里重新构建会把线上换回 ${OLD:0:12}。" "$(install_refusal "$REPO")"
current "not-a-commit 20270101-000006"
t '防降级：记下的提交号不是合法的提交写法（记录被改坏）：同样按“不包含”拒绝' "这个目录检出的提交是 ${OLD:0:12}，它不包含线上最近一次发布（20270101-000006）部署的提交 not-a-commit，在这里重新构建会把线上换回 ${OLD:0:12}。" "$(install_refusal "$REPO")"
rm "$REPO/deploy/.run/releases/CURRENT"
t '防降级：CURRENT 被删掉之后：可以直接构建' '' "$(install_refusal "$REPO")"
PLAIN="$TMP/plain"; mkdir -p "$PLAIN/deploy/.run/releases"; current "$NEW 20270101-000005"; cp "$REPO/deploy/.run/releases/CURRENT" "$PLAIN/deploy/.run/releases/CURRENT"
t '防降级：不是 Git 检出（解压的源码包）：没有提交号可比，可以直接构建' '' "$(install_refusal "$PLAIN")"
t '防降级：目录不存在：不报错' '' "$(install_refusal "$TMP/no-such-dir")"
# 各种情况下的退出码都是 0：原因靠输出传递，调用方（install.sh 在 set -e 下）不会被中断
rc_guard() { local rc; install_refusal "$@" >/dev/null; rc=$?; printf '%s' "$rc"; }
current "$NEW 20270101-000002"; checkout main
t '防降级：退出码（拒绝：检出不包含发布的提交）' 0 "$(rc_guard "$REPO")"
current "- 20270101-000003"
t '防降级：退出码（拒绝：没有提交号）' 0 "$(rc_guard "$REPO")"
rm "$REPO/deploy/.run/releases/CURRENT"
t '防降级：退出码（可以直接构建）' 0 "$(rc_guard "$REPO")"
t '防降级：退出码（不是 Git 检出）' 0 "$(rc_guard "$PLAIN")"
t '防降级：退出码（目录不存在）' 0 "$(rc_guard "$TMP/no-such-dir")"

# ---- deploy/bin/image-id.sh ----------------------------------------------------------------------------------------------
# 用一个假的 docker（函数 dc）模拟守护进程的几种应答：镜像存在 / 不存在、容器创建时用的那个镜像还在 / 已经被清理、
# 旧版 Docker 没有平台清单信息。场景：线上容器运行的内容是 M_OLD，它是用镜像 IDX_C 创建的；后来同一份内容又被构建了一次
# （IDX_T，标签挪到了它上面），IDX_C 被清理掉；仓库里还有一个内容不同的镜像 IDX_N 和一个没有标签的镜像 IDX_G
. "$HERE/../bin/image-id.sh"
IMAGE_PROBE=test-probe
M_OLD=1111111111111111111111111111111111111111111111111111111111111111
M_NEW=2222222222222222222222222222222222222222222222222222222222222222
IDX_C=sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
IDX_T=sha256:tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt
IDX_N=sha256:nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn
IDX_G=sha256:gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg
declare -A REG=([$IDX_T]=$M_OLD [$IDX_N]=$M_NEW [$IDX_G]=$M_OLD [devforge-control:latest]=$M_OLD [devforge-control:cand]=$M_NEW)   # 镜像引用 → 内容
declare -A IDX_OF=([$IDX_T]=$IDX_T [$IDX_N]=$IDX_N [$IDX_G]=$IDX_G [devforge-control:latest]=$IDX_T [devforge-control:cand]=$IDX_N)
REG[weird:image]=''; IDX_OF[weird:image]=$IDX_N        # 镜像在，但它没有平台清单信息（只有镜像 ID）
REG[broken:image]='x'; IDX_OF[broken:image]=$IDX_N       # 镜像在、临时容器建得起来，但 inspect 这个临时容器时出错
# 假的守护进程的状态写在一个文件里：被测函数在命令替换的子进程里调用 dc，子进程里改的变量带不回来
FAKE="$TMP/fake-docker-state"
probe_ref() { cat "$FAKE"; }          # 临时容器正在用哪个镜像引用（空 = 没有临时容器）
reset_fake() { : > "$FAKE"; EXIST="$IDX_T $IDX_N $IDX_G"; OLD_DOCKER=''; C_MF=$M_OLD; C_IDX=$IDX_C; CALLS=(); }
# 按 docker inspect 的模板应答。平台清单的摘要只在不是旧版 Docker 时才有；模板里问到镜像 ID（{{.Image}}）时才输出镜像 ID
answer() {     # $1=模板  $2=平台清单的摘要（带 sha256:，没有时是空的）  $3=镜像 ID
    local has_idx=0; case "$1" in *'{{.Image}}'*) has_idx=1 ;; esac
    if [ -n "$2" ]; then
        if [ "$has_idx" = 0 ] || [[ "$1" == *'{{if .ImageManifestDescriptor}}'*'{{else}}{{.Image}}{{end}}'* ]]; then printf '%s\n' "$2"; return 0; fi
    fi
    if [ "$has_idx" = 1 ]; then printf '%s\n' "$3"; else printf '\n'; fi
}
dc() {
    CALLS+=("$*")
    local a; a=$1; shift
    case "$a" in
        rm)     : > "$FAKE" ;;
        create) local ref; ref=${*: -1}; [ -n "${REG[$ref]+x}" ] || return 125; printf '%s' "$ref" > "$FAKE" ;;      # 镜像在不在（REG 里有没有这个引用）
        inspect)
            # dc inspect --format <模板> <对象>
            local fmt=$2 obj=$3 ref
            if [ "$obj" = "$IMAGE_PROBE" ]; then ref=$(probe_ref); [ -n "$ref" ] || return 1
                [ "$ref" != broken:image ] || return 1
                if [ -z "$OLD_DOCKER" ] && [ -n "${REG[$ref]}" ]; then answer "$fmt" "sha256:${REG[$ref]}" "${IDX_OF[$ref]}"; else answer "$fmt" '' "${IDX_OF[$ref]}"; fi
            elif [ "$obj" = ctr1 ]; then
                if [ -z "$OLD_DOCKER" ]; then answer "$fmt" "sha256:$C_MF" "$C_IDX"; else answer "$fmt" '' "$C_IDX"; fi
            else return 1        # 没有这个容器
            fi ;;
        image)  [ "$1" = inspect ] || return 1; case " $EXIST " in *" $2 "*) return 0 ;; *) return 1 ;; esac ;;     # dc image inspect <镜像>
        images) [ "$1" = --no-trunc ] || return 1; printf '%s %s\n' "$IDX_G" '<none>' "$IDX_T" 'devforge-control' "$IDX_N" 'devforge-control' ;;
        *)      return 1 ;;
    esac
    return 0
}
rc_id() { local rc; "$@" >/dev/null; rc=$?; printf '%s' "$rc"; }
reset_fake; out=$(image_manifest devforge-control:latest)
t '镜像内容：读出平台清单的摘要（不带 sha256: 前缀）' "$M_OLD" "$out"
t '镜像内容：读完之后临时容器已经删掉' '' "$(probe_ref)"
reset_fake; out=$(image_manifest "$IDX_N")
t '镜像内容：按镜像 ID 给的引用也行' "$M_NEW" "$out"
reset_fake; out=$(image_manifest no-such:image)
t '镜像内容：镜像不存在时什么都不输出' '' "$out"
t '镜像内容：镜像不存在时也没有留下临时容器' '' "$(probe_ref)"
t '镜像内容：没有给临时容器的名字时什么都不输出' '' "$(IMAGE_PROBE=''; image_manifest devforge-control:latest)"
t '镜像内容：没有给镜像引用时什么都不输出' '' "$(image_manifest '')"
reset_fake; out=$(image_manifest weird:image)
t '镜像内容：这个镜像没有平台清单信息：退回用它的镜像 ID' "${IDX_N#sha256:}" "$out"
reset_fake; out=$(image_manifest broken:image)
t '镜像内容：临时容器建起来了，但读它的时候出错：什么都不输出' '' "$out"
t '镜像内容：读临时容器出错时它也要删掉' '' "$(probe_ref)"
reset_fake; OLD_DOCKER=1; out=$(image_manifest devforge-control:latest)
t '镜像内容：旧版 Docker 没有平台清单信息，退回用镜像 ID' "${IDX_T#sha256:}" "$out"
reset_fake
t '容器内容：读出容器正在运行的平台清单的摘要' "$M_OLD" "$(running_manifest ctr1)"
t '容器内容：容器 ID 是空的（这个服务没有在运行）' '' "$(running_manifest '')"
t '容器内容：容器不存在' '' "$(running_manifest no-such-ctr)"
reset_fake; OLD_DOCKER=1
t '容器内容：旧版 Docker 退回用镜像 ID' "${IDX_C#sha256:}" "$(running_manifest ctr1)"

reset_fake; EXIST="$IDX_C $IDX_T $IDX_N $IDX_G"
# rollback_source 输出的是可以直接交给 docker tag 的镜像引用（带 sha256: 前缀）；另外两个函数输出的是不带前缀的摘要
t '回滚点来源：容器创建时用的那个镜像还在：用它' "$IDX_C" "$(rollback_source devforge-control ctr1 "$M_OLD")"
t '回滚点来源：这时不去仓库里逐个读镜像' '0' "$(reset_fake; EXIST="$IDX_C $IDX_T $IDX_N $IDX_G"; rollback_source devforge-control ctr1 "$M_OLD" >/dev/null; c=0; for x in "${CALLS[@]}"; do case "$x" in create*) c=$((c + 1)) ;; esac; done; echo "$c")"
reset_fake
t '回滚点来源：那个镜像已经被清理：在仓库的标签里按内容找到重新构建出来的那份' "$IDX_T" "$(rollback_source devforge-control ctr1 "$M_OLD")"
reset_fake; rollback_source devforge-control ctr1 "$M_OLD" >/dev/null
t '回滚点来源：找的过程中临时容器都删掉了' '' "$(probe_ref)"
t '回滚点来源：找的过程中每建一个临时容器都有删掉它' '0' "$(reset_fake; rollback_source devforge-control ctr1 "$M_OLD" >/dev/null; bad=0; live=0; for x in "${CALLS[@]}"; do case "$x" in create*) live=$((live + 1)) ;; rm\ -f*) live=$((live - 1)) ;; esac; [ "$live" -ge 0 ] || bad=1; done; [ "$live" = 0 ] || bad=1; echo "$bad")"
reset_fake
t '回滚点来源：仓库里还排着一个没有标签、内容相同的镜像：不选它（<none> 的引用没法用来打标签）' "$IDX_T" "$(rollback_source devforge-control ctr1 "$M_OLD")"
t '回滚点来源：仓库里没有内容相同的：什么都不输出' '' "$(rollback_source devforge-control ctr1 3333333333333333333333333333333333333333333333333333333333333333)"
reset_fake
t '回滚点来源：服务没有在运行（没有容器 ID）：直接在仓库的标签里找' "$IDX_T" "$(rollback_source devforge-control '' "$M_OLD")"
t '回滚点来源：服务没有在运行、要的是另一份内容' "$IDX_N" "$(rollback_source devforge-control '' "$M_NEW")"
t '回滚点来源：参数不全：什么都不输出' '' "$(rollback_source devforge-control ctr1 '')"
reset_fake; OLD_DOCKER=1; EXIST="$IDX_N"
t '回滚点来源：旧版 Docker 下按镜像 ID 比较' "$IDX_T" "$(rollback_source devforge-control ctr1 "${IDX_T#sha256:}")"

# 三个函数在 set -e 下面也不能让调用方中断：判断不了时以 0 退出、输出为空
reset_fake; ( set -e; x=$(image_manifest no-such:image); y=$(rollback_source devforge-control ctr1 "$M_NEW"); [ -z "$x" ] && [ "$y" = "$IDX_N" ] ); t '镜像内容 + 回滚点来源：set -e 下取值不中断' 0 "$?"
reset_fake; image_manifest no-such:image >/dev/null; t '镜像内容：镜像不存在时退出码是 0' 0 "$?"
reset_fake; rollback_source devforge-control ctr1 "$M_NEW" >/dev/null; t '回滚点来源：找不到时退出码是 0' 0 "$?"
reset_fake; running_manifest no-such-ctr >/dev/null; t '容器内容：容器不存在时退出码是 0' 0 "$?"

# ---- release.sh 的健康检查：候选应用镜像的两个入口 ----------------------------------------------------------------------------
# check_app、check_control、fail_check 写在 release.sh 里面。这里把这三个函数原样取出来执行，用一个假的 dc 模拟 docker compose：
# 记住启动过哪些名字的容器，同一个名字不能启动第二次（与真实的 docker 一致）；可以指定启动哪一个时失败。
# 这一段只看“容器起不起得来、名字和数据卷用得对不对”：就绪等待、页面检查一律当作成功
# （TASK-12 验收时遇到：开发入口和生产入口的检查用同一个容器名，第二次启动失败，发布永远过不了健康检查）
RELEASE_SH="$HERE/../release.sh"
for fn in fail_check check_control check_app check_app_one; do
    eval "$(sed -n "/^${fn}() {/,/^}/p" "$RELEASE_SH")"
    type "$fn" >/dev/null 2>&1 || { echo "没能从 release.sh 里取出 $fn 函数" >&2; exit 2; }
done
RUN="$TMP/check-running"; VOLS="$TMP/check-volumes"; RUNS="$TMP/check-runs"; NOTES=(); FAIL_RUN='' LOG=ok      # LOG=ok | fallback | buildfail：生产入口容器的日志
reset_check() {     # 每个用例从“没有启动任何检查容器”开始
    : > "$RUN"; : > "$VOLS"; : > "$RUNS"; NOTES=(); FAIL_RUN=''; LOG=ok; CLEAN=()
    STATE="$TMP/check-state"; rm -rf "$STATE"; mkdir -p "$STATE"
    # PREFIX、PROJECT 由取出来的 check_app / check_control 使用
    # shellcheck disable=SC2034
    PREFIX=digital-avatar
    ID=20990101-000000
    # shellcheck disable=SC2034
    PROJECT=devforge
}
ok() { NOTES+=("OK $*"); }
warn() { NOTES+=("WARN $*"); }
wait_url() { return 0; }
page_ok() { return 0; }
curl() { return 1; }
dc() {
    local a=$1; shift
    local i name=''
    case "$a" in
        volume) [ "$1" = create ] || return 1; printf '%s\n' "${*: -1}" >> "$VOLS" ;;
        run)    for ((i = 1; i <= $#; i++)); do [ "${!i}" = --name ] && { i=$((i + 1)); name=${!i}; }; done
                [ -n "$name" ] || return 1
                if grep -qx "$name" "$RUN"; then printf 'Error response from daemon: Conflict. The container name "%s" is already in use\n' "$name" >&2; return 125; fi
                [ "$name" != "$FAIL_RUN" ] || return 125
                printf '%s\n' "$name" >> "$RUN"; printf '%s\n' "$*" >> "$RUNS" ;;
        port)   grep -qx "$1" "$RUN" || return 1
                case "$2" in 3001/tcp) echo "127.0.0.1:33001" ;; 5174/tcp) echo "127.0.0.1:35174" ;; 3000/tcp) echo "127.0.0.1:33000" ;; *) return 1 ;; esac ;;
        # 容器的日志按它是怎么启动的来说：用生产入口脚本启动的才有“生产模式”那一行（与真实的两个入口一致）
        logs)   grep -qx "$1" "$RUN" || return 1
                if ! grep -q -- "--name $1 .*--entrypoint /entrypoint-prod.sh" "$RUNS"; then printf '[启动] 应用后端 - 开发模式 (Port 3001)...\n'
                elif [ "$LOG" = fallback ]; then printf '[错误] 前端构建失败，退出码: 1\n[回退] 将以开发模式启动...\n[启动] 应用后端 - 开发模式 (Port 3001)...\n'
                elif [ "$LOG" = buildfail ]; then printf '[构建] 构建前端生产版本...\n[错误] 前端构建失败，退出码: 1\n[启动] 应用后端 - 生产模式 (Port 3001)...\n'
                else printf '[启动] 应用后端 - 生产模式 (Port 3001)...\n'; fi ;;
        rm)     [ -f "$RUN" ] && sed -i "/^$2\$/d" "$RUN"; return 0 ;;
        *)      return 1 ;;
    esac
    return 0
}
notes() { [ "${#NOTES[@]}" -gt 0 ] && printf '%s\n' "${NOTES[@]}"; return 0; }
reset_check; dc run -d --name x a >/dev/null 2>&1; dc run -d --name x a >/dev/null 2>&1
t '健康检查（测试自己的前提）：假的 dc 里同一个容器名不能启动第二次' 125 "$?"

reset_check
check_app test-image dev; r1=$?; check_app test-image prod; r2=$?
t '健康检查：开发入口、生产入口先后检查，两次都通过' '0 0' "$r1 $r2"
started() { sed -n 's/^.*--name \([^ ]*\) .*$/\1/p' "$RUNS" | sort | tr '\n' ' ' | sed 's/ $//'; }      # 启动过的检查容器（按启动命令里的 --name）
t '健康检查：两次检查启动的是两个不同的容器（名字带上入口）' "digital-avatar-release-check-app-$ID-dev digital-avatar-release-check-app-$ID-prod" "$(started)"
t '健康检查：每个入口检查完就清掉它的临时容器（两个入口不同时占内存）' '' "$(cat "$RUN")"
t '健康检查：两个临时数据卷的名字也不同' "devforge-release-check-app-$ID-dev devforge-release-check-app-$ID-prod" "$(sort "$VOLS" | tr '\n' ' ' | sed 's/ $//')"
prod_run=$(grep -- '--entrypoint /entrypoint-prod.sh' "$RUNS"); dev_run=$(grep -v -- '--entrypoint' "$RUNS")
t '健康检查：生产入口那一次用生产入口脚本启动，不映射开发端口' 'yes' "$([ -n "$prod_run" ] && [ "${prod_run#*5174}" = "$prod_run" ] && echo yes)"
t '健康检查：开发入口那一次映射了开发端口，不用生产入口脚本' 'yes' "$([ -n "$dev_run" ] && [ "${dev_run#*5174}" != "$dev_run" ] && echo yes)"
t '健康检查：两个临时容器、两个临时数据卷都记进了要清理的清单' 4 "$(printf '%s\n' "${CLEAN[@]}" | grep -cx -e "dc rm -f digital-avatar-release-check-app-$ID-dev" -e "dc rm -f digital-avatar-release-check-app-$ID-prod" -e "dc volume rm devforge-release-check-app-$ID-dev" -e "dc volume rm devforge-release-check-app-$ID-prod")"
t '健康检查：都通过时没有告警' 0 "$(notes | grep -c '^WARN')"
t '健康检查：两个入口的检查各报一次通过' 2 "$(notes | grep -c '^OK 候选应用镜像')"
t '健康检查：生产入口那一次的结论里写明“以生产模式启动”' 'yes' "$([ -n "$prod_run" ] && grep -q '^OK 候选应用镜像（生产模式）' <<<"$(notes)" && echo yes)"

reset_check; FAIL_RUN="digital-avatar-release-check-app-$ID-prod"
check_app test-image prod; rc=$?; first=${NOTES[0]-}
t '健康检查：生产入口的检查容器启动失败：这一项不通过' 1 "$rc"
t '健康检查：生产入口的检查容器启动失败：原因如实说“没有启动”（不拿别的容器的日志说成“没有以生产模式启动”）' 'yes' "$([[ "$first" == 'WARN 候选应用容器（prod）没有启动：启动它的命令没有成功'* ]] && echo yes)"
reset_check; FAIL_RUN="digital-avatar-release-check-app-$ID-dev"
check_app test-image dev; rc=$?; first=${NOTES[0]-}
t '健康检查：开发入口的检查容器启动失败：这一项不通过' 1 "$rc"
t '健康检查：开发入口的检查容器启动失败：原因如实说“没有启动”' 'yes' "$([[ "$first" == 'WARN 候选应用容器（dev）没有启动：启动它的命令没有成功'* ]] && echo yes)"
reset_check; LOG=fallback
check_app test-image prod; rc=$?
t '健康检查：没通过时也清掉临时容器' '' "$(cat "$RUN")"
reset_check; LOG=fallback
check_app test-image prod; rc=$?; first=${NOTES[0]-}
t '健康检查：生产入口的容器退回了开发模式（没有以生产模式启动）：这一项不通过' 1 "$rc"
t '健康检查：生产入口的容器退回了开发模式：原因写明“前端构建失败、没有以生产模式启动”' 'yes' "$([[ "$first" == 'WARN 候选应用的生产入口前端构建失败'*'没有以生产模式启动'* ]] && echo yes)"
reset_check; LOG=buildfail
check_app test-image prod; rc=$?; first=${NOTES[0]-}
t '健康检查：前端构建失败但以生产模式启动了：仍然不通过' 1 "$rc"
t '健康检查：前端构建失败但以生产模式启动了：原因里写明“前端构建失败”' 'yes' "$([[ "$first" == 'WARN 候选应用的生产入口前端构建失败'* ]] && echo yes)"
reset_check
check_app test-image dev; rc=$?
t '健康检查：开发入口的检查不看“生产模式”那一行' 0 "$rc"
t '健康检查：开发入口检查通过之后，它的临时容器已经清掉（下一个入口检查时它不在了）' '' "$(cat "$RUN")"
reset_check; FAIL_RUN="digital-avatar-release-check-$ID"
check_control test-image; rc=$?; first=${NOTES[0]-}
t '健康检查：候选控制台的容器启动失败：这一项不通过' 1 "$rc"
t '健康检查：候选控制台的容器启动失败：原因如实说“没有启动”' 'yes' "$([[ "$first" == 'WARN 候选控制台没有启动：启动它的命令没有成功'* ]] && echo yes)"
t '健康检查：候选控制台的容器启动失败时不会再去等它就绪（没有留下写了一半的密码文件以外的状态）' '' "$(notes | grep -v '^WARN' )"

printf '\nRESULT pass=%d fail=%d\n' "$PASS" "$FAIL"
exit "$FAIL"
