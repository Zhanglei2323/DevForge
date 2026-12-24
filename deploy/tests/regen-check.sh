#!/usr/bin/env bash
# =============================================================================
#  验证未入库的构建产物可以由源码重新生成
#
#  用法：bash deploy/tests/regen-check.sh [原始源码目录]
#        原始源码目录默认为 <仓库同级>/original/self-system-master
#
#  对照对象（共 6 个文件，均不在 Git 中，见 .gitignore）：
#      website/dist/**                      由 `vite build` 生成
#      shell/desktop/dist-electron/**       由 `electron-vite build` 生成
#
#  做法：把对应目录的源码复制到临时目录，在一次性容器里用项目镜像自带的 Node / pnpm 构建，
#  再与原始产物逐文件比对 SHA-256。不修改仓库与原始源码。
#  一次性容器以当前用户身份运行，临时目录在结束时由当前用户清理。
#  需要先完成 deploy/02-build.sh（用到 self-system 的两个镜像）。
#
#  退出码：0 = 两组产物都成功生成；1 = 有产物未能生成。
#  是否与原始产物逐字节一致不体现在退出码上，见输出（原始仓库里的 dist 可能落后于源码）。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
ORIG=${1:-$ROOT/../original/self-system-master}
WORK=$(mktemp -d /tmp/selfsystem-regen.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
WHO="$(id -u):$(id -g)"

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
files_sha() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sed 's#  \./#  #'); }
# 在镜像 $1 内、以当前用户身份执行 $3；源码位于临时目录下的 $2 子目录，挂载为容器的 /work；容器内退出码原样返回
run_in() {
    dc run --rm --user "$WHO" -e HOME=/tmp/home -e npm_config_cache=/tmp/home/.npm \
        -v "$WORK/$2:/work" -w /work --entrypoint bash "$1" -c "mkdir -p /tmp/home; $3"
}

[ -d "$ORIG/website/dist" ] || { echo "找不到原始产物目录: $ORIG/website/dist" >&2; exit 1; }
. "$ROOT/deploy/bin/envget.sh"   # envget：按 Docker Compose 的规则读取 .env（去掉行内注释）
PROJECT=$(envget COMPOSE_PROJECT_NAME "$ROOT/.env"); PROJECT=${PROJECT:-$(basename "$ROOT")}
dc ps -q >/dev/null
for img in "$PROJECT-control:latest" "$PROJECT-app-dev:latest"; do
    dc image inspect "$img" >/dev/null 2>&1 || { echo "缺少镜像 $img，请先执行 deploy/02-build.sh" >&2; exit 1; }
done

compare_dir() {   # $1=原始目录 $2=重建目录；逐字节一致返回 0
    if diff <(files_sha "$1") <(files_sha "$2") >/dev/null; then
        echo "    与原始产物逐字节一致（$(find "$2" -type f | wc -l) 个文件）"
        return 0
    fi
    echo "    与原始产物不逐字节一致。各文件大小（原始 / 重建）："
    (cd "$2" && find . -type f | LC_ALL=C sort) | while read -r f; do
        o=$(find "$1" -type f -name "$(basename "$f")" -exec stat -c %s {} + 2>/dev/null | head -1)
        printf '      %-36s %8s / %8s 字节\n' "$f" "${o:-原始中无同名文件}" "$(stat -c %s "$2/$f")"
    done
    return 1
}

rc=0; same=0; total=0
echo "临时目录: $WORK（以用户 $WHO 运行容器，结束后清理）"

log "1/2 website：在 $PROJECT-app-dev 镜像内 pnpm install（锁定文件）+ vite build"
mkdir -p "$WORK/website"
(cd "$ROOT/website" && tar --exclude=dist --exclude=node_modules -cf - .) | (cd "$WORK/website" && tar -xf -)
set +e
run_in "$PROJECT-app-dev:latest" website 'pnpm install --frozen-lockfile >install.log 2>&1 || { tail -5 install.log; exit 11; }
    echo "    依赖安装: $(grep -oE "added [0-9]+ packages|Already up to date" install.log | tail -1)"
    pnpm build >build.log 2>&1 || { tail -15 build.log; exit 12; }
    grep -E "built in|modules transformed" build.log | sed "s/^/    /"
    echo "    工具版本: node $(node -v) / pnpm $(pnpm -v) / $(pnpm exec vite --version 2>/dev/null | tail -1)"'
wrc=$?
set -e
total=$((total + 1))
if [ "$wrc" = "0" ] && [ -f "$WORK/website/dist/index.html" ]; then
    compare_dir "$ORIG/website/dist" "$WORK/website/dist" && same=$((same + 1)) || true
else
    echo "    website 构建失败（容器退出码 $wrc）"; rc=1
fi

log "2/2 shell/desktop：在 $PROJECT-control 镜像内 npm ci（含开发依赖，跳过安装脚本）+ electron-vite build"
mkdir -p "$WORK/desktop"
(cd "$ROOT/shell/desktop" && tar --exclude=dist --exclude=dist-electron --exclude=node_modules -cf - .) | (cd "$WORK/desktop" && tar -xf -)
set +e
# control 镜像内 NODE_ENV=production，npm ci 默认跳过开发依赖，必须显式 --include=dev；
# --ignore-scripts 跳过 electron 二进制下载等安装脚本，electron-vite build 不需要它们
run_in "$PROJECT-control:latest" desktop 'npm ci --include=dev --ignore-scripts --no-audit --no-fund >install.log 2>&1 || { tail -8 install.log; exit 21; }
    echo "    依赖安装: $(grep -oE "added [0-9]+ packages" install.log | tail -1)"
    npx --no-install electron-vite build >build.log 2>&1 || { tail -15 build.log; exit 22; }
    grep -E "dist-electron/(main|preload)/index.js|built in" build.log | sed "s/^/    /"
    echo "    工具版本: node $(node -v) / $(npx --no-install electron-vite --version 2>/dev/null | tail -1)"'
drc=$?
set -e
total=$((total + 1))
ok_files=0
for f in main/index.js preload/index.js; do
    if [ "$drc" = "0" ] && [ -f "$WORK/desktop/dist-electron/$f" ]; then
        if [ "$(sha256sum < "$ORIG/shell/desktop/dist-electron/$f")" = "$(sha256sum < "$WORK/desktop/dist-electron/$f")" ]; then
            echo "    dist-electron/$f 与原始产物逐字节一致（$(stat -c %s "$WORK/desktop/dist-electron/$f") 字节）"
        else
            echo "    dist-electron/$f 与原始产物不同（$(stat -c %s "$ORIG/shell/desktop/dist-electron/$f") → $(stat -c %s "$WORK/desktop/dist-electron/$f") 字节）"
        fi
        ok_files=$((ok_files + 1))
    else
        echo "    未生成 dist-electron/$f（容器退出码 $drc）"; rc=1
    fi
done
[ "$ok_files" = "2" ] && [ "$(sha256sum < "$ORIG/shell/desktop/dist-electron/main/index.js")" = "$(sha256sum < "$WORK/desktop/dist-electron/main/index.js")" ] \
    && [ "$(sha256sum < "$ORIG/shell/desktop/dist-electron/preload/index.js")" = "$(sha256sum < "$WORK/desktop/dist-electron/preload/index.js")" ] && same=$((same + 1))

echo
if [ "$rc" = "0" ]; then
    echo "结论：$total 组产物都能由源码重新生成（构建无报错）；其中 $same 组与原始产物逐字节一致，$((total - same)) 组不同（见上方大小对比）。"
else
    echo "结论：有产物未能重新生成，见上方日志。"
fi
exit "$rc"
