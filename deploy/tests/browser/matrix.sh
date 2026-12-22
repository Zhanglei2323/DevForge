#!/usr/bin/env bash
# TASK-06 的截图矩阵（在一次性容器里用真实浏览器访问部署后的控制台；登录账号由 run.sh 从 .env 读取后只传给容器）：
#   真实数据  1440 / 1280 / 1920 / 手机 390 / 窄窗口 700 —— 控制台里的真实数据（只有读取操作：打开各页面、展开菜单，不改任何数据）。
#                                                      700 这一档专门看 640–767px：左侧导航和会话列表是抽屉，必须有打开它们的按钮
#   模拟数据  1440 / 1280 / 1920 / 平板 820 / 手机 390 —— 接口与实时连接换成固定的模拟数据（多个项目、应用、进行中的任务），
#                                                      用来看真实数据里没有的各种形态；这一组截图里的内容不是真实业务数据
#   另外三步：fx-scroll / fx-scroll-390（模拟数据）输出过程中往上翻看不被拽回底部；fx-perf（模拟数据）真实浏览器里的长对话耗时
# 用法：bash deploy/tests/browser/matrix.sh [标签]
#       输出在 deploy/.run/shots/t6-<标签>-*/ 下，日志在 deploy/.run/debug/t6-shots-<标签>-*.log（都已被 Git 忽略）
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT" || exit 1
TAG="${1:-final}"
RUN=deploy/tests/browser/run.sh
REAL=login,projects,drawer,chat,tasks,settings,files,terminal,release,visual
FX=login,projects,chat,tasks,settings,files,terminal,release,visual
mkdir -p deploy/.run/debug

go() {     # go <名称> <宽度> <高度> [run.sh 的其他参数…]
    local name=$1 w=$2 h=$3; shift 3
    local t0 rc log
    t0=$(date +%s)
    log="deploy/.run/debug/t6-shots-$TAG-$name.log"
    bash "$RUN" "t6-$TAG-$name" "$w" "$h" "$@" > "$log" 2>&1
    rc=$?
    echo "$name ${w}x${h}  exit=$rc  用时 $(( $(date +%s) - t0 ))s  $(tail -1 "$log" | cut -c1-110)"
}
echo "== 截图矩阵 [$TAG] 开始 $(date '+%F %T')"
for wh in "1440 900" "1280 800" "1920 1080" "390 844" "700 900"; do go "real-${wh%% *}" $wh --pages "$REAL"; done
for wh in "1440 900" "1280 800" "1920 1080" "820 1180" "390 844"; do go "fx-${wh%% *}" $wh --fixtures --names fx- --pages "$FX"; done
go fx-scroll 1440 900 --fixtures --names fx- --pages scroll
go fx-scroll-390 390 844 --fixtures --names fx- --pages scroll
go fx-perf 1440 900 --fixtures --names fx- --pages perf
echo "== 截图矩阵 结束 $(date '+%F %T')"
echo ALLDONE
