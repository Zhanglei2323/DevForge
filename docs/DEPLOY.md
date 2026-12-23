# 部署方式：访问、域名与 HTTPS

DevForge 有两种访问方式，都基于同一套安装（`bash install.sh`）。装好之后可以随时从一种切换到另一种。

| | 方式一：快速部署 | 方式二：正式生产部署 |
|---|---|---|
| 适合 | 个人开发、内部使用 | 长期使用、多人访问 |
| 需要域名 | 不需要 | 三个域名 |
| HTTPS 证书 | 不需要 | Let's Encrypt（自动申请、自动续期） |
| 访问方法 | SSH 端口转发 | 浏览器直接打开 `https://…` |
| 暴露到公网的端口 | 无（只有 SSH） | 80、443 |

两种方式下，Docker 的端口都只监听服务器的 `127.0.0.1`，不会直接开放到公网。

---

## 方式一：快速部署（SSH 端口转发）

安装完成后不需要再做任何配置。服务监听在服务器的 `127.0.0.1` 上：

| 服务 | 端口 |
|---|---|
| 控制台（页面 + 接口 + 实时连接） | 42617 |
| 应用开发环境 DEV（前端 / 后端） | 53781 / 53783 |
| 应用生产环境 PROD | 53780 |

在自己的电脑上执行（保持这个窗口开着；把用户名和服务器地址换成你的）：

```bash
ssh -N -L 42617:127.0.0.1:42617 -L 53781:127.0.0.1:53781 -L 53780:127.0.0.1:53780 用户名@服务器地址
```

然后打开 <http://127.0.0.1:42617>。

- 控制台生成的应用链接是 `http://127.0.0.1:53781/…`（`.env` 里的 `APP_EXTERNAL_URL`），经过转发正好能在你的浏览器里打开。
- 只需要控制台的话，只转发 42617 一个端口也可以；但在控制台里打开应用、看预览需要另外两个端口。
- Windows 可以用 PuTTY / PowerShell 的 `ssh`（Windows 10 起自带）或 VS Code Remote SSH 的端口转发面板。

**为什么建议保持 `BIND_HOST=127.0.0.1`**：控制台容器可以在这台服务器上执行任意命令，开发环境会直接提供源码。经端口转发访问时，这些只对能登录服务器的人可见。

---

## 方式二：正式生产部署（域名 + HTTPS）

### 1. 准备

- 三个域名，都解析（A 记录）到这台服务器的公网地址。下面统一用：
  - `console.example.com`：控制台
  - `dev.example.com`：开发环境
  - `app.example.com`：生产环境
- 云厂商的安全组 / 防火墙放行 TCP 22、80、443。
- 服务器能访问 Let's Encrypt（`acme-v02.api.letsencrypt.org`）。
- 三个域名不要配置 AAAA 记录，除非 IPv6 也确实指向这台服务器。

### 2. 修改 `.env`

```ini
PUBLIC_DOMAIN_CONTROL=console.example.com
PUBLIC_DOMAIN_APP_DEV=dev.example.com
PUBLIC_DOMAIN_APP_PROD=app.example.com

# 控制台里拼应用链接用的地址也要改成正式域名
APP_EXTERNAL_URL=https://dev.example.com
APP_PROD_EXTERNAL_URL=https://app.example.com
```

其他项（`BIND_HOST=127.0.0.1`、端口）保持不变。

### 3. 让新地址生效，然后启用 HTTPS

```bash
# 让控制台按新的 APP_EXTERNAL_URL 重建（约 20 秒，数据不受影响）
bash deploy/03-up.sh --with-prod

# 只读预检：域名是否解析到本机、端口、模板能否渲染
bash deploy/05-public-https-enable.sh --check

# 启用：安装 Certbot → 申请证书 → 安装站点 → nginx -t → 平滑重载 → 续期模拟测试
sudo bash deploy/05-public-https-enable.sh
```

脚本会先在 HTTP 上放好验证路径并逐层自检（本机 → 经公网地址 → Let's Encrypt 测试环境），全部通过后才申请正式证书；任何一层失败都会说明是哪一层、原因是什么，且不会留下半启用的状态。启用前的 Nginx 配置会自动备份到 `backups/`。

### 4. 验证

```bash
# 公网专项检查（58 项：跳转、证书、鉴权、授权流程、长连接、登录限速……）
python3 -I -B deploy/tests/nginx_public_checks.py --resolve-to 127.0.0.1
```

然后在浏览器里打开 `https://console.example.com`，确认地址栏的证书正常、没有混合内容警告。

### 之后的维护

```bash
sudo bash deploy/05-public-https-enable.sh --reapply   # 改了域名或站点模板之后重新套用（不碰证书）
sudo bash deploy/05-public-https-enable.sh --logs      # 把 Nginx 日志另存到 deploy/.run/ 查看
sudo bash deploy/05-public-https-enable.sh --disable   # 停用公网入口（回到方式一；证书保留）
```

- 证书：三个域名共用一张 Let's Encrypt 证书（90 天）。`certbot.timer` 每天检查两次，到期前 30 天内自动续期，续期后自动重载 Nginx。
- 只允许 TLS 1.2 / 1.3；默认不发 HSTS。
- 不用域名、但想经 Nginx 访问（比如本机已有 Nginx 在跑别的站点）：`sudo bash deploy/04-nginx-enable.sh` 会在 `127.0.0.1:8080/8081/8082` 上提供同样的三个入口。

---

## 正式域名下的访问权限

| 入口 | 访问要求 |
|---|---|
| 控制台 `console.example.com` | 管理员账号密码登录（原有鉴权不变）。登录接口有防暴力尝试的限速 |
| 开发环境 `dev.example.com` | 需要先登录控制台。从控制台里打开应用时自动完成授权，不用重复输密码；直接把这个地址发给别人是打不开的 |
| 生产环境 `app.example.com` | 公开访问。应用可以按自己的需要设置登录；也可以在控制台里给单个应用设置访问密码 |

**开发环境是怎么做到“登录控制台后自动授权”的**：未登录时访问 `dev.example.com` 会被转到控制台；控制台已登录就签发一个 60 秒内有效、只能用一次的令牌，跳回开发环境换成一个只属于 `dev.example.com` 的 Cookie。控制台的登录 Cookie 不会发给应用，开发和生产的授权也互不通用。控制台退出登录后，授权随即失效。

**后端接口没有鉴权的应用**：生产环境默认公开，所以这类应用要单独限制，否则任何人都能直接调用它的接口。自带的示例应用 `/todo-list` 就属于这种情况，站点模板里已经为它加了“需要控制台登录”的规则：

```nginx
# deploy/nginx/self-system-public.conf（生产环境站点内）
location ~* ^/todo-list(?:/|$) { auth_request /__devforge/check; error_page 401 = @devforge_entry; proxy_pass http://self_system_pub_app_prod; }
location ~* ^/api/todo(?:/|$) { auth_request /__devforge/check; proxy_pass http://self_system_pub_app_prod; }
```

以后每新建一个带后端接口的应用，都要确认它的接口有没有鉴权。没有的话，照上面两行的写法把路由和接口前缀加进去，再执行 `--reapply`。

---

## 常见问题

**启用脚本提示“本机回环自检没有通过”**
脚本会输出 HTTP 状态码、curl 退出码和原因。常见的是 80 端口被别的程序占用，或上一次失败留下的验证文件没清理；按提示处理后重新执行。

**提示域名没有解析到本机**
`dig +short console.example.com` 看结果是否等于这台服务器的公网地址。刚改过 DNS 需要等一会儿。

**证书申请失败**
Let's Encrypt 需要从公网访问 `http://<域名>/.well-known/acme-challenge/…`。确认三个域名都已生效、80 端口在云厂商的安全组里已放行、服务器上没有别的服务占着 80。

**浏览器提示 mixed content（混合内容）**
控制台是 HTTPS，而 `.env` 里的 `APP_EXTERNAL_URL` 还是 `http://`。改成 `https://dev.example.com` 后执行 `bash deploy/03-up.sh --with-prod`。

**对话页没有实时输出**
反向代理必须转发 `Upgrade` / `Connection` 头。用仓库自带的站点模板就不会有这个问题；自己改过 Nginx 配置的话，对照 `deploy/nginx/self-system-public.conf`。

**想换回只用 SSH 端口转发**
`sudo bash deploy/05-public-https-enable.sh --disable`，再把 `.env` 里的两个 `APP_*_URL` 改回 `http://127.0.0.1:…`，执行 `bash deploy/03-up.sh --with-prod`。

---

更细的脚本说明（每个脚本做什么、怎么回滚、怎么验证）见 [deploy/README.md](../deploy/README.md)。
