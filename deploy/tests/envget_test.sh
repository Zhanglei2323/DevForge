#!/usr/bin/env bash
# =============================================================================
#  deploy/bin/envget.sh 的回归测试（不依赖 Docker，不读取真实的 .env）
#
#  用法：bash deploy/tests/envget_test.sh
#  退出码 = 不符合预期的条数。
# =============================================================================
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TMP=$(mktemp -d)
trap 'rm -f "$TMP/sample.env"; rmdir "$TMP"' EXIT
FAIL=0

cat > "$TMP/sample.env" <<'EOF'
# 整行注释
PLAIN=abc
PORT=8080         # 行内注释（这个缺陷曾让安装脚本的端口检查“查不到占用”而误报可用）
TAB=8081	# Tab 后的注释
DQ="a # b"   # 引号后面的注释
SQ='c # d'
HASH=#notcomment
URL=http://example.com/#frag
EMPTY=
EMPTYC=     # 等号后只有注释
ESC="line1\nx\"y"
CRLF=value
EOF
printf 'CRLF=value\r\nDUP=first\r\nDUP=second\r\n' >> "$TMP/sample.env"

. "$ROOT/deploy/bin/envget.sh"
check() {  # check <键> <期望值>
    local got; got=$(envget "$1" "$TMP/sample.env")
    if [ "$got" = "$2" ]; then printf '  OK    %-8s\n' "$1"; else printf '  FAIL  %-8s 期望[%s] 实际[%s]\n' "$1" "$2" "$got"; FAIL=$((FAIL + 1)); fi
}
check PLAIN abc
check PORT 8080
check TAB 8081
check DQ 'a # b'
check SQ 'c # d'
check HASH '#notcomment'
check URL 'http://example.com/#frag'
check EMPTY ''
check EMPTYC ''
check ESC "$(printf 'line1\nx"y')"
check CRLF value
check DUP first
check MISSING ''
[ "$(envget PLAIN "$TMP/does-not-exist.env" >/dev/null 2>&1; echo $?)" = 0 ] && echo "  OK    文件不存在时退出码 0" || { echo "  FAIL  文件不存在时退出码应为 0"; FAIL=$((FAIL + 1)); }

if [ "$FAIL" = 0 ]; then echo "envget 测试通过"; else echo "envget 测试失败：$FAIL 条不符合预期"; fi
exit "$FAIL"
