# shellcheck shell=bash
# =============================================================================
#  image-id —— “线上正在运行的是哪个镜像”的判断（供 deploy/release.sh、它的回归测试和单元测试 source，不是独立命令）
#
#      . deploy/bin/image-id.sh          调用方先定义 dc（怎么执行 docker）和 IMAGE_PROBE（临时容器的名字）
#
#      image_manifest <镜像引用>          这个镜像对应平台清单的摘要。起一个不运行的临时容器读出来，读完就删；读不到时什么都不输出
#      running_manifest <容器 ID>         这个容器正在运行的平台清单的摘要
#      rollback_source <仓库名> <容器 ID 或空> <平台清单的摘要>
#                                          内容与给定摘要相同、现在还存在的镜像引用（给线上正在运行的内容打回滚点标签时用）
#
#  为什么不用 docker images 里的镜像 ID：Docker 现在默认用 containerd 镜像存储，一个镜像是一个“索引”（平台清单 + 构建证明），
#  镜像 ID 是索引的摘要。同一份内容每构建一次，构建证明都不一样，ID 也就不一样；容器运行的是其中的平台清单
#  （docker inspect 的 ImageManifestDescriptor.Digest），compose 也是按它判断容器要不要重建。按镜像 ID 比较会出两种错：
#    · 内容没变、只是重新构建过：容器不需要重建，按 ID 比却会认为“运行的不是要发布的镜像”
#    · 容器记录的镜像 ID 指向的那个索引后来被清理掉了（标签已经挪到内容相同的新索引上）：按 ID 找不到镜像，没法打回滚点
#  平台清单的摘要只由内容决定，容器运行期间一直有效，所以用它。前两个函数输出不带 sha256: 前缀的完整摘要；
#  rollback_source 输出可以直接交给 docker tag 的镜像引用。
#  没有平台清单信息的旧版 Docker（ImageManifestDescriptor 为空）退回用镜像 ID。
#
#  三个函数任何情况下都以 0 退出（调用方在 set -e 下用命令替换取值）；判断不了时什么都不输出。单元测试：deploy/tests/release_unit_test.sh
# =============================================================================

image_manifest() {
    local ref=${1:-} d=''
    [ -n "$ref" ] && [ -n "${IMAGE_PROBE:-}" ] || return 0
    dc rm -f "$IMAGE_PROBE" >/dev/null 2>&1 || true          # 上一次没来得及删的（脚本被强行中断时留下的）
    if dc create --name "$IMAGE_PROBE" --label devforge.release-probe=1 "$ref" >/dev/null 2>&1; then
        d=$(dc inspect --format '{{if .ImageManifestDescriptor}}{{.ImageManifestDescriptor.Digest}}{{else}}{{.Image}}{{end}}' "$IMAGE_PROBE" 2>/dev/null | tr -d '\r\n' || true)
    fi
    dc rm -f "$IMAGE_PROBE" >/dev/null 2>&1 || true          # 读没读到都删
    printf '%s' "${d#sha256:}"
    return 0
}

running_manifest() {
    local d=''
    [ -n "${1:-}" ] || return 0
    d=$(dc inspect --format '{{if .ImageManifestDescriptor}}{{.ImageManifestDescriptor.Digest}}{{else}}{{.Image}}{{end}}' "$1" 2>/dev/null | tr -d '\r\n' || true)
    printf '%s' "${d#sha256:}"
    return 0
}

# 内容相同的现有镜像。先看容器创建时用的那个镜像还在不在（在就最准确）；不在的话，到这个仓库的标签里按内容找
rollback_source() {
    local repo=${1:-} cid=${2:-} want=${3:-} idx ids id
    [ -n "$repo" ] && [ -n "$want" ] || return 0
    if [ -n "$cid" ]; then
        idx=$(dc inspect --format '{{.Image}}' "$cid" 2>/dev/null | tr -d '\r\n' || true)
        if [ -n "$idx" ] && dc image inspect "$idx" >/dev/null 2>&1; then printf '%s' "$idx"; return 0; fi
    fi
    ids=$(dc images --no-trunc --format '{{.ID}} {{.Repository}}' "$repo" 2>/dev/null | awk '$2 != "<none>" { print $1 }' | sort -u || true)
    for id in $ids; do
        if [ "$(image_manifest "$id")" = "$want" ]; then printf '%s' "$id"; return 0; fi
    done
    return 0
}
