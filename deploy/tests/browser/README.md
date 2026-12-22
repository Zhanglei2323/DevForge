# 浏览器检查（TASK-06）

在一次性容器里用真实浏览器（Playwright 镜像自带的 Chromium）访问**部署后的控制台**。服务器上没有 Node 和浏览器，所以脚本都通过
`deploy/bin/dkr` 在容器里运行；本机没有浏览器环境时，这一类检查如实记为未执行。

| 脚本 | 做什么 | 改不改数据 |
|---|---|---|
| `shot.mjs` | 按步骤打开各页面并截图，检查登录、各宽度的布局、展开菜单、内嵌页面等。每张截图后做两项检查：①图标——用到的图标名在图标库里是否存在、只有图标的按钮是否真的画出了图标（图标名写错时按钮是看不见的空白）；②入口——768px 以下左侧导航和会话列表是抽屉，必须有打开它们的按钮，DEV / PROD 不在顶栏时要在导航抽屉里（640–767px 之间曾经整个导航打不开） | 不改。`--fixtures` 时接口和实时连接换成模拟数据（登录仍走真实控制台） |
| `brand-check.mjs` | 控制台与应用（DEV / PROD）的默认标题、favicon、PWA 清单；每个 PNG 图标与 Logo 路径的渲染结果逐像素比较；“应用自己设置了图标时保留自己的图标” | 只读。后一项在真实数据里没有对应的应用时，用浏览器里模拟的清单应答，并在结果里标明 |
| `nginx-ws-check.mjs` | 经 Nginx 访问时：真实浏览器的实时连接能否建立、靠 Cookie 的写请求是否被来源校验误拒；只带 `Origin` 的握手对照 | 只读（唯一的写请求是对一个不存在的任务点“取消”，预期 404） |
| `matrix.sh` | 一次跑完截图矩阵：真实数据 5 档宽度（1440 / 1280 / 1920 / 700 / 390）+ 模拟数据 5 档宽度（1440 / 1280 / 1920 / 820 / 390）+ 滚动跟随 + 长对话耗时。700 这一档专门看“导航和会话列表是抽屉”的区间 | 见 `shot.mjs` |
| `fixtures.mjs` | `shot.mjs` 用的模拟数据（多个项目、应用、进行中的任务、持续推送的实时输出） | —— |
| `icons.mjs` | 把品牌 SVG 渲染成各尺寸 PNG（`control/frontend/public`、`app/frontend/public` 里的图标就是它生成的）；改动 Logo 路径后重新运行 |
| `report.py` | 打印一份截图报告里的备注和问题 | —— |

## 运行

```bash
# 1. 截图与布局检查（默认 1440x900；--pages 指定步骤，见 shot.mjs 里的 steps）
bash deploy/tests/browser/run.sh <输出目录名> 1440 900 --pages login,projects,chat,tasks,settings
bash deploy/tests/browser/run.sh <输出目录名> --fixtures --names fx- --pages login,projects,chat      # 模拟数据

# 2. 品牌检查（控制台 + 应用两个环境）
SHOT_APP_DEV=http://127.0.0.1:53781 SHOT_APP_PROD=http://127.0.0.1:53780 \
  SHOT_SCRIPT=brand-check.mjs bash deploy/tests/browser/run.sh <输出目录名>

# 3. 经 Nginx 的来源校验检查
SHOT_SCRIPT=nginx-ws-check.mjs bash deploy/tests/browser/run.sh <输出目录名> --base http://127.0.0.1:8080

# 4. 整套截图矩阵
bash deploy/tests/browser/matrix.sh <标签>
```

- 输出：`deploy/.run/shots/<输出目录名>/`（截图和 `<前缀>report.json`），已被 Git 忽略。
- 依赖：Playwright 镜像 `mcr.microsoft.com/playwright:v1.66.1-noble`（约 3.6 GB，需要联网拉取一次）和 `playwright-core`
  （第一次运行时自动装到 `deploy/.run/pw/node_modules`，需要联网；不进入项目依赖，也不进入镜像）。
- 登录账号从 `.env` 读取后只传给容器里的浏览器，不打印、不写文件。
- 这台服务器访问不到 Google Fonts 的字体文件，截图脚本让这些请求直接失败：截图里的西文是回退字体，不是 Inter
  （字体从 Google Fonts 加载是原项目就有的做法）。
- 真实环境里做写操作的界面测试（发消息、建项目、发布、可视化编辑等）不在这里，见
  `deploy/tests/task06_ui_real_test.py` + `deploy/tests/frontend_real_ops.mjs`。
