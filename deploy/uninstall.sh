#!/usr/bin/env bash
# =============================================================================
#  卸载 DevForge
#
#  用法（在仓库目录里执行）：
#      bash deploy/uninstall.sh               # 停止并删除三个容器和网络。数据卷、.env、镜像、备份都保留
#      bash deploy/uninstall.sh --images      # 同上，另外删除本项目的三个镜像（释放约 5 GB 磁盘）
#      bash deploy/uninstall.sh --purge       # 【危险】彻底删除：连同四个数据卷——所有对话、项目、应用代码、
#                                            # 版本历史、模型配置都会被删除，无法恢复。执行时要求输入项目名确认
#
#  三种方式都不会动仓库目录里的文件（.env、backups/）。想连仓库一起删，卸载后自己删除目录即可。
#  彻底删除之前想留一份：bash deploy/backup.sh <备份目录>
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
IMAGES=0 PURGE=0
for a in "$@"; do
    case "$a" in
        --images) IMAGES=1 ;;
        --purge) PURGE=1 ;;
        -h|--help) sed -n '4,11p' "$0" | sed -E 's/^#( |$)//'; exit 0 ;;
        *) echo "未知参数: $a（--help 查看用法）" >&2; exit 2 ;;
    esac
done
say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[1;32mOK\033[0m   %s\n' "$*"; }
warn() { printf '    \033[1;33m注意\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31m停止\033[0m  %s\n' "$*" >&2; exit 1; }

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" .env; }

[ -f .env ] || die "当前目录没有 .env：这里不像是一个安装过的 DevForge。数据卷名由 .env 里的 COMPOSE_PROJECT_NAME 决定，没有它无法确定该删哪个"
PROJECT=$(getenv COMPOSE_PROJECT_NAME); PROJECT=${PROJECT:-$(basename "$ROOT" | tr 'A-Z' 'a-z')}
dc ps -q >/dev/null 2>&1 || die "Docker 不可用（或当前用户没有权限），无法继续"
VOLUMES=$(dc volume ls --format '{{.Name}}' | grep -E "^${PROJECT}_(app-data|control-data|claude-home|claude-data)$" | tr '\n' ' ' || true)

echo "======================================================================"
echo " 卸载 DevForge     项目: $PROJECT     目录: $ROOT"
echo "======================================================================"
info() { printf '         %s\n' "$*"; }
info "容器: $(dc ps -a --format '{{.Names}}' | grep -E "^(digital-avatar|${PROJECT})?[-]?(control|app-dev|app-prod)$" | tr '\n' ' ')"
info "数据卷: ${VOLUMES:-（没有找到）}"

if [ "$PURGE" = "1" ] && [ -n "$VOLUMES" ]; then
    cat <<EOF

  ┌──────────────────────────────────────────────────────────────────────┐
  │  警告：--purge 会永久删除上面这四个数据卷                              │
  │  包括全部对话与项目、AI 写的应用代码及其 Git 历史、模型配置（含密钥）。  │
  │  删除后无法恢复。想先留一份，请按 Ctrl+C 退出，执行：                   │
  │      bash deploy/backup.sh backups/before-uninstall                  │
  └──────────────────────────────────────────────────────────────────────┘

EOF
    [ -t 0 ] || die "--purge 只能在交互式终端里执行（需要输入项目名确认）"
    read -r -p "  确认要彻底删除？请输入项目名 [$PROJECT]: " ANSWER
    [ "$ANSWER" = "$PROJECT" ] || die "输入与项目名不一致，没有删除任何东西"
fi

say "停止并删除容器与网络"
ARGS=(down)
[ "$IMAGES" = "1" ] && ARGS+=(--rmi all)
[ "$PURGE" = "1" ] && [ -n "$VOLUMES" ] && ARGS+=(--volumes)
dc compose --env-file .env "${ARGS[@]}"

# 下面的结论都按实际结果报告，不按“命令执行过了”推断
PREFIX=$(getenv CONTAINER_PREFIX); PREFIX=${PREFIX:-digital-avatar}
LEFT_C=$(dc ps -a --format '{{.Names}}' | grep -cE "^${PREFIX}-(control|app-dev|app-prod)$" || true)
[ "$LEFT_C" = "0" ] && ok "已停止并删除容器 ${PREFIX}-control / app-dev / app-prod 与网络 ${PROJECT}_app-network" \
                   || warn "仍有 $LEFT_C 个容器没有删除（docker ps -a 查看）"
if [ "$IMAGES" = "1" ]; then
    LEFT_I=$(dc images --format '{{.Repository}}' | grep -cE "^${PROJECT}-(control|app-dev|app-prod)$" || true)
    [ "$LEFT_I" = "0" ] && ok "已删除镜像 ${PROJECT}-control / app-dev / app-prod" || warn "仍有 $LEFT_I 个镜像没有删除"
fi

echo
if [ "$PURGE" = "1" ]; then
    LEFT_V=$(dc volume ls --format '{{.Name}}' | grep -cE "^${PROJECT}_(app-data|control-data|claude-home|claude-data)$" || true)
    [ "$LEFT_V" = "0" ] && [ -n "$VOLUMES" ] && ok "已删除数据卷: $VOLUMES"
    [ "$LEFT_V" = "0" ] || warn "仍有 $LEFT_V 个数据卷没有删除（docker volume ls 查看）"
else
    info "数据卷已保留（$(echo $VOLUMES)）。重新执行  bash install.sh  就能恢复到卸载前的状态。"
    info "确认不再需要后彻底删除: bash deploy/uninstall.sh --purge"
fi
info "仓库目录（含 .env 与 backups/）没有改动；不再需要时自行删除整个目录"
echo
echo "======================================================================"
