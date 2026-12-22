#!/usr/bin/env python3
"""TASK-06 真实环境的界面测试 —— 部署后的正式实例上，用真实浏览器把界面上的操作真的做一遍

界面上做的操作由 frontend_real_ops.mjs（Playwright + Chromium，一次性容器）执行，这个脚本负责前后的事情：

  准备     “可视化编辑”需要一个可以随便改的应用：沿用 TASK-05 真实环境测试的做法，在应用代码里放一个临时页面
           （/t05-visual-test）并登记一条页面记录
  运行     在一次性容器里启动 Chromium，按顺序在界面上做：登录、文件管理（上传 / 编辑 / 保存）、终端（真的执行命令）、
           开发对话（真实模型任务：流式输出、任务执行中切换、中断、断网重连、搜索、归档与恢复）、项目（新建 / 改名 / 删除）、
           设置（接口测试、CLI 测试，各真实调用一次）、发布（真实发布一次）、可视化编辑（点选元素后交给真实模型修改）
           （“输出过程中向上翻看不会被拽回底部”要持续有输出才测得了，真实模型的长回答是整段到达的；
             这一项放在 deploy/tests/browser/shot.mjs 的 scroll 一步里，用模拟的实时连接在真实浏览器里查）
  清理     删除探测文件、测试对话、测试项目、可视化编辑自动建的对话、临时页面；在应用仓库里留一次清理提交（只在本地，不推送）
  核对     测试数据已清理；应用的归属没有变化；应用仓库里除了那次清理提交没有别的改动；密钥没有出现在任何输出里

所有测试数据都带可识别的标记（对话标题 t06-ui-…、项目名 t06-ui-…、探测文件名 devforge-t06-ui-probe.txt）。
已有的应用、对话、项目不会被修改：项目部分只新建和删除自己的测试项目，可视化编辑只改临时页面。
输出只有判定结果、计数和耗时，不含对话内容、密钥或令牌。真实密钥只在进程内存里用于“有没有漏出来”的比对。

需要 Playwright 镜像和 deploy/.run/pw 下的 playwright-core（见 --pw-dir）；镜像不存在时界面部分记为未执行，不算通过。

用法：
  python3 -I -B deploy/tests/task06_ui_real_test.py --label 部署后 --json deploy/.run/task06-ui-real.json
  python3 -I -B deploy/tests/task06_ui_real_test.py --skip visual,publish      # 跳过指定的部分
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


t05 = load('task05_real_test', os.path.join(HERE, 'task05_real_test.py'))   # 只借用它的工具函数和临时页面的定义
IMAGE = os.environ.get('SS_PLAYWRIGHT_IMAGE', 'mcr.microsoft.com/playwright:v1.66.1-noble')
# 文件管理器的根目录是应用容器的 /（应用代码在其中的 app 下）；没有选中目录时上传的文件落在根目录
PROBE_FILE = '/devforge-t06-ui-probe.txt'
OPS_ALL = ['files', 'terminal', 'chat', 'project', 'model', 'publish', 'visual']


class Ui:
    def __init__(self, a):
        self.a = a
        self.r = t05.Real(a)             # 工具：在容器里执行命令、管理应用仓库、调用控制台接口
        self.rows = []
        self.out = []
        self.new_ids = []        # 界面测试期间新建的对话和项目（只清理这些：测试前就在的一律不动）
        self.reported = set()    # 浏览器脚本以为自己建的对话 ID（只用来核对，不据此删除）

    # ------------------------------------------------------------------ 输出
    def add(self, name, result, detail):
        if self.r.secret:
            detail = detail.replace(self.r.secret, '****')
        self.rows.append({'name': name, 'result': result, 'detail': detail})
        print('%-5s %-46s %s' % (result, name, detail), flush=True)

    def check(self, name, fn):
        start = time.time()
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:300])
        self.add(name, None if ok is None else ('PASS' if ok else 'FAIL'), '[%.0fs] %s' % (time.time() - start, detail))
        return ok is True

    # ------------------------------------------------------------------ 界面部分
    def image_ready(self):
        r = self.r.run('image', 'inspect', '--format', '{{.Id}}', IMAGE, timeout=60)
        return r.returncode == 0

    def browser(self, ops, page_id=''):
        """在一次性容器里运行 frontend_real_ops.mjs；返回它的判定结果（没有跑起来时返回 None）"""
        a = self.a
        # docker run 的选项（挂载等）都要放在镜像名前面，镜像名后面的是交给容器的命令
        mounts = ['-v', a.pw_dir + ':/work:ro', '-v', HERE + ':/tests:ro', '-v', a.shots_dir + ':/out']
        script_args = ['--base', a.control.rstrip('/'), '--app-dev', a.app_dev.rstrip('/'), '--out', '/out', '--ops', ','.join(ops), '--task-timeout', str(a.task_timeout)]
        if a.dist:      # 部署前试跑：挂入本地的控制台前端构建产物
            mounts += ['-v', a.dist + ':/dist:ro']
            script_args += ['--dist', '/dist']
        if page_id:
            script_args += ['--visual-page', page_id]
        args = (['run', '--rm', '--network', 'host', '--user', '%d:%d' % (os.getuid(), os.getegid()),
                 '-e', 'HOME=/tmp', '-e', 'SHOT_USER', '-e', 'SHOT_PASS', '-e', 'PLAYWRIGHT_BROWSERS_PATH=/ms-playwright',
                 '--memory', '1200m', '--shm-size', '256m'] + mounts
                + ['-w', '/work', '--entrypoint', 'node', IMAGE, '--no-warnings', '/tests/frontend_real_ops.mjs'] + script_args)
        # 登录账号和密码只通过环境变量交给容器里的浏览器，不打印、不写文件
        saved = {k: os.environ.get(k) for k in ('SHOT_USER', 'SHOT_PASS')}
        os.environ['SHOT_USER'], os.environ['SHOT_PASS'] = self.r.user, self.r.password
        try:
            limit = a.task_timeout * (3 + len(ops)) + 900
            r = self.r.dk.run(*args, timeout=limit)
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        text = r.stdout.decode('utf-8', 'replace')
        if self.r.secret:
            text = text.replace(self.r.secret, '****')
        for line in text.split('\n'):
            if line.startswith(('PASS', 'FAIL', 'SKIP')):
                parts = line.split(None, 2)
                self.out.append(parts[2] if len(parts) > 2 else '')
        result = os.path.join(a.shots_dir, 'real-ops.json')
        if r.returncode not in (0, 1) or not os.path.exists(result):
            err = r.stderr.decode('utf-8', 'replace').strip().split('\n')[-1][:200] if r.stderr else ''
            return None, '浏览器脚本没有跑完（退出码 %s）%s' % (r.returncode, '：' + err if err else '')
        with open(result, encoding='utf-8') as f:
            return json.load(f), ''

    def adopt(self, data):
        for cid in (data.get('ids') or {}).values():
            if cid:
                self.reported.add(cid)
        for row in data.get('rows', []):
            self.add('界面/' + row['name'], row['result'], row.get('detail', ''))

    # ------------------------------------------------------------------ 可视化编辑用的临时页面
    DIR, ROUTE = t05.VISUAL_DIR, t05.VISUAL_ROUTE

    def visual_setup(self):
        r = self.r
        page_id = str(uuid.uuid4())
        r.as_app_owner('sh', '-c', 'mkdir -p /app/frontend/src/views/%s && cat > /app/frontend/src/views/%s/index.vue' % (self.DIR, self.DIR),
                       input_bytes=t05.VISUAL_PAGE_VUE.encode(), timeout=60)
        r.as_app_owner('node', '-e', t05.ROUTE_ADD_JS, timeout=60)
        if 'added' not in r.page_db('add', page_id, self.ROUTE):
            raise RuntimeError('临时页面的记录没有写入')
        time.sleep(3)                                   # 等 Vite 开发服务器认出新页面
        return page_id

    # 界面上提交可视化编辑时，控制台会自动新建一个对话来执行这次修改：标题以“【可视化编辑】”开头，里面带着被修改的页面。
    # 标题会被截短，所以页面名和路由任选其一能对上就算；再加上“测试开始时不存在”和“这次运行期间建的”两个条件
    VIS_TITLE, VIS_MARKS = '【可视化编辑】', ('TASK-05 临时测试页', t05.VISUAL_ROUTE[:12])

    def visual_convs(self, t0):
        """这次运行里由可视化编辑自动新建的对话（测试开始时不存在、标题带可视化编辑和临时页面的标记、建于这次运行期间）"""
        r = self.r
        convs = r.J(r.c.get('/api/conversations/list?archived=all&limit=500', timeout=60)).get('data') or []
        since = time.strftime('%Y-%m-%dT%H:%M', time.gmtime(t0 - 60))
        return [c for c in convs if c['id'] not in self.before[0] and (c.get('title') or '').startswith(self.VIS_TITLE)
                and any(m in (c.get('title') or '') for m in self.VIS_MARKS) and str(c.get('created_at', '')) >= since]

    def visual_cleanup(self, head0):
        r = self.r
        r.app_git('git checkout -q %s -- frontend/src/router/index.js 2>/dev/null; chown 1001:1001 frontend/src/router/index.js 2>/dev/null; true' % head0)
        r.as_app_owner('node', '-e', t05.ROUTE_DEL_JS, timeout=60)
        r.app_git('git add -A >/dev/null 2>&1; git commit -q -m "chore: 移除 TASK-06 可视化编辑界面测试页" >/dev/null 2>&1; true')

    def visual_verify(self, page_id, head0, t0):
        r = self.r
        src = r.sh('cat /app/frontend/src/views/%s/index.vue 2>/dev/null' % self.DIR, container=r.app)[1]
        served = r.dev_module()
        changed = [x for x in r.app_git('git diff --name-only %s HEAD 2>/dev/null; git status --porcelain | cut -c4-' % head0).split('\n') if x]
        others = [x for x in changed if self.DIR not in x and 'router/index.js' not in x]
        mine = self.visual_convs(t0)
        for c in mine:
            r.delete_conv(c['id'])
        r.page_db('del', page_id, self.ROUTE)
        self.visual_cleanup(head0)
        left = r.sh('ls -d /app/app/frontend/src/views/%s 2>/dev/null | wc -l; grep -c %s /app/app/frontend/src/router/index.js' % (self.DIR, self.DIR))[1].split()
        tree = r.app_git('git diff --stat %s HEAD | wc -l' % head0)
        checks = {
            '真实模型改了临时页面的代码（按钮文字变了、背景是蓝色）': '已被可视化编辑' in src and re.search(r'background[^;\n]*(blue|#00f\b|#0000ff|#2563eb|#3b82f6|#1d4ed8|rgb\(\s*0,\s*0)', src, re.I) is not None,
            'Vite 开发服务器已经在提供新的代码（热更新）': '已被可视化编辑' in served,
            '只动了这一个页面（及路由登记）': not others,
            '临时页面已清理（页面记录、文件、路由），其余代码与测试前一致': left == ['0', '0'] and tree == '0',
        }
        failed = [k for k, v in checks.items() if not v]
        detail = '；'.join(k for k, v in checks.items() if v) if not failed else '没通过：' + '、'.join(failed)
        return (not failed), detail + '（改动涉及：%s；这次修改建的对话删除 %d 个）' % (t05.brief(changed, 160), len(mine))

    # ------------------------------------------------------------------ 清理与核对
    def state(self):
        r = self.r
        return {
            'conversations': r.J(r.c.get('/api/conversations/list?archived=all&limit=500', timeout=60)).get('total'),
            'pages': len(r.J(r.c.get('/api/pages', timeout=60)).get('data') or []),
            'projects': len(r.J(r.c.get('/api/app-projects', timeout=60)).get('data') or []),
            'tasks': r.J(r.c.get('/api/tasks?status=all&limit=1', timeout=60)).get('total'),
            'probe': r.sh('ls %s 2>/dev/null | wc -l' % PROBE_FILE, container=r.app)[1].strip(),
            'status': r.app_git('git status --porcelain'),
            'head': r.app_head(),
            'commits': r.app_git('git rev-list --count HEAD'),
        }

    def snapshot_ids(self):
        """测试开始时已有的对话、项目，以及每个已有对话的消息条数（结束后逐个核对：已有的对话一条消息都不能多、不能少）"""
        r = self.r
        convs = r.J(r.c.get('/api/conversations/list?archived=all&limit=500', timeout=60)).get('data') or []
        msgs = {}
        for c in convs:
            rows = r.J(r.c.get('/api/conversations/%s/messages' % c['id'], timeout=120)).get('data') or []
            msgs[c['id']] = len([m for m in rows if (m or {}).get('conversation_id', c['id']) == c['id']])
        return (set(c['id'] for c in convs), set(p['id'] for p in (r.J(r.c.get('/api/app-projects', timeout=60)).get('data') or [])), msgs)

    def leftovers(self, page_id='', t0=0):
        """清理界面测试留下的对话和项目。只删“测试开始时还不存在、标题（名称）带 t06-ui- 标记”的那几条。
        测试前就有的对话和项目一律不动——浏览器脚本报上来的 ID 也不据此删除（它可能认错：第一次试跑时就把一条已有对话当成测试对话报了上来）。"""
        r = self.r
        convs = r.J(r.c.get('/api/conversations/list?archived=all&limit=500', timeout=60)).get('data') or []
        bad = [c for c in convs if c['id'] not in self.before[0] and (c.get('title') or '').startswith('t06-ui-')]
        if page_id:                       # 可视化编辑那一步正常走完时已经在收尾里删过了；这里是它没走到收尾时的兜底
            seen = set(c['id'] for c in bad)
            bad += [c for c in self.visual_convs(t0 or time.time()) if c['id'] not in seen]
        for c in bad:
            r.delete_conv(c['id'])
        projs = r.J(r.c.get('/api/app-projects', timeout=60)).get('data') or []
        badp = [p for p in projs if p['id'] not in self.before[1] and (p.get('name') or '').startswith('t06-ui-')]
        for p in badp:
            r.c.request('DELETE', '/api/app-projects/%s' % p['id'], timeout=60)
        self.new_ids = [c['id'] for c in bad] + [p['id'] for p in badp]
        # 浏览器脚本报上来的对话 ID 是测试前就有的：它认错了。不删，记下来
        self.misreported = sorted(c['id'] for c in convs if c['id'] in self.before[0] and c['id'] in self.reported)
        return len(bad), len(badp)

    def untouched(self):
        """测试前就有的每个对话：还在，消息条数与测试前相同，标题也没有被改"""
        r = self.r
        convs = {c['id']: c for c in (r.J(r.c.get('/api/conversations/list?archived=all&limit=500', timeout=60)).get('data') or [])}
        changed = []
        for cid, n in self.before[2].items():
            c = convs.get(cid)
            if not c:
                changed.append('%s 已不存在' % cid[:8])
                continue
            rows = r.J(r.c.get('/api/conversations/%s/messages' % cid, timeout=120)).get('data') or []
            if len([m for m in rows if (m or {}).get('conversation_id', cid) == cid]) != n:
                changed.append('%s 消息数 %d → %d' % (cid[:8], n, len(rows)))
        return changed

    # ------------------------------------------------------------------ 主流程
    def main(self):
        a, r = self.a, self.r
        if r.c.post('/api/auth/login', {'username': r.user, 'password': r.password}, use_cookies=False).status != 200:
            print('登录失败')
            return 2
        r.load_secret()
        if not os.path.isdir(os.path.join(a.pw_dir, 'node_modules', 'playwright-core')):
            print('没有找到 playwright-core：%s' % a.pw_dir)
            return 2
        os.makedirs(a.shots_dir, exist_ok=True)
        skip = set(x.strip() for x in a.skip.split(',') if x.strip())
        ops = [x for x in OPS_ALL if x not in skip]
        print('== TASK-06 真实环境界面测试 [%s] %s ==' % (a.label, a.control), flush=True)
        before = self.state()
        if before['probe'] != '0':
            self.add('准备/没有残留的探测文件', 'FAIL', '%s 还在应用容器里（上一次测试没有清理干净），没有继续' % PROBE_FILE)
            return 1
        self.before = self.snapshot_ids()          # 测试开始时已有的对话和项目：之后无论发生什么都不删它们
        self.misreported = []
        self.add('准备/开始前的数据', 'PASS', '对话 %s、应用 %s、项目 %s、任务记录 %s；应用仓库 %s 个提交' % (before['conversations'], before['pages'], before['projects'], before['tasks'], before['commits']))
        page_id, head0, t0, data = '', '', 0, None
        try:
            head0 = r.app_head() if 'visual' in ops else ''
            if not self.image_ready():
                for name in ops:
                    self.add('界面/%s' % name, 'SKIP', '没有 Playwright 镜像 %s，界面部分未执行' % IMAGE)
            else:
                data, err = self.browser([x for x in ops if x != 'visual'], page_id='')
                if data is None:
                    self.add('界面/浏览器脚本', 'FAIL', err)
                else:
                    self.adopt(data)
                    self.add('界面/浏览器脚本正常结束', 'PASS', '通过 %d、失败 %d、跳过 %d，用时 %d 秒；截图在 %s' % (data.get('pass', 0), data.get('fail', 0), data.get('skip', 0), data.get('seconds', 0), a.shots_dir))
                if 'visual' in ops:
                    # 临时页面到这一步才建：前面“发布”那一步构建的是干净的代码，不带着测试页面
                    page_id = self.visual_setup()
                    t0 = time.time()
                    data, err = self.browser(['visual'], page_id=page_id)
                    if data is None:
                        self.add('界面/可视化编辑', 'FAIL', err)
                    else:
                        self.adopt(data)
        finally:
            if page_id:
                try:
                    self.check('可视化编辑/代码、热更新与清理', lambda: self.visual_verify(page_id, head0, t0 or time.time()))
                except Exception as e:  # noqa: BLE001
                    self.add('可视化编辑/代码、热更新与清理', 'FAIL', '异常 %s: %s' % (type(e).__name__, str(e)[:200]))
                    self.visual_cleanup(head0)
            # 探测文件：只删这一个路径（界面测试通过上传接口写进应用容器根目录的，属主是 root）
            r.sh('rm -f %s' % PROBE_FILE, container=r.app, timeout=60)
            n1, n2 = self.leftovers(page_id, t0)
            self.add('清理/删除界面测试自己建的对话和项目', 'PASS' if not self.misreported else 'FAIL',
                     '对话 %d 个、项目 %d 个（都是测试开始时没有、带测试标记的：界面测试建的以 t06-ui- 开头，可视化编辑自动建的在标题里带着临时页面）；测试前就有的对话和项目一个都没动' % (n1, n2)
                     + ('；浏览器脚本把已有对话 %s 当成了测试对话（没有删它）' % ', '.join(x[:8] for x in self.misreported) if self.misreported else ''))

        def final():
            after = self.state()
            touched = self.untouched()
            checks = {
                '探测文件已删除': after['probe'] == '0',
                '测试前就有的对话都在，消息条数没有变化': not touched,
                '对话数回到测试前': after['conversations'] == before['conversations'],
                '应用数与测试前相同': after['pages'] == before['pages'],
                '项目数回到测试前': after['projects'] == before['projects'],
                '任务记录数回到测试前': after['tasks'] == before['tasks'],
                '应用仓库的工作区与测试前一致': after['status'] == before['status'],
            }
            failed = [k for k, v in checks.items() if not v]
            detail = '；'.join('%s=%s' % (k, '是' if v else '否') for k, v in checks.items())
            if touched:
                detail += '；发生变化的已有对话：' + '、'.join(touched)
            detail += '；应用仓库提交数 %s → %s%s' % (before['commits'], after['commits'], '（可视化编辑的清理提交）' if 'visual' in ops and page_id else '')
            return (not failed), detail if not failed else '没通过：' + '、'.join(failed) + '；' + detail
        self.check('收尾/测试数据已清理，没有改动已有的数据', final)
        leak = self.out + [x.get('detail', '') for x in self.rows]
        text = '\n'.join(leak)
        try:
            with open(os.path.join(a.shots_dir, 'real-ops.json'), encoding='utf-8') as f:
                text += '\n' + f.read()
        except OSError:
            pass
        self.add('收尾/密钥没有出现在任何输出里', None if not r.secret else ('PASS' if r.secret not in text else 'FAIL'), '已核对' if r.secret else '没有读取到密钥，未核对')
        n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
        for row in self.rows:
            n[row['result']] += 1
        print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
        if a.json:
            with open(a.json, 'w', encoding='utf-8') as f:
                json.dump({'label': a.label, 'rows': self.rows, 'summary': n}, f, ensure_ascii=False, indent=1)
        return n['FAIL']


def main():
    ap = argparse.ArgumentParser(description='TASK-06 真实环境界面测试（真实浏览器、真实模型）')
    ap.add_argument('--label', default='部署后')
    ap.add_argument('--control', default='http://127.0.0.1:42617')
    ap.add_argument('--app-dev', default='http://127.0.0.1:53781')
    ap.add_argument('--app-prod', default='http://127.0.0.1:53780')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--control-container', default=t05.st.CONTROL_CONTAINER)
    ap.add_argument('--app-container', default=t05.st.APP_CONTAINER)
    ap.add_argument('--app-prod-container', default='digital-avatar-app-prod')
    ap.add_argument('--timeout', type=int, default=60)
    ap.add_argument('--task-timeout', type=int, default=420, help='等一个真实模型任务结束的最长秒数')
    ap.add_argument('--skip', default='', help='跳过的部分（files terminal chat project model publish visual，逗号分隔）')
    ap.add_argument('--pw-dir', default=os.path.join(HERE, '..', '.run', 'pw'), help='放着 playwright-core 的目录')
    ap.add_argument('--shots-dir', default=os.path.join(HERE, '..', '.run', 'shots', 'task06-ui-real'), help='截图与结果输出目录')
    ap.add_argument('--dist', default='', help='部署前试跑：用这个目录里的控制台前端构建产物代替服务器上的前端')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    a.pw_dir, a.shots_dir = os.path.abspath(a.pw_dir), os.path.abspath(a.shots_dir)
    a.dist = os.path.abspath(a.dist) if a.dist else ''
    return Ui(a).main()


if __name__ == '__main__':
    sys.exit(main())
