#!/usr/bin/env python3
"""多轮会话与“页面刷新后的恢复”测试（真实调用一次模型的同一个会话；临时对话，结束后删除；不改应用代码）。

验证的是 TASK-08 验收清单里的两项：多轮历史会话恢复、页面刷新后的状态恢复。

  1. 登录并确认任务队列空闲；记下测试前已有的对话及每个对话的消息数。
  2. 新建临时对话，发送第一条消息：请模型记住一个随机的暗号（不使用任何工具、不读写文件）。
  3. 同一个对话发送第二条消息：请模型说出上一条消息里的暗号 —— 验证它记得前面的内容。
  4. 模拟“页面刷新”：界面刷新后是从接口重新读取的，所以重新读取对话列表和这个对话的消息，
     核对四条消息齐全、顺序正确、内容非空；再新建一条实时连接，核对能收到 connected。
  5. 删除临时对话；核对测试前的每个对话都还在、消息数没变。

用法：
  python3 -I -B deploy/tests/history_resume_test.py --label 公网域名 --control https://console.example.com
输出只有判定、计数与耗时，不含密钥、令牌或对话内容（随机暗号除外）。
退出码 = 失败数。
"""
import argparse
import importlib.util
import json
import os
import secrets
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test_history', os.path.join(HERE, 'selfsystem_test.py'))
Client, WebSocket = st.Client, st.WebSocket


def main():
    ap = argparse.ArgumentParser(description='多轮会话与刷新后恢复测试')
    ap.add_argument('--label', default='history')
    ap.add_argument('--control', required=True, help='控制台地址')
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--timeout', type=int, default=240, help='等待每一轮完成的最长秒数')
    ap.add_argument('--keep', action='store_true', help='结束后保留临时对话（默认删除）')
    a = ap.parse_args()
    env = st.load_env(a.env_file)
    rows = []

    def check(name, fn):
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, '异常 %s: %s' % (type(e).__name__, str(e)[:200])
        rows.append(ok)
        print('%-5s %-28s %s' % ('PASS' if ok else 'FAIL', name, detail), flush=True)
        return ok

    def counts():
        """已有的对话 → 消息数"""
        out = {}
        for conv in c.get('/api/conversations').json().get('data') or []:
            msgs = c.get('/api/conversations/%s/messages' % conv['id']).json().get('data') or []
            out[conv['id']] = len(msgs)
        return out

    def run_turn(conv_id, ws, content, seconds):
        """发送一条消息并等到这一轮结束。返回 (POST 状态, 事件类型列表, 这一轮的助手回复)。"""
        events, reply = [], ''
        t0 = time.time()
        r = c.post('/api/conversations/%s/messages' % conv_id, json_body={'content': content})
        end = t0 + seconds
        while time.time() < end:
            _, payload = ws.recv_message(timeout=max(1, end - time.time()))
            o = json.loads(payload.decode('utf-8', 'replace'))
            if o.get('conversationId') != conv_id:
                continue
            events.append((round(time.time() - t0, 1), o.get('type')))
            if o.get('type') == 'claude_output':
                reply += o.get('message') or ''
            if o.get('type') in ('completed', 'error'):
                break
        return r.status, events, reply

    c = Client(a.control, timeout=30)
    print('== 多轮会话与刷新后恢复测试 [%s] %s' % (a.label, a.control), flush=True)
    code = 'T08-' + secrets.token_hex(4)
    conv_id, before = None, {}

    def login():
        r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
        if r.status != 200:
            return False, '登录失败 -> %s' % r.status
        q = c.get('/api/queue/status').json().get('data') or {}
        return not q.get('processing') and not q.get('queued') and not q.get('running'), '登录成功；任务队列空闲'

    if not check('前置/登录且队列为空', login):
        print('\nRESULT 中止：无法登录或仍有任务在运行，为避免干扰没有发送消息')
        return 1
    before = counts()
    cookie = ''

    ws = None
    try:
        r = c.post('/api/conversations', json_body={'title': '验收-多轮恢复-%d' % int(time.time())})
        conv_id = r.json()['data']['id']
        cookie = '; '.join('%s=%s' % kv for kv in c.cookies.items())
        ws = WebSocket(a.control.replace('https://', 'wss://').replace('http://', 'ws://') + '/', cookie=cookie, origin=a.control, timeout=30)
        status = ws.connect()
        ws.wait_json(lambda o: o.get('type') == 'connected', timeout=10)

        def turn_one():
            text = ('这是一次系统验收测试。请严格遵守：不要使用任何工具，不要读取、创建或修改任何文件，不要运行任何命令。'
                    '请记住这个暗号：%s。只回复一句话，原样写出这个暗号。' % code)
            stt, events, reply = run_turn(conv_id, ws, text, a.timeout)
            types = [t for _, t in events]
            return stt == 200 and status == 101 and 'completed' in types and 'error' not in types and code in reply, \
                '握手 %s；POST -> %s；事件：%s；%.1fs 完成；回复里带暗号=%s' % (
                    status, stt, ' → '.join(dict.fromkeys(types)), events[-1][0] if events else -1, code in reply)
        check('第一轮/记住暗号', turn_one)

        def turn_two():
            text = ('不要使用任何工具，不要读写任何文件。问题：我上一条消息请你记住的暗号是什么？只回复暗号本身，不要别的文字。')
            stt, events, reply = run_turn(conv_id, ws, text, a.timeout)
            types = [t for _, t in events]
            return stt == 200 and 'completed' in types and 'error' not in types and code in reply, \
                'POST -> %s；事件：%s；%.1fs 完成；第二轮回答回忆出了暗号=%s' % (
                    stt, ' → '.join(dict.fromkeys(types)), events[-1][0] if events else -1, code in reply)
        check('第二轮/记得前面的内容', turn_two)
    finally:
        if ws:
            ws.close()

    def refreshed():
        if not conv_id:
            return False, '临时对话没有建立'
        # 页面刷新后界面做的事：重新读对话列表、重新读这个对话的消息
        listed = [x['id'] for x in c.get('/api/conversations').json().get('data') or []]
        msgs = c.get('/api/conversations/%s/messages' % conv_id).json().get('data') or []
        roles = [m.get('role') for m in msgs]
        contents = [m.get('content') or '' for m in msgs]
        ok = conv_id in listed and roles == ['user', 'assistant', 'user', 'assistant'] and all(x.strip() for x in contents) \
            and code in contents[0] and code in contents[3]
        return ok, '对话列表里有它=%s；消息角色顺序：%s；内容都非空=%s；第一问与第二答里带暗号=%s' % (
            conv_id in listed, roles, all(x.strip() for x in contents), code in contents[0] and code in contents[3])
    check('刷新/从接口重新读回完整对话', refreshed)

    def reconnect():
        ws2 = WebSocket(a.control.replace('https://', 'wss://').replace('http://', 'ws://') + '/', cookie=cookie, origin=a.control, timeout=30)
        try:
            stt = ws2.connect()
            ws2.wait_json(lambda o: o.get('type') == 'connected', timeout=10)
        finally:
            ws2.close()
        return stt == 101, '刷新后新建实时连接：握手 %s 并收到 connected' % stt
    check('刷新/实时连接重新建立', reconnect)

    def cleanup():
        if conv_id and not a.keep:
            c.request('DELETE', '/api/conversations/' + conv_id)
        if a.keep:
            return True, '按 --keep 保留了临时对话 %s' % conv_id
        after = counts()
        same = all(after.get(k) == v for k, v in before.items()) and set(after) == set(before)
        return same, '临时对话已删除；测试前的 %d 个对话都还在、消息数没变=%s（测试前共 %d 条，现在共 %d 条）' % (
            len(before), same, sum(before.values()), sum(after.values()))
    check('收尾/没有留下改动', cleanup)

    failed = rows.count(False)
    print('\nRESULT pass=%d fail=%d' % (len(rows) - failed, failed), flush=True)
    return failed


if __name__ == '__main__':
    sys.exit(main())
