#!/usr/bin/env bash
# =============================================================================
#  前端渲染安全与行为测试：在 control 镜像里执行十七个脚本，另有一个不需要 Docker 的 bash 单测（第 18 个）。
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
#  10. frontend_cross_device_test.mjs     跨设备访问与异常处理：浏览器里记着的当前项目已被删除、各种“没有读到”的提示与重试、
#                                          通信恢复后的补拉、启动时读不到登录状态、浏览器版本过低、字体与图标随构建产物提供（TASK-11）
#  11. frontend_app_delete_test.mjs      删除应用对话框：仅移除登记 / 彻底删除，影响范围的展示与二次确认，各种没有成功时的说明（TASK-11-FINAL）
#  12. app_removal_test.mjs              应用资源归属分析与登记改写的纯 node 单测（TASK-11-FINAL；被测文件取自工作区 control/server/helpers）
#  13. console_relay_test.mjs           应用端“控制台接口转发与重新授权地址”的纯 node 单测（TASK-11-CLOSE；被测文件取自工作区 app/server/routes）
#  14. frontend_env_links_test.mjs      从控制台打开开发 / 生产环境时用的链接：判断本身的纯 node 单测 + 顶栏菜单与应用行里链接的 jsdom 实测
#                                          （TASK-11-CLOSE；判断取自工作区 control/frontend/src/utils）
#  15. openai_compat_test.mjs            “OpenAI 兼容接口”的协议转换：Anthropic Messages ⇄ OpenAI Chat Completions 的纯 node 单测，
#                                          以及用回环 HTTP 跑协议转换网关（鉴权、流式 / 非流式、上游出错、密钥不外泄、客户端中断）
#                                          （TASK-12 期间追加的服务提供方；被测文件取自工作区 control/server）
#  16. openai_compat_cli_test.sh         用镜像里真实的 Claude Code CLI 走一遍：CLI → 协议转换网关 → 假的 OpenAI 兼容服务。
#                                          不调用模型、不联网；验证 CLI 的真实请求经转换后是否正确、转换回来的应答 CLI 能否正常使用
#                                          （执行工具并把结果带进下一轮）、上游报错时 CLI 多快结束且原因准确
#  17. version_rollback_test.mjs          版本管理的纯 node 单测：整体回退引擎（在临时 git 仓库 + 内存里的“应用登记”上跑：还原 / 移除文件、
#                                          同步应用登记、不碰业务数据 / 密钥 / 配置、任何一步失败都回到回退之前）、版本记录的存取、
#                                          回退与“彻底删除应用”的互斥、工作区指纹（任务有没有真的改动代码）、只提交指定路径
#                                          （TASK-12；被测文件取自工作区 control/server）
#  18. release_unit_test.sh              发布与安装脚本里几处安全判断的纯 bash 单测：切换之前“控制台里有没有不能被打断的事”（有 AI 任务在
#                                          执行、正在发布时不切换，读不到状态也不切换）、候选应用镜像的生产入口是不是正常启动、用现成镜像
#                                          发布时这组镜像是从哪个提交构建的、install.sh 在一个安装目录里重新构建会不会把线上换回旧版本
#                                          以及“线上正在运行的是哪个镜像”的判断（deploy/bin/image-id.sh，用一个假的 docker 测）、
#                                          健康检查的临时容器（应用镜像的开发入口和生产入口各一个；启动命令失败时如实报“没有启动”）
#                                          （TASK-12；被测文件取自工作区 deploy/bin/release-lib.sh、deploy/bin/image-id.sh、deploy/release.sh 和 install.sh；不需要 Docker、不联网）
#  第 2–7、9–11、14 个脚本在 jsdom 里运行，都不是浏览器测试：能证明的是界面操作走通了、发出了什么请求、渲染出什么 DOM，页面观感仍需人工确认。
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
#    SS_DIST_DIR=<目录> bash deploy/tests/markdown_xss_test.sh [镜像]        # 第 2–7、9–11、14 个脚本改测这个目录里的构建产物（TASK-11）：
#                                                                      #   bash deploy/tests/frontend_source_build.sh <目录> 会用工作区源码构建出这样一份，
#                                                                      #   用来在打包镜像之前验证前端的修改；其余脚本不受影响
#  十八个脚本都会执行；退出码 = 失败数不为 0 的第一个脚本的失败数。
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

# TASK-11：把被测的构建产物换成工作区源码构建出来的那一份（目录里要有 index.html 与 assets/）
DIST_MOUNT=()
if [ -n "${SS_DIST_DIR:-}" ]; then
    SS_DIST_DIR=$(readlink -f "$SS_DIST_DIR")
    { [ -f "$SS_DIST_DIR/index.html" ] && [ -d "$SS_DIST_DIR/assets" ]; } || { echo "SS_DIST_DIR 里没有构建产物（要有 index.html 与 assets/）：$SS_DIST_DIR" >&2; exit 2; }
    DIST_MOUNT=(-e SS_FRONTEND_DIST=/dist -v "$SS_DIST_DIR":/dist:ro)
    echo "被测的构建产物：$SS_DIST_DIR（不是镜像里的那一份）"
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
        "${DIST_MOUNT[@]}" "${SAMPLE[@]}" "${REPO_MOUNT[@]}" \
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
echo "### 1/18 渲染模块（markdown_xss_test.mjs）"
run_step run_node_baseline /tests/markdown_xss_test.mjs
echo
echo "### 2/18 构建产物（frontend_bundle_test.mjs）"
run_step run_node_baseline /tests/frontend_bundle_test.mjs
echo
echo "### 3/18 前端行为（frontend_behavior_test.mjs）"
run_step run_node /tests/frontend_behavior_test.mjs
echo
echo "### 4/18 模型配置与任务中心界面（frontend_profiles_tasks_test.mjs）"
run_step run_node /tests/frontend_profiles_tasks_test.mjs
echo
echo "### 5/18 版本与发布界面（frontend_publish_test.mjs）"
run_step run_node /tests/frontend_publish_test.mjs
echo
echo "### 6/18 可视化编辑界面（frontend_visual_edit_test.mjs）"
run_step run_node /tests/frontend_visual_edit_test.mjs
echo
echo "### 7/18 会话 / 项目 / 访问密码界面（frontend_task05_workspace_test.mjs）"
run_step run_node /tests/frontend_task05_workspace_test.mjs
echo
echo "### 8/18 可视化编辑消息协议（visual_edit_protocol_test.mjs，纯 node 单测）"
status=0
dc run --rm --network none \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/frontend/src/utils":/utils:ro \
    --entrypoint node "$IMAGE" --no-warnings --test /tests/visual_edit_protocol_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 9/18 品牌、登录、全局布局与新增页面（frontend_brand_ui_test.mjs，TASK-06）"
run_step run_node /tests/frontend_brand_ui_test.mjs
echo
echo "### 10/18 跨设备访问与异常处理（frontend_cross_device_test.mjs，TASK-11）"
run_step run_node /tests/frontend_cross_device_test.mjs
echo
echo "### 11/18 删除应用对话框（frontend_app_delete_test.mjs，TASK-11-FINAL）"
run_step run_node /tests/frontend_app_delete_test.mjs
echo
echo "### 12/18 应用资源归属分析与登记改写（app_removal_test.mjs，纯 node 单测，TASK-11-FINAL）"
status=0
dc run --rm --network none \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/server/helpers":/helpers:ro \
    --entrypoint node "$IMAGE" --no-warnings --test /tests/app_removal_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 13/18 应用端：控制台接口的转发与重新授权地址（console_relay_test.mjs，纯 node 单测，TASK-11-CLOSE）"
status=0
dc run --rm --network none \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/app/server/routes":/repo/app/server/routes:ro \
    --entrypoint node "$IMAGE" --no-warnings --test --test-timeout=30000 /tests/console_relay_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 14/18 从控制台打开开发 / 生产环境的链接（frontend_env_links_test.mjs，TASK-11-CLOSE）"
run_step run_node /tests/frontend_env_links_test.mjs
echo
echo "### 15/18 “OpenAI 兼容接口”的协议转换（openai_compat_test.mjs，纯 node 单测，TASK-12）"
status=0
dc run --rm --network none \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/server":/server:ro \
    --entrypoint node "$IMAGE" --no-warnings --test --test-timeout=60000 /tests/openai_compat_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 16/18 用真实 Claude Code CLI 验证协议转换（openai_compat_cli_test.sh，不调用模型，TASK-12）"
status=0
bash "$ROOT/deploy/tests/openai_compat_cli_test.sh" "$IMAGE" || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 17/18 版本管理：整体回退、版本记录、互斥、工作区指纹（version_rollback_test.mjs，纯 node 单测，TASK-12）"
status=0
# 不联网、不挂载数据卷、不调用模型；代码仓库是测试里现建的临时仓库（在容器自己的 /tmp 里）
dc run --rm --network none --memory 700m \
    -v "$ROOT/deploy/tests":/tests:ro -v "$ROOT/control/server":/server:ro \
    --entrypoint node "$IMAGE" --no-warnings --test --test-timeout=120000 /tests/version_rollback_test.mjs || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
echo "### 18/18 发布脚本的两处安全判断：切换前控制台是否空闲、候选镜像的生产入口是否正常（release_unit_test.sh，纯 bash 单测，不需要 Docker，TASK-12）"
status=0
bash "$ROOT/deploy/tests/release_unit_test.sh" || status=$?
if [ "$status" != 0 ] && [ "$FAILS" = 0 ]; then FAILS=$status; fi
echo
[ "$FAILS" = 0 ] && echo "十八个脚本全部通过" || echo "有脚本失败（第一个失败脚本的失败数=$FAILS）"
exit "$FAILS"
