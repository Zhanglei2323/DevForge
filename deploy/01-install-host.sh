#!/usr/bin/env bash
# =============================================================================
#  Self-System 宿主机初始化（部署第 1 步，需要 root）
#
#  用法：在服务器终端中执行下面这一条命令，按提示在终端里输入 sudo 密码
#        （密码只输入到终端；本脚本不读取、不记录、不传递密码）：
#
#      sudo bash deploy/01-install-host.sh
#
#  适用：全新安装的 Ubuntu 24.04 服务器。只做以下几件事，可重复执行：
#    1. 安装 Docker Engine + Buildx + Compose 插件（Docker 官方 apt 源，并校验 GPG 指纹）
#    2. Docker 守护进程：仅 Unix Socket（不开放 TCP），容器日志轮转
#    3. 把执行 sudo 的用户（默认）加入 docker 组
#    4. 安装 Nginx（Ubuntu 官方源），停用默认站点（避免对公网暴露欢迎页）
#    5. 配置 4 GB Swap，swappiness 调整为 10
#
#  不做：不安装面板或其他软件，不改 SSH 配置，不改防火墙，不重启已有服务，不清理任何数据。
#  可用环境变量覆盖：TARGET_USER（加入 docker 组的用户）、SWAP_SIZE（默认 4G）、SWAPPINESS（默认 10）。
# =============================================================================
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l          # 如有库需要升级，只列出受影响的服务，不自动重启
APT="apt-get -o DPkg::Lock::Timeout=300 -qq"   # 最多等 5 分钟，避开自动更新任务持有的 apt 锁

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_USER="${TARGET_USER:-${SUDO_USER:-$(stat -c %U "$ROOT")}}"
SWAP_SIZE="${SWAP_SIZE:-4G}"
SWAP_FILE="/swapfile"
SWAPPINESS="${SWAPPINESS:-10}"
DOCKER_FPR="9DC858229FC7DD38854AE2D88D81803C0EBFCD88"   # Docker 官方签名密钥指纹
LOG_DIR="$ROOT/deploy/.run"
LOG="$LOG_DIR/host-install.log"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[1;32mOK\033[0m  %s\n' "$*"; }
info() { printf '         %s\n' "$*"; }
die()  { printf '\n\033[1;31m失败: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- 前置检查 ----------
[ "$(id -u)" -eq 0 ] || die "请用 sudo 运行本脚本"
. /etc/os-release
[ "${ID}" = "ubuntu" ] && [ "${VERSION_ID}" = "24.04" ] || die "本脚本只针对 Ubuntu 24.04（当前：${PRETTY_NAME}）"
id "$TARGET_USER" >/dev/null 2>&1 || die "用户 $TARGET_USER 不存在（可用 TARGET_USER=... 指定）"
command -v file >/dev/null 2>&1 || die "缺少 file 命令"

mkdir -p "$LOG_DIR"
: > "$LOG"
chown "$TARGET_USER" "$LOG_DIR" "$LOG" 2>/dev/null || true
exec > >(tee -a "$LOG") 2>&1

echo "======================================================================"
echo " self-system 宿主机初始化  $(date '+%F %T %Z')   仓库: $ROOT   用户: $TARGET_USER"
echo "======================================================================"
say "0. 安装前状态"
free -h | sed 's/^/         /'
df -h / | sed 's/^/         /'
echo "         Swap 设备: $(swapon --show --noheadings | wc -l) 个；vm.swappiness=$(sysctl -n vm.swappiness)"
AVAIL_MB=$(df -Pm / | awk 'NR==2{print $4}')
[ "$AVAIL_MB" -ge 12288 ] || die "根分区可用空间不足（${AVAIL_MB} MB < 12288 MB）"

# ---------- 1. Docker ----------
say "1. 安装 Docker Engine / Buildx / Compose 插件（官方源）"
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
FPR=$(gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc | awk -F: '$1=="fpr"{print $10; exit}')
[ "$FPR" = "$DOCKER_FPR" ] || die "Docker GPG 密钥指纹不匹配（$FPR），中止"
ok "GPG 密钥指纹校验通过: $FPR"
ARCH=$(dpkg --print-architecture)
echo "deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-${VERSION_CODENAME}} stable" \
    > /etc/apt/sources.list.d/docker.list
ok "apt 源: $(cat /etc/apt/sources.list.d/docker.list)"
$APT update
$APT install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
ok "$(docker --version)"
ok "$(docker compose version)"
ok "containerd $(containerd --version | awk '{print $3}')"

# ---------- 2. Docker 守护进程配置 ----------
say "2. Docker 守护进程配置（仅 Unix Socket，日志轮转）"
RESTART_DOCKER=0
if [ -f /etc/docker/daemon.json ] && ! grep -q '"max-size"' /etc/docker/daemon.json; then
    cp -a /etc/docker/daemon.json "/etc/docker/daemon.json.bak.$(date +%Y%m%d%H%M%S)"
    info "已备份原有 /etc/docker/daemon.json"
fi
if ! grep -q '"max-size"' /etc/docker/daemon.json 2>/dev/null; then
    install -d /etc/docker
    cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "3" }
}
EOF
    ok "已写入 /etc/docker/daemon.json（单容器日志上限 3 × 20 MB）"
    RESTART_DOCKER=1
fi
systemctl enable --now docker >/dev/null 2>&1
if [ "$RESTART_DOCKER" = "1" ]; then systemctl restart docker; fi
systemctl is-active --quiet docker || die "docker 服务未运行"
if grep -qE '"hosts"\s*:' /etc/docker/daemon.json; then die "daemon.json 配置了 hosts，需人工确认未开放 TCP"; fi
ok "docker 服务运行中；数据目录: $(docker info --format '{{.DockerRootDir}}')；存储驱动: $(docker info --format '{{.Driver}}')；cgroup: $(docker info --format '{{.CgroupDriver}}') / $(docker info --format '{{.CgroupVersion}}')"

# ---------- 3. 用户组 ----------
say "3. 把 $TARGET_USER 加入 docker 组（该组权限等同 root，请只授予运维账号）"
if id -nG "$TARGET_USER" | tr ' ' '\n' | grep -qx docker; then
    ok "$TARGET_USER 已在 docker 组"
else
    usermod -aG docker "$TARGET_USER"
    ok "已加入 docker 组（已有会话需重新登录；仓库内的 deploy/bin/dkr 可免重连直接使用）"
fi

# ---------- 4. Nginx ----------
say "4. 安装 Nginx 并停用默认站点"
$APT install -y nginx
ok "$(nginx -v 2>&1)"
if [ -L /etc/nginx/sites-enabled/default ]; then
    rm -f /etc/nginx/sites-enabled/default
    ok "已停用默认站点 /etc/nginx/sites-enabled/default（源文件保留在 sites-available）"
fi
nginx -t >/dev/null 2>&1 || die "nginx 配置校验失败，请查看上方输出"
systemctl enable --now nginx >/dev/null 2>&1
systemctl reload nginx
ok "nginx 服务运行中；当前没有已启用的站点（反向代理站点由 deploy/04-nginx-enable.sh 启用）"

# ---------- 5. Swap ----------
say "5. 配置 ${SWAP_SIZE} Swap"
[ ! -e "$SWAP_FILE" ] || [ -f "$SWAP_FILE" ] || die "$SWAP_FILE 已存在且不是普通文件"
if ! swapon --show --noheadings 2>/dev/null | awk '{print $1}' | grep -qx "$SWAP_FILE"; then
    if [ ! -f "$SWAP_FILE" ]; then
        fallocate -l "$SWAP_SIZE" "$SWAP_FILE" || dd if=/dev/zero of="$SWAP_FILE" bs=1M count=4096 status=none
        ok "已创建 $SWAP_FILE（$(du -h "$SWAP_FILE" | cut -f1)）"
    fi
    chmod 600 "$SWAP_FILE"
    if ! file "$SWAP_FILE" | grep -q "swap file"; then mkswap "$SWAP_FILE" >/dev/null; ok "mkswap 完成"; fi
    swapon "$SWAP_FILE"
    ok "swapon 完成"
else
    ok "$SWAP_FILE 已在使用"
fi
if ! grep -q -- "${SWAP_FILE} none swap" /etc/fstab; then
    echo "$SWAP_FILE none swap sw 0 0" >> /etc/fstab
    ok "已写入 /etc/fstab（开机自动挂载）"
fi
# /etc/sysctl.conf 在 /etc/sysctl.d/*.conf 之后加载、会覆盖它们，所以 swappiness 必须改这里
SYSCTL_BAK="/etc/sysctl.conf.bak.self-system.$(date +%Y%m%d%H%M%S)"
cp -a /etc/sysctl.conf "$SYSCTL_BAK"
if grep -qE "^[[:space:]]*#?[[:space:]]*vm\.swappiness[[:space:]]*=" /etc/sysctl.conf; then
    sed -i -E "s/^[[:space:]]*#?[[:space:]]*vm\.swappiness[[:space:]]*=.*/vm.swappiness = ${SWAPPINESS}/" /etc/sysctl.conf
else
    echo "vm.swappiness = ${SWAPPINESS}" >> /etc/sysctl.conf
fi
sysctl -q -w "vm.swappiness=${SWAPPINESS}"
ok "vm.swappiness = $(sysctl -n vm.swappiness)（原文件备份: $SYSCTL_BAK；Swap 仅在内存紧张时使用）"

# ---------- 验证 ----------
say "验证结果"
echo "         $(docker --version)"
echo "         $(docker compose version)"
echo "         $(nginx -v 2>&1)"
echo "         Docker Socket: $(stat -c '%A %U:%G' /var/run/docker.sock)"
TCP=$(ss -tlnp 2>/dev/null | grep -E ':(2375|2376)[[:space:]]' || true)
echo "         Docker TCP 端口: ${TCP:-未监听（仅 Unix Socket）}"
echo "         监听 80/443 的套接字数: $(ss -tlnH 2>/dev/null | grep -cE ':(80|443)[[:space:]]')（应为 0）"
echo "         Swap 设备: $(swapon --show --noheadings | awk '{print $1, $3}' | tr '\n' ' ')"
free -h | sed 's/^/         /'
df -h / | sed 's/^/         /'
echo "         $TARGET_USER 所属组: $(id -nG "$TARGET_USER")"
echo
echo "======================================================================"
echo " 完成。下一步：bash deploy/02-build.sh    日志: $LOG"
echo "======================================================================"
