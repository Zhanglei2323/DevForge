#!/usr/bin/env python3
"""打印截图报告（deploy/.run/shots/<目录>/<前缀>report.json）。用法：report.py <报告文件> [问题条数上限]"""
import json, sys
d = json.load(open(sys.argv[1], encoding='utf-8'))
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 25
print('viewport', d.get('viewport'), '| dist', d.get('dist'))
print('shots', len([r for r in d['screenshots'] if r.endswith('.png')]))
for n in d.get('notes', []): print('NOTE', n)
for p in d['problems'][:limit]: print('PROBLEM', p)
