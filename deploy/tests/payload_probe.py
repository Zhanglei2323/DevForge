#!/usr/bin/env python3
"""只读探针（TASK-04C）：历史消息的加载体积（F6）与页面口令是否经接口外泄（U12）。

除了登录，只发送 GET 请求，不写入任何数据。数据库只以只读方式打开，而且只输出口令集合的校验和
（不输出口令本身）。部署前后各取一次：部署后的那一次只统计部署前就存在的页面，校验和相同就说明已有口令没有被清空或覆盖
（测试期间新增的页面不计入）。

用法：
    python3 -I -B deploy/tests/payload_probe.py --label 修复前 --control http://127.0.0.1:42617
    python3 -I -B deploy/tests/payload_probe.py --label 修复后 --control http://127.0.0.1:42617 \
        --expect deploy/.run/pages-fingerprint-before.txt --created-before 2026-12-18T05:56:00Z

--created-before <UTC 时间>：只统计这个时间之前创建的页面（填部署的时间），用来和部署前的校验和比对。
可选：--via-proxy（地址经 Nginx）、--env-file、--control-container、--save-fingerprint <文件>、--json <文件>。退出码 = 失败数。
"""
import argparse
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


st = load('selfsystem_test', os.path.join(HERE, 'selfsystem_test.py'))
Client, Docker, load_env = st.Client, st.Docker, st.load_env

TOP = 5
# 在控制容器里只读执行：输出页面口令集合的校验和，不输出口令
FINGERPRINT = r"""
const Database = require('/app/control/server/node_modules/better-sqlite3');
const crypto = require('crypto');
const db = new Database('/app/data/local.db', { readonly: true });
const cols = db.prepare('PRAGMA table_info(interactive_pages)').all().map(c => c.name);
if (!cols.includes('auth_password')) { console.log(JSON.stringify({ error: '没有 auth_password 列' })); process.exit(0); }
let rows = db.prepare('SELECT id, auth_password, created_at FROM interactive_pages ORDER BY id').all();
const total = rows.length;
const norm = s => String(s || '').replace('T', ' ').slice(0, 19);                // 统一成 "YYYY-MM-DD HH:MM:SS"
const before = norm(process.env.SS_BEFORE || '');
if (before) rows = rows.filter(r => norm(r.created_at) < before);                   // 只统计部署前就存在的页面
const text = rows.map(r => r.id + ':' + (r.auth_password === null ? '<null>' : r.auth_password)).join('\n');
console.log(JSON.stringify({ pages: rows.length, total, withPassword: rows.filter(r => r.auth_password).length,
  fingerprint: crypto.createHash('sha256').update(text).digest('hex').slice(0, 16) }));
"""


def count_key(obj, key):
    """对象树里名为 key 的键出现了几次、其中值非空几次"""
    hits = [0, 0]

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == key:
                    hits[0] += 1
                    hits[1] += 1 if v else 0
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(obj)
    return hits


def kb(n):
    return '%.0f KB' % (n / 1024.0)


def main():
    ap = argparse.ArgumentParser(description='只读探针：历史消息加载体积（F6）与页面口令外泄（U12）')
    ap.add_argument('--label', default='probe')
    ap.add_argument('--control', required=True)
    ap.add_argument('--env-file', default=os.path.join(HERE, '..', '..', '.env'))
    ap.add_argument('--via-proxy', action='store_true')
    ap.add_argument('--control-container', default=st.CONTROL_CONTAINER)
    ap.add_argument('--expect', default='', help='之前保存的口令校验和文件')
    ap.add_argument('--save-fingerprint', default='', help='把这次的口令校验和写到这个文件')
    ap.add_argument('--created-before', default='', help='只统计这个 UTC 时间之前创建的页面，例如 2026-12-18T05:56:00Z')
    ap.add_argument('--json', default='')
    a = ap.parse_args()
    env, rows, fails = load_env(a.env_file), [], 0

    def add(name, ok, detail):
        rows.append({'name': name, 'result': 'PASS' if ok else 'FAIL', 'detail': detail})
        print('%s %s  %s' % (rows[-1]['result'].ljust(5), name.ljust(30), detail), flush=True)

    print('== 只读探针 [%s] %s' % (a.label, a.control), flush=True)
    c = Client(a.control, timeout=120)
    r = c.post('/api/auth/login', json_body={'username': env['AUTH_USERNAME'], 'password': env['AUTH_PASSWORD']})
    if r.status != 200:
        print('RESULT 中止：登录失败（%s）' % r.status)
        return 1

    # ---------------------------------------------------------------- F6 历史消息的加载体积
    convs = (c.get('/api/conversations').json().get('data') or [])
    sizes = []
    for cv in convs:
        resp = c.get('/api/conversations/%s/messages' % cv['id'])
        if resp.status != 200:
            continue
        msgs = resp.json().get('data') or []
        raw = [(m.get('raw_output') or '').encode('utf-8') for m in msgs]
        sizes.append({'id': cv['id'], 'title': (cv.get('title') or '')[:16], 'bytes': len(resp.body), 'messages': len(msgs),
                      'raw': sum(len(x) for x in raw), 'raw_max': max([len(x) for x in raw] or [0]),
                      'truncated': sum(1 for m in msgs if m.get('raw_truncated'))})
    sizes.sort(key=lambda s: s['bytes'], reverse=True)
    total = sum(s['bytes'] for s in sizes)
    print('会话 %d 个，消息接口返回体积合计 %s；最大的 %d 个：' % (len(sizes), kb(total), TOP), flush=True)
    for s in sizes[:TOP]:
        print('  %-10s %5d 条消息  返回 %8s  其中原始输出 %8s（%2.0f%%）  单条最大原始输出 %8s  被截断 %d 条' % (
            s['title'] or '(无标题)', s['messages'], kb(s['bytes']), kb(s['raw']), 100.0 * s['raw'] / max(s['bytes'], 1), kb(s['raw_max']), s['truncated']))
    top = sizes[:TOP]
    add('F6/最大的 %d 个会话的加载体积' % TOP, True, '最大的 %d 个会话合计 %s；最大单个会话 %s；原始输出占 %s' % (
        TOP, kb(sum(s['bytes'] for s in top)), kb(top[0]['bytes']) if top else '0 KB',
        '%.0f%%' % (100.0 * sum(s['raw'] for s in top) / max(sum(s['bytes'] for s in top), 1))))

    truncated = next(((s['id'], m) for s in top for m in (c.get('/api/conversations/%s/messages' % s['id']).json().get('data') or []) if m.get('raw_truncated')), None)
    if truncated is None:
        print('INFO  %s  %s' % ('F6/按需获取完整原始输出'.ljust(30), '消息列表里没有被截断的原始输出（修复前的接口把原始输出整份返回）'), flush=True)
        rows.append({'name': 'F6/按需获取完整原始输出', 'result': 'SKIP', 'detail': '消息列表里没有被截断的原始输出'})
    else:
        conv_id, m = truncated
        got = c.get('/api/messages/%s/raw-output' % m['id'])
        full = ((got.json().get('data') or {}).get('raw_output') or '').encode('utf-8') if got.status == 200 else b''   # 接口按统一格式返回 { success, data }
        add('F6/按需获取完整原始输出', got.status == 200 and len(full) > len((m.get('raw_output') or '').encode('utf-8')),
            '被截断的消息 %s…：列表里带来 %s，raw-output 接口返回 %s（HTTP %s）' % (
                m['id'][:8], kb(len((m.get('raw_output') or '').encode('utf-8'))), kb(len(full)), got.status))

    # ---------------------------------------------------------------- U12 页面口令不外泄
    hits = {}
    for path in ('/api/pages', '/api/pages/active'):
        resp = c.get(path)
        hits[path] = count_key(resp.json(), 'auth_password')
    listed = c.get('/api/cocreate/sessions').json().get('data') or []
    sessions = listed if isinstance(listed, list) else []
    for s in sessions[:5]:
        sid = s.get('id') if isinstance(s, dict) else None
        if sid:
            resp = c.get('/api/cocreate/sessions/%s' % sid)
            hits['/api/cocreate/sessions/<id>'] = [x + y for x, y in zip(hits.get('/api/cocreate/sessions/<id>', [0, 0]), count_key(resp.json(), 'auth_password'))]
    pages = c.get('/api/pages').json().get('data') or []
    leaked = sum(v[1] for v in hits.values())
    add('U12/接口不再返回页面的明文口令', leaked == 0,
        '、'.join('%s 里 %d 处（非空 %d 处）' % (k, v[0], v[1]) for k, v in hits.items()) + '；页面共 %d 个，接口标明已设置口令的 %d 个%s' % (
            len(pages), sum(1 for p in pages if p.get('hasAuthPassword')), '' if leaked == 0 else '（口令明文发到了浏览器）'))

    # ---------------------------------------------------------------- U12 数据库里的口令原样保留
    dk = Docker(os.path.join(HERE, '..', 'bin', 'dkr'))
    exec_args = ['exec', '-i'] + (['-e', 'SS_BEFORE=' + a.created_before] if a.created_before else []) + [a.control_container, 'node', '-']
    out = dk.run(*exec_args, input_bytes=FINGERPRINT.encode(), timeout=60)
    try:
        fp = json.loads(out.stdout.decode('utf-8').strip().split('\n')[-1])
    except Exception:  # noqa: BLE001
        fp = {'error': out.stderr.decode('utf-8', 'replace')[-120:]}
    if 'fingerprint' not in fp:
        add('U12/数据库里的页面口令', False, '读取失败：%s' % fp.get('error'))
    else:
        line = '%s %d %d\n' % (fp['fingerprint'], fp['pages'], fp['withPassword'])
        if a.save_fingerprint:
            with open(a.save_fingerprint, 'w', encoding='utf-8') as f:
                f.write(line)
        expect = open(a.expect, encoding='utf-8').read().split() if a.expect else None
        same = True if expect is None else expect[:3] == [fp['fingerprint'], str(fp['pages']), str(fp['withPassword'])]
        add('U12/数据库里的页面口令原样保留' + ('（部署前的页面与部署前一致）' if expect else ''), same,
            '部署前就有的页面 %d 个%s，其中设置了访问口令的 %d 个；它们的口令集合校验和 %s%s' % (
                fp['pages'], ('（之后新增 %d 个，不计入）' % (fp.get('total', fp['pages']) - fp['pages'])) if fp.get('total', fp['pages']) != fp['pages'] else '',
                fp['withPassword'], fp['fingerprint'], '' if same else ' 与部署前保存的不一致'))

    fails = sum(1 for x in rows if x['result'] == 'FAIL')
    n = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}
    for x in rows:
        n[x['result']] += 1
    print('\nRESULT pass=%d fail=%d skip=%d' % (n['PASS'], n['FAIL'], n['SKIP']), flush=True)
    if a.json:
        with open(a.json, 'w', encoding='utf-8') as f:
            json.dump({'label': a.label, 'rows': rows, 'sizes': [{k: v for k, v in s.items() if k != 'id'} for s in sizes[:TOP]],
                       'total_bytes': total, 'summary': n}, f, ensure_ascii=False, indent=1)
    return fails


if __name__ == '__main__':
    sys.exit(main())
