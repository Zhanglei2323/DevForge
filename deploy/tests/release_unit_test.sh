#!/usr/bin/env bash
# =============================================================================
#  deploy/bin/release-lib.sh 的单元测试（TASK-12）。纯字符串判断，不需要 Docker、不联网、不读写任何实例。
#  被测的两个函数是 deploy/release.sh 里两处安全判断的核心：
#    control_busy_reason  切换之前“控制台里有没有不能被打断的事”（有 AI 任务在执行就不切换）
#    prod_entry_problem   候选应用镜像的生产入口是不是正常启动的
#  用法：bash deploy/tests/release_unit_test.sh        退出码 = 失败数
# =============================================================================
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/bin/release-lib.sh"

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

printf '\nRESULT pass=%d fail=%d\n' "$PASS" "$FAIL"
exit "$FAIL"
