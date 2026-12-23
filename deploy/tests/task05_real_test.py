#!/usr/bin/env python3
"""TASK-05 真实环境测试 —— 部署后的正式实例上，用真实模型、真实 Claude Code CLI 实测

与 task05_lab_test.py（隔离实例 + CLI 替身）互补：这里验证的是"真的模型、真的 CLI、真的应用容器"下，TASK-05 的功能是否成立。
所有操作都带着可识别的测试标记（会话标题以 t05- 开头、临时页面路由以 /t05- 开头、临时模型配置以 TASK-05 开头），结束时逐项清理。

  迁移       原来的模型配置已迁移为默认配置；迁移标记；原有数据条数；每个应用的页面内登录 / 锁定状态；接口里没有密钥明文
  连接测试   真实接口测试、真实 CLI 测试（结果、耗时、不留临时文件、不产生对话和任务）
  多模型     并发任务各用各的密钥：默认配置（真实密钥）的任务成功，同时运行的"无效密钥"配置的任务不会成功；
             两份临时配置文件的密钥末 4 位不同、模型相同；取消无效密钥的任务
  会话恢复   同一服务的另一份配置：任务带着原来的会话 ID 恢复（会话 ID 不变）；会话 ID 恢复不了时明确提示、从新会话开始、历史消息保留
  DEV/PROD   打开页面不需要控制台密码；控制台账号不能登录应用；页面访问密码在 PROD（服务端闸门）和 DEV（前端闸门）上都生效；
             升级前依靠控制台登录保护的应用保持锁定，直到明确处理。直连与 Nginx 入口各测一遍
  权限边界   TASK-05 新增的控制台接口未登录一律被拒；应用容器用的内部接口只认内部令牌（直连与 Nginx）
  可视化编辑 用控制台"可视化编辑"发给模型的同一段需求文字（由控制台自己的模块生成）发起任务：真实模型改了真实代码，
             Vite 开发服务器已经在提供新的代码（选中元素这一步要在浏览器里点，见验收记录）
  发布       真实发布一次：发布记录的结果、DEV / PROD 各自的版本
  搜索       真实数据上的会话列表、搜索、长对话加载耗时（只输出数字）
  收尾       测试数据已清理（对话、任务记录、临时页面、临时模型配置）；没有残留的临时配置文件；密钥没有出现在接口和容器日志里

没有在这里覆盖的：浏览器里的操作（选中元素、界面观感、HTTPS 下的 Cookie 属性）、另一个服务提供商（没有第二份真实密钥）。

输出只有判定结果、计数和耗时，不含对话内容、密钥或令牌。真实密钥只在测试进程的内存里用于"有没有漏出来"的比对，不输出、不落盘。
"可视化编辑"一项会在应用代码里放一个临时页面、让模型修改它，结束时删除并在应用仓库里留一次清理提交。

用法：
  python3 -I -B deploy/tests/task05_real_test.py --label 部署后 --json deploy/.run/task05-real.json
  python3 -I -B deploy/tests/task05_real_test.py --skip visual,publish      # 跳过指定的部分
"""
import argparse
import importlib.util
import json
import os
import re
import secrets
import shlex
import sys
import time
import urllib.parse
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
stab = load('stability_test', os.path.join(HERE, 'stability_test.py'))
Client, Docker, load_env, Pump = st.Client, st.Docker, st.load_env, stab.Pump

TERMINAL = ('completed', 'error', 'cancelled')
NOTICE_RESUME_FAILED = '原有会话上下文无法'        # 会话恢复不了时服务端写入的系统提示的开头
BAD_SESSION = '00000000-0000-4000-8000-000000000000'
VISUAL_ROUTE, VISUAL_DIR = '/t05-visual-test', 't05-visual-test'
ACCESS_ROUTE = '/t05-access-test'
DB = "require('/app/control/server/node_modules/better-sqlite3')('/app/data/local.db')"

DB_INFO_JS = (
    "const db=%s;const count=(t)=>{try{return db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n}catch(e){return -1}};"
    "const setting=(k)=>{try{const r=db.prepare('SELECT value FROM settings WHERE key = ?').get(k);return r?r.value:null}catch(e){return null}};"
    "console.log(JSON.stringify({conversations:count('conversations'),messages:count('messages'),pages:count('interactive_pages'),"
    "profiles:count('model_profiles'),tasks:count('tasks'),publish_records:count('publish_records'),projects:count('app_projects'),"
    "modelProfilesMigrated:setting('modelProfilesMigrated'),pageAccessMigrated:setting('pageAccessMigrated')}))" % DB)

FILES_JS = (
    "const fs=require('fs');const out=[];for(const f of fs.readdirSync('/tmp')){if(!/^devforge-model-[0-9a-f]{24}\\.json$/.test(f))continue;"
    "try{const st=fs.statSync('/tmp/'+f);const env=JSON.parse(fs.readFileSync('/tmp/'+f,'utf8')).env||{};"
    "out.push({mode:(st.mode&0o777).toString(8),uid:st.uid,model:env.ANTHROPIC_MODEL||'',keyTail:(env.ANTHROPIC_API_KEY||'').slice(-4),"
    "tokenEmpty:env.ANTHROPIC_AUTH_TOKEN==='',base:env.ANTHROPIC_BASE_URL||''})}catch(e){out.push({error:e.message})}}console.log(JSON.stringify(out))")

# 在控制容器内部把默认配置复制一份（同接口地址、同密钥、同模型）：密钥从数据库直接进接口，不经过测试进程，也不输出
COPY_PROFILE_JS = (
    "const db=%s;const p=db.prepare('SELECT * FROM model_profiles WHERE is_default=1 AND enabled=1 ORDER BY created_at ASC LIMIT 1').get();"
    "(async()=>{const base='http://127.0.0.1:3000';"
    "const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},"
    "body:JSON.stringify({username:process.env.AUTH_USERNAME,password:process.env.AUTH_PASSWORD})});"
    "const cookie=(login.headers.getSetCookie?login.headers.getSetCookie():[login.headers.get('set-cookie')]).map(c=>c.split(';')[0]).join('; ');"
    "const r=await fetch(base+'/api/model-profiles',{method:'POST',headers:{'content-type':'application/json',cookie},"
    "body:JSON.stringify({name:'TASK-05 临时副本',provider:p.provider,baseUrl:p.base_url||'',apiKey:p.api_key,model:p.model,extraEnv:{}})});"
    "const d=await r.json();console.log(JSON.stringify({status:r.status,id:d.data&&d.data.id,masked:d.data&&d.data.apiKeyMasked}))})()"
    ".catch(e=>{console.log(JSON.stringify({error:String(e.message).slice(0,120)}))})" % DB)

# 用控制台自己的模块生成"可视化编辑"发给模型的需求文字（与界面上选中元素后发送的内容来自同一份代码）
REQUIREMENT_JS = r"""
const m = await import('/app/control/frontend/src/utils/visual-edit-protocol.js');
console.log(m.buildRequirementText({
  page: { id: process.argv[1], title: '可视化编辑测试页', route_path: '/t05-visual-test' },
  element: {
    selector: '#t05-btn', tag: 'button', text: '点我', classes: [], attrs: { id: 't05-btn', type: 'button' },
    component: 'src/views/t05-visual-test/index.vue', componentChain: ['src/views/t05-visual-test/index.vue'],
    excerpt: '<button id="t05-btn" type="button">点我</button>'
  },
  requirement: '把按钮文字改成「已被可视化编辑」，并把按钮的背景色改成蓝色。只改这个按钮相关的代码。'
}));
"""

VISUAL_PAGE_VUE = """<template>
  <main class="visual-test-page">
    <h1>可视化编辑测试页</h1>
    <button id="t05-btn" type="button" class="t05-btn">点我</button>
  </main>
</template>

<script setup>
// TASK-05 真实环境测试用的临时页面（测试结束后删除）
</script>

<style scoped>
.visual-test-page { min-height: 60vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; }
.t05-btn { padding: 12px 28px; font-size: 16px; border-radius: 10px; border: 1px solid #ddd; background: #f5f5f5; cursor: pointer; }
</style>
"""

# 在应用容器里给这个临时页面加 / 删路由（只动 t05-visual-test 那一段）
ROUTE_ADD_JS = r"""
const fs = require('fs'); const f = '/app/frontend/src/router/index.js'; const t = fs.readFileSync(f, 'utf8');
if (t.includes('t05-visual-test')) { console.log('exists'); process.exit(0); }
const m = t.match(/^[ \t]*\{ path: '\/',[^\n]*\n/m);
if (!m) { console.log('no-home'); process.exit(1); }
let first = m[0].replace(/\s+$/, ''); if (!first.endsWith(',')) first += ',';
const add = "  {\n    path: '/t05-visual-test',\n    name: 't05VisualTest',\n    component: () => import('../views/t05-visual-test/index.vue')\n  },\n";
fs.writeFileSync(f, t.slice(0, m.index) + first + '\n' + add + t.slice(m.index + m[0].length)); console.log('added');
"""
ROUTE_DEL_JS = r"""
const fs = require('fs'); const f = '/app/frontend/src/router/index.js'; let t = fs.readFileSync(f, 'utf8'); const before = t.length;
t = t.replace(/^[ \t]*\{\n[^{}]*t05-visual-test[^{}]*\},?\n/m, '');
t = t.replace(/^[ \t]*\{[^\n]*t05-visual-test[^\n]*\},?\n/m, '');
fs.writeFileSync(f, t);
fs.rmSync('/app/frontend/src/views/t05-visual-test', { recursive: true, force: true });
console.log(JSON.stringify({ route: before > t.length, left: (t.match(/t05-visual-test/g) || []).length }));
"""

PAGE_JS = r"""
const db = __DB__; db.pragma('busy_timeout=5000'); const [op, id] = process.argv.slice(1); const route = process.env.T05_ROUTE;
if (op === 'add') { db.prepare("INSERT INTO interactive_pages (id,title,description,route_path,status,created_at,updated_at) VALUES (?,?,'TASK-05 临时测试数据（测试结束后删除）',?,'active',?,?)").run(id, 'TASK-05 临时测试页', route, new Date().toISOString(), new Date().toISOString()); console.log('added'); }
else if (op === 'del') { console.log('removed ' + db.prepare("DELETE FROM interactive_pages WHERE id = ? AND route_path LIKE '/t05-%'").run(id).changes); }
else if (op === 'legacy') { console.log('legacy ' + db.prepare("UPDATE interactive_pages SET access_password_hash='!legacy', access_password_updated_at=? WHERE id=?").run(new Date().toISOString(), id).changes); }
else if (op === 'session') { console.log('session ' + db.prepare('UPDATE conversations SET session_id=? WHERE id=?').run(process.env.T05_SESSION, id).changes); }
""".replace('__DB__', DB)


def brief(value, limit=160):
    return json.dumps(value, ensure_ascii=False)[:limit]


class Real:
    def __init__(self, a):
        self.a = a
        self.rows = []
        self.dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
        self.ctrl, self.app, self.prod = a.control_container, a.app_container, a.app_prod_container
        self.base = a.control.rstrip('/')
        self.env = load_env(a.env_file)
        self.user, self.password = self.env.get('AUTH_USERNAME', ''), self.env.get('AUTH_PASSWORD', '')
        self.c = Client(self.base, timeout=a.timeout)
        self.p = None
        self.st = {}
        self.secret = ''          # 真实密钥：只留在内存里做比对，任何输出都不带它
        self.skip = set(x.strip() for x in a.skip.split(',') if x.strip())
        self.t0 = time.time()

    # ------------------------------------------------------------------ 输出与工具
    def add(self, name, ok, detail):
        tag = {True: 'PASS', False: 'FAIL', None: 'SKIP'}[ok]
        self.rows.append({'name': name, 'result': tag, 'detail': detail})
        print('%-5s %-34s %s' % (tag, name, detail), flush=True)

    def check(self, key, name, fn):
        if key in self.skip:
            return self.add(name, None, '按 --skip 跳过，没有执行')
        start = time.time()
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:300])
        text = '[%.0fs] %s' % (time.time() - start, detail)
        if self.secret:
            text = text.replace(self.secret, '****')
        self.add(name, None if ok is None else bool(ok), text)
        return ok is True

    def J(self, r):
        try:
            return r.json()
        except ValueError:
            return {}

    def text(self, r):
        return r.body.decode('utf-8', 'replace')

    def run(self, *args, input_bytes=None, timeout=90):
        return self.dk.run(*args, input_bytes=input_bytes, timeout=timeout)

    def sh(self, cmd, container=None, timeout=90):
        """在容器里执行一条命令，返回（退出码, 标准输出, 标准错误），输出都已去掉首尾空白"""
        r = self.run('exec', container or self.ctrl, 'sh', '-c', cmd, timeout=timeout)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip(), r.stderr.decode('utf-8', 'replace').strip()

    def as_app_owner(self, *args, input_bytes=None, timeout=90):
        """在应用容器里以应用代码的属主身份执行（卷里的文件属于这个用户）"""
        return self.run('exec', '-i', '-u', '1001:1001', self.app, *args, input_bytes=input_bytes, timeout=timeout)

    def node(self, script, *argv, esm=False, timeout=90):
        """在控制容器里执行一段 node 脚本（默认按 CommonJS，可以用 require；esm=True 时按 ES 模块，支持顶层 await）"""
        args = ('--input-type=module',) if esm else ()
        r = self.run('exec', self.ctrl, 'node', *args, '-e', script, *argv, timeout=timeout)
        if r.returncode != 0:
            lines = [x for x in r.stderr.decode('utf-8', 'replace').split('\n') if x.strip() and not x.startswith('const ') and not x.startswith('file://')]
            raise RuntimeError('容器内 node 执行失败: %s' % ' | '.join(lines[-3:])[:300])
        return r.stdout.decode('utf-8', 'replace').strip()

    def page_db(self, op, page_id, route, session=None):
        env = 'T05_ROUTE=%s%s node -e %s %s %s' % (shlex.quote(route), (' T05_SESSION=%s' % shlex.quote(session)) if session else '', shlex.quote(PAGE_JS), op, shlex.quote(page_id))
        rc, out, err = self.sh(env, timeout=60)
        return out

    def db_info(self):
        return json.loads(self.node(DB_INFO_JS) or '{}')

    def files(self):
        return json.loads(self.node(FILES_JS) or '[]')

    def task_files(self):
        return [f for f in self.files() if not f.get('error')]

    def load_secret(self):
        if self.secret:
            return
        r = self.run('exec', self.ctrl, 'node', '-e',
                     "const db=%s;const p=db.prepare('SELECT api_key FROM model_profiles WHERE is_default=1').get();process.stdout.write((p&&p.api_key)||'')" % DB, timeout=60)
        self.secret = r.stdout.decode('utf-8', 'replace').strip()

    def leak(self, *responses):
        return bool(self.secret) and any(self.secret in self.text(r) for r in responses)

    def log_leak(self):
        out = self.run('logs', '--tail', '4000', self.ctrl, timeout=90)
        text = (out.stdout + out.stderr).decode('utf-8', 'replace')
        return bool(self.secret) and self.secret in text

    def profiles(self):
        r = self.c.get('/api/model-profiles')
        d = self.J(r)
        return r, (d.get('data') or []), d.get('defaultId')

    def new_conv(self, title):
        r = self.c.post('/api/conversations', json_body={'title': 't05-' + title + '-' + secrets.token_hex(3)})
        d = self.J(r)
        if r.status != 200 or not d.get('success'):
            raise RuntimeError('新建对话失败 %s' % r.status)
        return d['data']['id']

    def row(self, conv):
        rows = self.J(self.c.get('/api/conversations/list?archived=all&limit=200')).get('data') or []
        return next((x for x in rows if x['id'] == conv), {})

    def messages(self, conv):
        return self.J(self.c.get('/api/conversations/%s/messages' % conv)).get('data') or []

    def send(self, conv, content):
        return self.c.post('/api/conversations/%s/messages' % conv, json_body={'content': content}, timeout=60)

    def wait_terminal(self, conv, mark, timeout):
        last = self.p.wait(conv, lambda o: o.get('type') in TERMINAL, timeout, mark)
        self.p.drain(1.0)
        return last or {}

    def task_of(self, conv):
        rows = self.J(self.c.get('/api/tasks?conversationId=%s' % conv)).get('data') or []
        return rows[0] if rows else {}

    def delete_conv(self, conv):
        self.c.request('DELETE', '/api/conversations/%s' % conv, timeout=60)

    def counts(self):
        info = self.db_info()
        return info.get('conversations'), info.get('tasks')

    def nginx(self):
        """Nginx 入口是否可用；不可用时经 Nginx 的检查标记为未执行（不算通过）"""
        if getattr(self, '_nginx', None) is None:
            try:
                self._nginx = Client(self.a.nginx_control, timeout=10).get('/api/health', use_cookies=False).status == 200
            except Exception:  # noqa: BLE001
                self._nginx = False
        return self._nginx

    def app_git(self, cmd):
        """应用仓库由控制容器管理（应用容器里没有 git）；卷在控制容器里挂在 /app/app"""
        return self.sh('cd /app/app && ' + cmd)[1]

    def app_head(self):
        return self.app_git('git rev-parse HEAD')

    def dev_module(self):
        try:
            return self.text(Client(self.a.app_dev, timeout=30).get('/src/views/%s/index.vue' % VISUAL_DIR, use_cookies=False))
        except Exception:  # noqa: BLE001
            return ''

    # ================================================================== 迁移
    def t_migrated(self):
        r, data, default = self.profiles()
        d = next((x for x in data if x['id'] == default), {})
        self.st.update(default=default, model=d.get('model'), base=d.get('baseUrl'))
        self.load_secret()
        info = self.db_info()
        pages = self.c.get('/api/pages')
        cfg = self.J(self.c.get('/api/page-access/config')).get('data') or {}
        leak = self.leak(r, pages, self.c.get('/api/model-profiles/runtime'), self.c.get('/api/conversations/list?limit=5'),
                         self.c.get('/api/settings/claude-config'), self.c.get('/api/settings'), self.c.get('/api/model-profiles/meta'))
        host = urllib.parse.urlsplit(d.get('baseUrl') or '').hostname or '（未填）'
        checks = {
            '原来的模型配置已迁移为默认配置（接口地址、密钥、模型都在）': d.get('name') == '默认配置' and d.get('hasApiKey') is True and (d.get('apiKeyMasked') or '').startswith('****')
            and bool(d.get('model')) and bool(host),
            '迁移标记已写入': info.get('modelProfilesMigrated') == '1' and info.get('pageAccessMigrated') == '1',
            '接口里没有密钥明文': not leak,
        }
        # 测试开始时的数据面貌：收尾时对照它确认没有留下测试数据、原有数据没有少
        self.st['info0'] = info
        self.st['routes0'] = sorted(p.get('route_path') for p in (self.J(pages).get('data') or []))
        self.st['profiles0'] = len(data)
        self.st['head0'] = self.app_head()
        failed = [k for k, v in checks.items() if not v]
        state = '；'.join('「%s」页面内登录=%s，升级后锁定=%s' % (p.get('route_path'), '有' if p.get('hasAuthPassword') else '无', '是' if p.get('accessLocked') else '否')
                         for p in (self.J(pages).get('data') or []))
        if failed:
            return False, '没通过：' + '、'.join(failed)
        return True, '默认配置：%s / %s / 模型 %s / 密钥末 4 位 %s；数据：会话 %s、消息 %s、页面 %s、模型配置 %s、任务 %s、发布记录 %s、项目 %s；内部令牌已配置=%s；待处理的应用 %s 个；应用仓库 %s。%s' % (
            d.get('provider'), host, d.get('model'), (d.get('apiKeyMasked') or '')[-4:], info.get('conversations'), info.get('messages'), info.get('pages'),
            info.get('profiles'), info.get('tasks'), info.get('publish_records'), info.get('projects'), cfg.get('internalTokenConfigured'), len(cfg.get('lockedPages') or []),
            self.st['head0'][:7], state)

    # ================================================================== 连接测试
    def t_test_api(self):
        r = self.c.post('/api/model-profiles/%s/test-api' % self.st['default'], timeout=90)
        d = self.J(r).get('data') or {}
        ok = r.status == 200 and d.get('ok') is True and d.get('category') == 'ok' and d.get('httpStatus') == 200 \
            and isinstance(d.get('latencyMs'), int) and not self.leak(r)
        return ok, '真实接口测试：%s（HTTP %s，用时 %s 毫秒，服务端返回的模型名 %s）' % (d.get('category'), d.get('httpStatus'), d.get('latencyMs'), d.get('respondedModel') or '（未返回）')

    def t_test_cli(self):
        before = self.counts()
        t0 = time.time()
        r = self.c.post('/api/model-profiles/%s/test-cli' % self.st['default'], timeout=150)
        secs = time.time() - t0
        d = self.J(r).get('data') or {}
        left = self.sh("ls -d /tmp/devforge-model-test-* 2>/dev/null | wc -l; ls /tmp/devforge-model-*.json 2>/dev/null | wc -l; "
                       "ls -d /home/claude/.claude/projects/*devforge-model-test* 2>/dev/null | wc -l")[1].split()
        _, data, _ = self.profiles()
        saved = next((x for x in data if x['id'] == self.st['default']), {}).get('lastCliTest') or {}
        checks = {
            '按这份配置完成了一次真实调用': r.status == 200 and d.get('ok') is True and d.get('category') == 'ok' and (d.get('latencyMs') or 0) > 0,
            '结束后临时目录 / 配置文件 / CLI 记录都已删除': left == ['0', '0', '0'],
            '没有产生对话和任务': self.counts() == before,
            '结果已记在配置上': saved.get('ok') is True,
            '返回里没有密钥': not self.leak(r),
        }
        failed = [k for k, v in checks.items() if not v]
        return not failed, ('真实 CLI 测试：用时 %.1f 秒，模型回复 %s；%s' % (secs, json.dumps(d.get('detail'), ensure_ascii=False), '；'.join(k for k, v in checks.items() if v))) \
            if not failed else '没通过：' + '、'.join(failed) + '（%s）' % brief(d)

    # ================================================================== 多模型
    def t_isolation(self):
        default, model, base = self.st['default'], self.st['model'], self.st['base']
        _, data, _ = self.profiles()
        real_tail = (next(x for x in data if x['id'] == default).get('apiKeyMasked') or '')[-4:]
        r = self.c.post('/api/model-profiles', json_body={'name': 'TASK-05 隔离验证（无效密钥）', 'provider': 'anthropic', 'baseUrl': base,
                                                          'apiKey': 'sk-t05-invalid-%s-0000' % secrets.token_hex(4), 'model': model})
        bogus = (self.J(r).get('data') or {}).get('id')
        if not bogus:
            return False, '创建无效密钥的配置失败：%s' % r.status
        conv_b, conv_a = self.new_conv('iso-b'), self.new_conv('iso-a')
        reason, seen, both, files, checks = {}, set(), False, [], {}
        try:
            r = self.c.post('/api/model-profiles/%s/test-api' % bogus, timeout=90)
            reason = self.J(r).get('data') or {}
            api_ok = reason.get('ok') is False and reason.get('category') == 'auth'
            self.c.request('PATCH', '/api/conversations/%s/meta' % conv_b, json_body={'modelProfileId': bogus})
            mark_a = self.p.mark
            self.send(conv_b, '不要使用任何工具，不要读取或修改任何文件，只回复一行：B-OK')
            end = time.time() + 45
            while time.time() < end:                 # 等无效密钥的任务拿到它的配置文件（它可能很快就失败退出）
                self.p.drain(0.3)
                files = self.task_files()
                seen.update((f.get('keyTail'), f.get('model')) for f in files)
                if any(f.get('keyTail') == '0000' for f in files):
                    break
            self.send(conv_a, '不要使用任何工具，不要读取或修改任何文件，只回复一行：A-OK')
            end = time.time() + 60
            while time.time() < end:
                self.p.drain(0.3)
                files = self.task_files()
                seen.update((f.get('keyTail'), f.get('model')) for f in files)
                tails = [f.get('keyTail') for f in files]
                if '0000' in tails and real_tail in tails:
                    both = True
                if any(f.get('keyTail') == real_tail for f in files) and seen >= {('0000', model), (real_tail, model)}:
                    break
            perms = all(f.get('mode') == '600' and f.get('uid') == 1001 and f.get('tokenEmpty') is True and f.get('base') for f in files) if files else None
            last_a = self.wait_terminal(conv_a, mark_a, self.a.task_timeout)
            reply = next((m.get('content') or '' for m in reversed(self.messages(conv_a)) if m.get('role') == 'assistant'), '')
            task_a = self.task_of(conv_a)
            task_b = self.task_of(conv_b)
            status_b = task_b.get('status')
            checks = {
                '无效密钥：接口测试如实报告鉴权失败': api_ok,
                '两个任务各有自己的配置文件（密钥不同、模型相同）': seen == {('0000', model), (real_tail, model)},
                '任务进行期间配置文件是 0600、属主正确、只带一种凭据、写明了接口地址': perms is True,
                '真实密钥的任务成功完成': last_a.get('type') == 'completed' and 'A-OK' in reply and task_a.get('status') == 'completed',
                '无效密钥的任务没有成功': status_b in ('running', 'finishing', 'queued', 'failed', 'cancelled'),
                '任务记录里的模型正确': task_a.get('model_name') == model,
            }
        finally:
            if self.task_of(conv_b).get('status') in ('queued', 'running', 'finishing'):
                self.c.post('/api/conversations/%s/cancel' % conv_b, json_body={}, timeout=60)
            self.delete_conv(conv_a)
            self.delete_conv(conv_b)
            self.c.request('DELETE', '/api/model-profiles/%s' % bogus, timeout=60)
        end = time.time() + 20
        while time.time() < end and self.task_files():
            self.p.drain(0.4)
        checks['取消或结束之后没有残留的配置文件'] = self.task_files() == []
        checks['临时配置已删除'] = not any(x['id'] == bogus for x in self.profiles()[1])
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过：' + '、'.join(failed) + '（看到过的配置文件：%s；无效密钥的任务状态 %s）' % (sorted(seen), status_b)
        return True, '接口测试对无效密钥给出"%s"（HTTP %s，%s 毫秒）；两个任务的配置文件：%s（%s）；真实密钥的任务完成并回复；无效密钥的任务%s' % (
            reason.get('category'), reason.get('httpStatus'), reason.get('latencyMs'),
            '、'.join('密钥末 4 位 %s / 模型 %s' % (k, m) for k, m in sorted(seen)), '两个文件同时存在过' if both else '先后出现（无效密钥的任务结束得很快）',
            '按失败结束' if status_b == 'failed' else '停在"%s"，随后取消（任务记录随会话一起删除）' % status_b)

    def task(self, task_id):
        return self.J(self.c.get('/api/tasks/%s' % task_id)).get('data') or {}

    # ================================================================== 会话恢复
    def t_resume(self):
        copy = json.loads(self.node(COPY_PROFILE_JS) or '{}')
        if not copy.get('id'):
            return False, '复制配置失败：%s' % brief(copy)
        conv = self.new_conv('resume')
        checks = {}
        try:
            mark = self.p.mark
            self.send(conv, '不要使用任何工具，不要读取或修改任何文件，只回复一行：FIRST-OK')
            self.wait_terminal(conv, mark, self.a.task_timeout)
            first = self.row(conv).get('session_id')
            checks['第一轮任务完成并保存了会话 ID'] = bool(first)
            r = self.c.request('PATCH', '/api/conversations/%s/meta' % conv, json_body={'modelProfileId': copy['id']})
            rc = (self.J(self.c.get('/api/model-profiles/runtime?conversationId=%s' % conv)).get('data') or {}).get('resumeCheck') or {}
            checks['换到同一服务的另一份配置后给出恢复说明'] = r.status == 200 and rc.get('pending') is True and rc.get('sameEndpoint') is True and bool(rc.get('notice'))
            mark = self.p.mark
            self.send(conv, '不要使用任何工具，不要读取或修改任何文件，只回复一行：SECOND-OK')
            second_last = self.wait_terminal(conv, mark, self.a.task_timeout)
            second = self.row(conv).get('session_id')
            checks['第二轮带着原来的会话 ID 恢复（会话 ID 没变）'] = second_last.get('type') == 'completed' and bool(second) and second == first
            rc = (self.J(self.c.get('/api/model-profiles/runtime?conversationId=%s' % conv)).get('data') or {}).get('resumeCheck') or {}
            checks['恢复成功后不再提示'] = rc.get('pending') is False
            # 会话 ID 恢复不了：明确提示，从新会话开始，历史消息保留
            self.page_db('session', conv, ACCESS_ROUTE, session=BAD_SESSION)
            history = len(self.messages(conv))
            mark = self.p.mark
            self.send(conv, '不要使用任何工具，不要读取或修改任何文件，只回复一行：THIRD-OK')
            third_last = self.wait_terminal(conv, mark, self.a.task_timeout)
            msgs = self.messages(conv)
            third = self.row(conv).get('session_id')
            notes = [m for m in msgs if m.get('role') == 'system' and NOTICE_RESUME_FAILED in (m.get('content') or '')]
            checks['恢复不了时明确提示、从新会话继续'] = third_last.get('type') == 'completed' and bool(notes) and bool(third) and third != BAD_SESSION
            checks['历史消息没有被删'] = len(msgs) >= history + 3
        finally:
            self.c.request('PATCH', '/api/conversations/%s/meta' % conv, json_body={'modelProfileId': None})
            self.delete_conv(conv)
            self.c.request('DELETE', '/api/model-profiles/%s' % copy['id'], timeout=60)
        _, left, _ = self.profiles()
        checks['临时配置已删除'] = len(left) == self.st.get('profiles0', 1) and all('TASK-05' not in (x.get('name') or '') for x in left)
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过：' + '、'.join(failed)
        return True, '同一服务的另一份配置（密钥末 4 位 %s）：' % (copy.get('masked') or '')[-4:] + '；'.join(k for k, v in checks.items() if v)

    # ================================================================== DEV / PROD 访问
    def t_access_open(self):
        out = {}
        entries = [('DEV', self.a.app_dev), ('PROD', self.a.app_prod)]
        if self.nginx():
            entries += [('Nginx→DEV', self.a.nginx_app), ('Nginx→PROD', self.a.nginx_app_prod)]
        for name, url in entries:
            cl = Client(url.rstrip('/'), timeout=30)
            page = cl.get('/', use_cookies=False)
            chk = cl.post('/api/auth/login', {'username': self.user, 'password': self.password}, use_cookies=False)
            check = cl.get('/api/auth/check', use_cookies=False)
            gate = cl.get('/api/page-access/status?route=/', use_cookies=False)
            out[name] = {
                'page': page.status, 'title': bool(re.search(r'<title>\s*DevForge[^<]*</title>', self.text(page))),
                'auth': self.J(check).get('authEnabled'), 'login': chk.status, 'cookie': 'self_app_session' in cl.cookies,
                'gate': gate.status, 'gate_json': self.J(gate),
            }
        names = [set(self.sh('env | cut -d= -f1', container=x)[1].split()) for x in (self.app, self.prod)]
        envs_ok = all('AUTH_USERNAME' not in n and 'AUTH_PASSWORD' not in n and 'INTERNAL_API_TOKEN' in n for n in names)
        checks = {
            '不带任何登录就能打开页面': all(v['page'] == 200 for v in out.values()),
            '页面标题是 DevForge': all(v['title'] for v in out.values()),
            '应用自己的登录默认未启用': all(v['auth'] is False for v in out.values()),
            '用控制台账号登录应用被拒（401），没有签发会话': all(v['login'] == 401 and not v['cookie'] for v in out.values()),
            '页面访问密码已接入控制台，当前不需要密码': all(v['gate'] == 200 and v['gate_json'].get('connected') is True and v['gate_json'].get('available') is True and v['gate_json'].get('protected') is False for v in out.values()),
            '应用容器的环境变量里没有控制台账号、有内部令牌': envs_ok,
        }
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过：' + '、'.join(failed) + ' ' + brief({k: {x: y for x, y in v.items() if x != 'gate_json'} for k, v in out.items()}, 300)
        return True, '%s：%s' % ('、'.join(out), '；'.join(k for k, v in checks.items() if v))

    def form(self, client, route, password):
        """像访问密码页上的表单那样提交"""
        return client.request('POST', '/api/page-access/verify', body=urllib.parse.urlencode({'route': route, 'password': password}).encode(),
                              extra_headers={'content-type': 'application/x-www-form-urlencoded'}, use_cookies=False, timeout=30)

    def t_access_page(self):
        page_id = str(uuid.uuid4())
        if 'added' not in self.page_db('add', page_id, ACCESS_ROUTE):
            return False, '插入临时页面记录失败'
        prod, dev = Client(self.a.app_prod.rstrip('/'), timeout=30), Client(self.a.app_dev.rstrip('/'), timeout=30)
        pwd = 't05-' + secrets.token_hex(6)

        def dev_status(with_cookies=False):
            return self.J(dev.get('/api/page-access/status?route=%s' % ACCESS_ROUTE, use_cookies=with_cookies))
        try:
            r = self.c.request('PUT', '/api/pages/%s/access-password' % page_id, json_body={'password': pwd})
            end = time.time() + 15
            while time.time() < end and dev_status().get('protected') is not True:
                time.sleep(0.5)
            page = prod.get(ACCESS_ROUTE, use_cookies=False)
            # 保护生效有最多约 2 秒的同步延迟（应用容器处理页面请求时，缓存超过 2 秒才重新向控制端取清单）：等到 PROD 开始拦截再往下测
            end = time.time() + 8
            while time.time() < end and page.status != 401:
                time.sleep(0.4)
                page = prod.get(ACCESS_ROUTE, use_cookies=False)
            json_wrong = prod.post('/api/page-access/verify', json_body={'route': ACCESS_ROUTE, 'password': 'wrong-' + pwd}, use_cookies=False)
            wrong = self.form(prod, ACCESS_ROUTE, 'wrong-' + pwd)
            right = self.form(prod, ACCESS_ROUTE, pwd)
            flags = right.header('set-cookie').lower()
            opened = prod.get(ACCESS_ROUTE)
            prod.cookies.clear()
            dev_before = dev_status()
            dev_verify = dev.post('/api/page-access/verify', json_body={'route': ACCESS_ROUTE, 'password': pwd})
            dev_after = dev_status(with_cookies=True)
            dev.cookies.clear()
            pages = self.c.get('/api/pages')
            row = next((x for x in (self.J(pages).get('data') or []) if x['id'] == page_id), {})
            cfg = self.J(self.c.get('/api/page-access/config')).get('data') or {}
            checks = {
                '设置密码后 PROD 不再直接返回页面，而是访问密码页（HTTP 401）': r.status == 200 and page.status == 401 and '需要访问密码' in self.text(page),
                'PROD：换成直接调接口，错误密码同样被拒（401）': json_wrong.status == 401 and self.J(json_wrong).get('success') is False,
                'PROD：密码页表单提交错误密码被拒（401，提示密码不正确）': wrong.status == 401 and '访问密码不正确' in self.text(wrong),
                'PROD：正确密码放行（303）并写入 HttpOnly、SameSite=Lax 的凭证 Cookie，之后能打开页面': right.status == 303 and 'httponly' in flags and 'samesite=lax' in flags and opened.status == 200,
                'DEV：闸门由前端执行，状态接口报告"受保护、未放行"': dev_before.get('protected') is True and dev_before.get('authenticated') is False,
                'DEV：校验通过后状态变为已放行': dev_verify.status == 200 and self.J(dev_verify).get('success') is True and self.J(dev_verify).get('protected') is True and dev_after.get('authenticated') is True,
                '应用接口不在这个闸门之内（属于应用自己的业务鉴权）': prod.get('/api/app/health', use_cookies=False).status == 200,
                '控制台接口只说明"已设置"，不给哈希和密码': row.get('hasAccessPassword') is True and 'access_password_hash' not in row and 'access_password_updated_at' not in row and pwd not in self.text(pages),
                '控制台不把它列在待处理清单里': row.get('accessLocked') is False and not any(x.get('id') == page_id for x in (cfg.get('lockedPages') or [])),
            }
            if self.nginx():
                nx = Client(self.a.nginx_app_prod.rstrip('/'), timeout=30)
                n_page = nx.get(ACCESS_ROUTE, use_cookies=False)
                n_wrong = self.form(nx, ACCESS_ROUTE, 'wrong-' + pwd)
                n_right = self.form(nx, ACCESS_ROUTE, pwd)
                n_open = nx.get(ACCESS_ROUTE)
                checks['经 Nginx 访问 PROD：拦截、错误密码被拒、正确密码放行，与直连一致'] = (
                    n_page.status == 401 and '需要访问密码' in self.text(n_page) and n_wrong.status == 401 and n_right.status == 303
                    and 'httponly' in n_right.header('set-cookie').lower() and n_open.status == 200)
                if self.a.nginx_app_prod.startswith('https://'):
                    # HTTPS 入口（TASK-08）：应用端按 X-Forwarded-Proto 判断，凭证 Cookie 必须带 Secure
                    checks['经 HTTPS 入口访问 PROD：凭证 Cookie 带 Secure'] = 'secure' in n_right.header('set-cookie').lower()
            if self.nginx() and self.a.nginx_app.startswith('https://'):
                # 开发环境经 HTTPS 入口（TASK-08）：闸门由前端调用状态接口执行；这里直接调同一个接口
                nd = Client(self.a.nginx_app.rstrip('/'), timeout=30)
                n_dev_before = self.J(nd.get('/api/page-access/status?route=%s' % ACCESS_ROUTE, use_cookies=False))
                n_dev_verify = nd.post('/api/page-access/verify', json_body={'route': ACCESS_ROUTE, 'password': pwd}, use_cookies=False)
                n_flags = n_dev_verify.header('set-cookie').lower()
                n_dev_after = self.J(nd.get('/api/page-access/status?route=%s' % ACCESS_ROUTE))     # 带着刚下发的凭证再问一次
                checks['经 HTTPS 入口访问 DEV：状态接口报告受保护，校验通过后已放行，凭证 Cookie 带 HttpOnly、SameSite=Lax、Secure'] = (
                    n_dev_before.get('protected') is True and n_dev_before.get('authenticated') is False
                    and n_dev_verify.status == 200 and self.J(n_dev_verify).get('success') is True
                    and all(x in n_flags for x in ('httponly', 'samesite=lax', 'secure'))
                    and n_dev_after.get('protected') is True and n_dev_after.get('authenticated') is True)
            # 升级前依靠控制台登录保护的应用：锁定，直到在控制台明确处理
            self.page_db('legacy', page_id, ACCESS_ROUTE)
            fresh = Client(self.a.app_prod.rstrip('/'), timeout=30)
            end = time.time() + 15
            while time.time() < end:
                page2 = fresh.get(ACCESS_ROUTE, use_cookies=False)
                if page2.status == 403:
                    break
                time.sleep(0.5)
            deny = self.form(fresh, ACCESS_ROUTE, pwd)
            row2 = next((x for x in (self.J(self.c.get('/api/pages')).get('data') or []) if x['id'] == page_id), {})
            cfg2 = self.J(self.c.get('/api/page-access/config')).get('data') or {}
            checks['升级前受保护的应用：锁定（HTTP 403，页面说明要到控制台处理）'] = page2.status == 403 and 'DevForge 控制台' in self.text(page2)
            checks['锁定状态下密码正确也打不开（403）'] = deny.status == 403 and '控制台' in self.text(deny)
            checks['控制台把它列在待处理清单里'] = row2.get('accessLocked') is True and any(x.get('id') == page_id for x in (cfg2.get('lockedPages') or []))
            if self.nginx():
                checks['经 Nginx 访问 PROD：锁定期间是 403'] = Client(self.a.nginx_app_prod.rstrip('/'), timeout=30).get(ACCESS_ROUTE, use_cookies=False).status == 403
            closed = self.c.request('DELETE', '/api/pages/%s/access-password' % page_id)
            fresh2 = Client(self.a.app_prod.rstrip('/'), timeout=30)
            end = time.time() + 15
            while time.time() < end:
                page3 = fresh2.get(ACCESS_ROUTE, use_cookies=False)
                if page3.status == 200:
                    break
                time.sleep(0.5)
            checks['明确关闭保护后恢复直接访问'] = closed.status == 200 and page3.status == 200
            if self.nginx():
                checks['经 Nginx 访问 PROD：关闭保护后恢复直接访问'] = Client(self.a.nginx_app_prod.rstrip('/'), timeout=30).get(ACCESS_ROUTE, use_cookies=False).status == 200
        finally:
            self.page_db('del', page_id, ACCESS_ROUTE)
        left = [x.get('route_path') for x in (self.J(self.c.get('/api/pages')).get('data') or []) if x.get('route_path') == ACCESS_ROUTE]
        checks['临时页面记录已删除'] = left == []
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过（临时页面 %s）：%s' % (ACCESS_ROUTE, '、'.join(failed))
        return True, '用临时页面 %s 实测：%s' % (ACCESS_ROUTE, '；'.join(k for k, v in checks.items() if v))

    # ================================================================== 权限边界（直连 + Nginx）
    def t_boundary(self):
        if not self.nginx():
            return None, '未执行：Nginx 入口（%s）不可用，经 Nginx 的边界检查没有做' % self.a.nginx_control
        cases = [
            ('GET', '/api/app-projects', None), ('POST', '/api/app-projects', {'name': 'x'}), ('PATCH', '/api/app-projects/no-such', {'name': 'x'}),
            ('DELETE', '/api/app-projects/no-such', None), ('GET', '/api/conversations/list', None), ('PATCH', '/api/conversations/no-such/meta', {'pinned': True}),
            ('GET', '/api/model-profiles', None), ('GET', '/api/model-profiles/meta', None), ('GET', '/api/model-profiles/runtime', None),
            ('POST', '/api/model-profiles', {'name': 'x'}), ('PUT', '/api/model-profiles/no-such', {'name': 'x'}), ('DELETE', '/api/model-profiles/no-such', None),
            ('POST', '/api/model-profiles/no-such/default', {}), ('POST', '/api/model-profiles/no-such/enabled', {'enabled': False}),
            ('POST', '/api/model-profiles/no-such/test-api', {}), ('POST', '/api/model-profiles/no-such/test-cli', {}),
            ('GET', '/api/tasks', None), ('GET', '/api/tasks/no-such', None), ('POST', '/api/tasks/no-such/cancel', {}),
            ('GET', '/api/page-access/config', None), ('PUT', '/api/pages/no-such/access-password', {'password': 'abcd1234'}),
            ('DELETE', '/api/pages/no-such/access-password', None), ('GET', '/api/publish/status', None), ('GET', '/api/publish/records', None),
            ('POST', '/api/publish/recheck', {}), ('GET', '/api/git/commits', None), ('GET', '/api/git/versions', None),
            ('POST', '/api/git/checkout', {'hash': 'abc1234'}), ('GET', '/api/settings/claude-config', None),
        ]
        out, checks = {}, {}
        for label, base, logged in (('直连', self.base, self.c), ('Nginx', self.a.nginx_control, None)):
            anon = Client(base, timeout=30)
            res = [(m, p, anon.request(m, p, json_body=b, use_cookies=False).status) for m, p, b in cases]
            bad = ['%s %s -> %s' % x for x in res if x[2] not in (401, 403)]
            if logged is None:
                logged = Client(base, timeout=30)
                logged.post('/api/auth/login', {'username': self.user, 'password': self.password}, use_cookies=False)
            wrong = {'x-internal-token': 'wrong-token'}
            internal = [anon.request('GET', '/api/app-access/policy', use_cookies=False).status,
                        anon.request('GET', '/api/app-access/policy', extra_headers=wrong, use_cookies=False).status,
                        anon.request('POST', '/api/app-access/verify', json_body={'route': '/x', 'password': 'x'}, use_cookies=False).status,
                        logged.request('GET', '/api/app-access/policy').status,
                        anon.request('GET', '/api/conversations', extra_headers=wrong, use_cookies=False).status,
                        anon.request('GET', '/api/pages', extra_headers=wrong, use_cookies=False).status,
                        anon.request('PUT', '/api/pages/no-such/access-password', json_body={'password': 'abcd1234'}, extra_headers=wrong).status]
            checks[label] = not bad and internal == [401] * 7 and logged.request('GET', '/api/model-profiles').status == 200
            out[label] = '未被拒的：%s；内部接口 %s' % (bad or '无', internal)
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过：' + '；'.join('%s —— %s' % (k, out[k]) for k in failed)
        return True, '直连与 Nginx：%d 个 TASK-05 新接口未登录访问全部被拒；应用容器用的内部接口不带令牌、带错误令牌、只带控制台登录都是 401；只带内部令牌访问控制台接口也是 401；登录后正常' % len(cases)

    # ================================================================== 可视化编辑（真实模型改真实代码）
    def t_visual(self):
        page_id, conv, checks, secs, changed = str(uuid.uuid4()), None, {}, 0, []
        head0 = self.app_head()                      # 加临时页面之前的版本：收尾时对照它
        self.as_app_owner('sh', '-c', 'mkdir -p /app/frontend/src/views/%s && cat > /app/frontend/src/views/%s/index.vue' % (VISUAL_DIR, VISUAL_DIR),
                          input_bytes=VISUAL_PAGE_VUE.encode(), timeout=60)
        added = self.as_app_owner('node', '-e', ROUTE_ADD_JS, timeout=60)
        try:
            if b'added' not in added.stdout and b'exists' not in added.stdout:
                raise RuntimeError('临时页面没有加进去：%s' % added.stderr.decode('utf-8', 'replace')[:150])
            if 'added' not in self.page_db('add', page_id, VISUAL_ROUTE):
                raise RuntimeError('临时页面记录没有写入')
            conv = self.new_conv('visual')
            prompt = self.node(REQUIREMENT_JS, page_id, esm=True)
            time.sleep(3)                             # 等 Vite 开发服务器认出新页面
            checks['需求文字由控制台自己的模块生成'] = prompt.startswith('【可视化编辑】') and VISUAL_ROUTE in prompt
            mark = self.p.mark
            t0 = time.time()
            self.send(conv, prompt)
            last = self.wait_terminal(conv, mark, self.a.task_timeout)
            secs = time.time() - t0
            task = self.task_of(conv)
            src = self.sh('cat /app/frontend/src/views/%s/index.vue 2>/dev/null' % VISUAL_DIR, container=self.app)[1]
            served = self.dev_module()
            changed = [x for x in self.app_git('git diff --name-only %s HEAD 2>/dev/null; git status --porcelain | cut -c4-' % head0).split('\n') if x]
            others = [x for x in changed if VISUAL_DIR not in x and 'router/index.js' not in x]
            checks.update({
                '任务完成': last.get('type') == 'completed' and task.get('status') == 'completed',
                '真实模型改了真实代码（按钮文字变了、背景是蓝色）': '已被可视化编辑' in src and re.search(r'background[^;\n]*(blue|#00f\b|#0000ff|#2563eb|#3b82f6|#1d4ed8|rgb\(\s*0,\s*0)', src, re.I) is not None,
                '没有用运行时脚本覆盖页面内容': 'innerHTML' not in src and 'document.querySelector' not in src,
                'Vite 开发服务器已经在提供新的代码': '已被可视化编辑' in served,
                '只动了这一个页面（及路由登记）': not others,
            })
        finally:
            if conv:
                self.delete_conv(conv)
            self.page_db('del', page_id, VISUAL_ROUTE)
            # 清理：路由文件恢复成测试前的内容（属主保持为应用代码的属主），删掉临时页面目录，然后在应用仓库里留一次清理提交
            # （与平台自己的自动保存一样，只在本地，不推送）
            self.app_git('git checkout -q %s -- frontend/src/router/index.js 2>/dev/null; chown 1001:1001 frontend/src/router/index.js 2>/dev/null; true' % head0)
            self.as_app_owner('node', '-e', ROUTE_DEL_JS, timeout=60)
            self.app_git('git add -A >/dev/null 2>&1; git commit -q -m "chore: 移除 TASK-05 可视化编辑测试页" >/dev/null 2>&1; true')
        left = self.sh('ls -d /app/app/frontend/src/views/%s 2>/dev/null | wc -l; grep -c %s /app/app/frontend/src/router/index.js' % (VISUAL_DIR, VISUAL_DIR))[1].split()
        tree = self.app_git('git diff --stat %s HEAD | wc -l' % head0)
        checks['测试页面已清理（页面记录、文件、路由），其余代码与测试前一致'] = left == ['0', '0'] and tree == '0'
        failed = [k for k, v in checks.items() if not v]
        if failed:
            return False, '没通过：' + '、'.join(failed) + '（改动涉及：%s）' % brief(changed, 200)
        return True, '真实模型按"可视化编辑"的需求改了代码（任务用时 %.0fs）：%s' % (secs, '；'.join(k for k, v in checks.items() if v))

    # ================================================================== 发布
    def t_publish(self):
        before = self.J(self.c.get('/api/publish/status', timeout=60)).get('data') or {}
        if before.get('publishing') is True:
            return False, '已有一次发布在进行，没有发起'
        prev = (before.get('latest') or {}).get('id')
        mark = self.p.mark
        t0 = time.time()
        r = self.c.post('/api/app-prod/restart', json_body={}, timeout=120)
        events, latest = [], {}
        end = time.time() + 540
        while time.time() < end:
            self.p.drain(1.5)
            events = [e['o']['record']['status'] for e in self.p.log[mark:] if e['o'].get('type') == 'publish_updated']
            latest = ((self.J(self.c.get('/api/publish/status', timeout=60)).get('data') or {}).get('latest') or {})
            if latest.get('id') and latest.get('id') != prev and latest.get('final'):
                break
        secs = time.time() - t0
        v = self.J(self.c.get('/api/git/versions', timeout=60)).get('data') or {}
        prod_page = Client(self.a.app_prod, timeout=60).get('/', use_cookies=False)
        checks = {
            '发布被登记并跟踪': r.status == 200 and bool(latest),
            '结果来自生产容器的实际启动情况：发布成功': latest.get('status') == 'success' and latest.get('final') is True and (latest.get('durationMs') or 0) > 0,
            '实时事件：构建中 → 结果': events[:1] == ['building'] and bool(events) and events[-1] == latest.get('status'),
            'PROD 的版本取自这次发布': (v.get('prod') or {}).get('reliable') is True and bool((v.get('prod') or {}).get('shortCommit')),
            'DEV 的版本是当前提交': bool((v.get('dev') or {}).get('shortCommit')),
            '发布后 PROD 页面可以打开（标题 DevForge）': prod_page.status == 200 and 'DevForge' in self.text(prod_page),
        }
        failed = [k for k, v in checks.items() if not v]
        detail = '真实发布一次（用时 %.0f 秒）：记录状态 %s（%s）；实时事件 %s；DEV 版本 %s（未提交改动 %s 处）、PROD 版本 %s（可靠=%s）；PROD 首页 HTTP %s' % (
            secs, latest.get('status'), (latest.get('reason') or '没有异常')[:80], ' → '.join(events) or '无', (v.get('dev') or {}).get('shortCommit'),
            (v.get('dev') or {}).get('dirtyCount'), (v.get('prod') or {}).get('shortCommit'), (v.get('prod') or {}).get('reliable'), prod_page.status)
        return (not failed), detail if not failed else '没通过：' + '、'.join(failed) + '；' + detail

    # ================================================================== 搜索
    def t_search(self):
        def timed(path):
            t = time.time()
            r = self.c.get(path, timeout=120)
            return r, int((time.time() - t) * 1000)
        r1, list_ms = timed('/api/conversations/list?limit=100')
        r2, common_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote('的'))
        r3, miss_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote('t05-不存在的词-' + secrets.token_hex(3)))
        r4, needle_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote('页面'))
        rows = self.J(r1).get('data') or []
        longest, size = '', 0
        for x in rows:
            n = len(self.messages(x['id']))
            if n > size:
                longest, size = x['id'], n
        r5, big_ms = timed('/api/conversations/%s/messages' % longest) if longest else (None, 0)
        ok = all(x.status == 200 for x in (r1, r2, r3, r4)) and self.J(r3).get('total') == 0 and not self.leak(r1, r2, r3, r4)
        return ok, '真实数据：会话 %s 条；默认列表 %d ms / %.0f KB；搜索常见字 %d ms（命中 %s 条）、"页面" %d ms（命中 %s 条）；搜不到 %d ms；消息最多的对话（%d 条）加载 %d ms / %.1f MB' % (
            self.J(r1).get('total'), list_ms, len(r1.body) / 1024.0, common_ms, self.J(r2).get('total'), needle_ms, self.J(r4).get('total'), miss_ms, size, big_ms,
            (len(r5.body) / 1048576.0) if r5 is not None else 0)

    # ================================================================== 收尾
    def t_cleanup(self):
        # 前面各部分中途出错时可能留下的测试对话：标题都以 t05- 开头，按标题找出来删掉
        for x in (self.J(self.c.get('/api/conversations/list?archived=all&q=t05-&limit=100')).get('data') or []):
            if (x.get('title') or '').startswith('t05-'):
                self.delete_conv(x['id'])
        _, profiles, _ = self.profiles()
        routes = sorted(x.get('route_path') for x in (self.J(self.c.get('/api/pages')).get('data') or []))
        left = self.sh("ls /tmp/devforge-model-*.json 2>/dev/null | wc -l; ls -d /tmp/devforge-model-test-* 2>/dev/null | wc -l")[1].split()
        app_left = self.sh("ls -d /app/app/frontend/src/views/t05-* 2>/dev/null | wc -l; grep -c 't05-' /app/app/frontend/src/router/index.js")[1].split()
        test_convs = self.J(self.c.get('/api/conversations/list?archived=all&q=t05-')).get('total')
        info, info0 = self.db_info(), (self.st.get('info0') or {})
        head, head0 = self.app_head(), self.st.get('head0') or ''
        same = bool(head0) and self.app_git('git diff --stat %s HEAD | wc -l' % head0) == '0'
        dirty = self.app_git('git status --porcelain | wc -l')
        orphan = [t for t in (self.J(self.c.get('/api/tasks?limit=200')).get('data') or []) if t.get('source') != 'canvas' and not t.get('conversation_title')]
        checks = {
            '测试对话已删除': test_convs == 0,
            '任务中心里没有留下所属会话已不存在的测试任务': orphan == [],
            '临时模型配置已删除': len(profiles) == self.st.get('profiles0', 1) and all('TASK-05' not in (p.get('name') or '') for p in profiles),
            '临时页面记录已删除': routes == self.st.get('routes0', routes),
            '没有残留的配置文件和测试目录': left == ['0', '0'],
            '应用里的测试页面已清理': app_left == ['0', '0'],
            '应用仓库的代码与测试前一致': same,
            '应用仓库没有未提交的改动': dirty == '0',
            '原有数据还在': bool(info0) and info.get('conversations') == info0.get('conversations') and info.get('pages') == info0.get('pages') and info.get('messages') == info0.get('messages'),
            '密钥没有出现在控制台接口和容器日志里': self.log_leak() is False,
        }
        failed = [k for k, v in checks.items() if not v]
        extra = '；应用仓库：版本 %s → %s（测试页面的登记 / 修改 / 清理各留一次本地提交，不推送）' % (head0[:7], head[:7])
        return (not failed), ('%s%s' % ('；'.join(k for k, v in checks.items() if v), extra) if not failed else '没通过：' + '、'.join(failed) + extra)

    # ================================================================== 主流程
    def main(self):
        if self.c.post('/api/auth/login', {'username': self.user, 'password': self.password}, use_cookies=False).status != 200:
            print('登录失败')
            return 2
        self.p = Pump(self.base, '; '.join('%s=%s' % kv for kv in self.c.cookies.items()))
        self.p.connect()
        steps = [
            ('migrated', '迁移/原有数据与配置', self.t_migrated),
            ('apitest', '连接测试/真实接口', self.t_test_api),
            ('clitest', '连接测试/真实 CLI', self.t_test_cli),
            ('isolation', '多模型/并发任务各用各的密钥（真实模型）', self.t_isolation),
            ('resume', '会话恢复/换配置后恢复、恢复不了时的提示（真实模型）', self.t_resume),
            ('access', 'DEV/PROD/打开页面不需要控制台密码（直连 + Nginx）', self.t_access_open),
            ('access', 'DEV/PROD/页面访问密码与升级后的锁定（临时页面，直连 + Nginx）', self.t_access_page),
            ('boundary', '权限边界/新接口未登录不可访问、内部接口只认内部令牌（直连 + Nginx）', self.t_boundary),
            ('visual', '可视化编辑/真实模型按需求改了真实代码', self.t_visual),
            ('publish', '发布/真实发布一次并如实记录', self.t_publish),
            ('search', '搜索/真实数据上的列表、搜索与加载耗时', self.t_search),
            ('cleanup', '收尾/测试数据已清理、没有残留、密钥没有外泄', self.t_cleanup),
        ]
        for key, name, fn in steps:
            self.check(key, name, fn)
        self.p.close()
        n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
        for row in self.rows:
            n[row['result']] += 1
        print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
        if self.a.json:
            with open(self.a.json, 'w', encoding='utf-8') as f:
                json.dump({'label': self.a.label, 'rows': self.rows, 'summary': n}, f, ensure_ascii=False, indent=1)
        return n['FAIL']


def main():
    ap = argparse.ArgumentParser(description='TASK-05 真实环境测试（真实模型、真实 CLI）')
    ap.add_argument('--label', default='部署后')
    ap.add_argument('--control', default='http://127.0.0.1:42617')
    ap.add_argument('--app-dev', default='http://127.0.0.1:53781')
    ap.add_argument('--app-prod', default='http://127.0.0.1:53780')
    ap.add_argument('--nginx-control', default='http://127.0.0.1:8080', help='经 Nginx 的控制台地址（不可用时相关检查标记为未执行）')
    ap.add_argument('--nginx-app', default='http://127.0.0.1:8081')
    ap.add_argument('--nginx-app-prod', default='http://127.0.0.1:8082')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--control-container', default=st.CONTROL_CONTAINER)
    ap.add_argument('--app-container', default=st.APP_CONTAINER)
    ap.add_argument('--app-prod-container', default='digital-avatar-app-prod')
    ap.add_argument('--timeout', type=int, default=60, help='HTTP 请求超时秒数')
    ap.add_argument('--task-timeout', type=int, default=420, help='等待一个真实模型任务结束的最长秒数')
    ap.add_argument('--skip', default='', help='跳过的部分（migrated apitest clitest isolation resume access boundary visual publish search cleanup，逗号分隔）')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    print('== TASK-05 真实环境测试 [%s] %s ==' % (a.label, a.control), flush=True)
    return Real(a).main()


if __name__ == '__main__':
    sys.exit(main())
