#!/usr/bin/env bash
# =============================================================================
#  把 deploy/backup.sh 生成的备份恢复到数据卷（迁移到新服务器，或灾难恢复）
#
#  用法：bash deploy/restore.sh <备份目录> [--yes]
#
#  新服务器上的顺序：
#      git clone …  →  cp .env.example .env 并填写  →  sudo bash deploy/01-install-host.sh
#      →  bash deploy/02-build.sh  →  bash deploy/restore.sh <备份目录>  →  bash deploy/03-up.sh --with-prod
#  恢复必须在容器启动之前进行：发现这些数据卷正被运行中的容器使用时，脚本会拒绝执行。
#
#  --yes   目标数据卷里已经有数据时，先清空再恢复。这会删除卷内现有数据，默认拒绝。
#
#  用到的镜像是本机已有的 node:20-alpine；临时容器不联网。脚本不启动、不停止、不删除任何容器。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
BACKUP=$(realpath -m "${1:?用法: restore.sh <备份目录> [--yes]}")
YES=0
[ "${2:-}" = "--yes" ] && YES=1
IMAGE=${BACKUP_IMAGE:-node:20-alpine}
VOLUMES="app-data control-data claude-home claude-data"

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" .env; }
PROJECT=${SELF_SYSTEM_PROJECT:-$(getenv COMPOSE_PROJECT_NAME)}
PROJECT=${PROJECT:-$(basename "$ROOT")}      # 与 docker compose 的默认规则一致（未设置时取目录名）
# 数据卷顶层条目数（卷不存在时输出 -1）
count_volume() {
    dc volume inspect "$1" >/dev/null 2>&1 || { echo -1; return; }
    dc run --rm --network none --read-only -v "$1:/dst:ro" "$IMAGE" sh -c 'ls -A /dst | wc -l'
}

command -v docker >/dev/null 2>&1 || { echo "未安装 docker" >&2; exit 1; }
dc image inspect "$IMAGE" >/dev/null 2>&1 || { echo "本机没有镜像 $IMAGE（先执行 deploy/02-build.sh，或用 BACKUP_IMAGE 指定一个含 tar 的镜像）" >&2; exit 1; }
[ -d "$BACKUP" ] || { echo "备份目录不存在: $BACKUP" >&2; exit 1; }
for v in $VOLUMES; do
    [ -f "$BACKUP/$v.tgz" ] || { echo "备份不完整，缺少 $v.tgz（$BACKUP）" >&2; exit 1; }
done
if [ -f "$BACKUP/SHA256SUMS" ]; then
    (cd "$BACKUP" && sha256sum -c --quiet SHA256SUMS) || { echo "备份文件校验和不匹配，未做任何改动。" >&2; exit 1; }
else
    echo "提示：备份目录里没有 SHA256SUMS，跳过校验和检查" >&2
fi

echo "恢复 DevForge 数据卷 ← $BACKUP"
echo "  目标数据卷前缀: ${PROJECT}_"
bad=0
for v in $VOLUMES; do
    vol="${PROJECT}_$v"
    users=$(dc ps --filter "volume=$vol" --format '{{.Names}}' 2>/dev/null | tr '\n' ' ')
    if [ -n "${users// /}" ]; then echo "  $vol 正被运行中的容器使用: $users——请先停止它们（docker compose stop）" >&2; bad=1; fi
    n=$(count_volume "$vol")
    if [ "$n" -gt 0 ]; then
        if [ "$YES" -eq 1 ]; then echo "  $vol: 已有 $n 个顶层条目，将先清空（--yes）"
        else echo "  $vol: 已有 $n 个顶层条目。不会覆盖；确认要清空并恢复时加 --yes" >&2; bad=1; fi
    fi
done
[ "$bad" -eq 0 ] || { echo "未做任何改动。" >&2; exit 1; }

for v in $VOLUMES; do
    vol="${PROJECT}_$v"
    if [ "$(count_volume "$vol")" -lt 0 ]; then
        # 与 docker compose 自己创建的数据卷带相同的标签，compose 之后会直接沿用。
        # --label 必须逐个传：docker volume create 的 --label 不按逗号拆分。
        dc volume create \
            --label "com.docker.compose.project=$PROJECT" \
            --label "com.docker.compose.volume=$v" \
            --label "com.docker.compose.version=$(dc compose version --short 2>/dev/null || echo unknown)" \
            "$vol" >/dev/null
    elif [ "$YES" -eq 1 ] && [ "$(count_volume "$vol")" -gt 0 ]; then
        dc run --rm --network none -v "$vol:/dst" "$IMAGE" sh -c 'cd /dst && find . -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +' >/dev/null
    fi
    dc run --rm --network none --read-only -v "$vol:/dst" -v "$BACKUP:/backup:ro" "$IMAGE" sh -c "cd /dst && tar xzf /backup/$v.tgz"
    want=$(tar -tzf "$BACKUP/$v.tgz" | awk -F/ 'NF>=2 && $2!="" {print $2}' | sort -u | wc -l)   # 归档里的顶层条目（含目录）
    got=$(count_volume "$vol")
    if [ "$want" != "$got" ]; then echo "  $vol: 恢复后顶层条目数 $got，与备份 $want 不一致" >&2; exit 1; fi
    printf '  %-28s 已恢复，顶层 %s 个条目\n' "$vol" "$got"
done
echo "完成。接着执行: bash deploy/03-up.sh --with-prod"
