#!/usr/bin/env python3
"""TASK-05 功能与安全回归 —— 在挂载了 CLI 替身的隔离实例上运行，不调用模型、不访问外网

每个用例断言"期望的正确行为"。测试数据全部是临机的（实例销毁即消失），密钥都是编造的测试值。

  鉴权       新增接口未登录一律被拒；应用容器用的内部接口只认内部令牌（控制台登录不能代替，反之也不行），返回里没有页面记录
  命名       控制台标题、PWA 名称为 DevForge；传给 CLI 的提示词以 DevForge 自称
  项目       新建 / 修改 / 校验；会话归属项目；在项目里新建对话；应用加入 / 移出项目；删除项目只解除关系
  多模型     接口只返回脱敏信息；掩码不会被当成新密钥；停用 / 删除的约束；安装脚本失败时不切换默认配置且报错里没有密钥；
             并发任务各用各的密钥和模型（任务运行期间临时配置文件的权限、属主、内容）；运行中的任务不因配置修改而变化；
             切换配置后的恢复说明；默认配置与 CLI 全局配置、旧接口保持一致
  连接测试   接口测试区分：通 / 密钥无效 / 模型不存在 / 地址不存在 / 限流 / 服务端错误 / 请求被拒 / 域名无法解析 / 连接被拒绝 / 超时；
             凭据只按一种方式发送；频率限制；脚本类配置不给误导性的结果；
             CLI 测试：可用 / 密钥无效 / 模型不存在 / 一直不返回（按时结束）；同一时间只跑一个；不产生业务任务、不留临时文件
  任务中心   状态只来自真实事件（排队 → 执行 → 收尾 → 完成）；失败与应用验证失败如实记录；排队位置与取消；筛选与分页；
             删除会话时它的任务记录一并删除（运行中的先停掉）
  页面访问   新应用默认不需要密码；设置 / 修改 / 关闭；子路径；失败次数限制；升级前依靠控制台登录保护的应用保持锁定，直到明确处理
  会话管理   搜索命中正文并给出片段、不搜原始执行输出与系统消息；按标题搜索与分页；通配符按字面匹配；
             置顶 / 归档 / 归属项目不改 Session、消息和更新时间，不影响任务执行；灌入测试数据后的搜索与加载耗时
  版本发布   提交历史的搜索与分页；当前版本；回退入口的校验与影响范围；发布结果如实记录

没有在这里覆盖的（都另有出处，不算通过）：
  - 真实模型 / 真实 CLI 的调用：见验收记录里的"真实模型测试"；
  - 应用侧的页面访问闸门（开发环境前端闸门、生产环境服务端闸门、Nginx 路径、Vite HMR、可视化编辑）：需要应用容器与浏览器，
    在部署后的环境里实测；浏览器测试在没有浏览器的机器上无法执行；
  - 服务重启后遗留任务的恢复、未配置内部令牌时的拒绝、升级时的一次性迁移：隔离实例的数据在内存盘里、重启即清空，
    由 deploy/tests/task05_server_unit_test.mjs 覆盖。

安全联锁：只允许对带 security-lab 标签、没有挂载 docker.sock、且 claude 命令确实是替身的容器运行。

用法：
  SECURITY_LAB_DATA_MB=192 bash deploy/tests/security-lab.sh start <镜像> deploy/tests/fake-claude.sh
  python3 -I -B deploy/tests/task05_lab_test.py --label <名称> --json deploy/.run/task05-lab.json
  bash deploy/tests/security-lab.sh stop
"""
import argparse
import importlib.util
import json
import os
import re
import secrets
import sys
import threading
import time
import urllib.parse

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
TOKEN = 'lab-internal-token'
INTERNAL = {'x-internal-token': TOKEN}
MOCK_PORT = 18401
MOCK = 'http://127.0.0.1:%d' % MOCK_PORT

# 容器里的假接口：模拟一个 Anthropic 兼容的服务，按密钥 / 模型给出不同的结果，并把收到的请求（只记密钥末 4 位）写进日志。
# /setup-claude-code.sh 是"代理服务的安装脚本"的替身：记下参数后正常结束（或按要求失败）
MOCK_JS = r"""
const http = require('http');
const fs = require('fs');
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const err = (type, message) => ({ type: 'error', error: { type, message } });
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = req.url.split('?')[0];
    const key = req.headers['x-api-key'] || '';
    const auth = req.headers['authorization'] || '';
    let model = '';
    try { model = JSON.parse(body).model || ''; } catch (e) {}
    fs.appendFileSync('/tmp/ss-fake/mock-api.log', JSON.stringify({ path: url, keyTail: key.slice(-4), bearer: auth.indexOf('Bearer ') === 0, authTail: auth.slice(-4), model }) + '\n');
    if (url === '/setup-claude-code.sh') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(['#!/bin/bash',
        'echo "args: $*" >> /tmp/ss-fake/setup.log',
        'sleep 2',
        'ps -eo args | grep -E "[b]ash -s|[c]url -s" >> /tmp/ss-fake/setup.log',
        'if [ -f /tmp/ss-fake/setup-fail ]; then echo "mock setup failed" >&2; exit 3; fi',
        'exit 0'].join('\n') + '\n');
      return;
    }
    if (key.indexOf('sk-lab-hang') === 0) return;
    if (key.indexOf('sk-lab-bad') === 0) return send(res, 401, err('authentication_error', 'invalid x-api-key'));
    if (model === 'no-such-model') return send(res, 404, err('not_found_error', 'The model does not exist'));
    if (key.indexOf('sk-lab-missing') === 0) return send(res, 404, err('not_found_error', 'Not Found'));
    if (key.indexOf('sk-lab-rate') === 0) return send(res, 429, err('rate_limit_error', 'Number of requests has exceeded your rate limit'));
    if (key.indexOf('sk-lab-5xx') === 0) return send(res, 500, err('api_error', 'Internal server error'));
    if (key.indexOf('sk-lab-req') === 0) return send(res, 400, err('invalid_request_error', 'messages: field required'));
    send(res, 200, { id: 'msg_mock', type: 'message', role: 'assistant', model: model || 'mock', content: [{ type: 'text', text: 'OK' }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } });
  });
}).listen(%d, '127.0.0.1');
""" % MOCK_PORT

# 任务运行期间控制服务写给 CLI 的临时配置文件（只读出模型名、密钥末 4 位、权限等，不输出密钥）
SETTINGS_FILES_JS = r"""
const fs = require('fs');
const out = [];
for (const f of fs.readdirSync('/tmp')) {
  if (!/^devforge-model-[0-9a-f]{24}\.json$/.test(f)) continue;
  try {
    const st = fs.statSync('/tmp/' + f);
    const env = JSON.parse(fs.readFileSync('/tmp/' + f, 'utf8')).env || {};
    out.push({ mode: (st.mode & 0o777).toString(8), uid: st.uid, model: env.ANTHROPIC_MODEL || '', keyTail: (env.ANTHROPIC_API_KEY || '').slice(-4),
      tokenEmpty: env.ANTHROPIC_AUTH_TOKEN === '', base: env.ANTHROPIC_BASE_URL || '', headersEmpty: env.ANTHROPIC_CUSTOM_HEADERS === '',
      aliases: ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'].map((k) => env[k] || '') });
  } catch (e) { out.push({ error: e.message }); }
}
console.log(JSON.stringify(out));
"""

ALIASES = ['ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']


def brief(value, limit=150):
    return json.dumps(value, ensure_ascii=False)[:limit]


def masked(text, secrets_list):
    """把测试密钥从要显示的文字里抹掉（只用于报告）"""
    for s in secrets_list:
        if s and len(s) > 3:
            text = text.replace(s, '****' + s[-4:])
    return text


class Lab:
    def __init__(self, a):
        self.a = a
        self.rows = []
        self.dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
        self.lab = a.lab_container
        self.base = a.control.rstrip('/')
        self.env = load_env(a.env_file)
        self.c = Client(self.base, timeout=a.timeout)
        self.anon = Client(self.base, timeout=a.timeout)
        self.p = None
        self.st = {}            # 各用例共用的临时数据（项目、配置、应用……）
        self.secrets = []       # 测试里用过的密钥（编造的），用来检查有没有从接口或日志里漏出来
        self.hang = None

    # ------------------------------------------------------------------ 输出
    def add(self, name, ok, detail):
        tag = {True: 'PASS', False: 'FAIL', None: 'SKIP'}[ok]
        self.rows.append({'name': name, 'result': tag, 'detail': detail})
        print('%-5s %-36s %s' % (tag, name, detail), flush=True)

    def check(self, name, fn):
        t0 = time.time()
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:300])
        self.add(name, bool(ok), masked('[%.0fs] %s' % (time.time() - t0, detail), self.secrets))
        return bool(ok)

    # ------------------------------------------------------------------ 工具
    def J(self, r):
        try:
            return r.json()
        except ValueError:
            return {}

    def sh(self, cmd, timeout=60):
        r = self.dk.run('exec', self.lab, 'sh', '-c', cmd, timeout=timeout)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip(), r.stderr.decode('utf-8', 'replace').strip()

    def node(self, script, timeout=180):
        r = self.dk.run('exec', self.lab, 'node', '-e', script, timeout=timeout)
        if r.returncode != 0:
            raise RuntimeError('容器内 node 执行失败: %s' % r.stderr.decode('utf-8', 'replace')[:200])
        return r.stdout.decode('utf-8', 'replace').strip()

    def text(self, r):
        return r.body.decode('utf-8', 'replace')

    def leak(self, *responses):
        """这些响应的正文里是否出现了任何测试密钥"""
        for r in responses:
            raw = self.text(r)
            for s in self.secrets:
                if len(s) > 6 and s in raw:
                    return '****' + s[-4:]
        return ''

    def all_logs(self):
        """容器日志（标准输出和标准错误合在一起：服务的 console.error 走的是标准错误）"""
        r = self.dk.run('logs', '--tail', '4000', self.lab, timeout=60)
        return r.stdout.decode('utf-8', 'replace') + r.stderr.decode('utf-8', 'replace')

    def health(self):
        try:
            return self.c.get('/api/health').status
        except Exception:  # noqa: BLE001
            return 0

    def mode(self, m, tag=None):
        cmd = 'echo %s > /tmp/ss-fake/mode' % m
        if tag:
            cmd += ' && echo %s > /tmp/ss-fake/mode-%s' % (m, tag)
        rc, _, err = self.sh(cmd)
        if rc != 0:
            raise RuntimeError('写入剧本失败: %s' % err)

    def cli_mode(self, m):
        self.sh('echo %s > /tmp/ss-fake/cli-mode' % m)

    def calls(self):
        rc, out, _ = self.sh('cat /tmp/ss-fake/calls.log 2>/dev/null')
        rows = []
        for line in (out or '').split('\n'):
            parts = line.split()
            if len(parts) >= 5:
                rows.append(dict(kv.split('=', 1) for kv in parts[1:] if '=' in kv))
        return rows

    def mock_requests(self):
        rc, out, _ = self.sh('cat /tmp/ss-fake/mock-api.log 2>/dev/null')
        rows = []
        for line in (out or '').split('\n'):
            try:
                rows.append(json.loads(line))
            except ValueError:
                pass
        return rows

    def settings_files(self):
        return json.loads(self.node(SETTINGS_FILES_JS) or '[]')

    def task_files(self):
        """任务用的配置文件（只看任务用到的两个模型；CLI 连接测试自己的配置文件不算）"""
        return [f for f in self.settings_files() if f.get('model') in ('model-a', 'model-b')]

    def wait_files(self, count, timeout=25):
        """等任务用的临时配置文件变成 count 个（期间继续接收实时事件）；超时返回当前的"""
        end = time.time() + timeout
        while True:
            self.p.drain(0.3)
            files = self.task_files()
            if len(files) == count:
                return files
            if time.time() - end > 0:
                return files

    def fake_procs(self):
        return int(self.sh("ps -eo args | grep -c '[c]laude.*Reply with exactly: OK'")[1] or 0)

    def new_conv(self, title, **extra):
        r = self.c.post('/api/conversations', json_body=dict({'title': title + '-' + secrets.token_hex(3)}, **extra))
        d = self.J(r)
        if r.status != 200 or not d.get('success'):
            raise RuntimeError('新建对话失败 %s %s' % (r.status, brief(d)))
        return d['data']['id']

    def find_rows(self, pred, max_pages=40):
        """按页取完整个会话列表，再按条件挑（灌入测试数据之后会话可能上千个）"""
        found, offset = [], 0
        for _ in range(max_pages):
            d = self.J(self.c.get('/api/conversations/list?archived=all&limit=100&offset=%d' % offset))
            rows = d.get('data') or []
            found.extend(x for x in rows if pred(x))
            offset += len(rows)
            if len(rows) < 100 or offset >= (d.get('total') or 0):
                break
        return found

    def row(self, conv):
        return (self.find_rows(lambda x: x['id'] == conv) or [{}])[0]

    def messages(self, conv):
        return self.J(self.c.get('/api/conversations/%s/messages' % conv)).get('data') or []

    def send(self, conv, content):
        return self.c.post('/api/conversations/%s/messages' % conv, json_body={'content': content})

    def run(self, conv, content, timeout=90):
        """发送一条消息并等到终态事件；返回 (发送的响应, 用时)"""
        mark = self.p.mark
        t0 = time.time()
        r = self.send(conv, content)
        if r.status != 200:
            raise RuntimeError('发送失败 %s %s' % (r.status, brief(self.J(r))))
        self.p.wait(conv, lambda o: o.get('type') in TERMINAL, timeout, mark)
        self.p.drain(1.0)
        return r, time.time() - t0

    def task(self, task_id):
        return self.J(self.c.get('/api/tasks/%s' % task_id)).get('data') or {}

    def tasks(self, **query):
        return self.J(self.c.get('/api/tasks?' + urllib.parse.urlencode(query)))

    def task_updates(self, conv, mark):
        return [e['o']['task'] for e in self.p.log[mark:]
                if e['o'].get('type') == 'task_updated' and (e['o'].get('task') or {}).get('conversation_id') == conv]

    def mk_profile(self, name, provider='anthropic', key=None, model='mock-model', base=MOCK, proxy_url=None, proxy_key=None, extra=None):
        body = {'name': name, 'provider': provider}
        if key is not None:
            body['apiKey'] = key
            self.secrets.append(key)
        if proxy_key is not None:
            body['proxyKey'] = proxy_key
            self.secrets.append(proxy_key)
        if base is not None and provider != 'zhipu':
            body['baseUrl'] = base
        if proxy_url is not None:
            body['proxyUrl'] = proxy_url
        if model is not None:
            body['model'] = model
        if extra is not None:
            body['extraEnv'] = extra
        r = self.c.post('/api/model-profiles', json_body=body)
        d = self.J(r)
        if r.status != 200 or not d.get('success'):
            raise RuntimeError('创建模型配置失败 %s %s' % (r.status, brief(d)))
        return d['data']

    def profiles(self):
        r = self.c.get('/api/model-profiles')
        d = self.J(r)
        return r, (d.get('data') or []), d.get('defaultId')

    def runtime(self, conv):
        return self.J(self.c.get('/api/model-profiles/runtime?conversationId=%s' % conv)).get('data') or {}

    def meta(self, conv, **patch):
        return self.c.request('PATCH', '/api/conversations/%s/meta' % conv, json_body=patch)

    def policy(self):
        return (self.J(self.anon.request('GET', '/api/app-access/policy', extra_headers=INTERNAL)).get('data') or {}).get('routes') or {}

    def verify(self, route, password):
        return self.anon.request('POST', '/api/app-access/verify', json_body={'route': route, 'password': password}, extra_headers=INTERNAL)

    def wait_policy(self, pred, timeout=8):
        end = time.time() + timeout
        routes = self.policy()
        while not pred(routes) and time.time() < end:
            time.sleep(0.5)
            routes = self.policy()
        return routes

    def page_by_route(self, route):
        rows = self.J(self.c.get('/api/pages')).get('data') or []
        return next((x for x in rows if x.get('route_path') == route), None)

    # ------------------------------------------------------------------ 联锁
    def interlock(self):
        r = self.dk.run('inspect', '--format', '{{index .Config.Labels "self-system.security-lab"}}|{{json .HostConfig.Binds}}', self.lab, timeout=60)
        info = r.stdout.decode('utf-8', 'replace').strip()
        label, _, binds = info.partition('|')
        if label != '1':
            return False, '容器 %s 没有 security-lab 标签，拒绝运行' % self.lab
        if 'docker.sock' in binds:
            return False, '容器 %s 挂载了 docker.sock，不是隔离实例' % self.lab
        rc, out, _ = self.sh('/usr/bin/claude --version')
        if rc != 0 or 'fake' not in out:
            return False, '容器里的 claude 不是替身（输出：%s），拒绝运行' % out[:60]
        self.sh('mkdir -p /tmp/ss-fake && chmod 1777 /tmp/ss-fake && rm -f /tmp/ss-fake/mode-*')
        return True, '已确认 %s 是隔离实例（无 docker.sock），claude 命令是替身' % self.lab

    # ================================================================== 鉴权
    def t_auth_new_apis(self):
        conv = self.new_conv('auth')
        cases = [
            ('GET', '/api/app-projects', None), ('POST', '/api/app-projects', {'name': 'x'}),
            ('PATCH', '/api/app-projects/no-such', {'name': 'x'}), ('DELETE', '/api/app-projects/no-such', None),
            ('GET', '/api/conversations/list', None), ('PATCH', '/api/conversations/%s/meta' % conv, {'pinned': True}),
            ('GET', '/api/model-profiles', None), ('GET', '/api/model-profiles/meta', None), ('GET', '/api/model-profiles/runtime', None),
            ('POST', '/api/model-profiles', {'name': 'x'}), ('PUT', '/api/model-profiles/no-such', {'name': 'x'}),
            ('DELETE', '/api/model-profiles/no-such', None), ('POST', '/api/model-profiles/no-such/default', {}),
            ('POST', '/api/model-profiles/no-such/enabled', {'enabled': False}),
            ('POST', '/api/model-profiles/no-such/test-api', {}), ('POST', '/api/model-profiles/no-such/test-cli', {}),
            ('GET', '/api/tasks', None), ('GET', '/api/tasks/no-such', None), ('POST', '/api/tasks/no-such/cancel', {}),
            ('GET', '/api/page-access/config', None), ('PUT', '/api/pages/no-such/access-password', {'password': 'abcd1234'}),
            ('DELETE', '/api/pages/no-such/access-password', None),
            ('GET', '/api/publish/status', None), ('GET', '/api/publish/records', None), ('POST', '/api/publish', {}), ('POST', '/api/publish/recheck', {}),
            ('GET', '/api/git/commits', None), ('GET', '/api/git/versions', None), ('POST', '/api/git/checkout', {'hash': 'abc1234'}),
            ('POST', '/api/app-prod/restart', {}), ('GET', '/api/settings/claude-config', None),
        ]
        bad = []
        for method, path, body in cases:
            r = self.anon.request(method, path, json_body=body)
            if r.status not in (401, 403):
                bad.append('%s %s -> %s' % (method, path, r.status))
        return not bad, ('%d 个接口未登录访问全部被拒' % len(cases)) if not bad else '没有被拒：' + '；'.join(bad)

    def t_auth_internal(self):
        got = [
            self.anon.request('GET', '/api/app-access/policy').status,
            self.anon.request('GET', '/api/app-access/policy', extra_headers={'x-internal-token': 'wrong-' + TOKEN}).status,
            self.anon.request('POST', '/api/app-access/verify', json_body={'route': '/x', 'password': 'x'}).status,
            self.c.request('GET', '/api/app-access/policy').status,
            self.anon.request('GET', '/api/conversations', extra_headers=INTERNAL).status,
            self.anon.request('GET', '/api/pages', extra_headers=INTERNAL).status,
            self.anon.request('POST', '/api/pages/no-such/access-password', json_body={'password': 'abcd1234'}, extra_headers=INTERNAL).status,
        ]
        return got == [401] * 7, ('无令牌 %s；错误令牌 %s；无令牌的校验请求 %s；仅控制台登录 %s；仅内部令牌访问控制台接口 %s / %s / %s' % tuple(got)) + ('（都应为 401）' if got != [401] * 7 else '（全部 401）')

    def t_auth_internal_shape(self):
        r = self.anon.request('GET', '/api/app-access/policy', extra_headers=INTERNAL)
        d = self.J(r)
        routes = (d.get('data') or {}).get('routes')
        extra = sorted({k for info in (routes or {}).values() for k in info if k not in ('version', 'locked')})
        raw = self.text(r)
        ok = r.status == 200 and isinstance(routes, dict) and not extra and 'hash' not in raw and 'password' not in raw \
            and set(d) == {'success', 'data'} and r.header('cache-control') == 'no-store'
        return ok, '状态 %s；每条路由的字段=%s；正文=%s；Cache-Control=%s' % (r.status, sorted({k for info in (routes or {}).values() for k in info}) or '（还没有受保护的路由）', brief(d, 110), r.header('cache-control'))

    # ================================================================== 命名
    def t_naming(self):
        html = self.text(self.anon.get('/', use_cookies=False))
        m = re.search(r'<title>([^<]*)</title>', html)
        man = self.anon.get('/manifest.json', use_cookies=False)
        names = re.findall(r'"(?:short_)?name"\s*:\s*"([^"]*)"', self.text(man))
        old = 'Digital Avatar' in html or any('Digital Avatar' in n for n in names)
        ok = bool(m) and m.group(1).strip() == 'DevForge' and man.status == 200 and any('DevForge' in n for n in names) and not old
        return ok, '标签页标题=%s；PWA 名称=%s；仍出现旧名称=%s' % (json.dumps(m.group(1).strip() if m else None, ensure_ascii=False), brief(names, 120), old)

    def t_naming_prompt(self):
        rc, out, _ = self.sh("grep -c 'DevForge' /app/control/server/modules/claude.js; grep -ci 'digital avatar' /app/control/server/modules/claude.js")
        new, old = (out.split('\n') + ['?', '?'])[:2]
        return new.isdigit() and int(new) >= 1 and old == '0', 'claude.js（传给 CLI 的提示词所在）里 DevForge 出现 %s 处，旧名称 %s 处' % (new, old)

    # ================================================================== 项目
    def t_project_crud(self):
        name = '项目' + secrets.token_hex(3)
        bad = []
        if self.c.post('/api/app-projects', json_body={'name': '  '}).status != 400:
            bad.append('空名称没有被拒')
        if self.c.post('/api/app-projects', json_body={'name': 'x' * 61}).status != 400:
            bad.append('超长名称没有被拒')
        r = self.c.post('/api/app-projects', json_body={'name': "x'; drop table app_projects;--", 'description': '用户端 / 管理后台'})
        pid = (self.J(r).get('data') or {}).get('id')
        if r.status != 200 or not pid:
            bad.append('新建 %s %s' % (r.status, brief(self.J(r))))
        item = next((x for x in (self.J(self.c.get('/api/app-projects')).get('data') or []) if x.get('id') == pid), None)
        if not item or item.get('app_count') != 0 or item.get('conversation_count') != 0 or item.get('apps') != []:
            bad.append('列表里的新项目不对 %s' % brief(item))
        leaky = [k for k in (item or {}) if 'password' in k.lower() or 'hash' in k.lower()]
        r = self.c.request('PATCH', '/api/app-projects/%s' % pid, json_body={'name': name, 'description': '收银端 / 掌柜后台'})
        d = self.J(r).get('data') or {}
        if r.status != 200 or d.get('name') != name or d.get('description') != '收银端 / 掌柜后台':
            bad.append('修改 %s %s' % (r.status, brief(d)))
        r = self.c.request('PATCH', '/api/app-projects/%s' % pid, json_body={'description': '只改说明'})
        if (self.J(r).get('data') or {}).get('name') != name:
            bad.append('只改说明时名称变了')
        r = self.c.get('/api/app-projects/not-a-valid-id')
        if r.status not in (400, 404):
            bad.append('非法 ID %s' % r.status)
        self.st.update(proj=pid, proj_name=name)
        return not bad and not leaky, ('新建、修改、校验都符合预期；项目 ID %s…' % pid[:8]) if not bad and not leaky else '；'.join(bad + leaky)

    def t_project_conversations(self):
        pid, name = self.st['proj'], self.st['proj_name']
        c1 = self.new_conv('项目对话一', appProjectId=pid)
        c2 = self.new_conv('项目对话二', appProjectId=pid)
        d = self.J(self.c.get('/api/conversations/list?archived=all&projectId=%s' % pid))
        rows = d.get('data') or []
        item = next((x for x in (self.J(self.c.get('/api/app-projects')).get('data') or []) if x['id'] == pid), {})
        legacy = next((x for x in (self.J(self.c.get('/api/conversations')).get('data') or []) if x['id'] == c1), {})
        ok = bool(rows) and all(x['app_project_id'] == pid and x['project_name'] == name for x in rows) \
            and {c1, c2} <= {x['id'] for x in rows} and d.get('total') == len(rows) \
            and item.get('conversation_count', 0) >= 2 \
            and legacy.get('app_project_id') == pid and {'id', 'title', 'created_at', 'updated_at'} <= set(legacy)
        self.st.update(pconv1=c1, pconv2=c2)
        return ok, '项目下有 %d 个对话（都带着项目名）；项目记录的对话数=%s；原有的全量会话接口仍可用并带上归属字段=%s' % (
            len(rows), item.get('conversation_count'), legacy.get('app_project_id') == pid)

    def t_project_conversation_validation(self):
        pid = self.st['proj']
        got = [
            self.c.post('/api/conversations', json_body={'title': 'x', 'appProjectId': 'no-such-project'}).status,
            self.c.post('/api/conversations', json_body={'title': 'x', 'appProjectId': "a'; --"}).status,
            self.c.post('/api/conversations', json_body={'title': 'x', 'modelProfileId': 'no-such-profile'}).status,
            self.c.post('/api/conversations', json_body={'title': 'x', 'appProjectId': pid, 'modelProfileId': 'no-such-profile'}).status,
            self.meta(self.st['pconv1'], appProjectId='no-such-project').status,
        ]
        dangling = self.node("const db=require('/app/control/server/node_modules/better-sqlite3')('/app/data/local.db',{readonly:true});"
                             "console.log(db.prepare(\"SELECT COUNT(*) AS n FROM conversations c WHERE c.app_project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app_projects p WHERE p.id = c.app_project_id)\").get().n)")
        ok = got == [404, 400, 404, 404, 404] and dangling == '0'
        return ok, '不存在的项目 %s / 非法 ID %s / 不存在的模型配置 %s / %s / 整理信息里不存在的项目 %s（应为 404 400 404 404 404）；指向不存在项目的会话 %s 个' % tuple(got + [dangling])

    def t_project_apps(self):
        page, pid = self.st.get('page'), self.st['proj']
        if not page:
            return None, '（前面没有创建出应用，见"任务中心/执行失败与应用验证失败"）'
        route = page['route_path']
        bad = []
        r = self.c.post('/api/app-projects/%s/apps' % pid, json_body={'pageId': page['id']})
        item = self.J(r).get('data') or {}
        if r.status != 200 or item.get('app_count') != 1 or [a['id'] for a in item.get('apps', [])] != [page['id']]:
            bad.append('加入项目 %s %s' % (r.status, brief(item)))
        if any(k in a for a in item.get('apps', []) for k in ('auth_password', 'access_password_hash', 'access_password_updated_at')):
            bad.append('项目里的应用记录带出了口令字段')
        if (self.page_by_route(route) or {}).get('app_project_id') != pid:
            bad.append('应用的归属没有更新')
        if self.c.post('/api/app-projects/%s/apps' % pid, json_body={'pageId': 'no-such-page'}).status != 404:
            bad.append('加入不存在的应用没有被拒')
        p2 = (self.J(self.c.post('/api/app-projects', json_body={'name': '另一个项目'})).get('data') or {}).get('id')
        self.c.post('/api/app-projects/%s/apps' % p2, json_body={'pageId': page['id']})
        left = next((x for x in (self.J(self.c.get('/api/app-projects')).get('data') or []) if x['id'] == pid), {})
        if (self.page_by_route(route) or {}).get('app_project_id') != p2 or left.get('app_count') != 0:
            bad.append('一个应用同时属于两个项目，或原项目的数量不对')
        self.c.request('DELETE', '/api/app-projects/%s/apps/%s' % (p2, page['id']))
        if (self.page_by_route(route) or {}).get('app_project_id') is not None:
            bad.append('移出项目后归属没有清掉')
        self.c.post('/api/app-projects/%s/apps' % pid, json_body={'pageId': page['id']})
        r = self.c.request('DELETE', '/api/app-projects/%s' % pid)
        still = next((x for x in (self.J(self.c.get('/api/app-projects')).get('data') or []) if x['id'] == pid), None)
        after = self.page_by_route(route)
        rows = self.J(self.c.get('/api/conversations/list?archived=all&projectId=%s' % pid)).get('data')
        c1, c2 = self.row(self.st['pconv1']), self.row(self.st['pconv2'])
        if r.status != 200 or still is not None:
            bad.append('删除项目 %s' % r.status)
        if not after or after.get('app_project_id') is not None or after.get('title') != page['title']:
            bad.append('删除项目影响了应用')
        if rows != [] or not c1 or not c2 or c1.get('app_project_id') is not None or c2.get('app_project_id') is not None:
            bad.append('删除项目影响了会话，或没有解除会话的归属')
        self.c.request('DELETE', '/api/app-projects/%s' % p2)
        return not bad, '应用加入 / 移出 / 换项目、删除项目只解除关系：应用还在（%s）、会话还在（%d 个，变为自由会话）' % (after.get('title') if after else '无', 2 if c1 and c2 else 0) if not bad else '；'.join(bad)

    # ================================================================== 多模型
    def t_profiles_masked(self):
        h = secrets.token_hex(2)
        token = 'lab-token-%s-4444' % h
        self.secrets.append(token)
        pa = self.mk_profile('配置 A', key='sk-lab-a-%s-1111' % h, model='model-a')
        pb = self.mk_profile('配置 B', key='sk-lab-b-%s-2222' % h, model='model-b', extra={'CLAUDE_CODE_MAX_OUTPUT_TOKENS': 32000, 'MY_SERVICE_TOKEN': token})
        pz = self.mk_profile('智谱', provider='zhipu', key='sk-lab-zhipu-%s-5555' % h, model=None)
        pp = self.mk_profile('代理', provider='proxy', key=None, proxy_url=MOCK, proxy_key='lab-proxy-%s-3333' % h, model=None)
        self.st.update(pa=pa['id'], pb=pb['id'], pz=pz['id'], pp=pp['id'], key_a='sk-lab-a-%s-1111' % h, key_b='sk-lab-b-%s-2222' % h,
                       proxy_key='lab-proxy-%s-3333' % h, token=token)
        r, data, default = self.profiles()
        conv = self.new_conv('脱敏检查')
        rr = self.c.get('/api/model-profiles/runtime?conversationId=%s' % conv)
        rt = self.c.get('/api/tasks')
        meta = self.c.get('/api/model-profiles/meta')
        leak = self.leak(r, rr, rt, meta)
        by = {x['id']: x for x in data}
        A, B, Z, P = by[pa['id']], by[pb['id']], by[pz['id']], by[pp['id']]
        checks = {
            '第一份配置自动成为默认': default == pa['id'] and A['isDefault'] is True,
            '密钥只给末 4 位': A['hasApiKey'] is True and A['apiKeyMasked'].endswith('1111') and 'apiKey' not in A and 'api_key' not in A,
            '其他参数：数字原样、像密钥的脱敏': B['extraEnv'].get('CLAUDE_CODE_MAX_OUTPUT_TOKENS') == '32000' and str(B['extraEnv'].get('MY_SERVICE_TOKEN', '')).endswith('4444') and token not in json.dumps(B),
            '脚本类配置如实标注': Z['envBased'] is False and Z['hasApiKey'] is True and P['envBased'] is False,
            '代理配置只给代理密钥末 4 位': P['hasProxyKey'] is True and (P['proxyKeyMasked'] or '').endswith('3333') and 'proxyKey' not in P,
            '运行时 / 任务 / 提供商接口同样不含密钥': leak == '' and (self.J(rr).get('data') or {}).get('effective', {}) is not None,
        }
        providers = (self.J(meta).get('data') or {}).get('providers') or []
        checks['提供商清单'] = len(providers) >= 4 and all({'key', 'label', 'envBased', 'hasBaseUrl', 'apiTestSupported'} <= set(p) for p in providers)
        failed = [k for k, v in checks.items() if not v]
        return not failed, ('列表、运行时、任务、提供商接口里都没有出现密钥明文；' + '、'.join('%s=%s' % (k, '通过' if v else '没通过') for k, v in checks.items())) if not failed else '没通过：' + '、'.join(failed) + ('；泄漏 ' + leak if leak else '')

    def t_profiles_mask_keep(self):
        pb = self.st['pb']
        _, data, _ = self.profiles()
        B = next((x for x in data if x['id'] == pb), {})
        r = self.c.request('PUT', '/api/model-profiles/%s' % pb, json_body={'name': '配置 B 改名', 'apiKey': B.get('apiKeyMasked'), 'extraEnv': B.get('extraEnv')})
        after = self.J(r).get('data') or {}
        s1 = r.status == 200 and after.get('name') == '配置 B 改名' and after.get('hasApiKey') is True and self.leak(r) == ''
        r = self.c.post('/api/model-profiles/%s/test-api' % pb, timeout=60)
        reqs = self.mock_requests()
        last = reqs[-1] if reqs else {}
        s2 = (self.J(r).get('data') or {}).get('category') == 'ok' and last.get('keyTail') == '2222'
        s3 = str((after.get('extraEnv') or {}).get('MY_SERVICE_TOKEN', '')).endswith('4444') and self.st['token'] not in json.dumps(after)
        return s1 and s2 and s3, '把接口给的掩码原样提交回去：密钥没有被改掉（接口测试时假接口收到的仍是原来的密钥，末 4 位 %s）；其他参数里的掩码同样不会被当成新值=%s' % (last.get('keyTail'), s3)

    def t_profiles_constraints(self):
        pa, pb = self.st['pa'], self.st['pb']
        h = secrets.token_hex(2)
        self.c.post('/api/model-profiles/%s/default' % pa)
        _, _, default = self.profiles()
        s = {'默认配置是 A': default == pa}
        pc = self.mk_profile('临时配置 C', key='sk-lab-c-%s-6666' % h, model='model-c')
        x = self.new_conv('选定配置 C')
        self.meta(x, modelProfileId=pc['id'])
        rt = self.runtime(x)
        s['会话选定 C'] = (rt.get('selected') or {}).get('id') == pc['id'] and (rt.get('effective') or {}).get('id') == pc['id'] and rt.get('usesFallback') is False
        self.c.post('/api/model-profiles/%s/enabled' % pc['id'], json_body={'enabled': False})
        rt = self.runtime(x)
        s['C 停用后回退到默认并提示'] = (rt.get('selected') or {}).get('id') == pc['id'] and (rt.get('effective') or {}).get('id') == pa and rt.get('usesFallback') is True
        s['不能再选停用的配置'] = self.meta(self.new_conv('选停用的配置'), modelProfileId=pc['id']).status == 400 \
            and self.c.post('/api/conversations', json_body={'title': 'x', 'modelProfileId': pc['id']}).status == 400
        r = self.c.request('DELETE', '/api/model-profiles/%s' % pc['id'])
        s['被会话使用的配置不能删（409）'] = r.status == 409 and '1 个会话' in self.text(r)
        self.meta(x, modelProfileId=None)
        rt = self.runtime(x)
        s['改回跟随默认'] = rt.get('selected') is None and (rt.get('effective') or {}).get('id') == pa
        s['解除使用后可以删除'] = self.c.request('DELETE', '/api/model-profiles/%s' % pc['id']).status == 200
        self.c.post('/api/model-profiles/%s/enabled' % pa, json_body={'enabled': False})
        _, data, default = self.profiles()
        s['停用默认配置后默认标识转给别的可用配置'] = default != pa and (default is None or any(p['id'] == default and p['enabled'] for p in data))
        self.c.post('/api/model-profiles/%s/enabled' % pa, json_body={'enabled': True})
        self.c.post('/api/model-profiles/%s/default' % pa)
        _, _, default = self.profiles()
        s['恢复后默认回到 A'] = default == pa
        self.c.post('/api/model-profiles/%s/enabled' % pb, json_body={'enabled': False})
        s['停用的配置不能设为默认'] = self.c.post('/api/model-profiles/%s/default' % pb).status == 400
        self.c.post('/api/model-profiles/%s/enabled' % pb, json_body={'enabled': True})
        _, _, default = self.profiles()
        s['默认配置仍是 A'] = default == pa
        bad_inputs = [
            {'name': '', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0001'},
            {'name': '缺密钥', 'provider': 'anthropic', 'model': 'm'},
            {'name': '非法提供商', 'provider': 'nope', 'apiKey': 'sk-lab-x-0000'},
            {'name': '地址格式', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0002', 'baseUrl': 'javascript:alert(1)'},
            {'name': '模型含空格', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0003', 'model': 'a b'},
            {'name': '保留变量', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0004', 'extraEnv': {'ANTHROPIC_MODEL': 'x'}},
            {'name': '变量名不合法', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0005', 'extraEnv': {'a-b': 'x'}},
            {'name': '密钥中间有控制字符', 'provider': 'anthropic', 'apiKey': 'sk-lab-x-0006\nabc'},
        ]
        self.secrets += [b['apiKey'] for b in bad_inputs if 'apiKey' in b]
        codes = [self.c.post('/api/model-profiles', json_body=b).status for b in bad_inputs]
        s['不合法的输入一律 400'] = codes == [400] * len(bad_inputs)
        failed = [k for k, v in s.items() if not v]
        return not failed, '停用 / 删除 / 默认 / 输入校验共 %d 项全部符合预期' % len(s) if not failed else '没通过：' + '、'.join(failed) + '；校验状态码 %s' % codes

    def t_profiles_script_fail(self):
        pa, pp, key = self.st['pa'], self.st['pp'], self.st['proxy_key']
        self.sh('touch /tmp/ss-fake/setup-fail && rm -f /tmp/ss-fake/setup.log')
        r = self.c.post('/api/model-profiles/%s/default' % pp, timeout=60)
        _, _, default = self.profiles()
        s1 = r.status == 500 and default == pa and key not in self.text(r)
        for _ in range(10):
            logs = self.all_logs()
            if '操作失败' in logs:
                break
            time.sleep(0.4)
        # 脚本自己的输出不再直接进容器日志（只出现在抹掉密钥之后的报错信息里）
        s1 = s1 and key not in logs and '操作失败' in logs and not re.search(r'^mock setup failed\s*$', logs, re.M)
        self.sh('rm -f /tmp/ss-fake/setup-fail /tmp/ss-fake/setup.log')
        r = self.c.post('/api/model-profiles/%s/default' % pp, timeout=60)
        _, _, default = self.profiles()
        setup = self.sh('cat /tmp/ss-fake/setup.log 2>/dev/null')[1].split('\n')
        argline = next((l for l in setup if l.startswith('args:')), '')
        cmdline = next((l for l in setup if 'sh -c' in l), '')
        s2 = r.status == 200 and default == pp and argline.endswith('--key ' + key) and MOCK + '/setup-claude-code.sh' in cmdline and key not in cmdline
        r = self.c.post('/api/model-profiles/%s/test-api' % pp, timeout=60)
        reqs = self.mock_requests()
        last = reqs[-1] if reqs else {}
        s3 = (self.J(r).get('data') or {}).get('category') == 'ok' and last.get('bearer') is True and last.get('authTail') == '3333' and last.get('keyTail') == ''
        self.cli_mode('ok')
        mark = len(self.calls())
        r = self.c.post('/api/model-profiles/%s/test-cli' % pp, timeout=90)
        line = (self.calls()[mark:] or [{}])[0]
        s4 = (self.J(r).get('data') or {}).get('ok') is True and line.get('mode') == 'cli-ok' and line.get('model') == 'global'
        self.c.post('/api/model-profiles/%s/default' % pa)
        _, _, default = self.profiles()
        s5 = default == pa
        ok = all([s1, s2, s3, s4, s5])
        return ok, '安装脚本失败时不切换默认配置、报错和服务日志里没有密钥、脚本的输出不进容器日志=%s；脚本成功后默认切换、密钥交到了脚本手里而没有写进启动它的命令行=%s；代理方式的接口测试（请求发到代理地址、Bearer 方式）=%s；生效的脚本类配置可以用 CLI 测试（不带 --settings）=%s；切回 A=%s' % (s1, s2, s3, s4, s5)

    def t_isolation_concurrent(self):
        pa, pb = self.st['pa'], self.st['pb']
        x, y = self.new_conv('并发 X'), self.new_conv('并发 Y')
        self.meta(x, modelProfileId=pb)
        self.st.update(conv_x=x, conv_y=y)
        self.mode('ok')
        self.mode('hang', 'hx')
        self.mode('hang', 'hy')
        self.p.drain(0.5)
        self.send(x, '长时间运行的任务一 TAG:hx')
        self.send(y, '长时间运行的任务二 TAG:hy')
        files = self.wait_files(2, 30)
        good = [f for f in files if not f.get('error')]
        by = {f.get('model'): f for f in good}
        a, b = by.get('model-a'), by.get('model-b')
        checks = {
            '两个任务各有一个配置文件': len(files) == 2,
            'X（配置 B）用 model-b 和 B 的密钥': bool(b) and b.get('keyTail') == '2222',
            'Y（默认配置 A）用 model-a 和 A 的密钥': bool(a) and a.get('keyTail') == '1111',
            '文件权限 0600、属主是运行 CLI 的用户': bool(good) and all(f.get('mode') == '600' and f.get('uid') == 1001 for f in good),
            '只带一种凭据': bool(good) and all(f.get('tokenEmpty') is True for f in good),
            '接口地址写明': bool(good) and all(f.get('base') == MOCK for f in good),
            '模型别名都指向本配置的模型': bool(good) and all(f.get('aliases') == [f.get('model')] * 4 for f in good),
            '路由类设置置空': bool(good) and all(f.get('headersEmpty') is True for f in good),
        }
        active = self.tasks(status='active').get('data') or []
        mx = {t['conversation_id']: t for t in active}
        checks['任务记录里的模型与各自的配置对应'] = (mx.get(x) or {}).get('model_name') == 'model-b' and (mx.get(y) or {}).get('model_name') == 'model-a' \
            and (mx.get(x) or {}).get('status') == 'running' and (mx.get(y) or {}).get('status') == 'running'
        if x in mx and y in mx:
            r = self.c.post('/api/tasks/%s/cancel' % mx[x]['id'], json_body={})
            files = self.wait_files(1, 20)
            checks['取消 X 后只剩 Y 的配置文件'] = r.status == 200 and [f.get('model') for f in files] == ['model-a']
            checks['X 已取消、Y 还在执行'] = self.task(mx[x]['id']).get('status') == 'cancelled' and self.task(mx[y]['id']).get('status') == 'running'
            self.c.post('/api/conversations/%s/cancel' % y)
            files = self.wait_files(0, 20)
            checks['Y 结束后配置文件全部删除'] = files == [] and self.task(mx[y]['id']).get('status') == 'cancelled'
        else:
            checks['两个任务都在执行中'] = False
        failed = [k for k, v in checks.items() if not v]
        return not failed, ('两个任务同时运行：%s' % '；'.join(k for k, v in checks.items() if v)) if not failed else '没通过：' + '、'.join(failed)

    def t_isolation_running(self):
        pa, pb, key_a = self.st['pa'], self.st['pb'], self.st['key_a']
        h = secrets.token_hex(2)
        z = self.new_conv('运行中修改配置')
        self.st['conv_z'] = z
        self.mode('hang', 'hz')
        self.p.drain(0.3)
        self.send(z, '长时间运行的任务三 TAG:hz')
        files = self.wait_files(1, 25)
        self.c.request('PUT', '/api/model-profiles/%s' % pa, json_body={'model': 'model-a2', 'apiKey': 'sk-lab-a2-%s-1212' % h})
        self.secrets.append('sk-lab-a2-%s-1212' % h)
        self.c.post('/api/model-profiles/%s/default' % pb)
        self.p.drain(1.5)
        now = self.task_files()
        running = next((t for t in (self.tasks(status='active', conversationId=z).get('data') or [])), {})
        ok = len(now) == 1 and now[0].get('model') == 'model-a' and now[0].get('keyTail') == '1111' \
            and running.get('model_name') == 'model-a'
        task_id = running.get('id')
        self.c.post('/api/conversations/%s/cancel' % z)
        self.wait_files(0, 20)
        self.c.request('PUT', '/api/model-profiles/%s' % pa, json_body={'model': 'model-a', 'apiKey': key_a})
        self.c.post('/api/model-profiles/%s/default' % pa)
        _, _, default = self.profiles()
        after = self.task(task_id) if task_id else {}
        return ok and default == pa and after.get('model_name') == 'model-a', \
            '任务运行期间修改了它所用配置的密钥和模型、并把默认配置换成别的：运行中的任务仍用原来的模型和密钥=%s（%s）；任务记录里的模型=%s；默认配置已恢复=%s' % (
                ok, brief([{k: f.get(k) for k in ('model', 'keyTail')} for f in now]), after.get('model_name'), default == pa)

    def t_isolation_sequential(self):
        pa, pb = self.st['pa'], self.st['pb']
        x, z = self.st['conv_x'], self.st['conv_z']
        self.mode('ok')
        mark = len(self.calls())
        r, secs = self.run(x, '用配置 B 跑一次 TAG:sx')
        d = self.J(r)
        lx = self.calls()[mark:]
        s1 = (d.get('model') or {}).get('profileId') == pb and (d.get('model') or {}).get('modelName') == 'model-b' \
            and len(lx) == 1 and lx[0].get('model') == 'model-b' and lx[0].get('mode') == 'ok'
        mark = len(self.calls())
        r, secs2 = self.run(z, '用默认配置跑一次 TAG:sz')
        d = self.J(r)
        lz = self.calls()[mark:]
        s2 = (d.get('model') or {}).get('profileId') == pa and (d.get('model') or {}).get('modelName') == 'model-a' \
            and len(lz) == 1 and lz[0].get('model') == 'model-a'
        tx = [t for t in (self.tasks(conversationId=x, status='completed').get('data') or [])]
        tz = [t for t in (self.tasks(conversationId=z, status='completed').get('data') or [])]
        s3 = bool(tx) and tx[0].get('model_name') == 'model-b' and bool(tz) and tz[0].get('model_name') == 'model-a'
        s4 = self.task_files() == []
        return all([s1, s2, s3, s4]), '会话选定配置 B：CLI 拿到的模型=%s，用时 %.0fs；跟随默认的会话：%s，用时 %.0fs；任务记录里记的模型与之一致=%s；结束后没有残留的配置文件=%s' % (
            (lx[0].get('model') if lx else None), secs, (lz[0].get('model') if lz else None), secs2, s3, s4)

    def t_resume_notice(self):
        pb = self.st['pb']
        h = secrets.token_hex(2)
        s = self.new_conv('切换模型')
        self.mode('ok')
        self.run(s, '先在默认配置下建立会话 TAG:rs')
        row = self.row(s)
        s1 = bool(row.get('session_id')) and (self.runtime(s).get('resumeCheck') or {}).get('pending') is False
        self.meta(s, modelProfileId=pb)
        rc = self.runtime(s).get('resumeCheck') or {}
        s2 = rc.get('pending') is True and rc.get('sameEndpoint') is True and '同一服务' in (rc.get('notice') or '')
        pd = self.mk_profile('另一个服务', key='sk-lab-d-%s-1313' % h, model='model-d', base='http://127.0.0.1:18402')
        self.meta(s, modelProfileId=pd['id'])
        rc = self.runtime(s).get('resumeCheck') or {}
        s3 = rc.get('pending') is True and rc.get('sameEndpoint') is False and '不同服务' in (rc.get('notice') or '')
        mark = len(self.calls())
        self.run(s, '换了服务之后继续 TAG:rd')
        line = (self.calls()[mark:] or [{}])[0]
        s4 = line.get('resume') == row.get('session_id') and (self.runtime(s).get('resumeCheck') or {}).get('pending') is False
        s5 = (self.runtime(self.new_conv('还没有上下文')).get('resumeCheck') or {}).get('pending') is False
        self.meta(s, modelProfileId=None)
        return all([s1, s2, s3, s4, s5]), '没有切换时不提示=%s；切到同一服务的另一份配置：提示"同一服务"=%s；切到不同服务：提示"不同服务"=%s；下一次任务带着原来的会话 ID 去恢复（%s）、完成后不再提示=%s；新对话不提示=%s' % (
            s1, s2, s3, '是' if line.get('resume') not in (None, '', 'none') else '否', s4 and line.get('resume') not in (None, '', 'none'), s5)

    def t_global_sync(self):
        pa, key_a = self.st['pa'], self.st['key_a']
        js = ("const fs=require('fs');const p='/home/claude/.claude/settings.json';let env={};"
              "try{env=JSON.parse(fs.readFileSync(p,'utf8')).env||{}}catch(e){}"
              "console.log(JSON.stringify({exists:fs.existsSync(p),model:env.ANTHROPIC_MODEL||'',keyIsDefault:(env.ANTHROPIC_API_KEY||'').slice(-4),"
              "tokenCleared:env.ANTHROPIC_AUTH_TOKEN===undefined||env.ANTHROPIC_AUTH_TOKEN==='',base:env.ANTHROPIC_BASE_URL||''}))")
        g = json.loads(self.node(js) or '{}')
        r = self.c.get('/api/settings/claude-config')
        d = self.J(r).get('data') or {}
        s1 = g.get('exists') is True and g.get('model') == 'model-a' and g.get('keyIsDefault') == key_a[-4:] and g.get('tokenCleared') is True and g.get('base') == MOCK
        s2 = r.status == 200 and d.get('provider') == 'anthropic' and d.get('model') == 'model-a' and d.get('apiKey') == '****' + key_a[-4:] and self.leak(r) == ''
        _, _, default = self.profiles()
        return s1 and s2 and default == pa, 'CLI 全局配置与默认配置一致（模型 %s、接口地址 %s、密钥末 4 位 %s、另一种凭据已清）=%s；旧的配置接口返回脱敏值=%s；默认配置是 A=%s' % (
            g.get('model'), g.get('base'), g.get('keyIsDefault'), s1, s2, default == pa)

    # ================================================================== 连接测试
    def t_test_api(self):
        h = secrets.token_hex(2)
        good_key = 'sk-lab-ok-%s' % h
        hang = self.mk_profile('一直不响应', key='sk-lab-hang-%s-7777' % h, model='mock-model')
        box = {}

        def slow():
            box['r'] = self.c.post('/api/model-profiles/%s/test-api' % hang['id'], timeout=90)
        threading.Thread(target=slow, daemon=True).start()
        cases = [
            ('接口通', dict(key=good_key, model='mock-model'), 'ok', 200),
            ('密钥无效', dict(key='sk-lab-bad-%s' % h), 'auth', 401),
            ('模型不存在', dict(key=good_key, model='no-such-model'), 'model', 404),
            ('接口地址不存在', dict(key='sk-lab-missing-%s' % h), 'address', 404),
            ('被限流', dict(key='sk-lab-rate-%s' % h), 'rate_limit', 429),
            ('服务端错误', dict(key='sk-lab-5xx-%s' % h), 'server', 500),
            ('请求被拒', dict(key='sk-lab-req-%s' % h), 'request', 400),
            ('域名无法解析', dict(key=good_key, base='http://no-such-host.invalid'), 'address', None),
            ('连接被拒绝', dict(key=good_key, base='http://127.0.0.1:59999'), 'network', None),
            ('端口不允许访问', dict(key=good_key, base='http://127.0.0.1:9'), 'address', None),
        ]
        rows, bad = [], []
        for label, kwargs, want, want_status in cases:
            p = self.mk_profile('测试-' + label, **kwargs)
            r = self.c.post('/api/model-profiles/%s/test-api' % p['id'], timeout=60)
            d = self.J(r).get('data') or {}
            rows.append('%s→%s' % (label, d.get('category')))
            if r.status != 200 or d.get('ok') is not (want == 'ok') or d.get('category') != want \
                    or (want_status and d.get('httpStatus') != want_status) or not d.get('message') or not isinstance(d.get('latencyMs'), int) or self.leak(r):
                bad.append('%s：HTTP %s %s' % (label, r.status, brief(d)))
            if self.leak(r):
                bad.append('%s：响应里出现了密钥（末 4 位 %s）' % (label, self.leak(r)))
            if label == '接口通':
                again = self.c.post('/api/model-profiles/%s/test-api' % p['id'], timeout=60)
                if again.status != 429 or '秒后再试' not in self.text(again):
                    bad.append('3 秒内重复测试没有被限（HTTP %s）' % again.status)
        time.sleep(1.0)
        hit = [q for q in self.mock_requests() if q.get('path') == '/v1/messages' and q.get('keyTail') == good_key[-4:]]
        one_credential = bool(hit) and all(q.get('bearer') is False for q in hit)
        for _ in range(120):
            if 'r' in box:
                break
            time.sleep(0.5)
        r = box.get('r')
        d = (self.J(r).get('data') or {}) if r is not None else {}
        rows.append('超时→%s' % d.get('category'))
        if r is None or r.status != 200 or d.get('category') != 'timeout' or d.get('ok') is not False or (d.get('latencyMs') or 0) < 20000:
            bad.append('超时：HTTP %s %s' % (getattr(r, 'status', None), brief(d)))
        return not bad and one_credential, ('接口测试 %s；超时用时 %.1f 秒；密钥只用 x-api-key 一种方式发送=%s' % ('、'.join(rows), (d.get('latencyMs') or 0) / 1000.0, one_credential)) if not bad and one_credential \
            else '没通过：' + '；'.join(bad) + ('；凭据发送方式不对' if not one_credential else '')

    def t_test_limits(self):
        pz = self.st['pz']
        s1 = True      # 接口测试的频率限制在上一项里紧跟着第一次测试验证过了
        r = self.c.post('/api/model-profiles/%s/test-api' % pz, timeout=60)
        s2 = r.status == 200 and (self.J(r).get('data') or {}).get('category') == 'unsupported'
        mark = len(self.calls())
        r = self.c.post('/api/model-profiles/%s/test-cli' % pz, timeout=60)
        s3 = r.status == 400 and '设为默认配置' in self.text(r)
        s4 = self.c.post('/api/model-profiles/no-such-profile/test-api', timeout=60).status == 404 \
            and self.c.post('/api/model-profiles/no-such-profile/test-cli', timeout=60).status == 404
        s5 = len(self.calls()) == mark
        return all([s1, s2, s3, s4, s5]), '同一份配置 3 秒内重复测试被限（429）=%s；脚本类配置的接口测试如实回答"无法直连测试"=%s；不是生效配置时不给做 CLI 测试=%s；不存在的配置 404=%s；被拒的测试没有启动 CLI=%s' % (s1, s2, s3, s4, s5)

    def t_test_cli(self):
        h = secrets.token_hex(2)
        c_ok = self.mk_profile('CLI 可用', key='sk-lab-cli-ok-%s-8888' % h, model='cli-model-ok')
        c_auth = self.mk_profile('CLI 密钥无效', key='sk-lab-cli-auth-%s-9999' % h, model='cli-model-auth')
        c_model = self.mk_profile('CLI 模型不存在', key='sk-lab-cli-model-%s-1010' % h, model='cli-model-none')
        hang = self.mk_profile('CLI 一直不返回', key='sk-lab-hang-%s-7777' % h, model='cli-model-hang')
        self.st['ccli_hang'] = hang['id']
        before = (len(self.J(self.c.get('/api/conversations')).get('data') or []), self.tasks(limit=1).get('total'))
        self.st['cli_before'] = before
        out = {}
        self.cli_mode('ok')
        mark = len(self.calls())
        r = self.c.post('/api/model-profiles/%s/test-cli' % c_ok['id'], timeout=90)
        d = self.J(r).get('data') or {}
        line = (self.calls()[mark:] or [{}])[0]
        out['按这份配置完成一次真实调用'] = r.status == 200 and d.get('ok') is True and d.get('category') == 'ok' and (d.get('latencyMs') or 0) > 0 \
            and d.get('detail') == 'OK' and line.get('mode') == 'cli-ok' and line.get('model') == 'cli-model-ok' and self.leak(r) == ''
        out['（这次调用用时 %s 毫秒）' % d.get('latencyMs')] = True
        r2 = self.c.post('/api/model-profiles/%s/test-cli' % c_ok['id'], timeout=90)
        out['15 秒内重复测试被限（429）'] = r2.status == 429
        self.cli_mode('authfail')
        r = self.c.post('/api/model-profiles/%s/test-cli' % c_auth['id'], timeout=90)
        d = self.J(r).get('data') or {}
        out['密钥无效 → 鉴权失败'] = r.status == 200 and d.get('ok') is False and d.get('category') == 'auth' and self.leak(r) == ''
        self.cli_mode('modelfail')
        r = self.c.post('/api/model-profiles/%s/test-cli' % c_model['id'], timeout=90)
        d = self.J(r).get('data') or {}
        out['模型不存在 → 模型问题'] = r.status == 200 and d.get('ok') is False and d.get('category') == 'model' and self.leak(r) == ''
        self.cli_mode('ok')
        _, data, _ = self.profiles()
        A = next((x for x in data if x['id'] == c_ok['id']), {})
        out['测试结果记在配置上'] = bool(A.get('lastCliTest')) and A['lastCliTest'].get('ok') is True and bool(A.get('lastCliTestAt'))
        left = self.sh("ls -d /tmp/devforge-model-test-* 2>/dev/null | wc -l; ls /tmp/devforge-model-*.json 2>/dev/null | wc -l; "
                       "ls -d /home/claude/.claude/projects/*devforge-model-test* 2>/dev/null | wc -l")[1].split()
        out['结束后没有留下临时目录、配置文件、CLI 记录'] = left == ['0', '0', '0']
        after = (len(self.J(self.c.get('/api/conversations')).get('data') or []), self.tasks(limit=1).get('total'))
        out['没有产生对话和任务'] = after == before
        failed = [k for k, v in out.items() if not v]
        passed = [k for k, v in out.items() if v]
        return not failed, ('CLI 测试：' + '；'.join(passed)) if not failed else '没通过：' + '、'.join(failed)

    def cli_hang(self):
        try:
            self.cli_mode('hang')
            c = Client(self.base, timeout=150)
            user, password = self.env.get('AUTH_USERNAME', ''), self.env.get('AUTH_PASSWORD', '')
            c.post('/api/auth/login', {'username': user, 'password': password}, use_cookies=False)
            t0 = time.time()
            r = c.post('/api/model-profiles/%s/test-cli' % self.st['ccli_hang'], timeout=140)
            self.hang = {'status': r.status, 'data': self.J(r), 'secs': time.time() - t0}
        except Exception as e:  # noqa: BLE001
            self.hang = {'error': '%s: %s' % (type(e).__name__, str(e)[:200])}

    def t_test_cli_busy(self):
        busy = self.mk_profile('CLI 并发检查', key='sk-lab-cli-busy-%s' % secrets.token_hex(2), model='cli-model-busy')
        end = time.time() + 30
        started = False
        while time.time() < end:
            if any(c.get('mode') == 'cli-hang' for c in self.calls()):
                started = True
                break
            time.sleep(0.5)
        r = self.c.post('/api/model-profiles/%s/test-cli' % busy['id'], timeout=60)
        r2 = self.c.post('/api/model-profiles/%s/test-api' % busy['id'], timeout=60)
        return started and r.status == 409 and r2.status == 200, '另一个 CLI 测试正在跑=%s；这时再发起一个 → HTTP %s（应为 409）；接口测试不受影响 → HTTP %s' % (started, r.status, r2.status)

    def t_test_no_trace(self):
        dirs = int(self.sh("ls -d /tmp/devforge-model-test-* 2>/dev/null | wc -l")[1] or 0)
        convs, tasks_total = len(self.J(self.c.get('/api/conversations')).get('data') or []), self.tasks(limit=1).get('total')
        projects = self.sh('ls /home/claude/.claude/projects 2>/dev/null')[1].split()
        files = self.settings_files()
        own = len(files) == 1 and files[0].get('mode') == '600' and files[0].get('model') == 'cli-model-hang'
        ok = dirs == 1 and (convs, tasks_total) == self.st['cli_before'] and not any('devforge-model-test' in x for x in projects) and own
        return ok, 'CLI 测试进行中：只有它自己的一个临时目录=%d；对话数 %d、任务数 %s 与测试前一致=%s；没有给 CLI 留下会话记录=%s；只有它自己的一份配置文件（0600、模型 %s）=%s' % (
            dirs, convs, tasks_total, (convs, tasks_total) == self.st['cli_before'], not any('devforge-model-test' in x for x in projects), [f.get('model') for f in files], own)

    def t_cli_hang_result(self):
        h = self.hang or {}
        if 'error' in h:
            return False, '发起测试的线程出错：%s' % h['error']
        d = (h.get('data') or {}).get('data') or {}
        ok = h.get('status') == 200 and d.get('ok') is False and d.get('category') == 'timeout' and '60 秒' in (d.get('message') or '') \
            and 55 <= h.get('secs', 0) <= 85 and (d.get('latencyMs') or 0) >= 55000
        self.cli_mode('ok')
        return ok, 'CLI 一直不返回：%.1f 秒后按超时结束（类别 %s，提示"%s"）' % (h.get('secs', 0), d.get('category'), (d.get('message') or '')[:60])

    # ================================================================== 任务中心
    def wait_task(self, conv, status, timeout=25):
        end = time.time() + timeout
        while True:
            self.p.drain(0.3)
            for t in (self.tasks(status='active', conversationId=conv).get('data') or []):
                if t['status'] == status:
                    return t
            if time.time() - end > 0:
                return {}

    def t_tasks_lifecycle(self):
        pid, name = self.st['proj'], self.st['proj_name']
        conv = self.new_conv('任务生命周期', appProjectId=pid)
        self.mode('ok')
        mark = self.p.mark
        r, secs = self.run(conv, '帮我做一个登录页 TAG:life', timeout=120)
        title = self.row(conv).get('title')
        d = self.J(r)
        updates = self.task_updates(conv, mark)
        statuses = [t['status'] for t in updates]
        t = self.task(d.get('requestId')) if d.get('requestId') else {}
        checks = {
            '状态顺序 排队 → 执行 → 收尾 → 完成': bool(statuses) and statuses[0] == 'queued' and 'running' in statuses and 'finishing' in statuses and statuses[-1] == 'completed',
            '记录为已完成': t.get('status') == 'completed',
            '有实际开始和结束时间': bool(t.get('started_at')) and bool(t.get('finished_at')) and t.get('finished_at') >= t.get('started_at'),
            '模型': t.get('model_name') == 'model-a',
            '项目': t.get('project_id') == pid and t.get('project_name') == name,
            '会话标题与对话一致': bool(title) and t.get('conversation_title') == title,
            '任务名取自消息': (t.get('title') or '').startswith('帮我做一个登录页'),
            '来源': t.get('source') == 'chat',
            '没有百分比': not re.search(r'\d+%', json.dumps(updates, ensure_ascii=False)),
        }
        failed = [k for k, v in checks.items() if not v]
        self.st['life'] = conv
        return not failed, '实时事件里的状态顺序：%s；%s（用时 %.0fs）' % (' → '.join(dict.fromkeys(statuses)) or '无', '、'.join(k for k, v in checks.items() if v) if not failed
                                                           else '没通过：' + '、'.join(failed) + ' ' + brief({k: t.get(k) for k in ('status', 'started_at', 'source', 'model_name', 'title', 'conversation_title', 'project_id')}, 260), secs)

    def t_tasks_queue_cancel(self):
        q = self.new_conv('排队与取消')
        self.mode('hang', 'hq')
        self.p.drain(0.3)
        self.send(q, '占着执行的任务 TAG:hq')
        running = self.wait_task(q, 'running', 25)
        s1 = bool(running) and bool(running.get('started_at'))
        self.send(q, '排在后面的任务')
        time.sleep(0.6)
        self.p.drain(0.5)
        active = self.tasks(status='active', conversationId=q).get('data') or []
        by = {t['status']: t for t in active}
        queued, run = by.get('queued'), by.get('running')
        s2 = bool(queued) and queued.get('queue_position') == 1 and queued.get('started_at') is None and bool(run)
        s = [s1, s2]
        if queued and run:
            r = self.c.post('/api/tasks/%s/cancel' % queued['id'], json_body={})
            tq = self.task(queued['id'])
            s.append(r.status == 200 and tq.get('status') == 'cancelled' and '队列' in (tq.get('reason') or ''))
            s.append('排在后面的任务' not in [m.get('content') for m in self.messages(q)])
            s.append(self.task(run['id']).get('status') == 'running')
            r = self.c.post('/api/tasks/%s/cancel' % run['id'], json_body={})
            tr = self.task(run['id'])
            s.append(r.status == 200 and tr.get('status') == 'cancelled' and '中断' in (tr.get('reason') or ''))
            s.append(self.c.post('/api/tasks/%s/cancel' % run['id'], json_body={}).status == 409)
            s.append(self.wait_files(0, 20) == [])
        names = ['执行中的任务有实际开始时间', '再发一条：排队中、位置 1、未开始', '从任务中心取消这一条排队任务', '它的消息已从队列移除', '执行中的任务不受影响',
                 '取消执行中的任务（原因写明用户中断）', '已结束的任务再取消返回 409', '没有残留的配置文件']
        got = [s1, s2] + s[2:] + [False] * (8 - len(s))
        return all(got), '；'.join('%s=%s' % (n, '通过' if v else '没通过') for n, v in zip(names, got))

    def t_tasks_failures(self):
        f1 = self.new_conv('执行失败')
        self.mode('crash', 'fc')
        r, secs = self.run(f1, '执行到一半异常退出 TAG:fc', timeout=120)
        t1 = self.task(self.J(r).get('requestId') or '')
        s1 = t1.get('status') == 'failed' and bool(t1.get('reason'))
        f2 = self.new_conv('应用验证失败')
        self.mode('page')
        r, secs2 = self.run(f2, '创建一个页面（隔离实例里应用无法启动，验证必然失败） TAG:pg', timeout=240)
        t2 = self.task(self.J(r).get('requestId') or '')
        page = self.page_by_route('/ss-fake-page')
        self.st['page'] = page
        self.mode('ok')
        s2 = t2.get('status') == 'verify_failed' and '验证' in (t2.get('reason') or '') and bool(page)
        return s1 and s2, '异常退出：状态=%s（原因：%s）；应用验证失败：状态=%s（原因：%s），页面已登记=%s；用时 %.0fs / %.0fs' % (
            t1.get('status'), brief((t1.get('reason') or '')[:70], 90), t2.get('status'), brief((t2.get('reason') or '')[:70], 90), bool(page), secs, secs2)

    def t_tasks_filters(self):
        conv, pid = self.st['life'], self.st['proj']
        active = self.tasks(status='active').get('data') or []
        done = self.tasks(status='completed').get('data') or []
        cancelled = self.tasks(status='cancelled').get('data') or []
        proj = self.tasks(projectId=pid).get('data') or []
        one = self.tasks(limit=1)
        two = self.tasks(limit=2, offset=1)
        mine = self.tasks(conversationId=conv).get('data') or []
        bogus = self.c.get('/api/tasks?status=bogus')
        total = self.tasks(limit=1).get('total')
        ok = all(t['status'] in ('queued', 'running', 'finishing') for t in active) and bool(done) and all(t['status'] == 'completed' for t in done) \
            and bool(cancelled) and all(t['status'] == 'cancelled' for t in cancelled) and bool(proj) and all(t['project_id'] == pid for t in proj) \
            and len(one.get('data') or []) == 1 and len(two.get('data') or []) <= 2 and one.get('total') == two.get('total') == total \
            and bool(mine) and all(t['conversation_id'] == conv for t in mine) and bogus.status == 400
        return ok, '按状态（进行中 %d、已完成 %d、已取消 %d）、按项目（%d）、按会话（%d）、分页（limit=1 / offset=1，共 %s 条）、未知状态 400=%s' % (
            len(active), len(done), len(cancelled), len(proj), len(mine), total, bogus.status == 400)

    def cli_procs(self):
        return int(self.sh("ps -eo args | grep -c '^/bin/sh /usr/bin/claude '")[1] or 0)

    def t_tasks_delete_conv(self):
        d = self.new_conv('运行中删除')
        self.mode('hang', 'hd')
        self.p.drain(0.3)
        base = self.cli_procs()
        self.send(d, '运行中删除会话 TAG:hd')
        running = self.wait_task(d, 'running', 25)
        time.sleep(0.5)
        started = self.cli_procs() - base
        r = self.c.request('DELETE', '/api/conversations/%s' % d)
        files = self.wait_files(0, 20)
        after = self.task(running['id']) if running else {'status': '（没有找到任务）'}
        end = time.time() + 15
        while time.time() < end and self.cli_procs() > base:
            time.sleep(0.5)
        procs = self.cli_procs() - base
        gone = self.J(self.c.get('/api/conversations/list?archived=all&q=' + urllib.parse.quote('运行中删除'))).get('total')
        left = self.tasks(conversationId=d).get('total')
        # 已完成的任务也一样：会话删除后，它的任务记录不再留在任务中心里
        f = self.new_conv('完成后删除')
        self.mode('ok', 'fd')
        rf, secs = self.run(f, '删除一个任务已经完成的会话 TAG:fd', timeout=120)
        done = self.task(self.J(rf).get('requestId')) if self.J(rf).get('requestId') else {}
        had = self.tasks(conversationId=f).get('total')
        r2 = self.c.request('DELETE', '/api/conversations/%s' % f)
        left2 = self.tasks(conversationId=f).get('total')
        s1 = bool(running) and started == 1 and r.status == 200 and after == {} and left == 0
        s2 = done.get('status') == 'completed' and had == 1 and r2.status == 200 and left2 == 0
        ok = s1 and files == [] and procs == 0 and gone == 0 and s2
        return ok, '删除正在执行任务的会话：任务确实在跑（CLI 进程 +%d）；接口 %s；任务记录随会话一起删除=%s；CLI 进程已结束（+%d）；配置文件已删除=%s；会话已不存在=%s；删除任务已完成的会话：它的任务记录也一并删除=%s' % (
            started, r.status, s1, procs, files == [], gone == 0, s2)

    # ================================================================== 页面访问
    def set_legacy(self, page_id, on=True):
        self.node("const db=require('/app/control/server/node_modules/better-sqlite3')('/app/data/local.db');db.pragma('busy_timeout=5000');"
                  "db.prepare(%s).run(new Date().toISOString(), %s);console.log('ok')" % (
                      json.dumps("UPDATE interactive_pages SET access_password_hash = '!legacy', access_password_updated_at = ? WHERE id = ?" if on
                                 else "UPDATE interactive_pages SET access_password_hash = NULL, access_password_updated_at = NULL WHERE id = ?"),
                      json.dumps(page_id)))

    def t_access_default(self):
        page = self.st.get('page')
        if not page:
            return None, '（前面没有创建出应用）'
        route = page['route_path']
        self.st['route'] = route
        r = self.verify(route, '')
        d = self.J(r).get('data') or {}
        r2 = self.verify(route + '/detail?x=1', '')
        ok = d.get('protected') is False and d.get('ok') is True and r.status == 200 and route not in self.policy() \
            and page.get('hasAccessPassword') is False and page.get('accessLocked') is False \
            and 'auth_password' not in page and 'access_password_hash' not in page and 'access_password_updated_at' not in page
        return ok, '新建的应用不需要访问密码（直接放行=%s）；应用记录里没有口令字段=%s' % (d.get('ok'), 'auth_password' not in page and 'access_password_hash' not in page)

    def t_access_set(self):
        page, route = self.st['page'], self.st['route']
        pwd = 'lab-pass-' + secrets.token_hex(3)
        self.secrets.append(pwd)
        self.st['pwd'] = pwd
        r = self.c.request('PUT', '/api/pages/%s/access-password' % page['id'], json_body={'password': '123'})
        s1 = r.status == 400
        r = self.c.request('PUT', '/api/pages/%s/access-password' % page['id'], json_body={'password': pwd})
        routes = self.wait_policy(lambda x: route in x)
        info = routes.get(route) or {}
        s2 = r.status == 200 and info.get('locked') is False and info.get('version') not in (None, '', 'legacy') and self.leak(r) == ''
        pages = self.c.get('/api/pages')
        row = self.page_by_route(route)
        s3 = row.get('hasAccessPassword') is True and row.get('accessLocked') is False and 'access_password_hash' not in row and pwd not in self.text(pages) \
            and 'auth_password' not in row and self.leak(pages) == ''
        wrong, empty, right, sub = self.verify(route, 'wrong-' + pwd), self.verify(route, ''), self.verify(route, pwd), self.verify(route + '/detail?x=1', pwd)
        cfg = self.J(self.c.get('/api/page-access/config')).get('data') or {}
        s4 = wrong.status == 401 and (self.J(wrong).get('data') or {}).get('reason') == 'wrong' and self.J(wrong).get('success') is False
        s5 = empty.status == 401 and (self.J(empty).get('data') or {}).get('reason') == 'empty'
        s6 = right.status == 200 and (self.J(right).get('data') or {}).get('ok') is True and self.leak(right) == ''
        s7 = sub.status == 200 and (self.J(sub).get('data') or {}).get('protected') is True
        s8 = cfg.get('internalTokenConfigured') is True and cfg.get('lockedPages') == [] and 'hash' not in json.dumps(cfg)
        return all([s1, s2, s3, s4, s5, s6, s7, s8]), '太短的密码被拒=%s；设置后受保护清单里有了它=%s；应用记录只说明"已设置"=%s；错误密码 401=%s；空密码 401=%s；正确密码放行=%s；子路径同样受保护=%s；控制台配置接口=%s' % (
            s1, s2, s3, s4, s5, s6, s7, s8)

    def t_access_change_clear(self):
        page, route, pwd = self.st['page'], self.st['route'], self.st['pwd']
        new = 'lab-pass-' + secrets.token_hex(3)
        self.secrets.append(new)
        self.st['pwd'] = new
        old_version = (self.policy().get(route) or {}).get('version')
        r = self.c.request('PUT', '/api/pages/%s/access-password' % page['id'], json_body={'password': new})
        routes = self.wait_policy(lambda x: (x.get(route) or {}).get('version') not in (None, old_version))
        s1 = r.status == 200 and self.verify(route, pwd).status == 401 and self.verify(route, new).status == 200
        r = self.c.request('DELETE', '/api/pages/%s/access-password' % page['id'])
        routes = self.wait_policy(lambda x: route not in x)
        d = (self.J(self.verify(route, '')) or {}).get('data') or {}
        s2 = r.status == 200 and d.get('ok') is True and d.get('protected') is False and self.page_by_route(route).get('hasAccessPassword') is False
        r = self.c.request('PUT', '/api/pages/no-such-page/access-password', json_body={'password': new})
        r2 = self.c.request('DELETE', '/api/pages/no-such-page/access-password')
        return s1 and s2 and r.status == 404 and r2.status == 404, '修改密码后旧密码失效、新密码有效=%s；关闭保护后不再需要密码=%s；不存在的应用 404=%s' % (s1, s2, r.status == 404 and r2.status == 404)

    def t_access_legacy(self):
        page, route = self.st['page'], self.st['route']
        self.set_legacy(page['id'], True)
        routes = self.wait_policy(lambda x: (x.get(route) or {}).get('locked') is True)
        time.sleep(0.3)
        cfg = self.J(self.c.get('/api/page-access/config')).get('data') or {}
        row = self.page_by_route(route)
        any_pwd = self.verify(route, 'whatever-pass')
        s1 = (routes.get(route) or {}).get('version') == 'legacy' and (self.J(any_pwd).get('data') or {}).get('reason') == 'locked' and any_pwd.status == 401
        s2 = any(x.get('id') == page['id'] and x.get('route') == route for x in (cfg.get('lockedPages') or [])) and row.get('accessLocked') is True
        # 明确关闭保护 → 解锁且不再需要密码
        r = self.c.request('DELETE', '/api/pages/%s/access-password' % page['id'])
        routes = self.wait_policy(lambda x: route not in x)
        s3 = r.status == 200 and (self.J(self.verify(route, '')) or {}).get('data', {}).get('ok') is True
        # 或者设置访问密码 → 像普通受保护的应用一样工作
        self.set_legacy(page['id'], True)
        self.wait_policy(lambda x: (x.get(route) or {}).get('locked') is True)
        r = self.c.request('PUT', '/api/pages/%s/access-password' % page['id'], json_body={'password': self.st['pwd']})
        routes = self.wait_policy(lambda x: route in x and not (x.get(route) or {}).get('locked'))
        s4 = r.status == 200 and self.verify(route, self.st['pwd']).status == 200 and self.page_by_route(route).get('accessLocked') is False
        return all([s1, s2, s3, s4]), '升级前依靠控制台登录保护的应用：已锁住、任何密码都打不开（原因"locked"）=%s；控制台列在待处理清单里=%s；明确关闭保护后解锁=%s；或者设置访问密码后正常工作=%s' % (s1, s2, s3, s4)

    def t_access_rate_limit(self):
        route, pwd = self.st['route'], self.st['pwd']
        codes = []
        for i in range(12):
            r = self.verify(route, 'wrong-%d' % i)
            codes.append((r.status, (self.J(r).get('data') or {}).get('reason')))
        right = self.verify(route, pwd)
        s1 = codes[:9] == [(401, 'wrong')] * 9 and codes[10] == (429, 'rate_limited')
        s2 = right.status == 429 and (self.J(right).get('data') or {}).get('retryAfterSec', 0) > 0
        self.c.request('DELETE', '/api/pages/%s/access-password' % self.st['page']['id'])
        self.wait_policy(lambda x: route not in x)
        return s1 and s2, '连续输错：前 9 次 401（原因 wrong），第 11 次 %s；期间正确的密码也暂时不放行（429，%s 秒后恢复）=%s；测试后已关闭这个应用的访问密码' % (
            codes[10], (self.J(right).get('data') or {}).get('retryAfterSec'), s2)

    # ================================================================== 会话管理
    def q(self, query, **extra):
        params = dict(extra, q=query)
        r = self.c.get('/api/conversations/list?' + urllib.parse.urlencode(params))
        return r, self.J(r)

    def t_conv_search(self):
        needle = 'unicorn-%s' % secrets.token_hex(4)
        m = self.new_conv('搜索目标')
        self.st.update(conv_m=m, needle=needle)
        self.mode('ok')
        # 首条消息会变成对话标题（原有行为），所以暗号放在第二条消息里，这样按标题搜不到它
        self.run(m, '我们先随便聊一句，这条消息里没有任何特别的关键词')
        self.run(m, '请记住暗号 %s，以后用它验证身份' % needle)
        title_kept = needle not in (self.row(m).get('title') or '')
        r, d = self.q(needle, archived='all')
        rows = d.get('data') or []
        s1 = d.get('total') == 1 and rows[0]['id'] == m and rows[0]['match'] == 'content' and needle in (rows[0].get('snippet') or '') and len(rows[0].get('snippet') or '') <= 190
        self.st['search_detail'] = '共 %s 条，match=%s，片段长度 %d：%s' % (d.get('total'), rows[0].get('match') if rows else None, len((rows[0].get('snippet') or '')) if rows else 0, brief((rows[0].get('snippet') or '')[:80], 120) if rows else '')
        in_raw = any('parent_tool_use_id' in (x.get('raw_output') or '') for x in self.messages(m))
        has_system = any(x.get('role') == 'system' and '中断' in (x.get('content') or '') for c in (self.st.get('conv_y'), self.st.get('conv_z')) for x in self.messages(c))
        s2 = in_raw and self.q('parent_tool_use_id', archived='all')[1].get('total') == 0
        s3 = has_system and self.q('任务已被用户中断', archived='all')[1].get('total') == 0
        s4 = self.q(needle)[1].get('total') == 1 and self.q(needle, archived='1')[1].get('total') == 0 and title_kept
        return all([s1, s2, s3, s4]), '按正文搜索：命中 1 个、带上下文片段=%s（%s）；原始执行输出里的词搜不到=%s；系统提示里的词搜不到=%s；默认只搜未归档=%s' % (s1, self.st.get('search_detail'), s2, s3, s4)

    def t_conv_title_paging(self):
        tag = 't05-%s' % secrets.token_hex(3)
        ids = [self.new_conv('%s-第%d个' % (tag, i)) for i in range(1, 4)]
        _, d = self.q(tag, archived='all')
        s1 = d.get('total') == 3 and {x['id'] for x in (d.get('data') or [])} == set(ids) and all(x['match'] == 'title' and x['snippet'] is None for x in (d.get('data') or []))
        _, a = self.q(tag, archived='all', limit=2, offset=0)
        _, b = self.q(tag, archived='all', limit=2, offset=2)
        s2 = len(a.get('data') or []) == 2 and a.get('total') == 3 and a.get('limit') == 2 and len(b.get('data') or []) == 1 \
            and not ({x['id'] for x in a['data']} & {x['id'] for x in b['data']}) and {x['id'] for x in b['data']} <= set(ids)
        _, c = self.q(tag, archived='all', limit=500)
        s3 = c.get('limit') == 100 and len(c.get('data') or []) == 3
        return all([s1, s2, s3]), '按标题搜索=%s；分页（每页 2 条：2 + 1，不重复不遗漏）=%s；每页上限 100=%s' % (s1, s2, s3)

    def t_conv_like_literal(self):
        tag = 'pct%%lit-%s' % secrets.token_hex(3)
        self.new_conv(tag)
        total = lambda query: self.q(query, archived='all')[1].get('total')   # noqa: E731
        s1 = total('%lit-') == 1
        s2 = total('____') == 0 and total('%') == 1
        s3 = total("x' OR 1=1 --") == 0 and total("'; DROP TABLE conversations;--") == 0 and total('(') == 0
        s4 = total('词' * 300) == 0 and bool(self.row(self.st['conv_m']))
        return all([s1, s2, s3, s4]), '%% 按字面匹配=%s；下划线不当作通配符=%s；带 SQL 或正则写法的关键词不出错也不扩大范围=%s；超长关键词不出错=%s' % (s1, s2, s3, s4)

    def t_conv_meta_invariant(self):
        m, needle = self.st['conv_m'], self.st['needle']
        before, msgs = self.row(m), [x['id'] for x in self.messages(m)]
        mark = self.p.mark
        r = self.meta(m, pinned=True)
        d = self.J(r)
        self.p.drain(0.6)
        s1 = r.status == 200 and (d.get('data') or {}).get('pinned') is True and d.get('changed') is True
        events = [e['o'] for e in self.p.log[mark:] if e['o'].get('type') == 'conversation_updated']
        s2 = bool(events) and events[0]['conversation']['id'] == m and events[0]['conversation']['pinned'] is True
        row = self.row(m)
        s3 = row.get('updated_at') == before.get('updated_at') and row.get('session_id') == before.get('session_id') and [x['id'] for x in self.messages(m)] == msgs
        first = (self.J(self.c.get('/api/conversations/list?limit=5')).get('data') or [{}])[0]
        s4 = first.get('id') == m
        calls_mark = len(self.calls())
        self.mode('ok')
        self.run(m, '置顶之后继续对话 TAG:mp', timeout=120)
        line = (self.calls()[calls_mark:] or [{}])[0]
        s5 = line.get('resume') not in (None, '', 'none') and line.get('resume') == before.get('session_id')
        snap, msgs = self.row(m), [x['id'] for x in self.messages(m)]
        self.meta(m, archived=True)
        row = self.row(m)
        live = [x['id'] for x in (self.J(self.c.get('/api/conversations/list?archived=0&limit=100')).get('data') or [])]
        arch = [x['id'] for x in (self.q(snap['title'], archived='1')[1].get('data') or [])]
        s6 = row.get('archived') is True and row.get('updated_at') == snap.get('updated_at') and row.get('session_id') == snap.get('session_id') and [x['id'] for x in self.messages(m)] == msgs
        s7 = m not in live and arch == [m]
        r = self.c.request('PATCH', '/api/conversations/%s' % m, json_body={'title': '改名后的对话'})
        s8 = r.status == 200 and self.row(m).get('title') == '改名后的对话'
        self.meta(m, archived=False, pinned=False)
        row = self.row(m)
        s9 = row.get('archived') is False and row.get('pinned') is False
        s10 = self.meta(m, appProjectId='no-such-project').status == 404 and self.meta('no-such-conversation', pinned=True).status == 404
        checks = [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10]
        return all(checks), ('置顶 / 归档 / 改名：置顶=%s；实时事件=%s；不改更新时间、会话 ID 和消息=%s；置顶的排最前=%s；置顶后任务照常带着原会话 ID 执行=%s；归档不改更新时间、会话 ID 和消息=%s；从未归档列表移到已归档列表=%s；原有的改名接口可用=%s；取消归档和置顶=%s；不存在的会话 / 项目 404=%s' % tuple(bool(v) for v in checks)) \
            if all(checks) else '没通过：' + '、'.join(n for n, v in zip(['置顶', '实时事件', '不改更新时间', '排最前', '任务照常', '归档不变', '归档列表', '改名', '取消', '404'], checks) if not v)

    def t_conv_perf(self):
        big = self.new_conv('长对话（测试数据）')
        free_mb = int(self.sh("df -m /app/data | awk 'NR==2{print $4}'")[1] or 0)
        n = max(20, min(800, int((free_mb - 45) / 0.03)))
        needle_big, needle_last = 'needle-big-%s' % secrets.token_hex(4), 'needle-last-%s' % secrets.token_hex(4)
        script = (PERF_JS.replace('__N__', str(n)).replace('__BIG__', json.dumps(big))
                  .replace('__NEEDLE_BIG__', json.dumps(needle_big)).replace('__NEEDLE_LAST__', json.dumps(needle_last)))
        t0 = time.time()
        info = json.loads(self.node(script, timeout=400) or '{}')
        secs = time.time() - t0

        def timed(path):
            t = time.time()
            r = self.c.get(path, timeout=180)
            return r, int((time.time() - t) * 1000)
        r1, list_ms = timed('/api/conversations/list?limit=100')
        _, title_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote('性能测试对话 7'))
        r3, content_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote(needle_big))
        _, miss_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote('绝不存在的词-zzz'))
        r5, big_ms = timed('/api/conversations/%s/messages' % big)
        r6, last_ms = timed('/api/conversations/list?archived=all&q=' + urllib.parse.quote(needle_last))
        d1, d3, d6 = self.J(r1), self.J(r3), self.J(r6)
        big_bytes = len(r5.body)
        s = {
            '默认列表只取一页': r1.status == 200 and len(d1.get('data') or []) == 100 and d1.get('total', 0) >= n and len(r1.body) < 400 * 1024,
            '搜到最老那条长对话里的正文': r3.status == 200 and d3.get('total') == 1 and (d3.get('data') or [{}])[0].get('id') == big,
            '搜到最后灌入的对话': r6.status == 200 and d6.get('total') == 1 and (d6.get('data') or [{}])[0].get('id') != big,
            '长对话的消息能完整加载': r5.status == 200 and len(self.J(r5).get('data') or []) == 300,
            '耗时：列表 < 1.5 秒': list_ms < 1500,
            '耗时：标题搜索 < 1.5 秒': title_ms < 1500,
            '耗时：正文搜索 < 1.5 秒': content_ms < 1500,
            '耗时：搜不到 < 1.5 秒': miss_ms < 1500,
            '耗时：长对话加载 < 5 秒': big_ms < 5000,
        }
        failed = [k for k, v in s.items() if not v]
        return not failed, ('灌入 %s 个对话 + 1 个 300 条消息的长对话（共 %s 条消息，数据库 %s MB，灌入用时 %.0fs）之后：默认列表 %d ms / %.0f KB；标题搜索 %d ms；正文搜索 %d ms；搜不到 %d ms；最后灌入的 %d ms；长对话加载 %d ms / %.1f MB%s' % (
            info.get('n', '?'), info.get('messages', '?'), info.get('dbMB', '?'), secs, list_ms, len(r1.body) / 1024.0, title_ms, content_ms, miss_ms, last_ms, big_ms, big_bytes / 1048576.0,
            '' if not failed else '；没通过：' + '、'.join(failed)))

    # ================================================================== 版本与发布
    def t_git_history(self):
        rc, head, err = self.sh('cd /app/app && git rev-parse HEAD 2>/dev/null')
        if rc != 0:
            return None, '应用目录还不是 Git 仓库（%s），跳过' % err[:60]
        # 造 5 个真的改了文件的提交（每次改同一个文件，并新增一个文件），用来看搜索、分页和回退的实际效果
        marker = 't05-history-%s' % secrets.token_hex(3)
        rc, _, err = self.sh("cd /app/app && mkdir -p lab-test && for i in 1 2 3 4 5; do echo \"version $i\" > lab-test/version.txt; echo \"step $i\" > lab-test/step-$i.txt; "
                             "git add -A && git -c user.name=lab-test -c user.email=lab@test.invalid commit -q -m '%s 第 '$i' 次提交' || exit 1; done" % marker)
        if rc != 0:
            return False, '造测试提交失败：%s' % err[:100]
        hashes = self.sh("cd /app/app && git rev-list --max-count=5 HEAD")[1].split()
        self.st.update(head=hashes[0], older=hashes[3])

        def q(query, **extra):
            return self.J(self.c.get('/api/git/commits?' + urllib.parse.urlencode(dict(extra, q=query))))
        d = self.J(self.c.get('/api/git/commits'))
        s1 = d.get('total', 0) >= 5 and sum(1 for x in (d.get('data') or []) if x.get('current')) == 1 \
            and (d.get('data') or [{}])[0].get('commit') == hashes[0] and all({'hash', 'commit', 'message', 'date', 'author', 'current'} <= set(x) for x in d.get('data') or [])
        d = q(marker)
        s2 = d.get('total') == 5 and all(marker in x['message'] for x in (d.get('data') or []))
        a, b = q(marker, limit=2, offset=0), q(marker, limit=2, offset=4)
        s3 = [x['message'][-7:] for x in (a.get('data') or [])] == ['第 5 次提交', '第 4 次提交'] and a.get('total') == 5 and a.get('limit') == 2 and a.get('offset') == 0 \
            and [x['message'][-7:] for x in (b.get('data') or [])] == ['第 1 次提交'] and b.get('offset') == 4
        s4 = q(marker + ' AND nothing').get('total') == 0 and q('(').get('total') == 0 and q("'; drop table x;--").get('total') == 0
        r = self.c.get('/api/git/versions')
        v = self.J(r).get('data') or {}
        dev = v.get('dev') or {}
        s5 = r.status == 200 and dev.get('commit') == hashes[0] and isinstance(dev.get('dirtyCount'), int) and bool(dev.get('date')) and bool(dev.get('message')) \
            and (v.get('prod') or {}).get('reliable') is False and bool((v.get('prod') or {}).get('reason'))
        checks = [s1, s2, s3, s4, s5]
        return all(checks), '历史 %s 条、当前提交只标一个=%s；按提交说明搜索=%s；分页（第 1 页 2 条、第 3 页 1 条，不重复不遗漏）=%s；带特殊字符的关键词按字面处理=%s；当前版本（提交 %s…、未提交改动 %s 处）、PROD 版本取不到时如实说明=%s' % (
            d.get('total') if isinstance(d, dict) else '?', s1, s2, s3, s4, hashes[0][:7], dev.get('dirtyCount'), s5) if all(checks) else \
            '没通过：' + '、'.join(n for n, v in zip(['历史与当前标记', '搜索', '分页', '特殊字符', '版本信息'], checks) if not v) + ' ' + brief([x['message'][-9:] for x in (a.get('data') or [])] + [x['message'][-9:] for x in (b.get('data') or [])])

    def t_git_checkout(self):
        if 'older' not in self.st:
            return None, '（依赖上一项）'
        older, head = self.st['older'], self.st['head']

        def content():
            return self.sh('cd /app/app && cat lab-test/version.txt')[1]
        codes = [
            self.c.post('/api/git/checkout', json_body={'hash': 'abc'}).status,
            self.c.post('/api/git/checkout', json_body={'hash': '--help; rm -rf /'}).status,
            self.c.post('/api/git/checkout', json_body={}).status,
            self.c.post('/api/git/checkout', json_body={'hash': 'z' * 40}).status,
            self.c.post('/api/git/checkout', json_body={'hash': '0' * 40}, timeout=90).status,
        ]
        s1 = codes[:3] == [400, 400, 400] and codes[3] == 400 and codes[4] in (400, 404, 500)
        r1 = self.c.post('/api/git/checkout', json_body={'hash': older}, timeout=120)
        d1 = self.J(r1)
        data = d1.get('data') or {}
        s2 = r1.status == 200 and d1.get('success') is True and data.get('scope') == 'repository' and data.get('affects') == 'all-apps' and data.get('prodNeedsPublish') is True
        now = self.sh('cd /app/app && git rev-parse HEAD; git log -1 --format=%s; git status --porcelain | wc -l')[1].split('\n')
        after_content = content()
        s3 = after_content == 'version 2' and len(now) == 3 and now[0] != head and now[1].startswith('Rollback to ') and now[2] == '0'
        r2 = self.c.post('/api/git/checkout', json_body={'hash': head}, timeout=120)
        back_content = content()
        s4 = r2.status == 200 and back_content == 'version 5'
        # 回退到与当前内容相同的版本：如实说明，不把 git 的原始报错抛给界面
        current = self.sh('cd /app/app && git rev-parse HEAD')[1]
        r3 = self.c.post('/api/git/checkout', json_body={'hash': current}, timeout=120)
        s5 = r3.status == 409 and '一致' in self.text(r3)
        checks = [s1, s2, s3, s4, s5]
        if all(checks):
            return True, '不合法 / 不存在的提交号被拒（%s）' % codes + '；回退到较早的提交：接口 %s，明确告知这是整个仓库的回退、影响所有应用、生产环境要重新发布；代码确实回到那时的内容（version.txt=%s），并生成新的"Rollback to"提交、工作区干净' % (r1.status, after_content) \
                + '；再回退回最新（version.txt=%s）' % back_content + '；内容相同的版本如实提示"已经一致"' 
        names = ['提交号校验 %s' % codes, '回退接口 %s %s' % (r1.status, brief(d1, 160)), '代码内容与提交 %s / %s' % (after_content, brief(now, 120)), '回退回最新 %s %s' % (r2.status, back_content), '相同版本 %s %s' % (r3.status, brief(self.text(r3), 80))]
        return False, '没通过：' + '；'.join(n for n, v in zip(names, checks) if not v)

    def t_publish(self):
        mark = self.p.mark
        r = self.c.post('/api/app-prod/restart', timeout=120)
        self.p.drain(1.5)
        st = self.J(self.c.get('/api/publish/status', timeout=60))
        data = st.get('data') or {}
        latest = data.get('latest') or {}
        rec = self.J(self.c.get('/api/publish/records', timeout=60))
        events = [e['o']['record']['status'] for e in self.p.log[mark:] if e['o'].get('type') == 'publish_updated']
        v = (self.J(self.c.get('/api/git/versions', timeout=60)).get('data') or {})
        s1 = r.status == 500 and self.J(r).get('success') is False
        s2 = data.get('publishing') is False and latest.get('status') == 'failed' and latest.get('final') is True and bool(latest.get('reason')) and bool(latest.get('finishedAt')) \
            and isinstance(st.get('statuses'), list)
        s3 = (rec.get('total') or 0) >= 1 and all(x.get('status') in st.get('statuses', []) for x in (rec.get('data') or []))
        s4 = events[:1] == ['building'] and events[-1:] == ['failed']
        s5 = (v.get('latestPublish') or {}).get('status') == 'failed' and (v.get('prod') or {}).get('reliable') is False
        r = self.c.post('/api/publish/recheck', json_body={'id': latest.get('id')}, timeout=60)
        s6 = r.status == 200 and (self.J(r).get('data') or {}).get('status') == 'failed'
        # 主动发布接口（/api/publish）：重启失败时如实报错，服务不能因此崩溃
        r = self.c.post('/api/publish', timeout=120)
        rec2 = self.J(self.c.get('/api/publish/records', timeout=60))
        s7 = r.status == 500 and self.J(r).get('success') is False and self.health() == 200 and (rec2.get('total') or 0) >= (rec.get('total') or 0) + 1
        return all([s1, s2, s3, s4, s5, s6, s7]), '隔离实例里生产容器不存在：发布接口如实报错（HTTP %s）=%s；状态接口：构建中 → 启动失败（原因：%s）=%s；发布历史=%s；实时事件 %s=%s；版本接口里的最近一次发布=%s；重新检查已结束的记录原样返回=%s' % (
            r.status, s1, brief((latest.get('reason') or '')[:60], 70), s2, s3, ' → '.join(events) or '无', s4, s5, s6) + '；主动发布接口同样如实报错且服务仍在=%s' % s7

    def t_final(self):
        files = self.settings_files()
        left = self.sh("ls -d /tmp/devforge-model-test-* 2>/dev/null | wc -l; ls /tmp/devforge-model-*.json 2>/dev/null | wc -l; "
                       "ps -eo args | grep -c '[c]laude.*Reply with exactly: OK'; ps -eo stat --no-headers | grep -c '^Z' || true")[1].split()
        logs = self.all_logs()
        leaked = sorted({s[-4:] for s in self.secrets if len(s) > 6 and s in logs})
        ok = self.health() == 200 and files == [] and left[:2] == ['0', '0'] and left[2:3] == ['0'] and left[3:4] == ['0'] and not leaked
        return ok, '服务健康=%s；残留的任务配置文件 %d 个；残留的测试目录 %s 个；还在运行的 CLI 测试进程 %s 个；僵尸进程 %s 个；服务日志里出现的测试密钥=%s（共检查 %d 个密钥）' % (
            self.health() == 200, len(files), left[0] if left else '?', left[2] if len(left) > 2 else '?', left[3] if len(left) > 3 else '?', leaked or '无', len(self.secrets))

    # ------------------------------------------------------------------ 主流程
    def main(self):
        ok, why = self.interlock()
        print('模式：%s' % why, flush=True)
        if not ok:
            return 2
        user, password = self.env.get('AUTH_USERNAME', ''), self.env.get('AUTH_PASSWORD', '')
        if self.c.post('/api/auth/login', {'username': user, 'password': password}, use_cookies=False).status != 200:
            print('登录失败')
            return 2
        self.p = Pump(self.base, '; '.join('%s=%s' % kv for kv in self.c.cookies.items()))
        self.p.connect()
        self.dk.write_file(self.lab, '/tmp/ss-fake/mock.js', MOCK_JS.encode())
        self.dk.run('exec', '-d', self.lab, 'node', '/tmp/ss-fake/mock.js')
        time.sleep(1.0)

        self.check('鉴权/新增接口未登录一律被拒', self.t_auth_new_apis)
        self.check('鉴权/内部接口只认内部令牌', self.t_auth_internal)
        self.check('鉴权/内部接口的返回不带页面记录', self.t_auth_internal_shape)
        self.check('命名/控制台标题与 PWA 名称为 DevForge', self.t_naming)
        self.check('命名/传给 CLI 的提示词以 DevForge 自称', self.t_naming_prompt)
        self.check('项目/新建、修改、校验', self.t_project_crud)
        self.check('项目/会话归属项目', self.t_project_conversations)
        self.check('项目/新建对话时项目与模型配置必须存在', self.t_project_conversation_validation)
        self.check('多模型/接口只返回脱敏信息', self.t_profiles_masked)
        self.check('多模型/掩码不会被当成新密钥保存', self.t_profiles_mask_keep)
        self.check('多模型/停用、删除、默认与输入校验', self.t_profiles_constraints)
        self.check('多模型/安装脚本失败不切换默认配置，报错里没有密钥', self.t_profiles_script_fail)
        self.check('连接测试/接口测试给出准确原因', self.t_test_api)
        self.check('连接测试/频率限制与脚本类配置', self.t_test_limits)
        self.check('连接测试/CLI 测试：可用、密钥无效、模型不存在', self.t_test_cli)
        thread = threading.Thread(target=self.cli_hang, daemon=True)
        thread.start()
        time.sleep(4)
        self.check('连接测试/同一时间只跑一个 CLI 测试', self.t_test_cli_busy)
        self.check('连接测试/不产生对话和任务、不留会话记录', self.t_test_no_trace)
        self.check('多模型/并发任务各用各的密钥和模型', self.t_isolation_concurrent)
        self.check('多模型/运行中的任务不因配置修改而变化', self.t_isolation_running)
        self.check('多模型/会话选定的配置与默认配置各自生效', self.t_isolation_sequential)
        self.check('多模型/切换配置后的恢复说明', self.t_resume_notice)
        self.check('多模型/默认配置与 CLI 全局配置、旧接口保持一致', self.t_global_sync)
        self.check('任务中心/状态只来自真实事件', self.t_tasks_lifecycle)
        self.check('任务中心/排队位置与取消', self.t_tasks_queue_cancel)
        self.check('任务中心/执行失败与应用验证失败如实记录', self.t_tasks_failures)
        self.check('任务中心/筛选与分页', self.t_tasks_filters)
        self.check('任务中心/删除会话时任务记录一并删除', self.t_tasks_delete_conv)
        self.check('页面访问/新应用默认不需要密码', self.t_access_default)
        self.check('页面访问/设置与校验', self.t_access_set)
        self.check('页面访问/修改与关闭', self.t_access_change_clear)
        self.check('页面访问/升级前依靠控制台登录的应用保持锁定', self.t_access_legacy)
        self.check('页面访问/失败次数限制', self.t_access_rate_limit)
        self.check('会话管理/搜索命中正文并给出片段', self.t_conv_search)
        self.check('会话管理/按标题搜索与分页', self.t_conv_title_paging)
        self.check('会话管理/通配符按字面匹配', self.t_conv_like_literal)
        self.check('会话管理/置顶、归档、改名不改会话内容且不影响任务', self.t_conv_meta_invariant)
        self.check('会话管理/大数据量下的搜索与加载耗时', self.t_conv_perf)
        self.check('项目/应用加入、移出项目；删除项目只解除关系', self.t_project_apps)
        self.check('版本/提交历史的搜索、分页与当前版本', self.t_git_history)
        self.check('版本/回退入口的校验与影响范围', self.t_git_checkout)
        self.check('发布/结果如实记录', self.t_publish)
        thread.join(timeout=150)
        self.check('连接测试/CLI 一直不返回时按时结束', self.t_cli_hang_result)
        self.p.drain(0.5)
        self.check('收尾/服务健康，没有残留的配置文件、进程和密钥', self.t_final)
        self.p.close()

        n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
        for row in self.rows:
            n[row['result']] += 1
        print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
        if self.a.json:
            with open(self.a.json, 'w', encoding='utf-8') as f:
                json.dump({'label': self.a.label, 'rows': self.rows, 'summary': n}, f, ensure_ascii=False, indent=1)
        return n['FAIL']


PERF_JS = r"""
const Database = require('/app/control/server/node_modules/better-sqlite3');
const fs = require('fs');
const db = new Database('/app/data/local.db');
db.pragma('journal_mode = WAL');
const N = __N__, BIG = __BIG__, NEEDLE_BIG = __NEEDLE_BIG__, NEEDLE_LAST = __NEEDLE_LAST__;
const words = '页面 登录 按钮 数据 接口 用户 订单 列表 搜索 表单 header footer button modal request response schema render component async await export import default function';
const txt = (seed, len) => (words + ' 编号' + seed + ' ').repeat(Math.ceil(len / 200) + 1).slice(0, len);
const now = Date.now();
const ic = db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)');
const im = db.prepare('INSERT INTO messages (id, conversation_id, role, content, raw_output, created_at) VALUES (?, ?, ?, ?, ?, ?)');
db.transaction(() => {
  for (let i = 0; i < N; i++) {
    const id = 'perf-conv-' + i, t = new Date(now - (N - i) * 60000).toISOString();
    ic.run(id, '性能测试对话 ' + i, t, t);
    for (let j = 0; j < 6; j++) im.run('perf-msg-' + i + '-' + j, id, j % 2 ? 'assistant' : 'user', (i === N - 1 && j === 0 ? NEEDLE_LAST + ' ' : '') + txt(i * 10 + j, 700), txt(i * 10 + j + 3, 2500), t);
  }
  const tb = new Date(now - 365 * 86400000).toISOString();
  for (let j = 0; j < 300; j++) im.run('perf-big-' + j, BIG, j % 2 ? 'assistant' : 'user', (j === 0 ? NEEDLE_BIG + ' ' : '') + txt(j, 1500), txt(j + 500, 20000), tb);
})();
const size = fs.statSync('/app/data/local.db').size;
db.close();
console.log(JSON.stringify({ n: N, messages: N * 6 + 300, dbMB: Math.round(size / 1048576 * 10) / 10 }));
"""


def main():
    ap = argparse.ArgumentParser(description='TASK-05 功能与安全回归（隔离实例 + CLI 替身）')
    ap.add_argument('--label', default='task05', help='这次运行的名称')
    ap.add_argument('--control', default='http://127.0.0.1:42690', help='隔离实例的控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '.run', 'security-lab.env'))
    ap.add_argument('--lab-container', default='self-system-security-lab')
    ap.add_argument('--timeout', type=int, default=60, help='HTTP 请求超时秒数')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    print('== TASK-05 隔离实例测试 [%s] %s ==' % (a.label, a.control), flush=True)
    return Lab(a).main()


if __name__ == '__main__':
    sys.exit(main())
