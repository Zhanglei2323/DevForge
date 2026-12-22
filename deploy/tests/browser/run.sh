#!/usr/bin/env bash
# 在一次性容器里用真实浏览器（Chromium）检查控制台页面 —— 浏览器检查脚本的统一入口。
# 本目录下的脚本都用它运行（SHOT_SCRIPT 换脚本，默认 shot.mjs）：
#   shot.mjs            截图与布局检查（--fixtures 时接口和实时连接用模拟数据，只看布局、不改真实数据）
#   brand-check.mjs     品牌检查：控制台与应用（DEV / PROD）的默认标题和图标，PNG 图标与 Logo 路径的逐像素比较
#   nginx-ws-check.mjs  经 Nginx 访问时的来源校验检查（实时连接、靠 Cookie 的写请求）
#
# 用法：
#   bash deploy/tests/browser/run.sh <输出目录名> [宽度] [高度] [--pages a,b,c] [--names 前缀=xxx] [--base URL]
#                                   [--dsf 2] [--full] [--fixtures]
#     <输出目录名>   截图和报告写到 deploy/.run/shots/<输出目录名>/（已被 Git 忽略）
#     --pages        要走的步骤，逗号分隔（见 shot.mjs 里的 steps）
#     --names        输出文件名的前缀（用“fx-”这种带连字符的，报告文件是 <前缀>report.json）
#     --fixtures     接口与实时连接换成模拟数据（登录仍走真实控制台）
#   可选环境变量：
#     SHOT_SCRIPT=<脚本名>        换成同目录下的其他脚本
#     SHOT_DIST=<目录>            用这个目录里的控制台前端构建产物代替服务器上的前端（接口和登录仍连真实控制台）
#     SHOT_APP_DIST=<目录>        brand-check.mjs：应用前端的构建产物（两个环境都用它）
#     SHOT_APP_DEV / SHOT_APP_PROD  brand-check.mjs：两个环境的地址
#     PW_IMAGE=<镜像>             Playwright 镜像（默认 mcr.microsoft.com/playwright:v1.66.1-noble，约 3.6 GB）
#
# 登录账号和密码从 .env 读取后只传给容器内的浏览器，不打印、不写文件。
# 容器使用宿主网络（控制台只监听回环地址），不挂 docker.sock；只读挂载本目录和 playwright-core，可写挂载只有截图输出目录。
# playwright-core 装在 deploy/.run/pw/node_modules（不进入项目依赖和镜像）；第一次运行时自动安装（需要联网，只装这一个包）。
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DKR="$REPO/deploy/bin/dkr"
OUTROOT="$REPO/deploy/.run/shots"
DEPS="$REPO/deploy/.run/pw"
PW_VERSION="${PW_VERSION:-1.66.1}"
PW_IMAGE="${PW_IMAGE:-mcr.microsoft.com/playwright:v${PW_VERSION}-noble}"
NAME="${1:?用法: run.sh <输出目录名> [宽度] [高度] [run.sh / 脚本的其他参数]}"; shift || true
WIDTH=1440; HEIGHT=900; EXTRA=()
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then WIDTH="$1"; shift; fi
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then HEIGHT="$1"; shift; fi
SCRIPT="${SHOT_SCRIPT:-shot.mjs}"
[ -f "$HERE/$SCRIPT" ] || { echo "没有这个脚本：$HERE/$SCRIPT" >&2; exit 2; }
mkdir -p "$OUTROOT/$NAME"

# 只取出控制台的登录账号与密码（不输出）
CREDS=$(python3 -I -B - "$REPO/.env" <<'PY'
import re, sys
u = p = ''
for line in open(sys.argv[1], encoding='utf-8'):
    m = re.match(r'\s*(?:export\s+)?(AUTH_USERNAME|AUTH_PASSWORD)\s*=\s*(.*)$', line)
    if not m: continue
    v = m.group(2).strip().strip('"').strip("'")
    if m.group(1) == 'AUTH_USERNAME': u = v
    else: p = v
sys.stdout.write(u + '\n' + p + '\n')
PY
)
export SHOT_USER="$(printf '%s\n' "$CREDS" | sed -n 1p)"
export SHOT_PASS="$(printf '%s\n' "$CREDS" | sed -n 2p)"
unset CREDS

# 第一次运行：在 Playwright 镜像里把 playwright-core 装到 deploy/.run/pw（版本与镜像对应）
if [ ! -d "$DEPS/node_modules/playwright-core" ]; then
    mkdir -p "$DEPS"
    printf '{"name":"devforge-browser-tests","private":true,"type":"module","dependencies":{"playwright-core":"%s"}}\n' "$PW_VERSION" > "$DEPS/package.json"
    echo "第一次运行：安装 playwright-core@$PW_VERSION 到 $DEPS（需要联网，只装这一个包）" >&2
    "$DKR" run --rm -v "$DEPS:/work" -w /work --entrypoint npm "$PW_IMAGE" install --no-audit --no-fund >&2
fi

DIST_ARGS=()
# SHOT_DIST=<目录> 时，把这个目录里的构建产物挂进容器，用它代替服务器上的前端（接口仍连真实控制台）
if [ -n "${SHOT_DIST:-}" ]; then
  DIST_ARGS=(-v "$SHOT_DIST:/dist:ro")
  set -- "$@" --dist /dist
fi
# brand-check.mjs：SHOT_APP_DIST 挂入应用前端的构建产物，SHOT_APP_DEV / SHOT_APP_PROD 是两个环境的地址
if [ -n "${SHOT_APP_DIST:-}" ]; then
  DIST_ARGS+=(-v "$SHOT_APP_DIST:/app-dist:ro")
  set -- "$@" --app-dist /app-dist
fi
if [ -n "${SHOT_APP_DEV:-}" ]; then set -- "$@" --app-dev "$SHOT_APP_DEV"; fi
if [ -n "${SHOT_APP_PROD:-}" ]; then set -- "$@" --app-prod "$SHOT_APP_PROD"; fi

exec "$DKR" run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp -e SHOT_USER -e SHOT_PASS \
    -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright -e PW_ENTRY=file:///opt/pw/node_modules/playwright-core/index.mjs \
    --memory 1200m --shm-size 256m \
    -v "$HERE:/work:ro" -v "$DEPS/node_modules:/opt/pw/node_modules:ro" -v "$OUTROOT/$NAME:/out" \
    "${DIST_ARGS[@]+"${DIST_ARGS[@]}"}" \
    --entrypoint node "$PW_IMAGE" --no-warnings "/work/$SCRIPT" \
    --out /out --width "$WIDTH" --height "$HEIGHT" "$@"
