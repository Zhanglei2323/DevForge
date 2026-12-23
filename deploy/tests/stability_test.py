#!/usr/bin/env python3
"""稳定性回归测试（TASK-04C）—— 在挂载了 CLI 替身的隔离实例上运行，不调用模型

用例断言的是"期望的正确行为"。同一份脚本先在修复前的镜像上跑（暴露问题），再在修复后的镜像上跑（应当全部通过）。

  文本块   模型分多个文本块输出时，块之间应有换行；流式输出同样
  F1       取消任务后能立即继续发送消息；连续发送、取消、重发正常；会话之间互不影响；多轮会话恢复不被破坏
  F2       取消后只有一条中断提示和一个 cancelled 事件，不出现"失败"分支，界面不会一直等下去
  F3       任务正常结束、被取消、异常退出之后，任务留下的后台进程都被回收；不误杀服务进程和无关进程
  F5       应用验证没有通过时，任务不能显示为普通的"完成"，要给出真实原因
  F14      任务开始前的目录属主处理不能让整个服务暂停响应
  收尾取消 模型回复之后的收尾阶段（登记页面、重启并验证应用、提交版本）点中断：做完当前这一步就停下，
           如实说明停在哪里，不保存回复、不显示完成；中断之后发来的消息照常处理（对话页与画板各一例）
  F3 多任务 两个任务同时运行时各回收各的进程，互不影响；之后两个会话都能继续执行
  F3 看护  任务留下的是看护进程（收到 SIGTERM 不退出，子进程没了就再拉起一个）：收尾期间新拉起的子进程也要回收
  删除会话 画板任务运行期间删除它的会话：任务按出错结束，保存失败提示时的错误不会把整个服务带崩

安全联锁：只允许对带 security-lab 标签、没有挂载 docker.sock、且 claude 命令确实是替身的容器运行。

用法：
  bash deploy/tests/security-lab.sh start <镜像> deploy/tests/fake-claude.sh
  python3 -I -B deploy/tests/stability_test.py --label 修复前 --json deploy/.run/stability-before.json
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
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket, WSClosed, Docker, load_env = st.Client, st.WebSocket, st.WSClosed, st.Docker, st.load_env

TERMINAL = ('completed', 'error', 'cancelled')
FIRST = "I'll read the instructions file first."


class Pump:
    """一条 WebSocket 连接加一个事件日志。读到的事件全部留存，按对话取用。"""

    def __init__(self, base, cookie):
        self.base, self.cookie, self.log, self.ws, self.connected = base, cookie, [], None, {}

    def connect(self):
        self.ws = WebSocket(self.base.replace('http://', 'ws://').replace('https://', 'wss://') + '/', cookie=self.cookie, origin=self.base, timeout=15)
        self.ws.connect()
        got = self.ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        self.connected = got[0] if isinstance(got, tuple) else got      # 服务端在连接建立时发来的当前状态

    def close(self):
        if self.ws:
            try:
                self.ws.close()
            except Exception:  # noqa: BLE001
                pass
            self.ws = None

    def _recv(self, timeout):
        if not self.ws:
            self.connect()
        try:
            _, payload = self.ws.recv_message(timeout=timeout)
        except TimeoutError:
            return None
        except (WSClosed, ConnectionError, OSError):
            self.ws = None            # 连接断了：下一次读取时重连
            return None
        try:
            o = json.loads(payload.decode('utf-8', 'replace'))
        except ValueError:
            return None
        self.log.append({'t': time.time(), 'conv': o.get('conversationId'), 'o': o})
        return o

    def wait(self, conv, pred, timeout, mark=0):
        """等到 conv 的事件满足 pred 为止；返回那个事件，超时返回 None。"""
        end = time.time() + timeout
        while True:
            for e in self.log[mark:]:
                if e['conv'] == conv and pred(e['o']):
                    return e['o']
            left = end - time.time()
            if left <= 0:
                return None
            self._recv(min(left, 1.0))

    def drain(self, seconds, mark=None):
        end = time.time() + seconds
        while time.time() < end:
            self._recv(min(0.5, max(0.05, end - time.time())))
        return len(self.log) if mark is None else mark

    def events(self, conv, mark=0):
        return [e['o'] for e in self.log[mark:] if e['conv'] == conv]

    @property
    def mark(self):
        return len(self.log)


class Suite:
    def __init__(self, a):
        self.a = a
        self.rows = []
        self.dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
        self.lab = a.lab_container
        self.base = a.control.rstrip('/')
        self.env = load_env(a.env_file)
        self.c = Client(self.base, timeout=a.timeout)
        self.p = None

    # ------------------------------------------------------------------ 输出
    def add(self, name, ok, detail):
        tag = {True: 'PASS', False: 'FAIL', None: 'SKIP'}[ok]
        self.rows.append({'name': name, 'result': tag, 'detail': detail})
        print('%-5s %-34s %s' % (tag, name, detail), flush=True)

    def check(self, name, fn):
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:300])
        self.add(name, bool(ok), detail)
        return bool(ok)

    # ------------------------------------------------------------------ 工具
    def sh(self, cmd, timeout=60):
        r = self.dk.run('exec', self.lab, 'sh', '-c', cmd, timeout=timeout)
        return r.returncode, r.stdout.decode('utf-8', 'replace').strip(), r.stderr.decode('utf-8', 'replace').strip()

    def mode(self, m, tag):
        rc, _, err = self.sh('echo %s > /tmp/ss-fake/mode && echo %s > /tmp/ss-fake/tag' % (m, tag))
        if rc != 0:
            raise RuntimeError('写入剧本失败: %s' % err)

    def bg_count(self, tag):
        rc, out, _ = self.sh("ps -eo args | grep -c '[s]s-fake-bg-%s '" % tag)
        return int(out or 0)

    def user_proc_alive(self, tag):
        rc, out, _ = self.sh("ps -eo args | grep -c '[s]s-fake-user-%s '" % tag)
        return int(out or 0) > 0

    def calls(self):
        rc, out, _ = self.sh('cat /tmp/ss-fake/calls.log 2>/dev/null')
        rows = []
        for line in (out or '').split('\n'):
            parts = line.split()
            if len(parts) >= 4:
                rows.append(dict(kv.split('=', 1) for kv in parts[1:4]))
        return rows

    def send(self, conv, content):
        r = self.c.post('/api/conversations/%s/messages' % conv, json_body={'content': content})
        return r

    def run(self, conv, content, timeout=60, mark=None):
        """发送一条消息并等到终态事件，返回这期间该对话的事件列表。"""
        mark = self.p.mark if mark is None else mark
        r = self.send(conv, content)
        if r.status != 200:
            raise RuntimeError('发送失败 -> %s' % r.status)
        self.p.wait(conv, lambda o: o.get('type') in TERMINAL, timeout, mark)
        self.p.drain(0.6)
        return self.p.events(conv, mark)

    def wait_bg(self, tag, timeout=25):
        """等替身把后台进程留出来；期间继续接收事件。"""
        end = time.time() + timeout
        while time.time() < end:
            self.p.drain(0.25)
            if self.bg_count(tag) > 0:
                return True
        return False

    def messages(self, conv):
        return self.c.get('/api/conversations/%s/messages' % conv).json().get('data') or []

    def conv_row(self, conv):
        return next((x for x in self.c.get('/api/conversations').json().get('data') or [] if x['id'] == conv), {})

    def new_conv(self, title='stability'):
        return self.c.post('/api/conversations', json_body={'title': title + '-' + secrets.token_hex(3)}).json()['data']['id']

    def types(self, events):
        return [e.get('type') for e in events]

    def cancel(self, conv):
        return self.c.post('/api/conversations/%s/cancel' % conv)

    def tag(self, prefix):
        return prefix + '-' + secrets.token_hex(4)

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
        self.sh('mkdir -p /tmp/ss-fake && chmod 1777 /tmp/ss-fake')
        return True, '已确认 %s 是隔离实例（无 docker.sock），claude 命令是替身' % self.lab

    # ------------------------------------------------------------------ 用例
    def t_text_blocks(self, conv):
        tag = self.tag('tb')
        self.mode('ok', tag)
        ev = self.run(conv, '文本块拼接检查 TAG:%s' % tag)
        chunks = [e.get('message') or '' for e in ev if e.get('type') == 'claude_output']
        want = FIRST + '\n\nFAKE-REPLY-%s\n\n正文第二段' % tag
        got = next((m.get('content') for m in self.messages(conv) if m.get('role') == 'assistant'), '')
        ok = got == want and len(chunks) == 2 and chunks[1].startswith('\n\nFAKE-REPLY')
        return ok, ('存库回复=%s；流式第 2 块开头=%s' % (
            json.dumps(got[:60], ensure_ascii=False), json.dumps(chunks[1][:12]) if len(chunks) > 1 else '无')) + ('' if ok else '；期望块之间空一行')

    def t_f1_idle_cancel(self):
        conv = self.new_conv('f1-idle')
        mark = self.p.mark
        r = self.cancel(conv)
        self.p.drain(0.8)                      # 先收完这次取消产生的事件，再去发消息
        cancel_types = self.types(self.p.events(conv, mark))
        system_after_cancel = [m['content'] for m in self.messages(conv) if m.get('role') == 'system']
        tag = self.tag('idle')
        self.mode('ok', tag)
        ev = self.run(conv, '空闲时取消之后再发消息 %s' % tag, timeout=20)
        replied = any('FAKE-REPLY-%s' % tag in (m.get('content') or '') for m in self.messages(conv) if m.get('role') == 'assistant')
        ok = r.status == 200 and replied and not system_after_cancel
        return ok, '空闲会话调用取消 -> %s（wasRunning=%s；事件 %s；写入的系统消息 %d 条：%s）；随后发送的消息 -> 事件 %s；得到回复=%s' % (
            r.status, r.json().get('wasRunning'), ' → '.join(cancel_types) or '无', len(system_after_cancel),
            '、'.join(json.dumps(x, ensure_ascii=False) for x in system_after_cancel), ' → '.join(self.types(ev)) or '无', replied)

    def t_f1_cancel_then_send(self, rounds=3):
        conv = self.new_conv('f1-cancel')
        tag0 = self.tag('s0')
        self.mode('ok', tag0)
        self.run(conv, '先建立会话 %s' % tag0)
        session = self.conv_row(conv).get('session_id')
        notes, ok_all = [], bool(session)
        for i in range(1, rounds + 1):
            hang_tag, next_tag = self.tag('hang%d' % i), self.tag('next%d' % i)
            self.mode('hang', hang_tag)
            mark = self.p.mark
            calls_mark = len(self.calls())
            self.send(conv, '第 %d 轮：会长时间运行的任务 TAG:%s' % (i, hang_tag))
            got_first = self.p.wait(conv, lambda o: o.get('type') == 'claude_output', 25, mark)
            # 先把剧本切回 ok（运行中的任务不受影响），再取消，取消一返回立刻发下一条
            self.mode('ok', next_tag)
            t_cancel = time.time()
            r = self.cancel(conv)
            self.send(conv, '第 %d 轮：取消后立即发送 TAG:%s' % (i, next_tag))
            mark2 = self.p.mark
            self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 30, mark)
            self.p.drain(2.0)
            after = [e for e in self.p.log[mark2:] if e['conv'] == conv]
            ev_after = [e['o'] for e in after]
            replies = [m for m in self.messages(conv) if m.get('role') == 'assistant' and 'FAKE-REPLY-%s' % next_tag in (m.get('content') or '')]
            reruns = [m for m in self.messages(conv) if m.get('role') == 'assistant' and 'FAKE-REPLY-%s' % hang_tag in (m.get('content') or '')]
            calls = [c for c in self.calls()[calls_mark:] if c['mode'] != 'fix']
            lost_session = [c for c in calls if c['resume'] == 'none']
            session_now = self.conv_row(conv).get('session_id')
            ok = bool(got_first) and len(replies) == 1 and not reruns and session_now == session and not lost_session and 'error' not in self.types(ev_after)
            ok_all = ok_all and ok
            notes.append('第 %d 轮%s：取消后 %.1fs 新消息得到回复（%d 条）；被取消的任务%s；会话 ID %s；取消之后的调用 %s' % (
                i, '' if ok else '（未通过）', max(0.0, after[-1]['t'] - t_cancel) if after else -1, len(replies),
                '没有被重新执行' if not reruns else '被重新执行并产出了 %d 条回复' % len(reruns),
                '未变' if session_now == session else '变了（%s -> %s）' % (session, session_now),
                '、'.join('%s(resume=%s)' % (c['mode'], c['resume']) for c in calls) or '无'))
        return ok_all, '；'.join(notes)

    def t_f1_other_conversation(self):
        a, b = self.new_conv('f1-a'), self.new_conv('f1-b')
        hang_tag, b_tag = self.tag('other'), self.tag('bb')
        self.mode('ok', b_tag)
        self.run(a, '建立会话 TAG:%s' % self.tag('setup'))
        self.mode('hang', hang_tag)
        mark_a = self.p.mark
        self.send(a, '长时间运行 TAG:%s' % hang_tag)
        t0 = time.time()
        self.mode('ok', b_tag)
        ev_b = self.run(b, '另一个会话正常任务 TAG:%s' % b_tag, timeout=30)
        dt = time.time() - t0
        first_a = self.p.wait(a, lambda o: o.get('type') == 'claude_output', 20, mark_a)
        self.cancel(a)
        self.p.drain(1.5)
        session_b = self.conv_row(b).get('session_id')
        replied_b = any('FAKE-REPLY-%s' % b_tag in (m.get('content') or '') for m in self.messages(b) if m.get('role') == 'assistant')
        ev_a_after = self.p.events(a, mark_a)
        ok = replied_b and 'completed' in self.types(ev_b) and bool(first_a) and bool(session_b) and 'completed' not in self.types(ev_a_after)
        return ok, 'A 运行期间 B 的任务 %.1fs 完成（事件 %s，得到回复=%s）；B 的会话 ID %s；取消 A 之后 A 的事件 %s' % (
            dt, ' → '.join(self.types(ev_b)), replied_b, '已保存' if session_b else '丢失', ' → '.join(self.types(ev_a_after)))

    def t_f2_cancel_messages(self):
        conv = self.new_conv('f2')
        self.mode('ok', 'f2-setup')
        self.run(conv, '建立会话')
        self.mode('hang', 'f2')
        mark = self.p.mark
        self.send(conv, '会被取消的任务')
        self.p.wait(conv, lambda o: o.get('type') == 'claude_output', 25, mark)
        mark_c = self.p.mark
        self.cancel(conv)
        self.p.drain(4.0)
        ev = self.p.events(conv, mark_c)
        types = self.types(ev)
        sys_msgs = [m['content'] for m in self.messages(conv) if m.get('role') == 'system']
        interrupted = [s for s in sys_msgs if '中断' in s]
        self.p.close()
        self.p.connect()
        still_processing = conv in ((self.p.log[-1]['o'] if self.p.log else {}).get('processing') or [])
        ok = types == ['cancelled'] and len(interrupted) == 1 and '失败' not in ''.join(interrupted) and not still_processing
        return ok, '取消后的事件：%s；数据库里的系统消息 %d 条：%s；重连后该会话仍显示为处理中=%s%s' % (
            ' → '.join(types) or '无', len(interrupted), '、'.join(json.dumps(s, ensure_ascii=False) for s in interrupted), still_processing,
            '' if ok else '；期望只有一个 cancelled 事件和一条中断提示')

    def t_f2_first_task(self):
        """新会话的第一条任务被取消（还没有保存模型会话 ID）。修复前，取消错误在这里会走到失败分支：
        再写入"失败: 任务已被用户中断"并广播出错，同一次取消出现两条提示；之后发来的消息也会被中断标记丢掉"""
        conv = self.new_conv('f2-first')
        tag = self.tag('f2-first')
        self.mode('hang', tag)
        mark = self.p.mark
        self.send(conv, '新会话的第一条任务 %s' % tag)
        self.p.wait(conv, lambda o: o.get('type') == 'claude_output', 25, mark)
        mark_c = self.p.mark
        self.cancel(conv)
        self.p.drain(4.0)
        types = self.types(self.p.events(conv, mark_c))
        sys_msgs = [m.get('content') or '' for m in self.messages(conv) if m.get('role') == 'system']
        one = types == ['cancelled'] and len(sys_msgs) == 1 and '中断' in sys_msgs[0] and '失败' not in sys_msgs[0]
        # 取消之后在这个新会话里接着发消息
        self.mode('ok', tag)
        mark_n = self.p.mark
        self.send(conv, '取消之后的下一条消息 %s' % tag)
        last = self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 30, mark_n)
        self.p.drain(0.6)
        replies = [m for m in self.messages(conv) if m.get('role') == 'assistant']
        next_ok = bool(last) and last.get('type') == 'completed' and len(replies) == 1
        ok = one and next_ok
        return ok, '取消后的事件：%s；数据库里的系统消息 %d 条：%s；取消之后发的下一条消息 %s%s' % (
            ' → '.join(types) or '无', len(sys_msgs), '、'.join(json.dumps(x, ensure_ascii=False) for x in sys_msgs),
            '正常完成并得到回复' if next_ok else '没有得到回复（终态事件 %s，助手回复 %d 条）' % (last.get('type') if last else '超时', len(replies)),
            '' if ok else '；期望只有一个 cancelled 事件和一条"任务已被用户中断"')

    def t_f3(self, kind):
        conv = self.new_conv('f3-' + kind)
        tag = self.tag(kind)
        self.mode({'end': 'bg', 'cancel': 'bg-hang', 'crash': 'crash'}[kind], tag)
        mark = self.p.mark
        self.send(conv, '留下后台进程的任务 %s' % tag)
        left = self.wait_bg(tag)
        if kind == 'cancel':
            self.cancel(conv)
            self.p.drain(1.0)
        else:
            self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 30, mark)
        self.p.drain(4.5)                      # 给回收留出宽限期
        n = self.bg_count(tag)
        zombies = self.zombies()
        ev = self.types(self.p.events(conv, mark))
        ok = left and n == 0 and zombies == 0
        return ok, '任务方式=%s；后台进程出现过=%s；任务结束后仍在运行=%d 个；实例里的僵尸进程=%d 个；任务事件 %s；服务健康=%s；无关进程仍存活=%s' % (
            {'end': '正常结束', 'cancel': '被取消', 'crash': 'CLI 异常退出'}[kind], left, n, zombies, ' → '.join(dict.fromkeys(ev)),
            self.health() == 200, self.user_proc_alive(self.user_tag))

    def lab_log(self, since):
        """隔离实例自 since（epoch 秒）以来的日志"""
        iso = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(since - 1))
        r = self.dk.run('logs', '--since', iso, self.lab, timeout=60)
        return (r.stdout + r.stderr).decode('utf-8', 'replace')

    def wait_idle(self, conv, timeout):
        """等 conv 的任务完全结束（服务端不再把它列为处理中）；期间继续接收事件。返回是否等到"""
        end = time.time() + timeout
        while True:
            try:
                busy = conv in ((self.c.get('/api/queue/status').json().get('data') or {}).get('processing') or [])
            except Exception:  # noqa: BLE001
                busy = True
            if not busy or time.time() >= end:
                return not busy
            self.p.drain(0.5)

    def t_canvas_delete_running(self):
        """画板任务运行期间删除它的会话：任务结束时保存不了回复，按出错结束即可，不能把整个服务带崩"""
        r = self.c.post('/api/projects', json_body={'name': 'stability-del-conv', 'description': ''})
        proj = (r.json().get('data') or {}).get('id') if r.status == 200 else None
        if not proj:
            return False, '创建画板项目失败 -> %s' % r.status
        tag, conv = self.tag('dc'), None
        try:
            rc, _, err = self.sh('echo bg-late > /tmp/ss-fake/mode-%s' % tag)
            if rc != 0:
                raise RuntimeError('写入剧本失败: %s' % err)
            mark = self.p.mark
            r = self.c.post('/api/projects/%s/request' % proj, json_body={'prompt': '稍后回复 TAG:%s' % tag})
            data = r.json().get('data') or {}
            conv, node_id = data.get('conversationId'), data.get('requestNodeId')
            started = self.p.wait(conv, lambda o: o.get('type') == 'processing', 20, mark) if conv else None
            t_d = time.time()
            r = self.c.request('DELETE', '/api/conversations/%s' % conv) if conv else None      # 任务还在运行时删除会话
            deleted = bool(r is not None and r.status == 200)
            end = self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 40, mark) if conv else None
            self.p.drain(2.0)
            types = self.types(self.p.events(conv, mark)) if conv else []
            node = next((n for n in (self.c.get('/api/projects/%s/nodes' % proj).json().get('data') or []) if n.get('id') == node_id), {})
            status = (node.get('content') or {}).get('status')
            healthy = self.health() == 200
            ok = bool(started) and deleted and bool(end) and end.get('type') == 'error' and status == 'error' and healthy \
                and self.user_proc_alive(self.user_tag) and self.bg_count(tag) == 0
            return ok, '任务开始后删除会话 -> %s；%s；事件 %s；请求节点状态=%s；服务健康=%s；无关进程存活=%s；任务留下的后台进程剩 %d 个%s' % (
                r.status if r is not None else '没有发送', '%.1f 秒后任务以 %s 结束' % (time.time() - t_d, end.get('type')) if end else '40 秒内任务没有结束',
                ' → '.join(dict.fromkeys(types)) or '无', status, healthy, self.user_proc_alive(self.user_tag), self.bg_count(tag),
                '' if ok else '；期望：任务按出错结束（回复保存不到已删除的会话里），服务照常运行')
        finally:
            if conv:
                self.wait_idle(conv, 45)
            self.c.request('DELETE', '/api/projects/%s' % proj)

    def t_cancel_finalize(self):
        """收尾阶段（重启并验证应用）点中断：做完当前这一步，在可以停下的位置结束；不保存回复、不显示完成；
        中断之后发来的消息排在收尾任务后面，照常处理"""
        conv = self.new_conv('fin-cancel')
        tag = self.tag('fc')
        self.mode('page', tag)
        t0 = int(time.time())
        mark = self.p.mark
        r = self.send(conv, '创建一个页面 TAG:%s' % tag)
        rid = r.json().get('requestId') if r.status == 200 else None
        first = self.p.wait(conv, lambda o: o.get('type') == 'processing' and '验证应用 (1/3)' in (o.get('message') or ''), 40, mark)
        t_c = time.time()
        r = self.cancel(conv)
        api = r.json() if r.status == 200 else {}
        self.mode('ok', tag)
        mark_n = self.p.mark
        self.send(conv, '收尾中断之后的下一条消息 TAG:%s' % tag)      # 中断一返回就发下一条
        self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 20, mark)
        stopped = time.time() - t_c
        self.p.drain(7.0)                      # 如果验证没有停下来，这里会看到第 2、3 次验证和完成事件
        ev = self.p.events(conv, mark)
        hint = next((i for i, e in enumerate(ev) if e.get('type') == 'processing' and '正在收尾' in (e.get('message') or '')), -1)
        ends = self.types([e for e in ev[hint + 1:] if e.get('type') in TERMINAL]) if hint >= 0 else []
        mine = self.types([e for e in ev if e.get('requestId') == rid])
        kept_going = any('验证应用 (2/3)' in (e.get('message') or '') or '自动修复' in (e.get('message') or '') for e in ev)
        msgs = self.messages(conv)
        system = [m.get('content') or '' for m in msgs if m.get('role') == 'system']
        replies = [m.get('content') or '' for m in msgs if m.get('role') == 'assistant']
        commits = len(re.findall(r'^\[Git\] [0-9a-f]', self.lab_log(t0), re.M))
        ok = (bool(first) and api.get('finishing') is True and ends == ['cancelled', 'completed'] and 'completed' not in mine and 'error' not in mine
              and not kept_going and len(system) == 1 and system[0].startswith('任务已被用户中断（收尾阶段）')
              and len(replies) == 1 and 'FAKE-REPLY-%s' % tag in replies[0] and commits == 0 and stopped < 3)
        return ok, '验证进行中点中断：接口返回 finishing=%s；%.1f 秒后任务停下（终态事件依次 %s）；被中断的任务自己的事件里%s；%s；系统消息 %d 条：%s；助手回复 %d 条（只有下一条消息的那一条）；提交版本 %d 次%s' % (
            api.get('finishing'), stopped, ' → '.join(ends), '没有完成事件' if 'completed' not in mine else '出现了完成事件',
            '验证没有继续往下做' if not kept_going else '验证还在继续（第 2、3 次 / 自动修复）', len(system), '、'.join(json.dumps(x[:60], ensure_ascii=False) for x in system),
            len(replies), commits, '' if ok else '；期望：做完当前这一步就停下，只有一个 cancelled、一条中断说明、没有完成事件、没有提交')

    def t_canvas_finalize(self):
        """画板里的任务在收尾阶段被中断：与对话页一致——停下、更新节点状态、写入说明，不显示完成"""
        r = self.c.post('/api/projects', json_body={'name': 'stability-fin-cancel', 'description': ''})
        proj = (r.json().get('data') or {}).get('id') if r.status == 200 else None
        if not proj:
            return False, '创建画板项目失败 -> %s' % r.status
        tag, conv, api, mark = self.tag('cv'), None, {}, self.p.mark
        try:
            self.mode('page', tag)
            r = self.c.post('/api/projects/%s/request' % proj, json_body={'prompt': '创建一个页面 TAG:%s' % tag})
            data = r.json().get('data') or {}
            conv = data.get('conversationId')
            first = self.p.wait(conv, lambda o: o.get('type') == 'processing' and '验证应用 (1/3)' in (o.get('message') or ''), 40, mark) if conv else None
            r = self.cancel(conv) if conv else None
            api = r.json() if r is not None and r.status == 200 else {}
            if conv:
                self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 20, mark)
            self.p.drain(7.0)
            ev = self.p.events(conv, mark) if conv else []
            types = self.types(ev)
            msgs = self.messages(conv) if conv else []
            system = [m.get('content') or '' for m in msgs if m.get('role') == 'system']
            node = next((n for n in (self.c.get('/api/projects/%s/nodes' % proj).json().get('data') or []) if n.get('id') == data.get('requestNodeId')), {})
            content = node.get('content') or {}
            ok = (bool(first) and api.get('finishing') is True and types.count('cancelled') == 1 and 'completed' not in types and 'error' not in types
                  and len(system) == 1 and system[0].startswith('任务已被用户中断（收尾阶段）')
                  and content.get('status') == 'error' and str(content.get('error') or '').startswith('任务已被用户中断（收尾阶段）')
                  and not any(m.get('role') == 'assistant' for m in msgs))
            return ok, '验证进行中点中断：接口返回 finishing=%s；事件 %s；系统消息 %d 条：%s；请求节点状态=%s（%s）；助手回复 %d 条%s' % (
                api.get('finishing'), ' → '.join(dict.fromkeys(types)) or '无', len(system), '、'.join(json.dumps(x[:60], ensure_ascii=False) for x in system),
                content.get('status'), json.dumps(str(content.get('error') or '')[:60], ensure_ascii=False), sum(1 for m in msgs if m.get('role') == 'assistant'),
                '' if ok else '；期望：一个 cancelled、一条中断说明、节点状态为 error、没有完成事件和助手回复')
        finally:
            # 只在任务已经停下（做完当前这一步后结束）时清理。修复前的镜像上，中断之后任务还会把验证和提交做完才结束，
            # 这时删除它的会话会走到"保存失败提示出错"的崩溃路径（见下一个用例）；那种情况下这里不动它，实例销毁时一并清掉
            if api.get('finishing') is True:
                if conv:
                    self.p.wait(conv, lambda o: o.get('type') == 'cancelled', 10, mark)
                    self.c.request('DELETE', '/api/conversations/%s' % conv)
                self.c.request('DELETE', '/api/projects/%s' % proj)

    def t_f3_multi(self):
        """两个任务同时运行、各留一个后台进程：一个任务被取消或结束的时候只回收它自己的进程，
        另一个任务的进程不受影响；之后两个会话都能继续执行"""
        a, b = self.new_conv('f3-a'), self.new_conv('f3-b')
        ta, tb = self.tag('f3a'), self.tag('f3b')
        for name, script in ((ta, 'bg-hang'), (tb, 'bg-late')):
            rc, _, err = self.sh('echo %s > /tmp/ss-fake/mode-%s' % (script, name))
            if rc != 0:
                raise RuntimeError('写入剧本失败: %s' % err)
        self.mode('ok', 'multi')
        mark = self.p.mark
        self.send(a, '留下后台进程然后等待 TAG:%s' % ta)
        self.send(b, '留下后台进程，稍后结束 TAG:%s' % tb)
        seen_b, seen_a = self.wait_bg(tb, 12), self.wait_bg(ta, 12)
        self.cancel(a)                        # A 还在运行：立刻停下
        self.p.wait(a, lambda o: o.get('type') == 'cancelled', 15, mark)
        self.p.drain(1.0)
        a_after_cancel, b_still = self.bg_count(ta), self.bg_count(tb)
        done = self.p.wait(b, lambda o: o.get('type') == 'completed', 30, mark)
        self.p.drain(1.0)
        b_after_end = self.bg_count(tb)
        rc, _, err = self.sh('echo ok > /tmp/ss-fake/mode-%s' % ta)
        mark_n = self.p.mark
        self.send(a, '取消之后的下一条消息 TAG:%s' % ta)
        self.p.wait(a, lambda o: o.get('type') in TERMINAL, 30, mark_n)
        self.p.drain(0.6)
        replied = any('FAKE-REPLY-%s' % ta in (m.get('content') or '') for m in self.messages(a) if m.get('role') == 'assistant')
        ok = (seen_a and seen_b and a_after_cancel == 0 and b_still == 1 and bool(done) and b_after_end == 0 and replied
              and self.health() == 200 and self.user_proc_alive(self.user_tag))
        return ok, '两个任务都留下了后台进程（%s / %s）；取消 A 之后：A 的进程剩 %d 个，B 的进程仍有 %d 个；B 正常结束之后：B 的进程剩 %d 个；A 取消后的下一条消息%s；服务健康=%s；无关的用户进程仍存活=%s' % (
            seen_a, seen_b, a_after_cancel, b_still, b_after_end, '正常完成并得到回复' if replied else '没有得到回复', self.health() == 200, self.user_proc_alive(self.user_tag))

    def t_f3_watch(self):
        """任务留下的是一个看护进程（收到 SIGTERM 不退出，子进程没了就再拉起一个）：回收时新拉起的子进程也要一并结束"""
        conv = self.new_conv('f3-watch')
        tag = self.tag('fw')
        self.mode('bg-watch', tag)
        mark = self.p.mark
        self.send(conv, '留下一个看护进程然后结束 TAG:%s' % tag)
        seen = self.wait_bg(tag, 20)
        done = self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 30, mark)
        self.p.drain(1.0)
        time.sleep(4)                       # 给回收留出宽限期
        n = self.bg_count(tag)
        ok = seen and bool(done) and done.get('type') == 'completed' and n == 0 and self.health() == 200 and self.user_proc_alive(self.user_tag)
        return ok, '看护进程的子进程%s；任务%s；任务结束 4 秒后仍在运行 %d 个%s；服务健康=%s；无关进程存活=%s' % (
            '已出现' if seen else '没有出现', done.get('type') if done else '超时', n, '' if n == 0 else '（新拉起的子进程成了孤儿，没有被回收）',
            self.health() == 200, self.user_proc_alive(self.user_tag))

    def zombies(self):
        """实例里已经退出、还没被收尸的进程数（被回收的进程结束之后不应该一直留在进程表里）"""
        return int(self.sh("ps -eo stat --no-headers | grep -c '^Z' || true")[1] or 0)

    def t_f5(self):
        conv = self.new_conv('f5')
        self.mode('page', 'f5')
        mark = self.p.mark
        t0 = time.time()
        self.send(conv, '创建一个页面（隔离实例里应用无法启动，验证必然失败）')
        last = self.p.wait(conv, lambda o: o.get('type') in TERMINAL, 120, mark)
        self.p.drain(1.0)
        msgs = self.messages(conv)
        reply = next((m.get('content') or '' for m in msgs if m.get('role') == 'assistant'), '')
        system = [m['content'] for m in msgs if m.get('role') == 'system']
        processing = [e.get('message') for e in self.p.events(conv, mark) if e.get('type') == 'processing']
        mentioned = (('验证' in reply and '失败' in reply) or any('验证' in s and '失败' in s for s in system))
        return mentioned, '用时 %.0fs；终态事件 %s（%s）；助手回复=%s；系统消息 %d 条；处理中提示 %s' % (
            time.time() - t0, last.get('type') if last else '无', json.dumps((last or {}).get('message'), ensure_ascii=False),
            json.dumps(reply[:90], ensure_ascii=False), len(system), '、'.join(json.dumps(x, ensure_ascii=False) for x in processing))

    def t_f14(self, files=26000):
        code = ("import os\nn = %d\nbase = '/app/app/bench'\nfor k in range(200):\n    os.makedirs(os.path.join(base, 'd%%02d' %% k), exist_ok=True)\n"
                "for i in range(n):\n    open(os.path.join(base, 'd%%02d' %% (i %% 200), 'f%%06d' %% i), 'w').close()\nprint(n)\n" % files)
        r = self.dk.run('exec', '-i', self.lab, 'sh', '-c', 'cat > /tmp/ss-fake/mkfiles.py && python3 /tmp/ss-fake/mkfiles.py 2>&1 | tail -1',
                        input_bytes=code.encode(), timeout=300)
        made = r.stdout.decode('utf-8', 'replace').strip() if r.returncode == 0 else 'ERR ' + r.stderr.decode('utf-8', 'replace')[:80]
        rc, out, _ = self.sh('cd /app/app && START=$(date +%s%N) && chown -R 1001:1001 bench && END=$(date +%s%N) && echo $(( (END-START)/1000000 ))')
        chown_ms = out if rc == 0 else '?'
        gaps, stop = [], threading.Event()

        def poll():
            last = time.time()
            while not stop.is_set():
                t = time.time()
                try:
                    urllib.request.urlopen(self.base + '/api/health', timeout=10).read()
                    ok = True
                except Exception:  # noqa: BLE001
                    ok = False
                now = time.time()
                gaps.append((now - last, now - t, ok))
                last = now
                time.sleep(0.02)

        th = threading.Thread(target=poll, daemon=True)
        th.start()
        time.sleep(0.5)
        conv = self.new_conv('f14')
        self.mode('ok', 'f14')
        self.run(conv, '任务开始期间服务是否暂停', timeout=40)
        time.sleep(1.0)
        stop.set()
        th.join(2)
        self.sh('rm -rf /app/app/bench')
        max_gap = max((g[0] for g in gaps), default=0) * 1000
        max_req = max((g[1] for g in gaps), default=0) * 1000
        ok = max_gap < 150 and all(g[2] for g in gaps)
        return ok, '测试目录 %s 个文件，同规模 chown -R 耗时 %s ms；任务期间健康检查 %d 次，最长无响应间隔 %.0f ms，单次最慢 %.0f ms，失败 %d 次%s' % (
            made, chown_ms, len(gaps), max_gap, max_req, sum(1 for g in gaps if not g[2]), '' if ok else '；服务在任务开始时出现了停顿')

    def health(self):
        try:
            return urllib.request.urlopen(self.base + '/api/health', timeout=10).status
        except Exception:  # noqa: BLE001
            return 0

    # ------------------------------------------------------------------ 主流程
    def main(self):
        ok, why = self.interlock()
        print('模式：%s' % why, flush=True)
        if not ok:
            return 2
        r = self.c.post('/api/auth/login', json_body={'username': self.env['AUTH_USERNAME'], 'password': self.env['AUTH_PASSWORD']})
        if r.status != 200:
            print('登录失败 -> %s' % r.status)
            return 2
        self.p = Pump(self.base, '; '.join('%s=%s' % kv for kv in self.c.cookies.items()))
        self.p.connect()
        self.user_tag = self.tag('user')
        self.dk.run('exec', '-d', self.lab, 'bash', '-c', 'exec -a ss-fake-user-%s sleep 3600' % self.user_tag, timeout=60)

        conv_tb = self.new_conv('text-blocks')
        self.check('文本块/块之间有空行、流式同样', lambda: self.t_text_blocks(conv_tb))
        self.check('F1/空闲时取消后消息不被丢弃', self.t_f1_idle_cancel)
        self.check('F1/取消运行中的任务后立即可发', self.t_f1_cancel_then_send)
        self.check('F1/会话之间互不影响', self.t_f1_other_conversation)
        self.check('F2/取消后只有一条提示、无失败分支', self.t_f2_cancel_messages)
        self.check('F2/取消新会话的第一条任务后只有一条提示', self.t_f2_first_task)
        self.check('F3/正常结束后回收后台进程', lambda: self.t_f3('end'))
        self.check('F3/取消后回收后台进程', lambda: self.t_f3('cancel'))
        self.check('F3/异常退出后回收后台进程', lambda: self.t_f3('crash'))
        self.check('F5/验证失败不显示为普通完成', self.t_f5)
        self.check('收尾取消/验证应用期间中断：做完当前步骤后停下，不显示完成', self.t_cancel_finalize)
        self.check('收尾取消/画板任务同样停下并更新节点状态', self.t_canvas_finalize)
        self.check('F3/两个任务同时运行时各回收各的进程，互不影响', self.t_f3_multi)
        self.check('F3/看护进程在收尾期间新拉起的子进程也一并回收', self.t_f3_watch)
        self.check('F14/任务开始时服务不暂停', self.t_f14)
        self.check('稳定性/画板任务运行期间删除会话，任务按出错结束，服务不崩溃', self.t_canvas_delete_running)

        left = self.sh("ps -eo args | grep -c '[s]s-fake-bg-'")[1]        # 只数后台进程；那个无关的用户进程是有意留着的
        zombies = self.zombies()
        self.add('收尾/服务与无关进程都还在、没有僵尸进程', self.health() == 200 and self.user_proc_alive(self.user_tag) and zombies == 0,
                 '服务健康=%s；无关进程存活=%s；实例里的僵尸进程 %d 个；残留的后台测试进程 %s 个（实例销毁时一并清除）' % (self.health() == 200, self.user_proc_alive(self.user_tag), zombies, left))
        self.p.close()

        n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
        for row in self.rows:
            n[row['result']] += 1
        print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
        if self.a.json:
            with open(self.a.json, 'w', encoding='utf-8') as f:
                json.dump({'label': self.a.label, 'image_mode': why, 'rows': self.rows, 'summary': n}, f, ensure_ascii=False, indent=1)
        return n['FAIL']


def main():
    ap = argparse.ArgumentParser(description='稳定性回归测试（隔离实例 + CLI 替身）')
    ap.add_argument('--label', default='stability', help='这次运行的名称（修复前 / 修复后）')
    ap.add_argument('--control', default='http://127.0.0.1:42690', help='隔离实例的控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '.run', 'security-lab.env'))
    ap.add_argument('--lab-container', default='self-system-security-lab')
    ap.add_argument('--timeout', type=int, default=30, help='HTTP 请求超时秒数')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    print('== 稳定性回归测试 [%s] %s' % (a.label, a.control), flush=True)
    return Suite(a).main()


if __name__ == '__main__':
    sys.exit(main())
