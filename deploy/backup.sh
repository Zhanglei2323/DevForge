#!/usr/bin/env bash
# =============================================================================
#  备份 DevForge 的持久化数据卷（用于迁移到新服务器，或在有风险的 操作之前留底）
#
#  用法：bash deploy/backup.sh [备份目录]
#        默认写到 <仓库>/backups/<时间戳>/
#
#  备份内容（四个命名卷，只读挂载后打包；不停止容器、不需要 root）：
#    app-data       应用代码、应用内部的 Git 仓库、应用数据
#    control-data   SQLite 数据库（对话、页面记录、模型配置）
#    claude-home    模型配置文件（含 API Key）与 Claude Code 会话     —— 敏感
#    claude-data    Claude Code 运行数据                              —— 敏感
#  不包含 .env（登录账号等），迁移时需要另行手工复制。
#
#  注意：
#    - 备份文件含密钥与对话内容：目录权限 700、文件权限 600；不要放进 Git，不要经明文通道传输。
#    - 数据库是在运行中复制的。任务队列为空时复制得到的状态是一致的；脚本会校验完整性并打印各表行数。
#    - 打包用的是本机已有的 node:20-alpine 镜像（构建应用镜像时已下载），临时容器不联网、根文件系统只读。
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
OUT=$(realpath -m "${1:-$ROOT/backups/$(date +%Y%m%d-%H%M%S)}")
IMAGE=${BACKUP_IMAGE:-node:20-alpine}
VOLUMES="app-data control-data claude-home claude-data"

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
. "$ROOT/deploy/bin/envget.sh"   # getenv：按 Docker Compose 的规则读取 .env（去掉行内注释）
getenv() { envget "$1" .env; }
PROJECT=${SELF_SYSTEM_PROJECT:-$(getenv COMPOSE_PROJECT_NAME)}
PROJECT=${PROJECT:-$(basename "$ROOT")}      # 与 docker compose 的默认规则一致（未设置时取目录名）

command -v docker >/dev/null 2>&1 || { echo "未安装 docker" >&2; exit 1; }
dc image inspect "$IMAGE" >/dev/null 2>&1 || { echo "本机没有镜像 $IMAGE（先执行 deploy/02-build.sh，或用 BACKUP_IMAGE 指定一个含 tar 的镜像）" >&2; exit 1; }
for v in $VOLUMES; do
    dc volume inspect "${PROJECT}_$v" >/dev/null 2>&1 || { echo "找不到数据卷 ${PROJECT}_$v（COMPOSE_PROJECT_NAME=$PROJECT）" >&2; exit 1; }
done
[ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ] && { echo "备份目录不是空目录: $OUT" >&2; exit 1; }

(umask 077 && mkdir -p "$OUT")
echo "备份 DevForge 数据卷 → $OUT"
for v in $VOLUMES; do
    t0=$(date +%s)
    if dc run --rm --network none --read-only -v "${PROJECT}_$v:/src:ro" "$IMAGE" sh -c 'cd /src && tar czf - .' > "$OUT/$v.tgz" 2> "$OUT/.$v.err"; then
        rm -f "$OUT/.$v.err"
    else
        echo "  $v: 打包失败" >&2; tail -5 "$OUT/.$v.err" >&2; rm -f "$OUT/.$v.err"; exit 1
    fi
    n=$(tar -tzf "$OUT/$v.tgz" | wc -l)
    printf '  %-13s %8s  %5s 个条目  %ss\n' "$v" "$(du -h "$OUT/$v.tgz" | cut -f1)" "$n" "$(( $(date +%s) - t0 ))"
done
(umask 077 && cd "$OUT" && sha256sum ./*.tgz > SHA256SUMS)

# 校验：数据库能否打开、完整性是否通过、各表行数（只打印数量）
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar -xzf "$OUT/control-data.tgz" -C "$tmp"
python3 -I -B - "$tmp" <<'PY'
import glob, os, sqlite3, sys
dbs = sorted(glob.glob(os.path.join(sys.argv[1], '**', '*.db'), recursive=True))
if not dbs:
    print('  数据库校验: 备份中没有找到 .db 文件'); sys.exit(1)
for p in dbs:
    con = sqlite3.connect(p)                      # 打开的是解压出来的副本
    check = con.execute('PRAGMA integrity_check').fetchone()[0]
    tables = [r[0] for r in con.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name")]
    rows = {t: con.execute('select count(*) from "%s"' % t).fetchone()[0] for t in tables}
    con.close()
    bad = [t for t in ('conversations', 'messages', 'interactive_pages') if t not in rows]
    print('  数据库校验: %s 完整性=%s，%d 张表；会话 %d，消息 %d，页面 %d' % (
        os.path.relpath(p, sys.argv[1]), check, len(rows), rows.get('conversations', -1), rows.get('messages', -1), rows.get('interactive_pages', -1)))
    sys.exit(0 if check == 'ok' and not bad else 1)
PY

(umask 077 && cat > "$OUT/info.txt" <<EOF
DevForge 数据卷备份
时间: $(date '+%F %T %Z')
项目名（数据卷前缀）: $PROJECT
Docker: $(dc version --format '{{.Server.Version}}' 2>/dev/null) / Compose $(dc compose version --short 2>/dev/null)
部署仓库提交: $(git rev-parse --short HEAD 2>/dev/null || echo 未知)（分支 $(git branch --show-current 2>/dev/null || echo 未知)；未提交改动 $(git status --short 2>/dev/null | wc -l) 项）
镜像: control $(dc image inspect -f '{{.Id}}' "${PROJECT}-control" 2>/dev/null | cut -c8-19) / app $(dc image inspect -f '{{.Id}}' "${PROJECT}-app-dev" 2>/dev/null | cut -c8-19)
恢复方法: 见 deploy/README.md「备份与恢复」（deploy/restore.sh）。.env 不在备份内。
EOF
)
chmod 600 "$OUT"/*
echo "完成：$(ls "$OUT" | tr '\n' ' ')"
echo "恢复到新服务器：bash deploy/restore.sh $OUT"
