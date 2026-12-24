# =============================================================================
#  envget — 读取 .env 文件里某个变量的值（供各部署脚本 source 使用，不是独立命令）
#
#      . deploy/bin/envget.sh
#      CONTROL_PORT=$(envget CONTROL_PORT .env)
#
#  解析规则与 Docker Compose 读取 .env 文件时基本一致（下面两处比 Compose 更宽松）：
#    - KEY=value                      未加引号：空白后面的 # 开始是注释，前后的空白去掉
#    - KEY="a # b"  /  KEY='a # b'    引号里的 # 不是注释；注释可以跟在引号后面
#    - KEY=#不是注释                  # 前面没有空白时是值的一部分
#    - KEY=     # 注释                 空值
#  与 Compose 不同的两处（Compose 会把它们当成值，这里当作注释，不会把注释误当配置用）：
#    - KEY=8080<Tab># 注释            Compose 只认“空格 + #”，不认 Tab
#    - KEY=     # 注释                 Compose 解析出的值是 “# 注释”
#  取不到时输出空、退出码 0（调用方自己给默认值）。
#
#  背景：以前的写法是把第一个 = 之后的内容整段当成值，.env 里一旦有行内注释
#  （例如 CONTROL_PORT=8080   # 控制台），端口检查会“查不到占用”而误报可用，
#  随后的就绪探测也一直连不上。
# =============================================================================

envget() {
    awk -v k="$1" -v sq="'" -v dq='"' '
        {
            line = $0
            sub(/\r$/, "", line)
            if (substr(line, 1, length(k) + 1) != k "=") next
            v = substr(line, length(k) + 2)
            q = substr(v, 1, 1)
            if (q == sq || q == dq) {
                v = substr(v, 2); out = ""
                while (length(v) > 0) {
                    c = substr(v, 1, 1); v = substr(v, 2)
                    if (q == dq && c == "\\" && length(v) > 0) {
                        e = substr(v, 1, 1); v = substr(v, 2)
                        out = out (e == "n" ? "\n" : e)
                        continue
                    }
                    if (c == q) break
                    out = out c
                }
                print out; exit
            }
            # 未加引号：先去掉注释再去空白。顺序不能反——KEY=   # 注释 去掉前导空白后注释会被当成值
            sub(/[ \t]+#.*$/, "", v)
            sub(/^[ \t]+/, "", v)
            sub(/[ \t]+$/, "", v)
            print v; exit
        }
    ' "$2" 2>/dev/null || true
}

# 本项目某个服务镜像的名称（不带标签）：<COMPOSE_PROJECT_NAME 或仓库目录名，均为小写>-<服务名>
# 与 deploy/02-build.sh 给镜像起名的规则一致。测试脚本用它做默认镜像名，不再写死某一台机器上的项目名。
#      project_image "$ROOT" control      →  devforge-control
project_image() {   # $1=仓库目录 $2=服务名（control / app-dev / app-prod）
    local p
    p=$(envget COMPOSE_PROJECT_NAME "$1/.env")
    p=$(echo "${p:-$(basename "$1")}" | tr 'A-Z' 'a-z')
    printf '%s-%s' "$p" "$2"
}
