#!/usr/bin/env bash
# OOM 事件记录：汇总全系统各 cgroup 的 oom_kill 计数，发生变化时写入日志（根 cgroup 没有 memory.events，故遍历子 cgroup）
# 用法：bash deploy/bin/oom-watch.sh [输出文件]      Ctrl+C 结束
OUT=${1:-"$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.run/oom.log"}
mkdir -p "$(dirname "$OUT")"
prev=""
while true; do
  cur=$(find /sys/fs/cgroup -name memory.events -readable 2>/dev/null | while read -r f; do
          k=$(awk '/^oom_kill /{print $2}' "$f" 2>/dev/null); [ "${k:-0}" != "0" ] && echo "$f=$k"
        done | sort | tr '\n' ' ')
  if [ "$cur" != "$prev" ]; then
    echo "$(date '+%F %T') oom_kill 非零的 cgroup: ${cur:-<无>}" >> "$OUT"; prev="$cur"
  fi
  sleep 5
done
