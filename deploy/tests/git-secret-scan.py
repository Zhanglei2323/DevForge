#!/usr/bin/env python3
"""Git 敏感信息扫描（只读；命中值一律脱敏，绝不打印完整值）。

用法:
  python3 -I git-secret-scan.py <repo> index   扫描暂存区（git ls-files -s 对应的 blob 内容）
  python3 -I git-secret-scan.py <repo> head    扫描 HEAD 提交的树
  python3 -I git-secret-scan.py <repo> history 扫描全部分支与标签可达历史上的每一个文件版本（分享仓库之前用）

退出码: 0 = 无可疑项；2 = 存在需人工复核的可疑项；1 = 执行错误。
自检: python3 -I git-secret-scan.py --selftest   （用伪造样例验证各规则会触发）
"""
import argparse
import hashlib
import os
import re
import subprocess
import sys

# ---------- 必须存在的文件（基线完整性） ----------
REQUIRED = [
    'LICENSE', 'README.md', '.env.example', 'Dockerfile', 'app/Dockerfile', 'docker-compose.yml', '.dockerignore',
    'control/server/pnpm-lock.yaml', 'control/frontend/pnpm-lock.yaml',
    'app/frontend/pnpm-lock.yaml', 'app/server/pnpm-lock.yaml',
    'control/server/modules/claude.js', 'control/server/modules/queue.js', 'control/server/modules/sqlite.js',
    'control/server/modules/websocket.js', 'control/server/modules/process.js',
    'control/server/helpers/output-parser.js', 'app/docker/entrypoint.sh', 'app/docker/entrypoint-prod.sh',
]

# ---------- 文件名 / 目录规则 ----------
NAME_RE = re.compile(
    r'(^|/)('
    r'\.env(\..+)?|\.npmrc|\.netrc|\.git-credentials|\.claude\.json|\.DS_Store|credentials[^/]*|'
    r'id_(rsa|ed25519|ecdsa|dsa)[^/]*|'
    r'[^/]*\.(pem|key|p12|pfx|jks|keystore|db|db-(wal|shm)|sqlite|sqlite3|log|bak|tmp|swp|'
    r'orig|rej|tar|gz|tgz|zip|7z|rar|local|history)'
    r')$', re.I)
NAME_ALLOW = {'.env.example', 'app/frontend/.npmrc', 'deploy/research/standalone-export/templates/.env.example'}
SENSITIVE_DIR_RE = re.compile(r'(^|/)(node_modules|\.ssh|\.gitnexus|backups|\.vite|dist|dist-electron)(/|$)')
CLAUDE_RUNTIME_RE = re.compile(
    r'^\.claude/(settings\.local\.json|\.credentials\.json|history\.jsonl|git-config\.json|'
    r'projects/|todos/|statsig/|file-history/|shell-snapshots/)')
MEDIA_EXT = {'.png', '.mp4', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.webp'}


def is_placeholder(v):
    """判断一个值是否为占位符 / 变量引用（而非真实凭据）。"""
    lv = v.lower()
    if re.search(r'(\$\{|%%|\{\{|<|your|xxx|here|example|placeholder|todo|dummy|replace|\.\.\.|^[\'"`]*$)', lv):
        return True
    if lv.strip('\'"`,') in {
            'password', 'passwd', 'secret', 'token', 'apikey', 'api_key', 'api-key', 'authkey', 'auth_key',
            'access_key', 'private_key', 'client_secret', 'credentials', 'credential', 'key', 'value', 'string',
            'text', 'undefined', 'null', 'none', 'bearer', 'authorization', 'no-auth'}:
        return True
    return False


def is_var_ref(v):
    """纯标识符（apiKey / cfg.token / process.env.X，小写开头、无数字），可带尾随逗号 → 代码里的变量引用。"""
    return bool(re.fullmatch(r'[a-z_][A-Za-z0-9_\.]*,?', v)) and not re.search(r'\d', v)


def is_suspicious(rule, value):
    """cred 类的纯标识符赋值视为变量引用；带厂商前缀的 token 类样例一律按真实形态对待。"""
    if is_placeholder(value):
        return False
    if rule.kind == 'cred' and is_var_ref(value):
        return False
    return True


def mask(v):
    if is_placeholder(v):
        return '[占位/变量] ' + v[:70]
    cls = 'hex' if re.fullmatch(r'[0-9a-fA-F]+', v) else ('b64/alnum' if re.fullmatch(r'[A-Za-z0-9_+/=\-]+', v) else 'other')
    return '[已脱敏 len=%d %s…%s %s]' % (len(v), v[:3], v[-2:], cls)


class Rule:
    """kind: literal = 原样输出匹配文本（仅用于私钥头）；token = 对整个匹配脱敏；cred = 对 vgroup 脱敏并显示变量名"""

    def __init__(self, label, regex, kind, vgroup=0):
        self.label, self.regex, self.kind, self.vgroup = label, regex, kind, vgroup


# 说明: 捕获组 1=变量名 2=引号 3=值；闭合引号必须回引 \2（引号组），不是 \1。
# 变量名前缀可选，保证名字恰好等于关键字（password / PASSWORD）时也能命中。
_ASSIGN_NAME = r'\b((?:[A-Za-z_][A-Za-z0-9_\-]*)?(?:key|token|secret|password|passwd|credential)[A-Za-z0-9_]*)'
_ENV_NAME = r'((?:[A-Z][A-Z0-9_]*)?(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*)'


def _assign(regex_key):
    return re.compile(regex_key + r'''["']?\s*[:=]\s*(["'])([^"'\n]{8,})\2''', re.I)


CONTENT_RULES = [
    Rule('私钥头', re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'), 'literal'),
    Rule('OpenAI/Anthropic 风格密钥', re.compile(r'\bsk-(ant-)?[A-Za-z0-9_\-]{20,}'), 'token'),
    Rule('GitHub 令牌', re.compile(r'\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})'), 'token'),
    Rule('GitLab/HF/Slack/AWS/Google/阿里云 令牌',
         re.compile(r'\b(glpat-[A-Za-z0-9_\-]{20,}|hf_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9\-]{10,}|'
                    r'AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{30,}|LTAI[0-9A-Za-z]{12,})'), 'token'),
    Rule('JWT', re.compile(r'\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}'), 'token'),
    Rule('智谱风格密钥', re.compile(r'\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b'), 'token'),
    Rule('Bearer 字面量', re.compile(r'Bearer\s+[A-Za-z0-9_\-\.=]{24,}'), 'token'),
    Rule('URL 内嵌凭据', re.compile(r'''https?://[^\s/"'@:]+:([^\s/"'@]+)@[^\s"']+'''), 'cred', 1),
    Rule('凭据类变量赋值', _assign(_ASSIGN_NAME), 'cred', 3),
    Rule('ENV 风格密钥赋值',
         re.compile(r'''^\s*#?\s*''' + _ENV_NAME + r'''\s*[=:]\s*["']?([^\s"'#]{8,})'''), 'cred', 2),
]
HIGH_RULE = re.compile(r'[A-Za-z0-9+/=_\-]{40,}')
NOISE = re.compile(r'(?i)(integrity|sha512-|sha1-|sha256|sha384|md5|checksum|hash|fingerprint|base64|data:image|https?://|www\.|[0-9a-f]{40})')

# ---------- 人工复核白名单 ----------
# 键 = sha256("文件路径|命中值") 前 16 位。只收录已逐条人工确认的误报；值一旦变化指纹即失效，会重新报出。
REVIEWED = {
    '685648b75310a459': '测试工具内置的伪造样例/代码表达式（definitely-wrong-…），非密钥 — 已复核',
    'dbc1ee190c9da40b': '测试工具内置的伪造样例/代码表达式（ + m.group(1) if m els…），非密钥 — 已复核',
    'b869dc78c6e1960d': '设置弹窗标签页 UI 标识符（export-domain），非密钥 — 已复核',
    'd6d4735ebfb740ca': '设置弹窗标签页 UI 标识符（ui-style），非密钥 — 已复核',
    '3fdcff2f3b4bf97f': '设置弹窗标签页 UI 标识符（git-remote），非密钥 — 已复核',
    '45b31f7e796ff3a4': '设置弹窗标签页 UI 标识符（git-version），非密钥 — 已复核',
    '3e042bb88a209d08': '扫描器自检用的伪造私钥头（无密钥内容） — 测试工具内置，非密钥',
    'c3feee4e5cb1bbf0': '扫描器自检用的伪造示例密码 — 测试工具内置，非密钥',
    '98092bf65c403a34': '冒烟测试用的错误密码字面量（用于验证鉴权会拒绝） — 测试工具内置，非密钥',
    '8f29184648d8363e': '冒烟测试用的错误密码字面量（用于验证鉴权会拒绝） — 测试工具内置，非密钥',
    'bdf7adfb1e4a376a': '正则误匹配的代码表达式（拼接 Vite HMR token 查询串） — 测试工具内置，非密钥',
    'c34228765b3e2b01': '正则误匹配的代码表达式（拼接 Vite HMR token 查询串，model_test.py） — 测试工具内置，非密钥 — 已复核',
    'e2a93864378c6430': '正则误匹配的代码表达式（拼接 Vite HMR token 查询串，nginx_checks.py） — 测试工具内置，非密钥 — 已复核',
    '26e60304447c5363': '前端构建产物检查里假后端返回的掩码值（frontend_bundle_test.mjs） — 测试工具内置，非密钥 — 已复核',
    '067474fd3260dc5a': '前端构建产物检查里假登录接口返回的固定字符串（frontend_bundle_test.mjs） — 测试工具内置，非密钥 — 已复核',
    '30e85ca49d9e248d': '正则误匹配的代码表达式（识别密钥字段名的正则字面量，security_test.py） — 测试工具内置，非密钥 — 已复核',
    '5f15aee3d8cf095c': '前端行为检查里假登录接口返回的固定字符串（frontend_harness.mjs） — 测试工具内置，非密钥 — 已复核',
    '72be6d0193d2d76e': '服务端单元测试里的示例页面口令（验证接口不再返回明文口令，server_unit_test.mjs） — 测试工具内置，非密钥 — 已复核',
    # TASK-06：界面改造与界面测试里的占位圆点 / 模板键表达式 / 假配置掩码值 / 协议文档里的示例值（2026-12-20 逐条人工复核，共 4 条）
    '4e9762c247fe114c': 'TASK-06 导出记录里口令未点“显示”时的占位圆点（8 个 •），不是口令 — 已复核',
    'a4917947b7f7471e': 'TASK-06 日志列表的模板键表达式（:key），不是密钥 — 已复核',
    '86dd6ab646a9ccc3': 'TASK-06 品牌与界面检查里假配置的掩码值（****AAAA） — 测试工具内置，非密钥 — 已复核',
    'b317960c05f08197': 'TASK-06 经 Nginx 的实时连接检查里，手工发起 WebSocket 握手用的 Sec-WebSocket-Key（RFC 6455 文档里的公开示例值） — 非密钥 — 已复核',
    # TASK-05：测试脚本与预研脚本里的假密钥 / 掩码值 / 标记字符串（2026-12-19 逐条人工复核，共 61 条）
    '7d86cf3f50255b20': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '84c6c8593e29fb5b': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '5f0d26959d1f851d': '模板里的列表键表达式（:key="c.hash"） — 代码表达式，非密钥 — 已复核',
    'b5af320dc4bb893e': '预研自测脚本里用来验证"无关应用的数据不会被带走"的标记字符串 — 非密钥 — 已复核',
    'ff818aef5e2861bc': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'eab341dd6cb4d476': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '83aabf6d514be0ee': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '6d86b94712c38504': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'fa1a1a03423bb395': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'fa1a1a03423bb395': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '0f7b8e2132aabd5d': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '362f79b13e3ac1b7': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '88924d252659b519': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '2365184c5cb335af': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '9128fbc9685f6366': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '362f79b13e3ac1b7': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '9128fbc9685f6366': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'b646359e89770cc0': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '81f2914d48fbce51': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'c8f1af8724970629': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '1287b2759ac34661': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '7a30af25a6503b8c': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '81ee77ce4ec0e6d5': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'f32fce335ef3d5f5': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '6bfab9cd154c8927': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'ccaeab63223d9f63': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '612b208c23b29b9f': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '39dccc36115cf27e': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '860f2c1548764514': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '0bdde3dd4cb2e6fa': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '12efa6e2b3b18243': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '0f37c53f75da8d38': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'b0c931d830e9ee2c': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '074cb7b35defe0dc': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '9bf055b3bb6fbb9f': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '0e0b37f980747153': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '26977adda8515791': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '860f2c1548764514': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '59db8f430c31188e': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '3b491d3856e77ab2': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '1209fb92e6c28bcf': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'a22656a4a24f0c76': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '8cbb0079b3bb40bf': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '4fe0bed30ecdd11d': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '4e1f97cbfa9a2adb': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'cebaeae175c76d05': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '8cbb0079b3bb40bf': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '4b16cb8e70f860d7': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '3144e5827b08088f': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '24f25f7088643525': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '5f82ed1a89f7290d': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'a22656a4a24f0c76': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'ab74888ce06a6ea9': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '78c6e38eeddb90d5': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '5cdc4665e88732f0': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '067f112b255b8502': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'e09dec73557e9705': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'e09dec73557e9705': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '1209fb92e6c28bcf': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '53e6be93bf94815e': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'e09dec73557e9705': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '0184194ba81c10d5': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    'b5e946caa4279f1c': 'TASK-05 测试脚本内置的假密钥 / 掩码值 / 固定测试口令（lab-internal-token、sk-lab-…、ktv-2026 这类） — 测试工具内置，非密钥 — 已复核',
    '3b20eaace0acbe47': 'fetch 选项（credentials: same-origin），非密钥 — 已复核（TASK-12）',
    '8a4659be9b38c577': 'TASK-11 测试脚本内置的伪造样例（should-not-pass），非密钥 — 已复核（TASK-12）',
    '039b870f29f203d0': 'TASK-08 单元测试里的固定测试口令（unit-password-not-real），非密钥 — 已复核（TASK-12）',
    'ca951b36e61a4f93': 'TASK-11 测试脚本内置的伪造样例（token-abc123），非密钥 — 已复核（TASK-12）',
    '3f390f3f65deb610': 'TASK-08 测试脚本里的代码表达式（WebSocket 握手头、HMR 令牌、随机错误口令），非密钥 — 已复核（TASK-12）',
    '6e43d9566fe17e5b': 'TASK-08 测试脚本里的代码表达式（WebSocket 握手头、HMR 令牌、随机错误口令），非密钥 — 已复核（TASK-12）',
    '8f79eb443efa4e98': 'TASK-08 测试脚本里的代码表达式（WebSocket 握手头、HMR 令牌、随机错误口令），非密钥 — 已复核（TASK-12）',
    '7694cc1b30ff1b6c': 'TASK-08 测试脚本里的代码表达式（WebSocket 握手头、HMR 令牌、随机错误口令），非密钥 — 已复核（TASK-12）',
    'b81dcec47750fcdf': 'TASK-12 的 CLI 验证脚本内置的伪造密钥（harness-key-not-real-0001，只发给容器里的假上游），非密钥 — 已复核',
    '1fc538c17e0d1f73': 'TASK-12 协议转换单测里的伪造密钥（secret-key-abcd1234，只发给测试里起的假上游），非密钥 — 已复核',
    '868be7f57c555c5a': 'TASK-12 协议转换单测里用来验证“密钥不对会被拒绝”的伪造值（wrong-key-0001），非密钥 — 已复核',
    'bf85cd38232c3f99': '“OpenAI 兼容接口”没有填密钥时交给 CLI 的固定占位值（model-profiles.js 里的常量，不是任何服务的密钥） — 已复核',
    'f9c77717d69e373a': 'TASK-12 服务端单元测试里的伪造密钥（sk-local-test-…，只发给测试里起的假上游），非密钥 — 已复核',
    # TASK-12 版本管理：界面与服务端测试里假后端返回的“影响范围确认信息”（token）。它不是凭据：只用来核对用户刚看过影响范围
    '05f3fb9a501c8280': 'TASK-12 版本与发布界面测试里假后端返回的固定字符串（plan-token-1），不是凭据 — 已复核',
    '6a46ba9dbfe9a6ab': 'TASK-12 服务端单元测试里用来验证“确认信息不对会被拒绝”的伪造值（not-the-token-…），不是凭据 — 已复核',
}


def git(repo, args):
    return subprocess.run(['git', '-C', repo] + args, capture_output=True, check=True).stdout


def list_blobs(repo, target):
    """返回 [(path, blob_sha, mode)]"""
    if target == 'history':
        # 所有引用可达的全部对象：同一个文件在历史上每个版本各算一项（路径 + blob），去重后逐个读内容
        res, seen = [], set()
        for line in git(repo, ['rev-list', '--objects', '--all']).decode('utf-8', 'replace').split('\n'):
            sha, _, path = line.partition(' ')
            if not path or (path, sha) in seen:
                continue
            seen.add((path, sha))
            res.append((path, sha, '100644'))
        return res
    if target == 'index':
        out = git(repo, ['ls-files', '-s', '-z']).decode().split('\0')
    else:
        out = git(repo, ['ls-tree', '-r', '-z', 'HEAD']).decode().split('\0')
    res = []
    for e in out:
        if not e:
            continue
        meta, path = e.split('\t', 1)
        fields = meta.split()
        # ls-files -s 的元信息是 <mode> <sha> <stage>；ls-tree 的是 <mode> <type> <sha>
        sha = fields[2] if len(fields) > 2 and fields[1] == 'blob' else fields[1]
        res.append((path, sha, fields[0]))
    return res


def cat_blobs(repo, shas):
    """批量读取 blob，返回 {sha: bytes}"""
    p = subprocess.Popen(['git', '-C', repo, 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    for s in shas:
        p.stdin.write((s + '\n').encode())
    p.stdin.close()
    res = {}
    for _ in shas:
        header = p.stdout.readline().decode().split()
        if len(header) < 3:
            break
        sha, typ, size = header[0], header[1], int(header[2])
        data = p.stdout.read(size)
        p.stdout.read(1)  # 结尾换行
        res[sha] = data if typ == 'blob' else b''
    p.wait()
    return res


def selftest():
    """用伪造样例验证扫描器确实会报出各类密钥（样例均为明显假值）。"""
    import json
    import shutil
    import tempfile
    tmp = tempfile.mkdtemp(prefix='secret-scan-selftest-')
    try:
        repo = os.path.join(tmp, 'repo')
        os.makedirs(repo)
        samples = {
            # 以下全部是按真实放置形态构造的明显假值
            'a.js': 'const apiKey = "sk-' + 'a1' * 18 + '";\n'                                  # OpenAI/Anthropic 风格
                    'const t = "ghp_' + 'b2' * 18 + '";\n'                                        # GitHub
                    'const aws = "AKIA' + 'A1B2C3D4E5F6G7H8' + '";\n'                            # AWS
                    'const jwt = "eyJ' + 'c3' * 6 + '.' + 'd4' * 6 + '.' + 'e5' * 6 + '";\n'      # JWT
                    'const z = "' + '0123456789abcdef' * 2 + '.' + 'Zz9' * 5 + 'Z' + '";\n'      # 智谱 hex32.alnum16
                    'const obj = { password: "' + 'Qq7' * 8 + '" };\n'                           # 凭据类变量赋值
                    'Authorization: Bearer ' + 'Qq7' * 10 + '\n',                                 # Bearer 字面量
            'b.txt': '-----BEGIN FAKE RSA PRIVATE KEY-----\n'
                     'https://user:FAKEpassword123@example.com/x\n',
            'c.env': 'SOME_API_KEY=' + 'Qq7' * 12 + '\nSOME_API_KEY=your-key-here\n'
                     'PASSWORD=' + 'Qq7' * 12 + '\n',                                           # ENV 风格: 名字恰为关键字
            'd.yml': '  secret: "' + 'Qq7' * 10 + '"\n'                                        # JS/YAML 风格: 名字恰为关键字
                     '  token: "no-auth"\n',
            'data/x.db': 'SQLite format 3\x00fake',
            '.env': 'A=1\n',
            'node_modules/x/index.js': 'module.exports = 1;\n',
        }
        for rel, content in samples.items():
            p = os.path.join(repo, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'w') as f:
                f.write(content)
        git(repo, ['init', '-q'])
        git(repo, ['add', '-f', '.'])
        entries = list_blobs(repo, 'index')
        blobs = cat_blobs(repo, sorted({s for _, s, _ in entries}))
        fired = set()
        for path, sha, _ in entries:
            if NAME_RE.search(path) and path not in NAME_ALLOW:
                fired.add('敏感文件名')
            if SENSITIVE_DIR_RE.search(path):
                fired.add('不应入库的目录')
            if b'\x00' in blobs[sha][:8192] and os.path.splitext(path)[1].lower() not in MEDIA_EXT:
                fired.add('非媒体二进制')
            for line in blobs[sha].decode('utf-8', 'replace').split('\n'):
                for rule in CONTENT_RULES:
                    m = rule.regex.search(line)
                    if m:
                        if rule.kind != 'literal' and not is_suspicious(rule, m.group(rule.vgroup)):
                            continue
                        fired.add(rule.label)
        expected = {r.label for r in CONTENT_RULES} | {'敏感文件名', '不应入库的目录', '非媒体二进制'}
        missing = sorted(expected - fired)
        # 提交后再用 head 模式读一遍：读到的文件与哈希必须与暂存区完全一致
        git(repo, ['-c', 'user.name=selftest', '-c', 'user.email=selftest@example.invalid', 'commit', '-q', '-m', 'selftest'])
        same = {(p, s) for p, s, _ in list_blobs(repo, 'head')} == {(p, s) for p, s, _ in entries}
        print('自检: 已触发 %d/%d 条规则；head 模式与暂存区读到的内容一致=%s' % (len(fired), len(expected), same))
        if missing:
            print('未触发:', missing)
            return 1
        if not same:
            print('head 模式读到的文件或哈希与暂存区不一致')
            return 1
        print('自检通过：全部规则均能识别伪造样例，head 模式可用。')
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    if '--selftest' in sys.argv:
        return selftest()
    ap = argparse.ArgumentParser()
    ap.add_argument('repo')
    ap.add_argument('target', choices=['index', 'head', 'history'])
    ap.add_argument('--all', action='store_true', help='打印全部低风险项（默认最多 30 条）')
    a = ap.parse_args()
    repo = os.path.abspath(a.repo)
    entries = list_blobs(repo, a.target)
    blobs = cat_blobs(repo, sorted({s for _, s, _ in entries}))
    paths = [p for p, _, _ in entries]
    findings, notes, cats = [], [], {}

    def add(item, suspect):
        cats[item[2].split(':')[0]] = cats.get(item[2].split(':')[0], 0) + 1
        (findings if suspect else notes).append(item)

    print('扫描对象: %s，文件数: %d（其中历史上已删除、现在不在 HEAD 里的: %d）' % (
        {'index': '暂存区', 'head': 'HEAD 提交', 'history': '全部分支与标签可达的历史'}[a.target], len(entries),
        len({p for p, _, _ in entries} - set(git(repo, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']).decode('utf-8', 'replace').split('\0'))) if a.target == 'history' else 0))

    # 0) 必须存在的文件
    for r in REQUIRED:
        if r not in paths:
            findings.append((r, '-', '基线缺失: 必须存在的文件不在树中'))

    # 1) 文件名 / 目录 / 文件模式
    for path, _, mode in entries:
        if NAME_RE.search(path) and path not in NAME_ALLOW:
            findings.append((path, '-', '敏感文件名: ' + path.rsplit('/', 1)[-1]))
        if SENSITIVE_DIR_RE.search(path):
            findings.append((path, '-', '不应入库的目录'))
        if CLAUDE_RUNTIME_RE.search(path):
            findings.append((path, '-', 'Claude Code 运行时文件'))
        if mode not in ('100644', '100755') and a.target != 'history':
            findings.append((path, '-', '异常文件模式: ' + mode))

    # 2) 内容
    seen = set()
    for path, sha, _ in entries:
        if sha in seen:
            continue
        seen.add(sha)
        data = blobs[sha]
        if b'\x00' in data[:8192]:
            if os.path.splitext(path)[1].lower() not in MEDIA_EXT:
                findings.append((path, '-', '非媒体二进制文件（需确认是否为数据库/归档）'))
            continue
        is_lock = bool(re.search(r'(^|/)(pnpm-lock\.yaml|package-lock\.json)$', path))
        for n, line in enumerate(data.decode('utf-8', 'replace').split('\n'), 1):
            hit = False
            for rule in CONTENT_RULES:
                m = rule.regex.search(line)
                if not m:
                    continue
                hit = True
                if rule.kind == 'literal':
                    # 字面量规则（私钥头）同样要经过人工复核白名单
                    fp0 = hashlib.sha256((path + '|' + m.group(0)).encode()).hexdigest()[:16]
                    if fp0 in REVIEWED:
                        add((path, n, '%s: %s  [已人工复核: %s]' % (rule.label, m.group(0), REVIEWED[fp0])), False)
                    else:
                        add((path, n, '%s: %s' % (rule.label, m.group(0))), True)
                    break
                value = m.group(rule.vgroup)
                if rule.kind == 'cred' and is_var_ref(value):
                    shown = '%s = [变量引用] %s' % (m.group(1), value)
                else:
                    shown = ('%s = ' % m.group(1) if rule.kind == 'cred' else '') + mask(value)
                ctx = line.replace(value, '<REDACTED>').strip()[:150]
                suspect = is_suspicious(rule, value)
                fp = hashlib.sha256((path + '|' + value).encode()).hexdigest()[:16]
                if suspect and fp in REVIEWED:
                    shown += '  [已人工复核: %s]' % REVIEWED[fp]
                    suspect = False
                add((path, n, '%s: %s  ⟪上下文⟫ %s' % (rule.label, shown, ctx)), suspect)
                break
            if not hit and not is_lock and len(line) < 400 and not NOISE.search(line):
                m = HIGH_RULE.search(line)
                if m:
                    v = m.group(0)
                    if len(re.findall(r'[a-z]', v)) >= 4 and len(re.findall(r'[A-Z]', v)) >= 4 and len(re.findall(r'\d', v)) >= 4:
                        add((path, n, '高熵字符串(需复核): ' + mask(v) + '  ⟪上下文⟫ ' + line.replace(v, '<REDACTED>').strip()[:150]), True)

    print()
    print('=== 各类别命中数（含占位符）===')
    for k in sorted(cats):
        print('  %-34s %d' % (k, cats[k]))
    for k in ('私钥头', 'OpenAI/Anthropic 风格密钥', 'GitHub 令牌', 'GitLab/HF/Slack/AWS/Google/阿里云 令牌', 'JWT', '智谱风格密钥'):
        if k not in cats:
            print('  %-34s 0' % k)
    print()
    print('=== 可疑项（需人工复核）: %d ===' % len(findings))
    for f in findings:
        print('  %s:%s  %s' % f)
    print('=== 占位符 / 变量引用 / 已复核（低风险）: %d ===' % len(notes))
    limit = len(notes) if '--all' in sys.argv else 30
    for f in notes[:limit]:
        print('  %s:%s  %s' % f)
    if len(notes) > limit:
        print('  ... +%d（加 --all 查看全部）' % (len(notes) - limit))
    return 2 if findings else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as e:
        print('git 命令失败:', e, file=sys.stderr)
        sys.exit(1)
