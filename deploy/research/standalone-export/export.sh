#!/usr/bin/env bash
# =============================================================================
#  独立项目导出 —— 预研原型（TASK-05 第十二项 A）
#
#  把一个"项目"（平台里的若干应用端，也就是应用里的若干页面路由）导出成一个可以独立构建、独立运行的
#  Docker Compose 包。这不是产品功能，也没有接入控制台：它只用来说明"独立交付"的最小闭环走不走得通，
#  以及真要做这个功能时必须先解决哪些问题（见同目录 README.md）。
#
#  做了什么：
#    1. 前端路由：只保留项目里的页面（按路由 → 页面目录），其余页面的路由和页面目录不带走；
#    2. 后端：只挂载项目里页面的接口模块（页面与接口模块的归属按名字对应，见 README 的"没有解决的部分"）；
#    3. 数据：只带项目里页面的数据文件（同样按名字对应）；其他应用的数据、口令、.env、日志、依赖目录都不带走；
#    4. 附上 Dockerfile、docker-compose.yml、.env.example 和部署说明（构建 / 启动 / 升级 / 回退）。
#
#  用法：
#    bash export.sh <应用目录（含 frontend/ 和 server/）> <输出目录（必须是空目录）> <路由> [<路由> ...]
#  例如：
#    bash export.sh /path/to/app ./my-project /user-home /admin
# =============================================================================
set -euo pipefail
[ $# -ge 3 ] || { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
APP=$(realpath "$1")
OUT=$(realpath -m "$2")
shift 2
[ -f "$APP/frontend/src/router/index.js" ] && [ -f "$APP/server/index.js" ] || { echo "不是应用目录（找不到 frontend/src/router/index.js 或 server/index.js）：$APP" >&2; exit 1; }
[ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ] && { echo "输出目录不是空目录：$OUT" >&2; exit 1; }
mkdir -p "$OUT"

python3 -I -B - "$APP" "$OUT" "$HERE/templates" "$@" <<'PY'
import os, re, shutil, sys, json

app, out, templates, *routes = sys.argv[1:]
want = ['/' + r.strip('/') for r in routes]


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


# ---------------------------------------------------------------- 1. 前端路由
router = read(os.path.join(app, 'frontend/src/router/index.js'))
head, rest = router.split('const routes = [', 1)
body, tail = rest.split('\n]', 1)
objects = [m.group(0) for m in re.finditer(r'\{[^{}]*\}', body)]
page_dir = {}            # 路由 -> 页面目录
keep = []                # 保留下来的路由定义
kept_dirs = set()
for text in objects:
    pm = re.search(r"""path:\s*['"]([^'"]+)['"]""", text)
    im = re.search(r"""views/([^/'"]+)/index\.vue""", text)
    if not pm:
        continue
    path = '/' + pm.group(1).strip('/')
    if not im:
        keep.append(text)                      # 首页这类静态引入的路由
        continue
    page_dir[path] = im.group(1)
missing = [r for r in want if r not in page_dir]
if missing:
    sys.exit('这些路由在 router/index.js 里找不到对应的页面：' + '、'.join(missing))
if len(re.findall(r"""\bpath\s*:""", body)) != len([t for t in objects if re.search(r"""\bpath\s*:""", t)]):
    sys.exit('router/index.js 里有原型解析不了的路由定义（例如带嵌套的 children / meta），没有导出')
included_dirs = {page_dir[r] for r in want}
dropped = []
for text in objects:
    pm = re.search(r"""path:\s*['"]([^'"]+)['"]""", text)
    im = re.search(r"""views/([^/'"]+)/index\.vue""", text)
    if pm and im:
        if im.group(1) in included_dirs:
            keep.append(text)
            kept_dirs.add(im.group(1))
        else:
            dropped.append('/' + pm.group(1).strip('/'))
new_router = head + 'const routes = [\n' + ',\n'.join('  ' + t.strip() for t in keep) + '\n]' + tail
if any(('views/%s/' % d) in new_router for d in set(page_dir.values()) - included_dirs):
    sys.exit('过滤后的路由里仍然引用了别的应用的页面，没有导出')

# ---------------------------------------------------------------- 2. 后端接口
index = read(os.path.join(app, 'server/index.js'))
start_marker, end_marker = '// --- APP ROUTES START ---', '// --- APP ROUTES END ---'
zone = index[index.index(start_marker):index.index(end_marker)]
pair_re = re.compile(r"import\s+(\w+)\s+from\s+['\"](\./routes/([^/'\"]+)[^'\"]*)['\"];?\s*\n\s*app\.use\(\s*\1\s*\);?", re.S)
kept_modules, dropped_modules, other = [], [], []


def belongs(name):
    # 页面目录与接口模块目录的名字并不总是一样的（例如 /todo-list 的接口在 routes/todo/）：按名字的前后缀对应
    return any(name == d or d.startswith(name + '-') or name.startswith(d + '-') for d in included_dirs)


cursor = 0
new_zone = ''
for m in pair_re.finditer(zone):
    new_zone += zone[cursor:m.start()]
    name = m.group(3)
    if belongs(name):
        new_zone += m.group(0)
        kept_modules.append(m.group(2))
    else:
        dropped_modules.append(m.group(2))
    cursor = m.end()
new_zone += zone[cursor:]
new_index = index.replace(zone, new_zone)

# ---------------------------------------------------------------- 3. 复制并裁剪
SKIP = {'node_modules', 'dist', '.pnpm-store', 'temp', '.git', '.env'}


def ignore(dirpath, names):
    return {n for n in names if n in SKIP or n.endswith('.log')}


shutil.copytree(os.path.join(app, 'frontend'), os.path.join(out, 'frontend'), ignore=ignore)
shutil.copytree(os.path.join(app, 'server'), os.path.join(out, 'server'),
                ignore=lambda d, names: ignore(d, names) | ({'data'} if os.path.samefile(d, os.path.join(app, 'server')) else set()))

views = os.path.join(out, 'frontend/src/views')
dropped_views = []
for name in sorted(os.listdir(views)):
    path = os.path.join(views, name)
    if not os.path.isdir(path):
        continue
    if name not in included_dirs:
        shutil.rmtree(path)                    # 不属于这个项目的页面目录（以及没有任何路由引用的目录）
        dropped_views.append(name)

route_root = os.path.join(out, 'server/routes')
dropped_route_files = []
for name in sorted(os.listdir(route_root)):
    path = os.path.join(route_root, name)
    base = name[:-3] if name.endswith('.js') else name
    if base in ('pwa', 'page-access') or belongs(base):
        continue                              # 平台自带的路由，或属于这个项目的接口
    shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    dropped_route_files.append(name)

data_src = os.path.join(app, 'server/data')
data_dst = os.path.join(out, 'server/data')
os.makedirs(data_dst, exist_ok=True)
taken, left = [], []
if os.path.isdir(data_src):
    for name in sorted(os.listdir(data_src)):
        if os.path.isfile(os.path.join(data_src, name)) and belongs(os.path.splitext(name)[0]):
            shutil.copy2(os.path.join(data_src, name), os.path.join(data_dst, name))
            taken.append(name)
        else:
            left.append(name)

# ---------------------------------------------------------------- 4. 写回与模板
write(os.path.join(out, 'frontend/src/router/index.js'), new_router)
write(os.path.join(out, 'server/index.js'), new_index)
for name in ('Dockerfile', 'docker-compose.yml', '.env.example', 'DEPLOY.md'):
    shutil.copy2(os.path.join(templates, name), os.path.join(out, name))
write(os.path.join(out, 'PROJECT.txt'), '这个包包含的页面路由：\n' + ''.join('  %s\n' % r for r in want) +
      '页面目录：' + '、'.join(sorted(included_dirs)) + '\n')

print(json.dumps({
    'routes': want, 'page_dirs': sorted(included_dirs),
    'kept_routes': len(keep), 'dropped_routes': dropped, 'dropped_views': dropped_views,
    'kept_modules': kept_modules, 'dropped_modules': dropped_modules, 'dropped_route_files': dropped_route_files,
    'data_taken': taken, 'data_left': left
}, ensure_ascii=False, indent=1))
PY
