#!/usr/bin/env python3
"""全新安装功能验证：对一个刚装好、还没有任何数据的 DevForge 实例，按“新用户第一次使用”的顺序走一遍。

  登录 → 确认是干净的初始状态、品牌是 DevForge → 配置模型并测试连接（接口 + 真实 CLI）
  → 创建项目和会话 → 执行一次真实的 AI 开发任务 → DEV 环境能看到新页面 → 发布到 PROD
  → 修改已有页面（必须生成新版本）→ 再新增一个页面 → 回退（被修改的文件复原、之后新增的文件移除、应用登记同步撤销）
  → 再回退到恢复点（代码和登记都回来）→ 应用代码的提交作者是 DevForge Bot
  可选（各多一次真实模型调用）：--with-delete-task 再让 AI 删除一个页面（生成版本），回退后文件回来、代码目录里不多出文件
  （AI 删掉页面代码之后，控制台里的登记不会自动撤销：它没有撤销登记的途径，这一项记成 WARN，KNOWN-ISSUES 第 101 项）；
  --with-no-change-task 再让 AI 做一次不改代码的任务（不生成版本）；
  --with-second-project 再在另一个项目里让 AI 新增一个页面（版本记录记下它所属的项目；另一个项目的代码和登记不受影响；
  回退的影响范围如实写明是整个代码仓库——现在不支持只回退单个项目，这一项记成 WARN，不计入退出码）

结果标注：PASS 通过；FAIL 失败（退出码计入）；WARN 与预期不同、但原因是产品已有的行为（不计入，报告里要写明）；INFO 只记录事实；
BLOCKED 前置的步骤没有通过、这一项没有执行（计入退出码）。模型不可用（欠费、限流等）时，依赖 AI 的检查会标成 BLOCKED 并带上失败原因。

用法（在仓库根目录；<实例目录> 是这套实例安装时所在的目录，用它自己的 .env 登录）：
  DEVFORGE_TEST_API_KEY=<模型的 API Key> python3 -I -B deploy/tests/fresh_install_test.py \\
      --control http://127.0.0.1:42717 --dev http://127.0.0.1:53881 --prod http://127.0.0.1:53880 \\
      --env-file <实例目录>/.env --base-url https://open.bigmodel.cn/api/anthropic --model glm-5.3-flash \\
      --control-container t09-control --app-container t09-app-dev

模型密钥只从环境变量 DEVFORGE_TEST_API_KEY 读取，只在内存里使用，不输出、不落盘。
输出只有判定、计数与耗时；会调用三次真实模型（每加一个可选项多一次），另有两次连接测试（接口一次、CLI 一次）。退出码 = 失败数。
"""
import argparse
import importlib.util
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test_fresh', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, Docker, load_env = st.Client, st.WebSocket, st.Docker, st.load_env

ROUTE = '/hello-devforge'
ROUTE2 = '/hello-devforge-2'
ROUTE_B = '/hello-project-b'         # 第二个项目里的页面
TEXT_PAGE_B = 'Hello Project B'      # 第二个项目页面上的文字（与前面的文字不能互为子串）
TEXT_V1 = 'Hello DevForge'          # 第一个页面最初的样子
TEXT_V2 = 'Goodbye DevForge'        # 让 AI 把第一个页面改成的样子（与 TEXT_V1 不能互为子串，否则分不清是否复原）
TEXT_PAGE2 = 'Second DevForge Page'  # 第二个页面上的文字


def main():
    ap = argparse.ArgumentParser(description='全新安装功能验证')
    ap.add_argument('--label', default='全新安装')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--dev', default='', help='开发环境地址')
    ap.add_argument('--prod', default='', help='生产环境地址')
    ap.add_argument('--env-file', required=True, help='这套实例的 .env（读取管理员账号）')
    ap.add_argument('--base-url', required=True, help='模型服务地址（Anthropic 兼容接口）')
    ap.add_argument('--model', required=True, help='模型名称')
    ap.add_argument('--control-container', default='', help='控制容器名（用来读应用代码仓库）')
    ap.add_argument('--app-container', default='', help='应用(开发)容器名')
    ap.add_argument('--docker-wrapper', default=os.path.join(HERE, '..', 'bin', 'dkr'))
    ap.add_argument('--timeout', type=int, default=300, help='等待一次 AI 任务完成的最长秒数')
    ap.add_argument('--with-no-change-task', action='store_true', help='再让 AI 做一次不需要改代码的任务，核对它不生成版本（多一次真实模型调用）')
    ap.add_argument('--with-delete-task', action='store_true', help='再让 AI 删除一个页面（多一次真实模型调用），核对它生成版本、回退后文件回来、不多出文件；'
                                                               '控制台里的登记不会自动撤销（已知限制），记成 WARN')
    ap.add_argument('--with-second-project', action='store_true', help='再在另一个项目里让 AI 新增一个页面（多一次真实模型调用），核对版本记录的项目归属')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    env = load_env(a.env_file)
    api_key = os.environ.get('DEVFORGE_TEST_API_KEY', '')
    dk = Docker(a.docker_wrapper)
    rows = []

    def check(name, fn):
        """fn 返回 (是否通过, 说明)，或者 (结果标注, 说明)，标注为 PASS / FAIL / WARN / INFO。
        WARN：与预期不同，但原因是产品已有的行为（不是这次安装的问题），退出码不计入；INFO：只记录事实；
        BLOCKED：前置的步骤没有通过，这一项没有执行（计入退出码，不能当成通过）"""
        t0 = time.time()
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:200])
        result = ok if ok in ('PASS', 'FAIL', 'WARN', 'INFO', 'BLOCKED') else ('PASS' if ok else 'FAIL')
        rows.append({'name': name, 'result': result, 'detail': detail})
        print('%-7s %-34s [%3.0fs] %s' % (result, name, time.time() - t0, detail), flush=True)
        return result == 'PASS'

    def gated(condition, why, fn):
        """前置条件不满足时返回一个“标成 BLOCKED”的检查，不执行 fn。前置步骤失败后继续跑，只会得到一串没有意义的失败，
        还会白等几个 AI 任务（每次最长 --timeout 秒）"""
        return fn if condition else (lambda: ('BLOCKED', '没有执行：' + why))

    def redact(text):
        import re
        return re.sub(r'[A-Za-z0-9_\-]{32,}', '<…>', str(text or ''))

    def J(r):
        try:
            return r.json()
        except ValueError:
            return {}

    c = Client(a.control, timeout=30)
    print('== 全新安装功能验证 [%s] %s ==' % (a.label, a.control), flush=True)

    def git(*args):
        r = dk.run('exec', a.control_container, 'git', '-c', 'safe.directory=/app/app', '-C', '/app/app', *args, timeout=60)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip()

    # ---------------------------------------------------------------- 登录与初始状态
    def login():
        r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
        return r.status == 200, '管理员登录 -> HTTP %s' % r.status
    logged = check('登录/用安装时设置的管理员账号', login)
    if not logged:
        print('\nRESULT 中止：无法登录'); return 1

    def fresh():
        convs = J(c.get('/api/conversations/list?archived=all&limit=1')).get('total')
        projects = len(J(c.get('/api/app-projects')).get('data') or [])
        profiles = len(J(c.get('/api/model-profiles')).get('data') or [])
        ok = convs == 0 and projects == 0 and profiles == 0
        return ok, '会话 %s 个、项目 %s 个、模型配置 %s 个（都应为 0）' % (convs, projects, profiles)
    check('初始状态/没有任何会话、项目、模型配置', fresh)

    def brand():
        home = Client(a.control).get('/', use_cookies=False)
        title = home.body.decode('utf-8', 'replace')
        name = str(J(Client(a.control).get('/manifest.json', use_cookies=False)).get('name') or '')
        bad = [w for w in ('数字分身', 'Digital Avatar', 'Self-System') if w in title or w in name]
        import re
        m = re.search(r'<title>(.*?)</title>', title)
        ok = 'DevForge' in (m.group(1) if m else '') and 'DevForge' in name and not bad
        return ok, '控制台标题「%s」、PWA 名称「%s」；旧品牌残留：%s' % (m.group(1) if m else '未找到', name or '未找到', bad or '无')
    check('品牌/控制台标题与 PWA 名称是 DevForge', brand)

    # ---------------------------------------------------------------- 模型
    if not api_key:
        check('模型/没有提供 DEVFORGE_TEST_API_KEY，后面与模型有关的检查没有执行', lambda: (False, '未执行'))
        print('\nRESULT 中止'); return 1
    state = {}

    def create_profile():
        r = c.post('/api/model-profiles', json_body={'name': '验收用模型', 'provider': 'anthropic', 'baseUrl': a.base_url, 'apiKey': api_key, 'model': a.model})
        d = J(r).get('data') or J(r).get('profile') or {}
        state['pid'] = d.get('id')
        return r.status == 200 and bool(state['pid']), '新增模型配置 -> HTTP %s%s' % (r.status, '' if state['pid'] else '（' + str(J(r).get('error'))[:80] + '）')
    has_profile = check('模型/新增一份模型配置', create_profile)
    api_ok = cli_ok = False
    if has_profile:
        def make_default():
            r = c.post('/api/model-profiles/%s/default' % state['pid'], json_body={})
            me = J(c.get('/api/model-profiles'))
            return r.status == 200 and me.get('defaultId') == state['pid'], '设为默认 -> HTTP %s；默认配置=%s' % (r.status, me.get('defaultId') == state['pid'])
        make_default()

        def test_api():
            r = c.post('/api/model-profiles/%s/test-api' % state['pid'], json_body={}, timeout=60)
            d = J(r).get('data') or {}
            return r.status == 200 and d.get('ok') is True, '接口连接测试 -> HTTP %s；%s；%s ms' % (r.status, d.get('category'), d.get('latencyMs'))
        api_ok = check('模型/接口连接测试通过', test_api)

        def test_cli():
            r = c.post('/api/model-profiles/%s/test-cli' % state['pid'], json_body={}, timeout=180)      # CLI 测试最长约 1 分钟
            d = J(r).get('data') or {}
            return r.status == 200 and d.get('ok') is True, 'Claude Code CLI 真实调用 -> HTTP %s；%s；%s s' % (r.status, d.get('category'), round((d.get('latencyMs') or 0) / 1000, 1))
        cli_ok = check('模型/Claude Code CLI 按这份配置完成一次真实调用', gated(api_ok, '接口连接测试没有通过', test_cli))
    # 模型不可用（欠费、限流、密钥无效、网络不通……）时，AI 任务不可能成功：后面依赖 AI 的检查一律标成 BLOCKED，不再发起
    state['model_ok'] = bool(has_profile and api_ok and cli_ok)

    # ---------------------------------------------------------------- 项目、会话、AI 任务
    def create_project():
        r = c.post('/api/app-projects', json_body={'name': '验收项目', 'description': '全新安装验证'})
        d = J(r).get('data') or {}
        state['project'] = d.get('id')
        return r.status == 200 and bool(state['project']), '新建项目 -> HTTP %s' % r.status
    check('项目/创建项目', create_project)

    def create_conversation():
        r = c.post('/api/conversations', json_body={'title': 'fresh-install-1', 'appProjectId': state.get('project')})
        d = J(r).get('data') or {}
        state['conv'] = d.get('id')
        return r.status == 200 and bool(state['conv']), '在项目里新建会话 -> HTTP %s' % r.status
    check('会话/在项目下创建会话', create_conversation)

    ws = None

    def run_task(text, title):
        """新建会话发一条消息并等到结束。返回 (是否成功, 说明)"""
        r = c.post('/api/conversations', json_body={'title': title, 'appProjectId': state.get('project')})
        conv = (J(r).get('data') or {}).get('id')
        if not conv:
            return False, '新建会话失败'
        nonlocal ws
        if ws is None:
            ws = WebSocket(a.control.replace('https://', 'wss://').replace('http://', 'ws://') + '/',
                           cookie='; '.join('%s=%s' % kv for kv in c.cookies.items()), origin=a.control, timeout=30)
            ws.connect()
            ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        r = c.post('/api/conversations/%s/messages' % conv, json_body={'content': text})
        types, t0, why = [], time.time(), ''
        while time.time() - t0 < a.timeout:
            _, payload = ws.recv_message(timeout=max(1, a.timeout - (time.time() - t0)))
            o = json.loads(payload.decode('utf-8', 'replace'))
            if o.get('conversationId') != conv:
                continue
            if o.get('type') not in types or o.get('type') in ('completed', 'error'):
                types.append(o.get('type'))
            if o.get('type') == 'error':      # 失败原因（例如模型服务返回的限流 / 欠费 / 超时），去掉可能的长标识符
                why = '；'.join(str(o.get(k)) for k in ('message', 'error', 'reason', 'content') if o.get(k))
            if o.get('type') in ('completed', 'error'):
                break
        if not types:
            why = why or '%.0f 秒内没有收到这个会话的任何事件' % (time.time() - t0)
        msgs = J(c.get('/api/conversations/%s/messages' % conv)).get('data') or []
        reply = next((m.get('content') or '' for m in msgs if m.get('role') == 'assistant'), '')
        # 助手的回复里也可能带着失败说明（例如系统提示“任务失败”）
        note = next((m.get('content') or '' for m in msgs if m.get('role') not in ('user', 'assistant')), '')
        return r.status == 200 and 'completed' in types and 'error' not in types, \
            'POST -> %s；事件：%s；%.0f s 完成；助手回复 %d 字' % (r.status, ' → '.join(dict.fromkeys(types)), time.time() - t0, len(reply)) \
            + ('；失败原因：%s' % redact(why or note)[:200] if 'error' in types or 'completed' not in types else '')

    def task_one():
        ok, detail = run_task(
            '这是一个全新安装后的验证任务。请在这个应用里新增一个页面：路由 %s，页面正中显示一行文字“%s”（大号字号即可），'
            '并把它登记为应用页面。不要改动其他页面，不需要安装新的依赖，也不要运行耗时很长的命令。' % (ROUTE, TEXT_V1), 'fresh-install-2')
        return ok, detail
    task_ok = check('AI 任务/描述需求后 AI 生成了新页面', gated(state['model_ok'], '模型连接测试没有通过，AI 任务不会成功', task_one))

    def source_has(text):
        """代码目录里有没有这段文字。按磁盘上的文件找（不限于受版本管理的文件）：回退之后如果多出来一个不在版本管理里的文件，
        只看受版本管理的文件是发现不了的"""
        if not a.control_container:
            return None
        r = dk.run('exec', a.control_container, 'grep', '-rlF', '--', text, '/app/app/frontend/src', timeout=60)
        return r.returncode == 0

    def page_registered():
        routes = [p.get('route_path') for p in (J(c.get('/api/pages')).get('data') or [])]
        state['registered'] = ROUTE in routes
        return ROUTE in routes, '应用页面里有 %s=%s（共 %s 个页面）' % (ROUTE, ROUTE in routes, len(routes))
    check('AI 任务/新页面已登记到应用列表', gated(task_ok, 'AI 任务没有完成', page_registered))

    def dev_code():
        if not a.control_container:
            return False, '没有提供 --control-container'
        state['in_code'] = bool(source_has(TEXT_V1))
        return state['in_code'], '应用代码里有页面文字“%s”=%s' % (TEXT_V1, state['in_code'])
    check('DEV/AI 写出的代码在应用代码卷里', gated(task_ok, 'AI 任务没有完成', dev_code))
    # 页面确实生成了 = 登记了，并且代码在。下面的“能打开”必须以它为前提：
    # 应用的 SPA 兜底对任何路径都返回 200，单看状态码的话，页面不存在也会“能打开”
    state['page_ready'] = bool(task_ok and state.get('registered') and state.get('in_code'))

    def dev_page():
        if not a.dev:
            return False, '没有提供 --dev'
        r = Client(a.dev).get(ROUTE, use_cookies=False)
        return r.status == 200 and 'text/html' in r.header('content-type'), '开发环境 %s -> HTTP %s（页面已生成；SPA 兜底会让任何路径都返回 200，所以这一项以上面两项为前提）' % (ROUTE, r.status)
    check('DEV/新页面在开发环境可以打开', gated(state['page_ready'], '页面没有生成（未登记或代码不在）', dev_page))

    # ---------------------------------------------------------------- 发布
    def publish():
        if not a.prod:
            return False, '没有提供 --prod'
        r = c.post('/api/publish', json_body={})
        if r.status not in (200, 201):
            return False, 'POST /api/publish -> %s %s' % (r.status, str(J(r).get('error'))[:80])
        t0 = time.time()
        while time.time() - t0 < a.timeout:
            d = J(c.get('/api/publish/status')).get('data') or {}
            latest = d.get('latest') or {}
            if not d.get('publishing') and latest and latest.get('status') != 'building':
                break
            time.sleep(3)
        page = Client(a.prod).get(ROUTE, use_cookies=False)
        return latest.get('status') == 'success' and page.status == 200, \
            '发布状态 %s（%.0f s）；生产环境 %s -> HTTP %s' % (latest.get('status'), time.time() - t0, ROUTE, page.status)
    check('发布/发布到生产环境成功，生产环境能打开新页面', gated(state['page_ready'], '页面没有生成，发布成功也说明不了问题', publish))

    def records():
        total = J(c.get('/api/publish/records')).get('total')
        return bool(total), '发布记录 %s 条' % total
    check('发布/有发布记录', gated(state['page_ready'], '没有执行发布', records))

    # ---------------------------------------------------------------- 版本与回退
    if a.control_container:
        _, before = git('rev-list', '--count', 'HEAD')
        _, head_v1 = git('rev-parse', 'HEAD')
    else:
        before, head_v1 = '0', ''
    state['head_v1'] = head_v1

    def task_two():
        ok, detail = run_task('请把 %s 页面上的文字“%s”改成“%s”，其他都不要动。' % (ROUTE, TEXT_V1, TEXT_V2), 'fresh-install-3')
        return ok, detail
    t2 = check('版本/再让 AI 修改一次已有页面', gated(state['page_ready'], '第一个页面没有生成，没有可修改的页面', task_two))

    def commit_after_edit():
        if not a.control_container:
            return False, '没有提供 --control-container'
        _, count = git('rev-list', '--count', 'HEAD')
        _, author = git('log', '-1', '--format=%an')
        _, subject = git('log', '-1', '--format=%s')
        _, dirty = git('status', '--porcelain')
        files = [l for l in dirty.split('\n') if l.strip()]
        ok = int(count or 0) > int(before) and author == 'DevForge Bot' and subject.startswith('feat:') and not files
        return ok, '提交数 %s → %s；最新提交的作者 %s；说明“%s…”；工作区未提交的文件 %s 个' % (before, count, author, (subject or '')[:24], len(files))
    check('版本/修改已有页面后自动生成新版本，改动不留在工作区', gated(t2, '修改页面的 AI 任务没有完成', commit_after_edit))

    def task_three():
        ok, detail = run_task(
            '请在这个应用里再新增一个页面：路由 %s，页面正中显示一行文字“%s”（大号字号即可），并把它登记为应用页面。'
            '不要改动其他页面，不需要安装新的依赖，也不要运行耗时很长的命令。' % (ROUTE2, TEXT_PAGE2), 'fresh-install-4')
        return ok, detail
    t3 = check('版本/再让 AI 新增一个页面', gated(state['page_ready'], '第一个页面没有生成', task_three))

    def commit_after_add():
        if not a.control_container:
            return False, '没有提供 --control-container'
        _, count = git('rev-list', '--count', 'HEAD')
        _, author = git('log', '-1', '--format=%an')
        _, subject = git('log', '-1', '--format=%s')
        return int(count or 0) > int(before) + 1 and author == 'DevForge Bot' and subject.startswith('feat:'), \
            '提交数 %s → %s；最新提交的作者 %s；说明“%s…”' % (before, count, author, (subject or '')[:24])
    check('版本/新增页面后自动提交，提交作者是 DevForge Bot', gated(t3, '新增页面的 AI 任务没有完成', commit_after_add))

    def registered_routes():
        return [p.get('route_path') for p in (J(c.get('/api/pages')).get('data') or [])]

    def rollback_to(commit, label):
        """按界面的做法回退：先读影响范围（必须可以回退，并带回 token），再确认。返回 (HTTP 状态, 应答里的 data, 影响范围)"""
        plan = J(c.get('/api/git/rollback-plan?hash=%s' % commit)).get('data') or {}
        if not plan.get('ok'):
            return 0, {}, plan
        r = c.post('/api/git/checkout', json_body={'hash': commit, 'token': plan.get('token')})
        time.sleep(3)
        return r.status, (J(r).get('data') or {}), plan

    def checkout():
        if not state.get('head_v1'):
            return False, '没有可回退的版本'
        if not a.control_container:
            return False, '没有提供 --control-container'
        status, data, plan = rollback_to(state['head_v1'], '回退')
        _, subject = git('log', '-1', '--format=%s')
        back, kept = source_has(TEXT_V2), source_has(TEXT_V1)
        routes = registered_routes()
        # 回退之后：被修改的文件复原；之后新增的文件（第二个页面）移除；第二个页面的登记随之撤销；产生一个“Rollback to …”提交，并带回恢复点
        ok = status == 200 and data.get('success') is True and back is False and kept is True and source_has(TEXT_PAGE2) is False \
            and ROUTE2 not in routes and ROUTE in routes and (subject or '').startswith('Rollback to ') \
            and bool((data.get('restorePoint') or {}).get('commit'))
        state['restore_point'] = (data.get('restorePoint') or {}).get('commit')
        return ok, '回到新增第二个页面之前的那一版（%s）-> HTTP %s；影响范围：还原 %s 个、移除 %s 个文件、撤销 %s 个登记；回退后：被改过的页面文字已复原=%s、第二个页面的文字还在=%s、第二个页面的登记已撤销=%s、第一个页面仍登记=%s；最新提交“%s”；恢复点 %s' % (
            state['head_v1'][:7], status, (plan.get('will') or {}).get('restoreCount'), (plan.get('will') or {}).get('removeCount'),
            len((plan.get('will') or {}).get('unregister') or []), kept, source_has(TEXT_PAGE2), ROUTE2 not in routes, ROUTE in routes, (subject or '')[:30], state['restore_point'])
    t4 = check('版本/回退：被修改的文件复原、之后新增的文件移除、应用登记同步撤销', gated(t3, '没有第二个页面对应的版本可回退', checkout))

    def back_to_restore_point():
        point = state.get('restore_point')
        if not point:
            return False, '上一步没有带回恢复点'
        status, data, plan = rollback_to(point, '回到恢复点')
        _, subject = git('log', '-1', '--format=%s')
        routes = registered_routes()
        ok = status == 200 and data.get('success') is True and source_has(TEXT_V2) is True and source_has(TEXT_PAGE2) is True \
            and ROUTE2 in routes and (data.get('registrations') or {}).get('restored') == 1
        return ok, '回退到恢复点（%s）-> HTTP %s；补回登记 %s 个；回退后：改过的页面文字回来了=%s、第二个页面的文件回来了=%s、第二个页面的登记回来了=%s；最新提交“%s”' % (
            point[:7], status, (data.get('registrations') or {}).get('restored'), source_has(TEXT_V2), source_has(TEXT_PAGE2), ROUTE2 in routes, (subject or '')[:30])
    check('版本/回退之前自动留了恢复点：回到它，代码和应用登记都回来', gated(t4, '没有执行回退', back_to_restore_point))

    # ---- 可选：删除文件的任务也要生成版本；回退之后文件和登记都回来 ------------------------------------------------
    if a.with_delete_task:
        def delete_task():
            if not a.control_container:
                return False, '没有提供 --control-container'
            _, count0 = git('rev-list', '--count', 'HEAD')
            _, head0 = git('rev-parse', 'HEAD')
            state['head_before_delete'] = head0
            ok, detail = run_task('请删除应用里的页面 %s：删掉这个页面的文件，并取消它在应用页面里的登记。不要改动其他页面，'
                                  '不需要安装新的依赖，也不要运行耗时很长的命令。' % ROUTE2, 'fresh-install-6')
            if not ok:
                return False, detail
            _, count1 = git('rev-list', '--count', 'HEAD')
            gone, unregistered = source_has(TEXT_PAGE2) is False, ROUTE2 not in registered_routes()
            note = '%s；提交数 %s → %s；页面的文件还在=%s；登记还在=%s' % (detail[:60], count0, count1, source_has(TEXT_PAGE2), ROUTE2 in registered_routes())
            if not (int(count1 or 0) == int(count0 or 0) + 1 and gone):
                return False, note
            # 文件删掉了、版本也生成了：通过。登记还在，是产品已有的限制 —— AI 没有撤销登记的途径，它只能登记页面
            # （KNOWN-ISSUES 第 101 项）：记成 WARN，不计入失败；撤销登记可以在控制台里做，或者回退到删除之前的版本
            return ('PASS' if unregistered else 'WARN'), note
        check('版本/删除页面文件的 AI 任务也生成版本', gated(t4, '没有执行回退', delete_task))
        t5 = rows[-1]['result'] in ('PASS', 'WARN')      # 登记没有自动撤销时这一项是 WARN，后面的回退照常验证

        def rollback_after_delete():
            head = state.get('head_before_delete')
            if not head:
                return False, '上一步没有记下删除之前的提交'
            status, data, plan = rollback_to(head, '删除之后回退')
            _, subject = git('log', '-1', '--format=%s')
            routes = registered_routes()
            _, dirty = git('status', '--porcelain', '--untracked-files=all')
            ok = status == 200 and data.get('success') is True and source_has(TEXT_PAGE2) is True and ROUTE2 in routes \
                and (subject or '').startswith('Rollback to ') and not dirty
            return ok, ('回到删除之前的那一版（%s）-> HTTP %s；影响范围：还原 %s 个文件、移除 %s 个文件、补回 %s 个登记；回退后：被删的文件回来了=%s'
                        '（按磁盘上的文件找，不限于受版本管理的）、登记在=%s、代码目录里多出来的文件 %s 个；最新提交“%s”') % (
                head[:7], status, (plan.get('will') or {}).get('restoreCount'), (plan.get('will') or {}).get('removeCount'),
                len((plan.get('will') or {}).get('restorePages') or []), source_has(TEXT_PAGE2), ROUTE2 in routes,
                len([x for x in (dirty or '').splitlines() if x.strip()]), (subject or '')[:30])
        check('版本/回退：被删除的文件复原、应用登记与代码对得上、不多出文件', gated(t5, '删除页面的 AI 任务没有完成', rollback_after_delete))

    # ---- 可选：另一个项目里的任务：版本记录记下它所属的项目；回退范围是整个代码仓库（如实记成 WARN） ----------------------
    if a.with_second_project:
        def project_b_task():
            r = c.post('/api/app-projects', json_body={'name': '验收项目 B', 'description': '版本归属验证'})
            pid = (J(r).get('data') or {}).get('id')
            if r.status != 200 or not pid:
                return False, '新建项目 B -> HTTP %s' % r.status
            state['project_b'] = pid
            saved, state['project'] = state.get('project'), pid
            try:
                ok, detail = run_task('这是一个全新安装后的验证任务。请在这个应用里新增一个页面：路由 %s，页面正中显示一行文字“%s”（大号字号即可），'
                                      '并把它登记为应用页面。不要改动其他页面，不需要安装新的依赖，也不要运行耗时很长的命令。' % (ROUTE_B, TEXT_PAGE_B), 'fresh-install-7')
            finally:
                state['project'] = saved
            if not ok or not a.control_container:
                return False, detail
            _, head = git('rev-parse', 'HEAD')
            state['head_after_b'] = head
            rr = dk.run('exec', a.control_container, 'cat', '/app/data/versioning/versions/%s.json' % head, timeout=30)
            try:
                meta = (json.loads(rr.stdout.decode('utf-8', 'replace')) or {}).get('meta') or {}
            except ValueError:
                meta = {}
            routes = registered_routes()
            mine = meta.get('appProjectId') == pid and meta.get('trigger') == 'task'
            return mine and source_has(TEXT_PAGE_B) and ROUTE_B in routes, \
                '最新提交 %s 的版本记录：所属项目=项目 B %s、来源 %s；新页面的文件在=%s、已登记=%s' % (
                    head[:7], '是' if mine else '否（记录里是 %s）' % meta.get('appProjectId'), meta.get('trigger'), source_has(TEXT_PAGE_B), ROUTE_B in routes)
        t6 = check('版本/另一个项目里的 AI 任务：版本记录记下它所属的项目', gated(t4, '没有执行回退', project_b_task))

        def other_project_untouched():
            routes = registered_routes()
            ok = source_has(TEXT_V2) is True and source_has(TEXT_PAGE2) is True and ROUTE in routes and ROUTE2 in routes
            # 项目 B 的任务那次提交改了哪些文件（只记录，供报告核对：应当只有项目 B 自己的页面和路由表）
            _, changed = git('diff', '--name-only', 'HEAD~1', 'HEAD') if a.control_container else (0, '')
            files = [x.strip() for x in (changed or '').splitlines() if x.strip()]
            return ok, '项目 A 的页面：改过的文字还在=%s、第二个页面的文件还在=%s；登记：%s=%s、%s=%s；项目 B 的任务那次提交改了 %s 个文件：%s' % (
                source_has(TEXT_V2), source_has(TEXT_PAGE2), ROUTE, ROUTE in routes, ROUTE2, ROUTE2 in routes, len(files), '、'.join(files[:6]))
        check('版本/另一个项目的任务不影响这个项目的代码和登记', gated(t6, '项目 B 的 AI 任务没有完成', other_project_untouched))

        def rollback_scope():
            """回退的范围：所有应用共用一个代码仓库，回退会动到另一个项目的文件和登记（KNOWN-ISSUES 第 81 项）。只读影响范围，不执行"""
            head = state.get('head_after_b')
            if not head:
                return False, '上一步没有记下项目 B 任务之后的提交'
            _, before_b = git('rev-parse', 'HEAD~1')
            pages = {p.get('route_path'): p.get('id') for p in (J(c.get('/api/pages')).get('data') or [])}
            plan = J(c.get('/api/git/rollback-plan?hash=%s' % before_b)).get('data') or {}
            will = json.dumps(plan.get('will') or {}, ensure_ascii=False)
            hit = (pages.get(ROUTE_B) or '') in will or ROUTE_B in will
            ok = plan.get('ok') is True and plan.get('affects') == 'all-apps' and hit
            return ('WARN' if ok else False), \
                '回到项目 B 任务之前的那一版：可以回退=%s，影响范围=%s，影响范围里列出了项目 B 的页面=%s —— 回退按整个代码仓库进行，不分项目（已知限制）' % (
                    plan.get('ok'), plan.get('affects'), hit)
        check('版本/回退范围：如实写明是整个代码仓库（不支持只回退单个项目）', gated(t6, '项目 B 的 AI 任务没有完成', rollback_scope))

    def no_change_task():
        """不改代码的任务（只是回答一个问题）：不能生成版本。"""
        _, count0 = git('rev-list', '--count', 'HEAD')
        _, head0 = git('rev-parse', 'HEAD')
        ok, detail = run_task('不要修改任何文件，也不要登记页面。只回答一句话：%s 这个页面上的文字是什么？' % ROUTE, 'fresh-install-5')
        if not ok:
            return False, detail
        _, count1 = git('rev-list', '--count', 'HEAD')
        _, head1 = git('rev-parse', 'HEAD')
        return count1 == count0 and head1 == head0, '这次任务%s；提交数 %s → %s' % (detail[:60], count0, count1)
    if a.with_no_change_task:
        check('版本/没有改动代码的任务不生成版本', gated(t4, '没有执行回退', no_change_task))

    if ws:
        ws.close()
    n = {'PASS': 0, 'FAIL': 0, 'WARN': 0, 'INFO': 0, 'BLOCKED': 0}
    for row in rows:
        n[row['result']] += 1
    print('\nRESULT pass=%d fail=%d warn=%d info=%d blocked=%d' % (n['PASS'], n['FAIL'], n['WARN'], n['INFO'], n['BLOCKED']), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'control': a.control, 'rows': rows, 'summary': n}, f, ensure_ascii=False, indent=1)
    return n['FAIL'] + n['BLOCKED']      # 没有执行的检查不能当成通过


if __name__ == '__main__':
    sys.exit(main())
