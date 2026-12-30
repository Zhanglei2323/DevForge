<div align="center">

<img src="docs/images/logo.svg" alt="DevForge" width="88" height="88">

# DevForge

### Build anything, preview it live

**From an idea to an application that actually runs.**

[![Ubuntu 24.04](https://img.shields.io/badge/Ubuntu-24.04-E95420?logo=ubuntu&logoColor=white)](docs/DEPLOY.md)
[![Docker](https://img.shields.io/badge/Docker-Required-2496ED?logo=docker&logoColor=white)](docs/DEPLOY.md)
[![Node.js](https://img.shields.io/badge/Node.js-20-5FA04E?logo=nodedotjs&logoColor=white)](#architecture)
[![Vue.js](https://img.shields.io/badge/Vue.js-3-4FC08D?logo=vuedotjs&logoColor=white)](#architecture)

**English | [简体中文](README.md)**

[What is DevForge](#what-is-devforge) · [Core features](#core-features) · [Architecture](#architecture) · [Requirements](#requirements) · [Quick start](#quick-start) · [Model configuration](#model-configuration) · [Your first app](#your-first-app) · [Versioning and app deletion](#versioning-and-app-deletion) · [Domain and HTTPS](#domain-and-https) · [Operations](#operations) · [FAQ](#faq) · [Security](#security)

</div>

---

## What is DevForge

**DevForge is an AI-driven application development platform: describe what you want in natural language and it takes care of development, visual editing, live preview, versioning and production releases.**

From an idea to an application that actually runs.

DevForge is self-hosted: you describe what you want in plain language; the AI writes the code, installs dependencies and starts the services. You watch a live preview, keep talking until it is right, then publish.

It is built for situations like these:

- You have an idea for an app but do not want to (or know how to) scaffold a project, set up tooling and write front-end and back-end code from scratch.
- Writing code with a general-purpose AI chat tool still leaves you moving files into a project, installing packages and running things just to see the result.
- You want to go back to the last working version halfway through a change, but there is no version history to fall back on.

DevForge puts these in one place: **chat → code → live preview → versions → publish**.

Who it is for:

- Anyone who wants an internal tool, a landing page, a dashboard or a personal app quickly.
- Developers who want the AI to do the groundwork and then refine the result themselves.

## Core features

| Feature | Description |
|---|---|
| Chat-driven development | Describe a requirement in a conversation; the AI (Claude Code CLI) works directly in the application code — writing files, installing dependencies, running commands — with the process shown live |
| Generate apps from natural language | Start from one sentence; new pages are registered in the app list automatically |
| Projects | Organise apps into projects; each project can hold several conversations |
| Multiple conversations | Discuss different requirements in parallel; search, pin and archive |
| Multiple model profiles | Save several model configurations (endpoint, key, model, extra parameters), switch between them, pick one per conversation. Works with Anthropic-compatible APIs and with OpenAI-compatible APIs (gateways, relays, local Ollama / LM Studio, etc.) |
| Model connection tests | Test before and after saving: one direct API request and one real call through Claude Code CLI |
| Global task centre | See and cancel every running or queued task across all conversations |
| Live preview and hot reload | The development environment (DEV) reflects every change the moment it is saved |
| Visual editing | Pick an element on the app page and describe the change; the AI edits the real code behind it |
| Project file manager | Browse and edit files in the application code volume, upload and download |
| Terminal and logs | Live logs of the app, DEV and PROD environments; open a terminal inside the app container |
| Git versioning and rollback | Every AI task that really changes code is committed as a version (no change, no version); search the history and roll the whole repository back to any commit, with an automatic restore point first |
| Release history | Each release is recorded with the commit it was built from and whether it succeeded |
| DEV / PROD isolation | DEV runs the source code; PROD runs the built version. They do not affect each other |
| Publishing | Build the current version and publish it to production in one step |
| App deletion | Two ways: remove the app from the console list only (code untouched), or purge it together with the code only it owns (see the impact first, then confirm; business data is kept by default) |
| App access control | Console login; an access password per app; or an extra login for the whole application |
| Skills | Markdown documents describing capabilities that the AI consults while developing; managed in Settings |

> What DevForge does not do: it does not host your app code elsewhere (the code stays on your server), and it does not add business-level login or permissions to your apps for you. APIs written by the AI have no authentication by default — ask the AI to add it, or put the platform's access password in front.

## Architecture

```mermaid
flowchart LR
    U[Browser] -->|HTTP / WebSocket| N[Nginx<br/>optional: domain + HTTPS]
    N --> C
    U -.SSH port forwarding.-> C

    subgraph host[Your server · Docker]
        C[Console container: control<br/>Vue 3 frontend · Express API · SQLite]
        E[AI engine<br/>Claude Code CLI]
        D[App container · DEV<br/>Vite + hot reload]
        P[App container · PROD<br/>built assets + API]
        V[(Shared code volume<br/>app code + repository)]
        S[(Console data volume<br/>conversations · projects · settings)]
        C --> E
        E -->|read / write code| V
        C -->|publish: build| P
        C -->|Docker API| D
        C -->|Docker API| P
        V --- D
        V --- P
        C --- S
    end

    E -->|model calls| M[Model service<br/>Anthropic-compatible API, etc.]
    D -->|internal API| C
    P -->|internal API| C
```

- **Console**: pages, API, real-time communication (WebSocket), task queue, versioning and publishing. Data lives in a built-in SQLite database; no external database is needed.
- **AI engine**: Claude Code CLI is pre-installed in the console image. The console starts it with the model you configured.
- **DEV and PROD**: two app containers share one code volume. DEV runs the source directly; PROD is rebuilt on every release.
- **Nginx**: optional. Without a domain you access the console through an SSH tunnel; with a domain, Nginx acts as the HTTPS reverse proxy.

## Requirements

| Item | Minimum | Recommended | Notes |
|---|---|---|---|
| OS | Ubuntu 24.04 | Ubuntu 24.04 LTS | Fully verified on Ubuntu 24.04 only; other Ubuntu / Debian versions are untested |
| CPU architecture | x86_64 | x86_64 | Only built and tested on x86_64. ARM64 is neither built nor tested; the installer prints a notice on ARM64 |
| CPU | 2 cores | 4 cores | |
| Memory | 2 GB + 4 GB swap | 4 GB or more | Verified on 2 cores / 1.6 GB RAM + 4 GB swap: installation and normal operation work, but memory is fully used while images build |
| Disk | 12 GB free | 40 GB | For a first install, a full build uses about 9.3 GB in practice (4.6 GB of images + 4.7 GB of build cache). Once the images exist, running the installer again only needs 3 GB free; app code and data grow on top of that |
| Docker | Docker Engine with BuildKit | Latest stable | Verified with Docker 29.10.2 |
| Docker Compose | v2 plugin (`docker compose`) | Latest stable | Verified with v5.8.1 |
| Network | During the build: Docker Hub, Ubuntu apt mirrors, NodeSource and the npm registry; at runtime: your model service | | See the FAQ if pulls are slow in your region |
| Model service | A service compatible with the Anthropic Messages API (`/v1/messages`) or the OpenAI Chat Completions API (`/v1/chat/completions`) that supports tool use | | See "Model configuration" |

The installer stops with an explanation when there is no sudo access, when memory is too low (less than 1.5 GB of RAM, or less than 3 GB of swap on a small machine), or when too little disk space is free (12 GB for a first install, 3 GB once the images exist).

## Quick start

On a fresh Ubuntu 24.04 server, as a user with sudo (or as root):

```bash
# 1. Clone the repository
git clone https://github.com/Zhanglei2323/DevForge.git
cd DevForge

# 2. One-command install (the first run takes several minutes, mostly building images)
bash install.sh
```

You will be asked for the sudo password (to install Docker and configure swap and Nginx) and for an administrator password. When it finishes, the services listen on the server's `127.0.0.1` only.

Forward the ports from your own computer (keep this window open):

```bash
ssh -N -L 42617:127.0.0.1:42617 -L 53781:127.0.0.1:53781 -L 53780:127.0.0.1:53780 user@server-address
```

Then open <http://127.0.0.1:42617> in a browser and sign in with the administrator account you just created.

> You can also access it by IP: set `BIND_HOST=0.0.0.0` in `.env` (generated at install time, not part of the Git repository) and run `bash deploy/03-up.sh --with-prod`. This also exposes the development environment, so only do it on a trusted network. For long-term use, follow [Domain and HTTPS](docs/DEPLOY.md).

`install.sh` can be run again at any time: an existing `.env` and your data are left untouched. Use it to upgrade or to resume an interrupted installation. Run `bash install.sh --help` for all options.

## Model configuration

No model is needed during installation; the console starts without one. Development tasks only become available once a model is configured.

### In the console (recommended)

Open **Settings → Model configuration** and click *Add profile*:

| Field | Description |
|---|---|
| Name | A label for your own reference |
| Provider | Determines the authentication method and the default endpoint (see the table below) |
| Base URL | The model service's base URL. Anthropic-compatible API: ending one level above `/v1`, e.g. `https://open.bigmodel.cn/api/anthropic`; OpenAI-compatible API: up to and including `/v1`, e.g. `https://api.openai.com/v1` |
| API Key | Your key for the model service; it never leaves your own server. May be left empty for "OpenAI-compatible API" with a local service (Ollama, LM Studio, etc.) |
| Model | The model name, e.g. `glm-5.3-flash` |
| Extra parameters | Optional environment variables passed to the CLI |

After saving, click *Test API* and *Test CLI* to confirm it works, then *Set as default*.

| Provider | Base URL | Authentication | Verified in this release |
|---|---|---|---|
| Anthropic-compatible API | your own value | `x-api-key` | **Verified**: Zhipu `https://open.bigmodel.cn/api/anthropic` + `glm-5.3-flash` |
| OpenAI-compatible API | your own value; empty means `https://api.openai.com/v1` | Bearer | **Verified**: Zhipu's OpenAI-compatible API + `glm-5.3` (other services not verified) |
| Qwen (Coding Plan) | fixed `https://coding.dashscope.aliyuncs.com/apps/anthropic` | Bearer | Not verified (inherited from upstream) |
| MiniMax | fixed `https://api.minimaxi.com/anthropic` | Bearer | Not verified (inherited from upstream) |
| Zhipu GLM (official setup script) | set by the script | — | Not verified (inherited from upstream) |
| Proxy mode (setup script) | your own value | proxy key | Not verified (inherited from upstream) |

Any service that implements the Anthropic Messages API can be used through "Anthropic-compatible API". Services that only offer the OpenAI Chat Completions format (`/v1/chat/completions`) — gateways and relays, and local Ollama, LM Studio or vLLM — are used through "OpenAI-compatible API".

How "OpenAI-compatible API" works: Claude Code only speaks the Anthropic protocol, so the console converts the CLI's requests into OpenAI format inside the container and forwards them to the base URL you saved (the converter listens on the container's `127.0.0.1` only; the upstream address is only ever taken from a saved model profile). Things to know:

- The model must support tool calling (function calling); otherwise it cannot run development tasks.
- The model's reasoning (`reasoning_content`) is not shown, and the reasoning effort is not passed upstream.
- Services differ in how they spell their parameters. When the base URL is missing `/v1`, or `max_tokens` is rejected, or `stream_options` / `temperature` are not supported, the console adjusts the request and retries, and remembers that service's conventions; other rejections are shown with the upstream's own message.
- If the model's context window is smaller than Claude's, set `CLAUDE_CODE_AUTO_COMPACT_WINDOW` under *Extra parameters* (the CLI uses it to decide when to compact).

### Or in `.env`

You can pre-set one model in `.env` before installing (see the "Model service" section of `.env.example`). Once a profile has been saved in the console, the console takes precedence.

### The role of Claude Code CLI

- Development tasks are executed by **Claude Code CLI**, pre-installed in the console image (pinned to 2.1.350). You do not need to install or sign in to it separately.
- The console passes your endpoint and key to the CLI through its environment, so neither an Anthropic account nor a subscription login is required.
- Compatibility depends on the model service: it must implement the Anthropic Messages API (or the OpenAI Chat Completions API, through "OpenAI-compatible API"), and the model must support tool use (function calling). Code quality varies a lot between models.
- The CLI version is pinned because new versions change how models use tools. Upgrade notes are in the `Dockerfile`.

## Your first app

1. **Sign in** at <http://127.0.0.1:42617> with the administrator account.
2. **Configure a model**: open *Settings → Model configuration*, add a profile as described above, pass both tests and set it as default.
3. **Create a project**: click *New project* on the home page and give it a name.
4. **Describe what you want**: open the project, start a new conversation in it and type, for example:

   > Build a minimal expense tracker: add an expense, show the list and the total, and make it work well on a phone.

5. **The AI builds it**: the execution is shown live. When it finishes, the new page appears in the app list.
6. **Look at the result**: open the page's DEV version from the app list — that is the live view of the current code.
7. **Change it**: keep talking in the conversation, or open *Visual edit*, pick an element on the page and describe the change.
8. **Publish to PROD**: open *Releases & versions* and publish. DevForge builds the current code and publishes it to production.
9. **Release history**: the same page shows which commit each release was built from and whether it succeeded.
10. **Versions and rollback**: every AI task that really changes code is committed as a version. To go back to one, pick a commit in *Releases & versions* and click *Roll back everything* — you see the impact first and confirm afterwards (see the next section).
11. **Delete an app**: when deleting an app from the app list you can choose *Remove from the list only* or *Delete completely* (see the next section).

## Versioning and app deletion

All apps share one code repository. This is how DevForge manages it for you.

**When a version is created**

- When an AI task ends, DevForge commits a version if the code really changed (files created, modified or deleted, backend endpoints changed, database schema changed, several files at once). Tasks that change no code (answering a question, only reading files) create no version.
- Each version gets a version record: which conversation and project it came from, and which apps were registered in the console at the time.
- Deleting an app completely and rolling back each leave a commit too.
- Data the app writes into the code directory at runtime (for example files under `server/data/`), uploaded files, `.env` and keys are not treated as code changes; a rollback leaves them as they are and never overwrites them with an old version.

**Roll back everything**

Click *Roll back everything* next to a version in *Releases & versions*:

1. The impact is shown first: which files will be restored, which will be removed (added after the target version), which app registrations will be removed or brought back, and what stays untouched.
2. After you confirm: uncommitted changes are saved and a **restore point** is kept first; then the code is restored to the target version and the app registrations follow the code (pages that no longer exist in the target version disappear from the list; pages that exist in the code but not in the list are brought back).
3. If any step fails, everything is restored to how it was before the rollback; you can also go back to the restore point at any time.

A rollback applies to the **whole repository** and affects every app, not just one project. It only touches code and registrations, never business data; the database schema is restored with the code, but the data inside the database is not. DEV restarts after a rollback; PROD has to be published again to update.

**Deleting an app**

When you delete an app from the app list there are two ways:

| Way | What it does | Use when |
|---|---|---|
| Remove from the list only | Takes it out of the app list; the code stays as it is | The page should stay, you just do not want it in the list |
| Delete completely | Shows the impact first — which files and endpoints will be deleted, what will be kept — then deletes the code that **only this app owns** (found by following references from its route entry) and commits a version | The app is no longer needed |

Deleting completely is conservative: any file that cannot be proven to belong only to this app (shared components, dynamically referenced files, static assets) is kept; when the analysis cannot be trusted it refuses and says why, and you can still remove the registration only. Business data is kept by default and is deleted only if you tick it separately when confirming. If something goes wrong, the code is restored to how it was before the deletion.

## Domain and HTTPS

Everything works without a domain (through the SSH tunnel). To expose it under your own domains:

1. Point three domains at the server, for example `console.example.com`, `dev.example.com` and `app.example.com`.
2. In `.env`, set `PUBLIC_DOMAIN_CONTROL`, `PUBLIC_DOMAIN_APP_DEV` and `PUBLIC_DOMAIN_APP_PROD`, and change `APP_EXTERNAL_URL` and `APP_PROD_EXTERNAL_URL` to the matching `https://` addresses.
3. Run `sudo bash deploy/05-public-https-enable.sh`. It obtains a Let's Encrypt certificate and sets up automatic renewal and the Nginx site.

Full instructions, access rules and troubleshooting are in [docs/DEPLOY.md](docs/DEPLOY.md) (Chinese).

## Operations

Run these commands from the repository directory. Docker access is required (`docker` group or sudo).

```bash
# Start (in dependency order: app DEV → console → app PROD)
bash deploy/03-up.sh --with-prod

# Stop / restart (data lives in volumes and is not affected)
docker compose --env-file .env stop
docker compose --env-file .env restart

# Status
docker compose --env-file .env ps

# Logs (control / app-dev / app-prod)
docker compose --env-file .env logs -f --tail=100 control

# Update: pull the new code and run the installer again (rebuilds images, recreates containers)
git pull
bash install.sh

# Back up data (conversations, projects, app code and history, model settings). Backups contain secrets — keep them safe
bash deploy/backup.sh backups/$(date +%Y%m%d)

# Restore a backup (only before the containers have been started; --yes wipes the existing contents of the target volumes)
bash deploy/restore.sh backups/<backup-directory>
```

Resources needed for an upgrade: `release.sh` requires at least 8 GB of free disk space (the new images and the ones in use exist side by side); memory is tight while the new images are built, so upgrade at a quiet time on a small machine.

About updates: the platform (console and images) is upgraded with the update. Your existing app code is never touched by the installer. If a new release changes platform-side files under `app/` (the shared parts of the app backend), an existing installation has to sync them once — see [deploy/README.md](deploy/README.md).

**Uninstall** (all three keep the repository directory and `.env`):

```bash
bash deploy/uninstall.sh             # Stop and remove containers; keep data volumes (running install.sh again brings everything back)
bash deploy/uninstall.sh --images    # Same, and remove the images (frees about 5 GB)
bash deploy/uninstall.sh --purge     # DANGER: also delete the data volumes — every conversation, app and version is lost
```

`--purge` asks you to type the project name to confirm. To keep a copy first: `bash deploy/backup.sh <directory>`.

## Project layout

```
DevForge/
├── install.sh              One-command installer (re-running = upgrade / repair)
├── docker-compose.yml      The three containers
├── Dockerfile              Console image
├── .env.example            Configuration template (the installer generates .env from it)
├── app/                    Initial application code (the AI builds on top of it)
│   ├── frontend/           Vue 3 + Vite
│   ├── server/             Express backend
│   ├── docker/             App container start scripts
│   └── Dockerfile          App image
├── control/                Console
│   ├── frontend/           Vue 3 interface
│   └── server/             API, task queue, versioning, publishing, model profiles
├── deploy/                 Deployment and operations scripts
│   ├── 01-install-host.sh  … 05-public-https-enable.sh (called by install.sh as needed)
│   ├── backup.sh / restore.sh / uninstall.sh
│   ├── nginx/              Nginx site templates
│   └── tests/              Deployment verification and regression scripts
├── docs/                   Documentation
└── website/                Project landing page (static site, not part of the installation)
```

Runtime data is not in the repository; it lives in Docker volumes:

| Volume | Contents |
|---|---|
| `<project>_app-data` | Application code, the app's own Git repository, data produced by apps |
| `<project>_control-data` | SQLite database: conversations, projects, app records, release records, model profiles |
| `<project>_claude-home` | AI engine configuration (including model keys) and sessions |
| `<project>_claude-data` | AI engine runtime data |

## FAQ

**The installer stops right away**
Check which step it stopped at: less free disk than required (12 GB for a first install), less than 1.5 GB of RAM or not enough swap are each reported with the actual numbers. Fix it and run `bash install.sh` again.

If the images are already built and disk is tight, add `--skip-build` to skip the build and just start (needs 1.5 GB free).

**No sudo access**
Installing Docker and configuring swap and Nginx require root. Ask an administrator to run `sudo bash deploy/01-install-host.sh` first, then run `bash install.sh` as a regular user.

**Pulls fail or are very slow during the build**
The build reaches Docker Hub, the Ubuntu mirrors, NodeSource and the npm registry. Configure a registry mirror for Docker (`registry-mirrors` in `/etc/docker/daemon.json`, then `sudo systemctl restart docker`) and run `bash install.sh` again. Build logs are in `deploy/.run/build-<service>.log`.

**"Port already in use"**
One of `42617`, `53781`, `53783`, `53780` is taken by another program. Change the matching uppercase variable in `.env` as the message says and run the installer again.

**`docker` says permission denied**
Your user is not in the `docker` group. Run `sudo usermod -aG docker $USER` and **log in again**. The scripts in this repository switch to the docker group automatically and work either way.

**Model calls fail**
In *Settings → Model configuration*, click *Test API* and then *Test CLI*. The result tells you whether the key is invalid, the model does not exist, the address is unreachable or the request timed out. If both pass and tasks still fail, read the console log: `docker compose --env-file .env logs --tail=100 control`.

**Pages load but the chat shows no live output (WebSocket fails)**
Behind a reverse proxy, the `Upgrade` and `Connection` headers must be forwarded. The Nginx templates in `deploy/nginx/` already do this; use them as a reference if you write your own. This does not happen with direct SSH port forwarding.

**Out of memory — a task or the build gets killed**
Machines with less than 2 GB of RAM need swap (the installer checks this). Avoid publishing while tasks are running to reduce peak load, and move to 4 GB of RAM if you can.

**The domain is set up but the certificate request fails**
`05-public-https-enable.sh` checks each layer and tells you which one failed: local Nginx, public reachability, the firewall or the Let's Encrypt validation. All three domains must resolve to this server and port 80 must be reachable from the Internet.

**Forgot the administrator password**
Edit `AUTH_PASSWORD` in `.env` on the server, then run `bash deploy/03-up.sh --with-prod`.

## Security

DevForge lets the AI run commands on your server. Please keep the following in mind.

- **The console login is the only boundary.** The console container mounts the Docker socket (equivalent to root). Anyone who can sign in to the console can run arbitrary commands on the server. Use a strong password, never expose port `42617` directly to the Internet, and use SSH port forwarding or a domain with HTTPS (see [docs/DEPLOY.md](docs/DEPLOY.md)).
- **What the AI can do.** The AI runs as a non-root user inside the container and does not ask for confirmation per command. It can read and write app code, install packages and run commands. Do not run untrusted requests on a server that hosts anything important.
- **The development environment exposes source code.** DEV is a Vite dev server that serves source files and debug endpoints. When accessed through a domain, the public entry point requires a console login by default.
- **App APIs have no authentication by default.** If an AI-written app has data endpoints, have the AI add login and permission checks. Until then, put the per-app access password or the app-level login (`APP_AUTH_*` in `.env`) in front of it. The public entry point already does this for the bundled sample app `/todo-list`.
- **Protect your secrets.** `.env` (administrator password, internal token), the `claude-home` volume (model keys) and backups made by `deploy/backup.sh` all contain sensitive information. Keep file permissions tight, never commit them and never send them over unencrypted channels.
