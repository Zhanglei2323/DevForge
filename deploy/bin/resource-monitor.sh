#!/usr/bin/env bash
# 资源采样器：每 INTERVAL 秒向 CSV 追加一行（内存 / Swap / 负载 / PSI / RSS 前三进程）
# 用法：bash deploy/bin/resource-monitor.sh [输出文件] [间隔秒数]      Ctrl+C 结束
OUT=${1:-"$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.run/resources.csv"}
mkdir -p "$(dirname "$OUT")"
INTERVAL=${2:-5}
[ -s "$OUT" ] || echo "time,mem_used_mb,mem_avail_mb,swap_used_mb,load1,load5,psi_mem_some_avg10,psi_cpu_some_avg10,top3_rss" > "$OUT"
while true; do
  read -r mu ma su < <(awk '/^Mem:/{mu=$3; ma=$7} /^Swap:/{su=$3} END{print mu+0, ma+0, su+0}' <(free -m))
  read -r l1 l5 _ < /proc/loadavg
  pm=$(awk '/^some/{for(i=1;i<=NF;i++) if($i ~ /^avg10=/){sub("avg10=","",$i); print $i; exit}}' /proc/pressure/memory 2>/dev/null)
  pc=$(awk '/^some/{for(i=1;i<=NF;i++) if($i ~ /^avg10=/){sub("avg10=","",$i); print $i; exit}}' /proc/pressure/cpu 2>/dev/null)
  top=$(ps -eo rss=,comm= --sort=-rss | head -3 | awk '{printf "%s:%dM ", $2, $1/1024}')
  echo "$(date +%H:%M:%S),$mu,$ma,$su,$l1,$l5,${pm:-0},${pc:-0},$top" >> "$OUT"
  sleep "$INTERVAL"
done
