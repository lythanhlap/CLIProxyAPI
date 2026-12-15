# CLIProxy Usage — control panel and usage dashboard for CLIProxyAPI

Desktop app, local web UI and cloud dashboard for CLIProxyAPI: accounts for every provider
(ChatGPT/Codex, Claude, Antigravity, Google AI Ultra, xAI, Copilot, Kimi, Devin, Meta, Vertex),
API-key providers, config editing, one-click client setup, and token / request / latency tracking with
usage by plan and remaining Codex/Claude quota. Upstream feature coverage is tracked in [PARITY.md](PARITY.md).

- **Download (Windows):** https://token-usage-monitor.onrender.com/#download or the [latest release](https://github.com/lythanhlap/CLIProxyAPI/releases/latest)
- **Videos:** install (1:23) and configure & use (1:40), on the download page or *Video hướng dẫn* in the app
- **Cloud dashboard:** https://token-usage-monitor.onrender.com

User guide in Vietnamese: [README_VI.md](README_VI.md). Setup wizard and onboarding: [ONBOARDING.md](ONBOARDING.md)
(English, short) and [ONBOARDING_VI.md](ONBOARDING_VI.md) (Vietnamese, with screenshots).
The UI is in Vietnamese.

## Install

Windows 10/11 (x64). The app is a control panel for `cli-proxy-api.exe`, so you need both.

1. **Get the proxy.** Download `CLIProxyAPI_<version>_windows_amd64.zip` from the
   [CLIProxyAPI releases](https://github.com/router-for-me/CLIProxyAPI/releases/latest) and extract it, for example to `D:\CLIProxy`.
2. **Get the app** from the [download page](https://token-usage-monitor.onrender.com/#download):
   - `CLIProxyUsage-<version>-setup.exe` (recommended): click *Install* with the default folder. On first launch the app
     asks for the folder that contains `cli-proxy-api.exe` and remembers it.
   - `CLIProxyUsage-<version>-portable.exe`: put it next to `cli-proxy-api.exe` and run it.
3. **Windows SmartScreen** may warn because the app is not code-signed: *More info → Run anyway*. Checksums are in
   `SHA256SUMS.txt` of the release.
4. On first launch the app creates `config.yaml` next to `cli-proxy-api.exe` with a **random** API key and management
   secret and usage statistics enabled, then opens the setup wizard: add an account, start the proxy, connect a
   client, send a test request, open the usage page, and optionally sign in to sync.

If port 8317 is taken, change *Cổng Proxy* in the *Cấu hình* section, save, and start the proxy again.

**macOS (beta).** Built and smoke-tested on macOS CI, arm64 and x64 (`codemagic.yaml` on Codemagic, or
`.github/workflows/gui-macos.yml` when GitHub has macOS runners free)
but not yet tried on a real Mac, and not signed with an Apple Developer ID (ad-hoc signature only). Download
`CLIProxyAPI_<version>_darwin_aarch64.tar.gz` or `_darwin_amd64.tar.gz` and extract it (the folder must contain
`cli-proxy-api`), then install `CLIProxyUsage-<version>-mac-arm64.dmg` or `-mac-x64.dmg` into Applications.
On first launch allow it in *System Settings → Privacy & Security → Open Anyway* (or run
`xattr -cr "/Applications/CLIProxy Usage.app"`). The app sets the exec bit and removes the quarantine flag of
`cli-proxy-api` before starting it, and Codex CLI setup stores the client key as `experimental_bearer_token`
instead of using `setx`.

**Web version (no installer).** Requires [Node.js](https://nodejs.org) ≥ 20. Clone this repository, put
`cli-proxy-api.exe` in the repository root (download it as above, or `go build -o cli-proxy-api.exe ./cmd/server`),
run `start-usage-web.bat` and open http://127.0.0.1:8318.

**Where data is stored.** `config.yaml` and `usage-data/` (usage history, sync settings) next to `cli-proxy-api.exe`;
account tokens in `%USERPROFILE%\.cli-proxy-api`; app settings in `%APPDATA%\CLIProxy Usage`. Uninstall from
*Settings → Apps* (installer) or delete the portable exe; remove those folders to wipe all data.

## In-app help
- **Guided tour** (`🧭 Hướng dẫn` button, `gui/tour.js`): a spotlight tour with Next/Back cards over every section of
  the control page and the usage page (local and cloud). New cloud accounts see it once.
- **Guide videos**: `gui/usage-guide.mp4` (configure & use: accounts, config, proxy, clients, usage by plan and
  quota) and `gui/install-guide.mp4` (install and sign in to sync). The sidebar item *Video hướng dẫn* (`/#video`),
  the quick-start card, the setup wizard and the last tour step open a modal with one tab per video (configure & use
  first). The cloud landing page plays the same files.
- **Setup wizard** (`/#guide`, `/#guide-<step>`): 8 steps with automatic checks, mirrored by the quick-start card.

## Control page sections
Sidebar sections are addressed by URL hash (`/#accounts`, `/#config`, …). A status strip shows proxy state and port,
accounts by status, today's tokens and connected clients.

| Section | What it does |
| --- | --- |
| Overview (`#overview`) | Start/stop/restart the proxy, list `/v1/models`, optional `--local-model`, quick-start checklist, recent activity. |
| Accounts (`#accounts`) | OAuth accounts for every provider: login (browser, link, device code, optional login proxy), Vertex service-account import, list with plan/status/quota, enable/disable, refresh, verify, models, plugin quota, delete. |
| API keys (`#apikeys`) | API-key providers under `api-keys:` (Gemini, Claude, Codex, Vertex, xAI, Meta, Interactions, OpenAI-compatible): add, remove, enable/disable (OpenAI-compatible only). Keys are masked in the UI and API. |
| Clients (`#clients`) | One-click setup for Codex CLI (`~/.codex/config.toml`), Claude Code (`~/.claude/settings.json` env) and Gemini CLI (`~/.gemini/.env`), with backups. Endpoint + masked API key for any other OpenAI-compatible client. Codex follows the proxy: while the GUI-started proxy runs, `codex` goes through it; when the proxy stops (or the app exits) the selecting lines are commented out with `# [cliproxy-off]`, so `codex` falls back to its own ChatGPT login. |
| Config (`#config`) | Basic keys (port, client API key, management secret, strategy, retries, session affinity, auth-dir) and advanced settings: upstream `requests.proxy-url`, logging, routing, OAuth model aliases and excluded models, raw YAML editor with validation, backups (10 kept) and restore. |
| Tools (`#tools`) | Proxy log, request error logs, model definitions per provider, catalog refresh, cooldown/quota reset, plugins, latest version. |
| Logs (`#logs`) | Live activity log. |
| Cloud (`#cloud`) | Sign in to sync, sign out, allow remote control (see below). |

**How changes are written.** When the GUI-started proxy is running, accounts, logins and config edits go through the
v8 management API (`/v8/management/credentials`, `/oauth/auth-url` with `is_webui`, `/config/<path>`, `/config.yaml`),
so the proxy validates and hot-reloads them. When it is stopped, logins spawn `cli-proxy-api.exe --<provider>-login`,
account toggles edit the auth file, and config edits use a built-in YAML editor (`gui/yaml-lite.mjs`) that changes
only the target key and keeps comments and other sections. `config.yaml` is backed up before every GUI write.

## Usage page
Served at `/usage` locally and on the cloud dashboard, filterable by range (1 h to 90 days) and provider:
totals (fresh / cached input, output, reasoning, cache ratio), request KPIs (success rate, p50/p95 latency, time to
first token), a time chart, rankings by provider, model, account, **plan**, client API key and endpoint, **remaining
quota**, account status, recent requests, frequent errors and CSV export.

**Plans and quota** (`gui/quota.js`). The proxy records the quota headers of each upstream response per credential
(`quota.signals` in `/v8/management/credentials`): `X-Codex-Primary-*` / `X-Codex-Secondary-*` for Codex
(used percent, window minutes, reset time) and `Anthropic-Ratelimit-Unified-<window>-*` for Claude (utilization,
status, reset). `quota.js` turns them into windows ("5 giờ", "Tuần") with the remaining percentage and reset time,
and names the plan from `account_type` / `X-Codex-Plan-Type`. The *Theo gói* card groups usage by plan and shows the
lowest remaining quota per plan; *Hạn mức còn lại* lists every Codex/Claude account, lowest first. These are passive
observations: they update when a request goes through the account, and a window past its reset time is shown as
refreshed. Other providers do not report quota.

## How it works
- `gui/server.mjs` (Node, no dependencies) serves the control page (`/`), the usage page (`/usage`), shared assets and
  the guide videos (with byte ranges).
- `gui/usage-store.mjs` drains the proxy usage queue (`/v8/management/observability/usage/queue`) every 3 s,
  appends compact records to `usage-data/usage.jsonl` (kept 90 days) and aggregates them.
- The proxy bcrypt-hashes `management.secret-key` in `config.yaml` on startup, so the GUI starts the proxy with
  `MANAGEMENT_PASSWORD` set to a per-session key. Start the proxy from the GUI, or set `CLIPROXY_MANAGEMENT_KEY`
  to a valid management key when the proxy runs separately. A rejected key is never retried (the proxy bans an IP
  for 30 minutes after 5 bad keys).
- `config.yaml` needs:
  ```yaml
  observability:
    usage:
      usage-statistics-enabled: true
      redis-usage-queue-retention-seconds: 3600
  ```
- Only requests that reach an upstream account produce usage records.

Environment variables: `CLIPROXY_GUI_PORT` (default 8318), `CLIPROXY_GUI_HOST` (default 127.0.0.1),
`CLIPROXY_GUI_TOKEN` (required when the host is not loopback; open `/usage?token=...` once),
`CLIPROXY_ROOT` (folder with `cli-proxy-api.exe`), `CLIPROXY_USAGE_DIR`, `CLIPROXY_MANAGEMENT_KEY`,
`CLIPROXY_CLIENT_HOME` (home folder used by the client setup helpers; default: your user profile),
`CLIPROXY_DEFAULT_CLOUD_URL` (cloud used by *Đăng nhập để đồng bộ*; default https://token-usage-monitor.onrender.com),
`CLIPROXY_CLOUD_URL` / `CLIPROXY_CLOUD_TOKEN` (legacy shared-token sync, overrides the saved settings).

## Desktop version (Electron)
```bash
cd gui/desktop
npm install
npm start          # dev run
npm run build      # dist/CLIProxyUsage-<ver>-portable.exe and -setup.exe
```
`prepare.mjs` copies the shared files from `gui/` into `gui/desktop/app/`. The app looks for `cli-proxy-api.exe`
next to itself, then in the folder picked on first launch (remembered). Closing the window keeps it in the tray;
"Thoát" in the tray menu stops the proxy it started. If the web version already runs on the same port, the desktop
app reuses it so only one collector drains the queue.

## Cloud dashboard and sync
The cloud dashboard (`gui/cloud/`, deployed from the bundle repo `token-usage-monitor` to Render) is multi-user:
anyone can sign up with email/password or Google, and each account only sees the PCs linked to it. Storage is
Postgres (`DATABASE_URL`, e.g. Neon) or files in `DATA_DIR`. It also serves the landing page with the app download
section (`/download/setup`, `/download/portable` redirect to the newest `gui-v*` release) and the guide videos.

- **Linking a PC.** *Đăng nhập để đồng bộ* in the Cloud section opens `<cloud>/link` in the browser with state and a
  PKCE challenge. After sign-in and *Cho phép*, the cloud redirects to the loopback callback
  (`http://127.0.0.1:<port>/cloud-link/callback`) with a one-time code, which the GUI exchanges for a per-device token
  (`cpd_…`, stored hashed on the cloud). Devices can be unlinked from the cloud's account page.
- **Pushing.** `gui/cloud-sync.mjs` sends usage records every 10 s, plus a credential snapshot (email, plan, status,
  counters, quota signals) and a heartbeat. OAuth tokens, `config.yaml`, full API keys and management keys never leave the PC.
- **Remote control** (off by default): start/stop/restart only, per device, confirmed with the account password or a
  recent Google sign-in, logged.
- Deploy guide, architecture and troubleshooting: [cloud/README.md](cloud/README.md) (Vietnamese) and
  [cloud/DEPLOY.md](cloud/DEPLOY.md) (English).

## Tests
```bash
node --test gui/tests/                 # all tests in one process
node --test "gui/tests/*.test.mjs"     # one process per file
```
Tests use temp folders (`CLIPROXY_TEST_TMP` overrides the base), ephemeral ports, port 8391 for the
local GUI end-to-end test and a fake management API on port 8396; they never start the real proxy.
Postgres storage is tested with PGlite (`gui/tests` devDependency). `gui/tests/real-exe-login.test.mjs` is skipped
unless `CLIPROXY_TEST_REAL_EXE=1`: it runs the real `cli-proxy-api.exe --<provider>-login --no-browser` with a temp
config and auth-dir, captures the login URL and kills the process immediately.
