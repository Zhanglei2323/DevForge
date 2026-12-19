#!/usr/bin/env bash
# =============================================================================
#  独立项目导出 —— 最小闭环验证（预研原型，TASK-05 第十二项 A）
#
#  在本机的隔离环境里走一遍"导出 → 构建 → 启动 → 使用 → 重启 → 升级 → 回退"，不连接任何其他服务器，
#  也不碰平台的容器和数据卷（只用一个独立的 Compose 项目，结束后删除它自己建的容器、数据卷和镜像）。
#
#  测试应用是现造的：以仓库里应用骨架为基础，加三个页面 ——
#    /lab-a      （项目里的应用端 A：有数据读写，用到共享组件和页面自己的子组件）
#    /lab-b      （项目里的应用端 B）
#    /lab-secret （不属于这个项目的应用：它的页面、接口、数据都不应该出现在导出包里）
#  然后只导出项目 { /lab-a, /lab-b }，检查：
#    1. 不接控制台也能构建、启动（没有 docker.sock、内部令牌、控制后端地址）；
#    2. 项目的两个页面和接口可用，无关应用的页面 / 接口 / 数据 / 代码都不在包里；
#    3. 数据放在卷里：重启、重建容器之后还在；升级、回退代码都不影响数据；
#    4. 升级 = 换新版本镜像标签，回退 = 换回旧标签。
#
#  用法：bash deploy/research/standalone-export/selftest.sh [工作目录]
#        默认工作目录 deploy/.run/standalone-selftest（不在 Git 里）；需要联网安装 npm 依赖。
#  退出码 = 没通过的检查数。
# =============================================================================
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"          # deploy/research/standalone-export → 仓库根目录
D="$ROOT/deploy/bin/dkr"
WORK="${1:-$ROOT/deploy/.run/standalone-selftest}"
PROJECT=ss-lab-standalone
PORT=${STANDALONE_TEST_PORT:-42699}
BASE="http://127.0.0.1:$PORT"
FAILS=0
if [ -e "$WORK" ] && [ -n "$(ls -A "$WORK" 2>/dev/null)" ]; then
    echo "工作目录不是空目录：$WORK（换一个目录，或先手动删除它）" >&2
    exit 2
fi
mkdir -p "$WORK/sample/frontend/src/views/lab-a/components" "$WORK/sample/frontend/src/views/lab-b" "$WORK/sample/frontend/src/views/lab-secret" \
         "$WORK/sample/frontend/src/components" "$WORK/sample/server/routes/lab-a" "$WORK/sample/server/routes/lab-b" \
         "$WORK/sample/server/routes/lab-secret" "$WORK/sample/server/data"

check() {     # check <名称> <退出码（0 = 通过）> <说明>
    if [ "$2" = 0 ]; then printf 'PASS  %s\n      %s\n' "$1" "$3"; else printf 'FAIL  %s\n      %s\n' "$1" "$3"; FAILS=$((FAILS + 1)); fi
}
code() { curl -s -m 20 -o /dev/null -w '%{http_code}' "$1"; }
body() { curl -s -m 20 "$1"; }
has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }      # has <文本> <子串>
wait_ready() { for i in $(seq 1 60); do [ "$(code "$BASE/api/app/health")" = 200 ] && return 0; sleep 1; done; return 1; }
dc() { "$D" compose -p "$PROJECT" "$@"; }

# ---------------------------------------------------------------- 造测试应用（平台骨架 + 三个页面）
cp -r "$ROOT/app/frontend/." "$WORK/sample/frontend/"
cp -r "$ROOT/app/server/." "$WORK/sample/server/"
cat > "$WORK/sample/frontend/src/components/LabCard.vue" <<'EOF'
<template><section class="card"><h2>{{ title }}</h2><slot /></section></template>
<script setup>
defineProps({ title: String })
</script>
EOF
cat > "$WORK/sample/frontend/src/views/lab-a/components/Counter.vue" <<'EOF'
<template><p class="counter">页面自己的子组件：已加载</p></template>
EOF
cat > "$WORK/sample/frontend/src/views/lab-a/index.vue" <<'EOF'
<template>
  <main class="p-8">
    <LabCard title="应用端 A" />
    <p id="version">{{ version }}</p>
    <Counter />
    <ul><li v-for="item in items" :key="item.id">{{ item.name }}</li></ul>
  </main>
</template>
<script setup>
import { ref, onMounted } from 'vue'
import LabCard from '../../components/LabCard.vue'
import Counter from './components/Counter.vue'
const version = ref('v1')
const items = ref([])
onMounted(async () => {
  const d = await (await fetch('/api/lab-a/items')).json()
  version.value = d.version
  items.value = d.items
})
</script>
EOF
cat > "$WORK/sample/frontend/src/views/lab-b/index.vue" <<'EOF'
<template><main class="p-8"><LabCard title="应用端 B" /><p>{{ pong }}</p></main></template>
<script setup>
import { ref, onMounted } from 'vue'
import LabCard from '../../components/LabCard.vue'
const pong = ref('')
onMounted(async () => { pong.value = (await (await fetch('/api/lab-b/ping')).json()).pong })
</script>
EOF
cat > "$WORK/sample/frontend/src/views/lab-secret/index.vue" <<'EOF'
<template><main class="p-8"><p>无关的应用 SECRET_MARKER_PAGE</p></main></template>
<script setup>
import { ref, onMounted } from 'vue'
const note = ref('')
onMounted(async () => { note.value = (await (await fetch('/api/lab-secret/private')).json()).note })
</script>
EOF
cat > "$WORK/sample/server/routes/lab-a/index.js" <<'EOF'
import express from 'express';
import fs from 'fs';
import path from 'path';
const router = express.Router();
const FILE = path.join(import.meta.dirname, '../../data/lab-a.json');
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { items: [] }; } };
router.get('/api/lab-a/items', (req, res) => res.json({ version: 'v1', items: read().items }));
router.post('/api/lab-a/items', express.json(), (req, res) => {
  const data = read();
  data.items.push({ id: Date.now(), name: String(req.body.name || '').slice(0, 50) });
  fs.writeFileSync(FILE, JSON.stringify(data));
  res.json({ ok: true, count: data.items.length });
});
export default router;
EOF
cat > "$WORK/sample/server/routes/lab-b/index.js" <<'EOF'
import express from 'express';
const router = express.Router();
router.get('/api/lab-b/ping', (req, res) => res.json({ pong: 'pong-from-b' }));
export default router;
EOF
cat > "$WORK/sample/server/routes/lab-secret/index.js" <<'EOF'
import express from 'express';
const router = express.Router();
router.get('/api/lab-secret/private', (req, res) => res.json({ note: 'SECRET_MARKER_API' }));
export default router;
EOF
printf '{"secret":"SECRET_MARKER_DATA"}' > "$WORK/sample/server/data/lab-secret.json"
printf '{"items":[]}' > "$WORK/sample/server/data/lab-a.json"
python3 -I -B - "$WORK/sample" <<'PY'
import os, re, sys
sample = sys.argv[1]
router = os.path.join(sample, 'frontend/src/router/index.js')
text = open(router, encoding='utf-8').read()
extra = ''.join("  {\n    path: '/%s',\n    name: '%s',\n    component: () => import('../views/%s/index.vue')\n  },\n" % (v, n, v)
                for n, v in (('labA', 'lab-a'), ('labB', 'lab-b'), ('labSecret', 'lab-secret')))
home = re.search(r"^[ \t]*\{ path: '/',[^\n]*\n", text, re.M)      # 首页那一行：模型追加路由时会在它后面补逗号，骨架里没有
assert home, '路由文件里找不到首页那一行'
first = home.group(0).rstrip()
if not first.endswith(','):
    first += ','
open(router, 'w', encoding='utf-8').write(text[:home.start()] + first + '\n' + extra + text[home.end():])
index = os.path.join(sample, 'server/index.js')
text = open(index, encoding='utf-8').read()
imports = ''.join("import %sRoutes from './routes/%s/index.js';\napp.use(%sRoutes);\n" % (n, v, n)
                  for n, v in (('labA', 'lab-a'), ('labB', 'lab-b'), ('labSecret', 'lab-secret')))
assert '// --- APP ROUTES END ---' in text, 'server/index.js 里找不到 APP ROUTES 结束标记'
open(index, 'w', encoding='utf-8').write(text.replace('// --- APP ROUTES END ---', imports + '// --- APP ROUTES END ---', 1))
PY
[ $? = 0 ] || { echo "造测试应用失败"; exit 2; }

# ---------------------------------------------------------------- 导出项目 { /lab-a, /lab-b }
echo "== 1. 导出项目 { /lab-a, /lab-b }"
bash "$HERE/export.sh" "$WORK/sample" "$WORK/pkg" /lab-a /lab-b > "$WORK/export.json" 2> "$WORK/export.err"
detail=$(python3 -I -B -c "
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding='utf-8'))
except Exception:
    print('导出失败：' + open(sys.argv[2], encoding='utf-8').read()[:300]); sys.exit(1)
ok = d['dropped_routes'] == ['/lab-secret'] and 'lab-secret' in d['dropped_views'] and './routes/lab-secret/index.js' in d['dropped_modules'] \
    and './routes/lab-a/index.js' in d['kept_modules'] and './routes/lab-b/index.js' in d['kept_modules'] and d['data_taken'] == ['lab-a.json'] \
    and 'lab-secret.json' in d['data_left'] and 'pwa' not in d['dropped_route_files']
print('页面目录 %s；去掉的路由 %s；去掉的页面目录 %s；保留的接口模块 %s；去掉的接口模块 %s；去掉的接口文件 %s；带走的数据 %s；留下的数据 %s' % (
    d['page_dirs'], d['dropped_routes'], d['dropped_views'], d['kept_modules'], d['dropped_modules'], d['dropped_route_files'], d['data_taken'], d['data_left']))
sys.exit(0 if ok else 1)
" "$WORK/export.json" "$WORK/export.err")
check "导出：只带走项目里的页面、接口和数据" $? "$detail"

# ---------------------------------------------------------------- 构建并启动（不接控制台）
echo "== 2. 构建并启动"
cd "$WORK/pkg"
printf 'IMAGE_NAME=%s-app\nIMAGE_TAG=v1\nBIND_ADDRESS=127.0.0.1\nPORT=%s\n' "$PROJECT" "$PORT" > .env
t0=$(date +%s)
dc up -d --build > "$WORK/build-v1.log" 2>&1
rc=$?
BUILD1=$(( $(date +%s) - t0 ))
[ "$rc" = 0 ] || tail -30 "$WORK/build-v1.log"
check "不接控制台也能构建并启动" $rc "docker compose up -d --build 用时 ${BUILD1}s；日志 $WORK/build-v1.log"
if [ "$rc" != 0 ]; then
    dc down -v --rmi all > "$WORK/teardown.log" 2>&1
    echo "RESULT fails=$((FAILS + 1))（构建或启动失败，后面的检查没有执行）"; exit $((FAILS + 1))
fi
t1=$(date +%s); wait_ready; ready_rc=$?; READY1=$(( $(date +%s) - t1 ))
check "服务就绪" $ready_rc "启动后 ${READY1}s 健康检查通过"
envs=$("$D" inspect "$PROJECT-app" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c 'INTERNAL_API_TOKEN\|CONTROL_BACKEND\|^AUTH_USERNAME')
sock=$("$D" inspect "$PROJECT-app" --format '{{range .Mounts}}{{.Source}}{{end}}' | grep -c docker.sock)
nets=$("$D" inspect "$PROJECT-app" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}')
check "运行时不依赖平台" $([ "$envs" = 0 ] && [ "$sock" = 0 ] && echo 0 || echo 1) "环境变量里没有内部令牌 / 控制后端 / 控制台账号（${envs} 项）；没有挂载 docker.sock；所在网络：${nets}"

# ---------------------------------------------------------------- 使用
echo "== 3. 使用"
a=$(code "$BASE/lab-a"); b=$(code "$BASE/lab-b"); home=$(code "$BASE/")
check "项目的页面能打开" $([ "$a" = 200 ] && [ "$b" = 200 ] && [ "$home" = 200 ] && echo 0 || echo 1) "/lab-a $a；/lab-b $b；/ $home"
items=$(body "$BASE/api/lab-a/items"); pong=$(body "$BASE/api/lab-b/ping")
check "项目的接口可用，数据读的是导出带来的文件" $([ "$items" = '{"version":"v1","items":[]}' ] && [ "$pong" = '{"pong":"pong-from-b"}' ] && echo 0 || echo 1) "/api/lab-a/items → $items；/api/lab-b/ping → $pong"
s1=$(code "$BASE/api/lab-secret/private")
secret_body=$(body "$BASE/api/lab-secret/private")
inside=$("$D" exec "$PROJECT-app" sh -c 'echo "routes: $(ls /app/server/routes | tr "\n" " ")"; echo "data: $(ls /app/server/data | tr "\n" " ")"; echo "secret_in_code: $(grep -rl SECRET_MARKER /app/frontend/dist /app/server --exclude-dir=node_modules 2>/dev/null | wc -l)"; echo "lab_secret_in_bundle: $(grep -l lab-secret /app/frontend/dist/assets/*.js 2>/dev/null | wc -l)"; echo "page_a_in_bundle: $(grep -l "应用端 A" /app/frontend/dist/assets/*.js 2>/dev/null | wc -l)"' | tr '\n' '；')
# 应用后端对未知的 /api 路径按前端页面处理（返回页面框架，HTTP 200 而不是 404，这是应用原有的行为）：
# 这里要看的是"没有返回那个应用的接口数据"，以及容器里没有它的接口、数据和代码
secret_ok=1
if [ "$s1" = 404 ] || has "$secret_body" '<div id="app"'; then secret_ok=0; fi
check "无关应用的页面 / 接口 / 数据 / 代码都不在包里" $([ $secret_ok = 0 ] && ! has "$secret_body" 'SECRET_MARKER_API' && has "$inside" 'secret_in_code: 0' && has "$inside" 'lab_secret_in_bundle: 0' && ! has "$inside" 'lab-secret' && has "$inside" 'page_a_in_bundle: ' && echo 0 || echo 1) "/api/lab-secret/private → HTTP $s1（404，或只是前端页面框架，没有那个应用的接口数据）；容器里：$inside"

# ---------------------------------------------------------------- 数据放在卷里
echo "== 4. 数据放在卷里"
post=$(curl -s -m 20 -X POST -H 'content-type: application/json' -d '{"name":"重启之前写进去的"}' "$BASE/api/lab-a/items")
dc restart > /dev/null 2>&1; wait_ready; after_restart=$(body "$BASE/api/lab-a/items")
dc up -d --force-recreate > /dev/null 2>&1; wait_ready; after_recreate=$(body "$BASE/api/lab-a/items")
check "重启、重建容器之后数据还在" $([ "$post" = '{"ok":true,"count":1}' ] && has "$after_restart" '"name":"重启之前写进去的"' && [ "$after_restart" = "$after_recreate" ] && echo 0 || echo 1) "写入 → $post；重启后 → $after_restart；重建容器后 → $after_recreate"

# ---------------------------------------------------------------- 升级：改代码，构建新版本镜像，换标签
echo "== 5. 升级"
sed -i "s/version: 'v1'/version: 'v2'/" server/routes/lab-a/index.js
sed -i 's/应用端 A/应用端 A（v2）/' frontend/src/views/lab-a/index.vue
t0=$(date +%s); IMAGE_TAG=v2 dc build > "$WORK/build-v2.log" 2>&1; rc1=$?; t1=$(date +%s)
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v2/' .env
dc up -d > "$WORK/up-v2.log" 2>&1; rc2=$?; t2=$(date +%s); wait_ready; t3=$(date +%s)
v2=$(body "$BASE/api/lab-a/items")
tags=$("$D" images "$PROJECT-app" --format '{{.Tag}}' | sort | tr '\n' ' ')
check "升级：构建新版本镜像并换上，数据不受影响" $([ $rc1 = 0 ] && [ $rc2 = 0 ] && has "$v2" '"version":"v2"' && has "$v2" '"name":"重启之前写进去的"' && echo 0 || echo 1) "构建 $(( t1 - t0 ))s，切换并就绪 $(( t3 - t2 ))s；/api/lab-a/items → $v2；本机镜像标签：$tags"

# ---------------------------------------------------------------- 回退：换回旧标签
echo "== 6. 回退"
t1=$(date +%s); sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v1/' .env
dc up -d > "$WORK/rollback-v1.log" 2>&1; rc=$?; wait_ready; t2=$(date +%s)
v1=$(body "$BASE/api/lab-a/items")
check "回退：换回旧版本镜像标签，数据不受影响" $([ $rc = 0 ] && has "$v1" '"version":"v1"' && ! has "$v1" '"version":"v2"' && has "$v1" '"name":"重启之前写进去的"' && echo 0 || echo 1) "切换并就绪 $(( t2 - t1 ))s；/api/lab-a/items → $v1"

# ---------------------------------------------------------------- 收尾：只删除这个测试自己建的东西
echo "== 7. 清理"
dc down -v --rmi all > "$WORK/teardown.log" 2>&1
"$D" rmi "$PROJECT-app:v2" > /dev/null 2>&1
left=$("$D" ps -a --filter "name=$PROJECT" --format '{{.Names}}' | wc -l)
leftv=$("$D" volume ls -q --filter "name=$PROJECT" | wc -l)
lefti=$("$D" images --format '{{.Repository}}:{{.Tag}}' | grep -c "^$PROJECT-app")
check "测试建的容器、数据卷、镜像都已删除" $([ "$left" = 0 ] && [ "$leftv" = 0 ] && [ "$lefti" = 0 ] && echo 0 || echo 1) "剩余容器 $left 个、数据卷 $leftv 个、镜像 $lefti 个（工作目录 $WORK 保留，里面有导出结果和日志）"
echo
echo "RESULT fails=$FAILS"
exit $FAILS
