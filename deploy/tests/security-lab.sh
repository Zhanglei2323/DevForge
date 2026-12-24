#!/usr/bin/env bash
# =============================================================================
#  安全测试用的隔离实例
#
#  用指定镜像启动一个独立的控制服务容器，供 security_test.py、stability_test.py、task05_lab_test.py 使用：
#    - 不挂载 docker.sock，不加入项目的 compose 网络 —— 管理不到任何真实容器
#    - 四个数据目录都是 tmpfs（容器删除即消失），里面没有任何真实数据
#    - 使用随机生成的测试账号，只写在 deploy/.run/security-lab.env（权限 600）
#    - 内部令牌是固定的测试值 lab-internal-token（TASK-05：应用容器查询页面访问保护用）
#    - 端口只绑定 127.0.0.1
#
#  涉及删除和覆盖文件的用例只能在这个实例上跑，不要对正式实例跑。
#
#  用法：
#    bash deploy/tests/security-lab.sh start <镜像> [claude替身脚本]
#          不带第三个参数：与正式环境相同的真实 CLI
#          带第三个参数（如 deploy/tests/fake-claude.sh）：把它挂载为容器里的 /usr/bin/claude，
#          任务由替身按剧本执行，不调用模型
#    bash deploy/tests/security-lab.sh status
#    bash deploy/tests/security-lab.sh stop             保存日志到 deploy/.run/ 后删除容器
#  可选环境变量：
#    SECURITY_LAB_PORT      端口（默认 42690）
#    SECURITY_LAB_DATA_MB   数据目录 tmpfs 的大小，默认 64（MB）；要灌入较多测试数据时调大
# =============================================================================
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
NAME=self-system-security-lab
PORT=${SECURITY_LAB_PORT:-42690}
DATA_MB=${SECURITY_LAB_DATA_MB:-64}
RUN_DIR="$ROOT/deploy/.run"
ENV_FILE="$RUN_DIR/security-lab.env"
. "$ROOT/deploy/bin/envget.sh"   # envget：按 Docker Compose 的规则读取 env 文件（去掉行内注释）

dc() {
    if docker ps -q >/dev/null 2>&1; then docker "$@"; else "$ROOT/deploy/bin/dkr" "$@"; fi
}
exists() { [ -n "$(dc ps -aq --filter "name=^/${NAME}$")" ]; }

case "${1:-}" in
  start)
    IMAGE=${2:?用法: security-lab.sh start <镜像> [claude替身脚本]}
    if exists; then echo "隔离实例已在运行（先执行 stop）" >&2; exit 1; fi
    dc image inspect "$IMAGE" >/dev/null
    FAKE=()
    if [ -n "${3:-}" ]; then
    [ -f "$3" ] || { echo "找不到 claude 替身脚本：$3" >&2; exit 1; }
    FAKE=(-v "$(cd "$(dirname "$3")" && pwd)/$(basename "$3")":/usr/bin/claude:ro)
    fi
    mkdir -p "$RUN_DIR"
    umask 077
    {
        echo "AUTH_USERNAME=sslab"
        echo "AUTH_PASSWORD=$(openssl rand -hex 16)"
    } > "$ENV_FILE"
    umask 022
    # shellcheck disable=SC2046
    dc run -d --name "$NAME" \
        --label self-system.security-lab=1 \
        -p "127.0.0.1:${PORT}:3000" \
        --tmpfs /app/app:rw,size=64m,mode=1777 \
        --tmpfs /app/.claude:rw,size=16m \
        --tmpfs /home/claude/.claude:rw,size=16m \
        --tmpfs /app/data:rw,size=${DATA_MB}m,mode=1777 \
        -e AUTH_USERNAME=sslab \
        -e "AUTH_PASSWORD=$(envget AUTH_PASSWORD "$ENV_FILE")" \
        -e INTERNAL_API_TOKEN=lab-internal-token \
        -e APP_CONTAINER_NAME=security-lab-no-such-container \
        -e APP_PROD_CONTAINER_NAME=security-lab-no-such-container \
        -e GIT_AUTO_PUSH=false \
        -e SHELL_DEBUG_HOST= \
        "${FAKE[@]}" \
        "$IMAGE" >/dev/null
    for i in $(seq 1 60); do
        if curl -fsS -m 3 -o /dev/null "http://127.0.0.1:${PORT}/api/health" 2>/dev/null; then
            echo "隔离实例已就绪: http://127.0.0.1:${PORT} （镜像: $IMAGE，用时 ${i}s）"
            exit 0
        fi
        sleep 1
    done
    echo "隔离实例在 60 秒内未就绪，最近日志：" >&2
    dc logs --tail=40 "$NAME" >&2
    exit 1
    ;;
  status)
    if exists; then
        dc ps -a --filter "name=^/${NAME}$" --format '{{.Names}}  {{.Image}}  {{.Status}}  {{.Ports}}'
    else
        echo "隔离实例未运行"
    fi
    ;;
  stop)
    if exists; then
        LOG="$RUN_DIR/security-lab-$(date +%Y%m%d-%H%M%S).log"
        dc logs --tail 400 "$NAME" > "$LOG" 2>&1 || true
        echo "日志已保存: $LOG"
        dc rm -f "$NAME" >/dev/null
        echo "隔离实例已删除"
    else
        echo "隔离实例未运行"
    fi
    ;;
  *)
    sed -n '2,24p' "$0" | sed 's/^#  \{0,1\}//'
    exit 2
    ;;
esac
