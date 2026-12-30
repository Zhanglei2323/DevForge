# shellcheck shell=bash
# =============================================================================
#  release-lib —— deploy/release.sh 里不依赖 Docker 和网络的几个判断（供 release.sh 和它的单元测试 source，不是独立命令）
#
#      . deploy/bin/release-lib.sh
#      control_busy_reason <队列状态的 JSON> <发布状态的 JSON>   控制台里此刻有没有不能被打断的事：有就输出原因；确认空闲才输出空
#      prod_entry_problem <应用生产入口的日志>                     候选应用容器的生产入口是不是正常启动的：正常输出空，否则输出原因
#      recorded_commit_for_images <发布记录目录> <control 镜像引用> <app 镜像引用>
#                                                                用 --images 发布时这组镜像是从哪个提交构建的：能确定就输出提交号，否则什么都不输出
#
#  前两个函数只做字符串判断，不联网；第三个只读发布记录目录里的一个文件。单元测试：deploy/tests/release_unit_test.sh（不需要 Docker）。
#  判断“正在执行”的依据与控制台自己一致：GET /api/queue/status 的 processing / queued / pending / running，
#  GET /api/publish/status 的 publishing（与控制台里做版本回退之前的检查是同一组接口）。
#  读不到、或者接口返回的格式变了，一律输出“读不到…”：调用方（deploy/release.sh 的 wait_until_idle）按“不能切换”处理，宁可不放。
# =============================================================================

# JSON 先去掉所有空白再判断（接口平时输出紧凑格式，这里不依赖它）。Express 的 res.json 输出的键和值里不会有含引号或冒号的意外写法，
# 所以下面的字面量匹配是够用的；读不到 success 时如实说“读不到”，由调用方决定怎么办
control_busy_reason() {
    local q pub
    q=$(printf '%s' "${1:-}" | tr -d ' \n\r\t'); pub=$(printf '%s' "${2:-}" | tr -d ' \n\r\t')
    case "$q" in
        *'"success":true'*) ;;
        *) printf '读不到控制台的任务队列状态'; return ;;
    esac
    # 四个字段都“空”才算空闲：正在执行的会话、排队等待的会话、请求队列里排着的和正在跑的
    case "$q" in
        *'"processing":[]'*'"queued":[]'*'"pending":0'*'"running":0'*) ;;
        *) printf '有 AI 任务正在执行或排队'; return ;;
    esac
    # 发布状态只认顶层的 publishing：控制台输出的是 { latest: {…}, publishing: …, prodRunning: … }，两个键紧挨着，
    # 所以这里连在一起匹配（中间不能有别的字段）。发布记录（latest）里即使有同名字段也不算。
    # 不是这两种写法（没有登录、网关的错误页、接口改了格式）就说读不到，不当作空闲
    case "$pub" in
        *'"publishing":false,"prodRunning":'*) ;;
        *'"publishing":true,"prodRunning":'*) printf '正在发布到生产环境' ;;
        *) printf '读不到控制台的发布状态' ;;
    esac
}

# 看日志里的两行：“前端构建失败”和“应用后端 - 生产模式”。
# 现在的入口脚本（app/docker/entrypoint-prod.sh）在前端构建失败时会退回开发模式；以后如果改成“沿用上一次构建成功的 dist”，
# 这里按“前端构建失败”那一行同样判为不正常——候选镜像必须自己能完成构建
prod_entry_problem() {
    local problem=''
    case "${1:-}" in *'前端构建失败'*) problem='前端构建失败，没有用这次构建出来的前端启动' ;; esac
    case "${1:-}" in *'应用后端 - 生产模式'*) ;; *) problem="${problem:+$problem；}没有以生产模式启动" ;; esac
    printf '%s' "$problem"
}

# 用 --images 发布时，这两个镜像是从哪个提交构建的。只有一种情况能确定：两个镜像引用带的是同一次发布留下的标签
# candidate-<发布编号> 或 release-<发布编号>（control 一个、app 一个），并且那一次的发布记录里有提交号——那就沿用。
# 其余情况（自己构建后按名字或 ID 给的镜像、两个镜像来自不同的发布、记录里没有提交号）什么都不输出，调用方在记录里写“-”
# $1=发布记录所在的目录（deploy/.run/releases）  $2=control 镜像的引用  $3=app 镜像的引用
recorded_commit_for_images() {
    local run_dir=${1:-} a b id rec
    a=${2:-}; a=${a##*:}; b=${3:-}; b=${b##*:}     # 最后一个冒号后面的部分：仓库地址里带端口时取到的也是标签；按 ID 或摘要给的不是标签
    case "$a" in candidate-*|release-*) ;; *) return 0 ;; esac
    [ "$a" = "$b" ] || return 0
    id=${a#*-}
    [ -f "$run_dir/$id/release.env" ] || return 0
    rec=$(sed -n 's/^REL_COMMIT=//p' "$run_dir/$id/release.env" | head -n1)
    [ -n "$rec" ] && [ "$rec" != "-" ] || return 0
    printf '%s' "$rec"
    return 0
}
