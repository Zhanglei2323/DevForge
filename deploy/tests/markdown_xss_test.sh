#!/usr/bin/env bash
# =============================================================================
#  前端渲染安全与行为测试：在 control 镜像里执行九个脚本。
#
#   1. markdown_xss_test.mjs               加载应用自己的渲染模块，用攻击语料和正常语料验证消毒效果（TASK-04B 的 S1）
#   2. frontend_bundle_test.mjs            在 jsdom 里启动"构建出的前端"，给界面喂一条带攻击写法的回复和一条流式输出，
#                                          直接检查渲染出来的 DOM（TASK-04B 的 S1）
#   3. frontend_behavior_test.mjs          同样在 jsdom 里启动构建出的前端，检查长会话渲染开销、回看历史时的滚动位置、
#                                          断线重连、执行日志按需加载、图标上传失败提示（TASK-04C 的 F6 / F7 / F18 / PWA）
#   4. frontend_profiles_tasks_test.mjs    模型配置界面 + 全局任务中心（TASK-05）
#   5. frontend_publish_test.mjs           版本与发布界面（TASK-05）
#   6. frontend_visual_edit_test.mjs       可视化编辑界面（TASK-05）
#   7. frontend_task05_workspace_test.mjs  会话管理、项目与应用、访问密码、发布结果提示、任务中心入口（TASK-05）
#   8. visual_edit_protocol_test.mjs       可视化编辑消息协议的纯 node 单测（TASK-05；被测文件取自工作区 control/frontend/src/utils）
#   9. frontend_brand_ui_test.mjs         品牌与登录、全局布局、对话工作区、新增页面、主题变量、内嵌页面的沙箱（TASK-06；品牌来源文件取自工作区）
#  第 2–7、9 个脚本在 jsdom 里运行，都不是浏览器测试：能证明的是界面操作走通了、发出了什么请求、渲染出什么 DOM，页面观感仍需人工确认。
#
#  测试专用的 jsdom 装在 deploy/.run/test-deps/ 下（首次运行时安装），
#  不进入项目依赖，也不进入镜像；测试运行时不联网。
#
#  用法：
#    bash deploy/tests/markdown_xss_test.sh                       # 测试当前安装的控制镜像（名称按 .env 推导，默认 devforge-control:latest）
#    bash deploy/tests/markdown_xss_test.sh <镜像>                # 测试指定镜像
#    bash deploy/tests/markdown_xss_test.sh <镜像> --baseline     # 第 1、2 个脚本只记录 TASK-04B 之前实现在同样输入下的表现
#                                                                      （其余脚本不认这个参数，对任何镜像都用同一标准判定；
#                                                                        TASK-05 的界面在旧镜像里不存在，对旧镜像运行第 4–8 个脚本会失败）
#    SS_MARKDOWN_SAMPLE=<回复文件> bash deploy/tests/markdown_xss_test.sh   # 追加：把一条真实模型回复再渲染一遍
#  九个脚本都会执行；退出码 = 失败数不为 0 的第一个脚本的失败数。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/deploy/bin/envget.sh"   # project_image：默认镜像名按安装目录的 .env 推导（<项目名>-control），不写死某一台机器上的项目名
IMAGE=${1:-$(project_image "$ROOT" control):latest}
BASELINE=${2:-}
JSDOM_VERSION=26.1.0
DEPS="$ROOT/deploy/.run/test-deps"

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}

dc image inspect "$IMAGE" >/dev/null
if [ ! -d "$DEPS/node_modules/jsdom" ]; then
    mkdir -p "$DEPS"
    echo "安装测试专用依赖 jsdom@$JSDOM_VERSION 到 deploy/.run/test-deps/ ..."
    dc run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e CI= \
        -v "$DEPS":/work -w /work --entrypoint npm "$IMAGE" \
        install --no-audit --no-fund --ignore-scripts --no-package-lock "jsdom@$JSDOM_VERSION" > "$DEPS/install.log" 2>&1 || {
            tail -20 "$DEPS/install.log" >&2; exit 1; }
fi

SAMPLE=()
if [ -n "${SS_MARKDOWN_SAMPLE:-}" ]; then
    [ -f "$SS_MARKDOWN_SAMPLE" ] || { echo "找不到回复文件：$SS_MARKDOWN_SAMPLE" >&2; exit 2; }
    # 挂在 /sample/ 下：/tests 本身是只读挂载，没法再在里面创建挂载点
    SAMPLE=(-v "$SS_MARKDOWN_SAMPLE":/sample/reply.md:ro -e SS_MARKDOWN_SAMPLE=/sample/reply.md)
fi

# TASK-06：品牌检查要读仓库里的品牌来源文件（只读挂载；不传仓库时那些项会记为未执行）
REPO_MOUNT=(-e SS_REPO=/repo
    -v "$ROOT/control/frontend/src:/repo/control/frontend/src:ro"
    -v "$ROOT/control/frontend/public:/repo/control/frontend/public:ro"
    -v "$ROOT/app/frontend:/repo/app/frontend:ro"
    -v "$ROOT/app/server/routes:/repo/app/server/routes:ro")
run_node() {
    dc run --rm --network none \
        -v "$ROOT/deploy/tests":/tests:ro \
        -v "$DEPS/node_modules":/test-deps/node_modules:ro \
        "${SAMPLE[@]}" "${REPO_MOUNT[@]}" \
        --entrypoint node "$IMAGE" --no-warnings --experimental-vm-modules "$@"
}
run_node_baseline() {     # --baseline 只对第 1、2 个脚本有意义
    run_node "$@" ${BASELINE:+"$BASELINE"}
}

FAILS=0
run_step() {     # 每个脚本都执行；记下第一个失败脚本的失败数
    local status=0
    "$@" || status=$?
    if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
}
echo "### 1/9 渲染模块（markdown_xss_test.mjs）"
run_step run_node_baseline /tests/markdown_xss_test.mjs
echo
echo "### 2/9 构建产物（frontend_bundle_test.mjs）"
run_step run_node_baseline /tests/frontend_bundle_test.mjs
echo
echo "### 3/9 前端行为（frontend_behavior_test.mjs）"
run_step run_node /tests/frontend_behavior_test.mjs
echo
echo "### 4/9 模型配置与任务中心界面（frontend_profiles_tasks_test.mjs）"
run_step run_node /tests/frontend_profiles_tasks_test.mjs
echo
echo "### 5/9 版本与发布界面（frontend_publish_test.mjs）"
run_step run_node /tests/frontend_publish_test.mjs
echo
echo "### 6/9 可视化编辑界面（frontend_visual_edit_test.mjs）"
run_step run_node /tests/frontend_visual_edit_test.mjs
echo
echo "### 7/9 会话 / 项目 / 访问密码界面（frontend_task05_workspace_test.mjs）"
run_step run_node /tests/frontend_task05_workspace_test.mjs
echo
echo "### 8/9 可视化编辑消息协议（visual_edit_protocol_test.mjs，纯 node 单测）"
status=0
dc run --rm --network none \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/frontend/src/utils":/utils:ro \
    --entrypoint node "$IMAGE" --no-warnings --test /tests/visual_edit_protocol_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 9/9 品牌、登录、全局布局与新增页面（frontend_brand_ui_test.mjs，TASK-06）"
run_step run_node /tests/frontend_brand_ui_test.mjs
echo
[ "$FAILS" = 0 ] && echo "九个脚本全部通过" || echo "有脚本失败（第一个失败脚本的失败数=$FAILS）"
exit "$FAILS"
