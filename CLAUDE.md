
<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **self-system** (280 symbols, 719 relationships, 20 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## When Debugging

1. `gitnexus_query({query: "<error or symptom>"})` — find execution flows related to the issue
2. `gitnexus_context({name: "<suspect function>"})` — see all callers, callees, and process participation
3. `READ gitnexus://repo/self-system/process/{processName}` — trace the full execution flow step by step
4. For regressions: `gitnexus_detect_changes({scope: "compare", base_ref: "main"})` — see what your branch changed

## When Refactoring

- **Renaming**: MUST use `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` first. Review the preview — graph edits are safe, text_search edits need manual review. Then run with `dry_run: false`.
- **Extracting/Splitting**: MUST run `gitnexus_context({name: "target"})` to see all incoming/outgoing refs, then `gitnexus_impact({target: "target", direction: "upstream"})` to find all external callers before moving code.
- After any refactor: run `gitnexus_detect_changes({scope: "all"})` to verify only expected files changed.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Tools Quick Reference

| Tool | When to use | Command |
|------|-------------|---------|
| `query` | Find code by concept | `gitnexus_query({query: "auth validation"})` |
| `context` | 360-degree view of one symbol | `gitnexus_context({name: "validateUser"})` |
| `impact` | Blast radius before editing | `gitnexus_impact({target: "X", direction: "upstream"})` |
| `detect_changes` | Pre-commit scope check | `gitnexus_detect_changes({scope: "staged"})` |
| `rename` | Safe multi-file rename | `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` |
| `cypher` | Custom graph queries | `gitnexus_cypher({query: "MATCH ..."})` |

## Impact Risk Levels

| Depth | Meaning | Action |
|-------|---------|--------|
| d=1 | WILL BREAK — direct callers/importers | MUST update these |
| d=2 | LIKELY AFFECTED — indirect deps | Should test |
| d=3 | MAY NEED TESTING — transitive | Test if critical path |

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/self-system/context` | Codebase overview, check index freshness |
| `gitnexus://repo/self-system/clusters` | All functional areas |
| `gitnexus://repo/self-system/processes` | All execution flows |
| `gitnexus://repo/self-system/process/{name}` | Step-by-step execution trace |

## Self-Check Before Finishing

Before completing any code modification task, verify:
1. `gitnexus_impact` was run for all modified symbols
2. No HIGH/CRITICAL risk warnings were ignored
3. `gitnexus_detect_changes()` confirms changes match expected scope
4. All d=1 (WILL BREAK) dependents were updated

## Keeping the Index Fresh

After committing code changes, the GitNexus index becomes stale. Re-run analyze to update it:

```bash
npx gitnexus analyze
```

If the index previously included embeddings, preserve them by adding `--embeddings`:

```bash
npx gitnexus analyze --embeddings
```

To check whether embeddings exist, inspect `.gitnexus/meta.json` — the `stats.embeddings` field shows the count (0 means no embeddings). **Running analyze without `--embeddings` will delete any previously generated embeddings.**

> Claude Code users: A PostToolUse hook handles this automatically after `git commit` and `git merge`.

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->

<!-- self-system-next:start -->
# DevForge（仓库名 self-system-next）— 项目长期规则

> 本区块由 TASK-01 追加；上方 GitNexus 区块为原始项目内容，原样保留。

## 项目定位

- 基于 MaskerPRC/self-system（MIT，保留 LICENSE 与版权声明）做**产品升级**，不是重写：保持原有架构与丝滑的使用体验。
- 原始源码基线 = Git 标签 `original-baseline`。检查改动范围：`git diff original-baseline -- <路径>`。
- 分支：`main` 只存放已验收的稳定版本；日常研发在 `develop`。

## 默认冻结的核心机制

下表机制的**行为、接口与数据结构**不得改动：

| 核心机制 | 位置 |
|---|---|
| Claude Code CLI 驱动、Session 会话管理（`--resume` / `session_id`） | `control/server/modules/claude.js` |
| 任务队列与任务调度 | `control/server/modules/queue.js` |
| 流式输出解析（stream-json 行解析、`[RESPONSE]` / `[PAGE_INFO]` / `[SKILL_INFO]` / `[FILE_INFO]` 标记解析） | `control/server/modules/claude.js`、`control/server/helpers/output-parser.js` |
| WebSocket 实时通信协议（消息类型与字段、终端通道） | `control/server/modules/websocket.js`、`control/server/routes/shell.routes.js`、`control/server/index.js` |
| SQLite 数据结构（建表与迁移语句） | `control/server/modules/sqlite.js` |
| Docker 容器拓扑、应用共享代码卷（`app-data`）、docker.sock 挂载 | `docker-compose.yml`、`Dockerfile`、`app/Dockerfile`、`control/server/modules/process.js` |
| 应用实时预览与热更新（`node --watch` + Vite HMR） | `app/docker/entrypoint.sh`、`app/frontend/vite.config.js` |
| 开发 / 生产环境隔离（app-dev / app-prod） | `docker-compose.yml`、`app/docker/entrypoint-prod.sh`、`control/server/modules/process.js` |

## 允许进行的改动

- `control/frontend/src/**`、`app/frontend/src/**`、`website/src/**` 的 UI 布局、样式与主题、视觉设计、组件改造、交互动效、前端体验优化。
- 不改变上表机制行为与接口的必要功能扩展（新增路由、页面、组件）。
- 用户已确认的部署兼容性修复（Nginx / 宝塔反向代理、端口监听地址、HTTPS / WebSocket 转发配置）。

约束：WebSocket 消息只能追加新类型，不得改名或删除既有类型与字段；容器数量、名称、卷与挂载关系不得改变；涉及上表机制的改动一律走下一节流程。

## 核心机制缺陷的处理流程（必须单独批准）

1. 先复现：记录步骤、输入与日志，确认缺陷真实存在。
2. 分析影响范围：受影响的调用方、路由、前端消费者与容器。
3. 向用户提交**最小修复方案**（改动点、影响范围、验证方法），获得单独批准。
4. 实施最小改动并验证；在提交信息中注明批准来源。

禁止以"优化""规范化""重构"为理由重写核心模块或调整架构。

## 工程纪律

- 不升级项目依赖，除非用户单独批准。
- 密钥、`.env`、`data/*.db`、`.claude/git-config.json`、会话、日志、备份永不入库（见 `.gitignore`）；不得在输出中打印真实密钥。
- 不修改、删除原始压缩包及 `original/` 目录（原始源码只读副本）。
- 未实际执行或未验证的操作，不得报告为已完成。

## GitNexus 规则在未安装环境的适用

上方 GitNexus 规则原样保留。当前环境没有 `gitnexus_*` 工具时，改用等价做法：改动符号前用检索与调用链人工完成影响范围分析，并在回复中说明"GitNexus 不可用，已人工分析"；不得声称运行过不存在的工具。
<!-- self-system-next:end -->
