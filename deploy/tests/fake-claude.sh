# Claude Code CLI 替身 —— 只用于隔离实例上的稳定性测试（TASK-04C）
#
# 它不是模型：按 /tmp/ss-fake/mode 指定的剧本输出 stream-json，用来确定性地复现
# "取消后立即再发消息""任务结束后留下后台进程""应用验证失败"等场景，不产生任何模型调用。
#
# 用法：启动隔离实例时把它挂载为 /usr/bin/claude（见 security-lab.sh start <镜像> <本文件路径>）。
# 测试通过 docker exec 写入以下控制文件：
#   /tmp/ss-fake/mode   剧本：ok | bg | hang | bg-hang | bg-late | bg-watch | crash | page
#   /tmp/ss-fake/tag    后台进程名里的标记，用来在进程表里认出它
# 用户消息里如果写了 TAG:<标记>，回复里就用这个标记（FAKE-REPLY-<标记>）：
# 这样每次调用产出的回复能对应到具体是哪条消息，被取消的任务有没有被重新执行一看便知。
# 带了标记的调用还可以有自己的剧本和进程名：/tmp/ss-fake/mode-<标记> 存在时就用它，后台进程名也用这个标记
# （两个任务同时运行、各用各的剧本时需要这样）。
# 每次调用会在 /tmp/ss-fake/calls.log 里追加一行（剧本、是否带 --resume），用来核对会话恢复。
#
# TASK-05 追加：
#   控制服务给每次任务传 --settings <临时配置文件>（多模型配置：每个任务用自己的模型和密钥）。替身只从里面读出
#   模型名（不读密钥），也记进 calls.log 那一行的 model= 字段；没带 --settings 的调用记为 model=global。
#   连接测试（提示词固定是 "Reply with exactly: OK"）按 /tmp/ss-fake/cli-mode 给出结果：
#     ok（默认）| authfail（密钥无效）| modelfail（模型不存在）| hang（一直不返回）
#
# 文件故意不以 "#!" 开头：控制服务据此判定"不是脚本文件"，走与正式环境相同的直接执行方式
# （二进制无法直接执行时，启动器会自动改用 /bin/sh 运行本文件）。
CTL=/tmp/ss-fake
TAG=$(cat "$CTL/tag" 2>/dev/null || echo notag)
SID="fake-session-$$"
RESUME="none"
PROMPT=""
SETTINGS=""
RTAG=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--resume" ]; then SID="$a"; RESUME="$a"; fi
  if [ "$prev" = "-p" ]; then PROMPT="$a"; fi
  if [ "$prev" = "--settings" ]; then SETTINGS="$a"; fi
  prev="$a"
done

case " $* " in
  *" --version "*) echo "2.1.350 (fake Claude Code)"; exit 0;;    # 可用性检查，不记入调用日志
esac

# 这次调用拿到的模型名：只从 --settings 文件里取 ANTHROPIC_MODEL，不读密钥
fake_model() {
  [ -n "$SETTINGS" ] || { echo global; return; }
  M=$(sed -n 's/.*"ANTHROPIC_MODEL"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$SETTINGS" 2>/dev/null | head -1)
  echo "${M:-global}"
}

# 连接测试（TASK-05）：真实的 CLI 在 --output-format json 下只输出一行结果对象，这里照同样的形式给出
if [ "$PROMPT" = "Reply with exactly: OK" ]; then
  CMODE=$(cat "$CTL/cli-mode" 2>/dev/null || echo ok)
  echo "$(date +%s).$$ mode=cli-$CMODE resume=none bg=0 model=$(fake_model)" >> "$CTL/calls.log"
  case "$CMODE" in
    authfail)
      printf '%s\n' "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":true,\"result\":\"API Error: 401 {\\\"type\\\":\\\"error\\\",\\\"error\\\":{\\\"type\\\":\\\"authentication_error\\\",\\\"message\\\":\\\"invalid x-api-key\\\"}}\",\"session_id\":\"$SID\"}"
      ;;
    modelfail)
      echo "API Error: 404 模型不存在 (The model does not exist or you do not have access to it)" >&2
      exit 1
      ;;
    hang) sleep 600 >/dev/null 2>&1 ;;
    *) printf '%s\n' "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"OK\",\"session_id\":\"$SID\"}" ;;
  esac
  exit 0
fi

# 这次调用的名字：用户消息里写了 TAG:<标记> 就用它，否则用控制文件里的标记。
# 名字决定后台进程的进程名；存在 mode-<名字> 时剧本也按名字取
PFILE=$(printf '%s' "$PROMPT" | sed -n 's/.*absolute path "\([^"]*\)".*/\1/p')
RTAG=$(sed -n 's/.*TAG:\([A-Za-z0-9-]*\).*/\1/p' "$PFILE" 2>/dev/null | head -1)
[ -n "$RTAG" ] || RTAG=$TAG
NAME=$RTAG
MODE=$(cat "$CTL/mode" 2>/dev/null || echo ok)
[ -f "$CTL/mode-$NAME" ] && MODE=$(cat "$CTL/mode-$NAME")
BG=0
case "$MODE" in bg|bg-hang|bg-late|bg-watch|crash) BG=1;; esac
echo "$(date +%s).$$ mode=$MODE resume=$RESUME bg=$BG model=$(fake_model)" >> "$CTL/calls.log"

# 自动修复调用（提示词里有"应用项目启动失败"）：直接报告修复完成
if [ -n "$PFILE" ] && head -c 400 "$PFILE" 2>/dev/null | grep -q "应用项目启动失败"; then
  MODE=fix
fi

# 输出一个完整的文本块（与真实 CLI 一样：一个 assistant 事件带一个完整文本块）
block() {
  printf '%s\n' "{\"type\":\"assistant\",\"message\":{\"id\":\"msg_$1\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"fake\",\"content\":[{\"type\":\"text\",\"text\":\"$2\"}],\"stop_reason\":null},\"parent_tool_use_id\":null,\"session_id\":\"$SID\",\"uuid\":\"uuid-$1\"}"
}
finish() {
  printf '%s\n' "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"ok\",\"session_id\":\"$SID\"}"
}
# 在后台留一个常驻进程，进程名带标记（模拟模型在任务里启动的开发服务器）。
# 与真实的 Claude Code 一致（TASK-04C 在正式环境实测）：工具命令在一个单独的新会话里执行，命令一返回，
# 放到后台的进程就成了孤儿——既不在 CLI 的会话里，也不是 CLI 的子进程
leave_bg() {
  setsid sh -c "nohup bash -c 'exec -a ss-fake-bg-$NAME sleep 3600' >/dev/null 2>&1 &" >/dev/null 2>&1
}

case "$MODE" in
  fix)
    block f "[FIX_RESULT]\\nfixed: true\\nsummary: done\\n[/FIX_RESULT]"
    finish
    ;;
  page)
    block a "I'll read the instructions file first."
    sleep 0.4
    block b "已创建页面。\\n\\n[PAGE_INFO]\\nroute: /ss-fake-page\\ntitle: Fake Page\\n[/PAGE_INFO]"
    finish
    ;;
  hang|bg-hang)
    [ "$BG" = 1 ] && leave_bg
    block a "I'll read the instructions file first."
    # 标准输出重定向走：真实 CLI 被终止时，它的子进程不会继续占着通往控制服务的管道
    sleep 600 >/dev/null 2>&1
    ;;
  bg-late)
    leave_bg
    block a "I'll read the instructions file first."
    sleep 4                                     # 比 bg 剧本晚结束，用来观察两个任务同时运行时的回收
    block b "FAKE-REPLY-$RTAG\\n\\n正文第二段"
    finish
    ;;
  bg-watch)
    # 留下一个看护进程：收到 SIGTERM 不退出，子进程没了就再拉起一个（node --watch、nodemon 这类工具的做法）。
    # 子进程的进程名带标记
    setsid sh -c "nohup sh -c 'trap \":\" TERM; while true; do bash -c \"exec -a ss-fake-bg-$NAME sleep 3600\"; done' >/dev/null 2>&1 &" >/dev/null 2>&1
    block a "I'll read the instructions file first."
    sleep 1
    block b "FAKE-REPLY-$RTAG\\n\\n正文第二段"
    finish
    ;;
  crash)
    leave_bg
    block a "I'll read the instructions file first."
    sleep 0.4
    kill -9 $$
    ;;
  *)
    [ "$BG" = 1 ] && leave_bg
    block a "I'll read the instructions file first."
    sleep 0.4
    block b "FAKE-REPLY-$RTAG\\n\\n正文第二段"
    finish
    ;;
esac
