# CLIProxyAPI usage dashboard (web + desktop)

Control panel and usage dashboard for the local CLIProxyAPI: accounts for every provider
(ChatGPT/Codex, Claude, Antigravity, Google AI Ultra, xAI, Copilot, Kimi, Devin, Meta, Vertex),
API-key providers, config editing, client setup and token/request/latency/quota tracking.
Upstream feature coverage is tracked in [PARITY.md](PARITY.md).

User guide in Vietnamese: [README_VI.md](README_VI.md).
First-run setup wizard and onboarding guides: [ONBOARDING.md](ONBOARDING.md) (English, short) and
[ONBOARDING_VI.md](ONBOARDING_VI.md) (Vietnamese, with screenshots).

## Install

Windows 10/11 (x64). The app is a control panel for `cli-proxy-api.exe`, so you need both.

1. **Get the proxy.** Download `CLIProxyAPI_<version>_windows_amd64.zip` from the
   [CLIProxyAPI releases](https://github.com/router-for-me/CLIProxyAPI/releases/latest) and extract it to a folder,
   for example `C:\CLIProxy`. The folder must contain `cli-proxy-api.exe`.
2. **Get the app** from the [CLIProxy Usage release](https://github.com/lythanhlap/CLIProxyAPI/releases/latest):
   - `CLIProxyUsage-<version>-portable.exe`: put it **in the same folder** as `cli-proxy-api.exe` and run it. No install needed.
   - or `CLIProxyUsage-<version>-setup.exe`: installs per user and adds a Desktop shortcut. On first launch, pick the folder that contains `cli-proxy-api.exe` (remembered).
3. **Windows SmartScreen** may warn because the app is not code-signed: click *More info → Run anyway*. Verify the file against `SHA256SUMS.txt` in the release if you want to be sure.
4. On first launch the app creates `config.yaml` next to `cli-proxy-api.exe`, with a **random** API key and management secret and usage statistics enabled.
5. In the app:
   1. **Add accounts** (*Tài khoản* section): pick a provider and sign in. Use *Lấy link* with a private window to add more accounts. API-key providers (Gemini, OpenRouter...) go in the *API key* section.
   2. **Start the proxy** (*Tổng quan* section). Always start it from the app, otherwise the usage dashboard cannot read statistics.
   3. Point your client at `http://127.0.0.1:8317/v1` with the API key shown in the *Kết nối client* section, or use the one-click setup for Codex CLI, Claude Code or Gemini CLI (same section). The setup wizard also offers *Gửi request thử* to check the whole path.
   4. Open **Tổng quan usage** in the sidebar to see tokens, requests, latency and account quota.

If port 8317 is already used by another program, change *Cổng Proxy* in the *Cấu hình* section, save, and start the proxy again.

**Web version (no installer).** Requires [Node.js](https://nodejs.org) ≥ 20. Clone this repository, put `cli-proxy-api.exe` in the repository root (download it as above, or build it with `go build -o cli-proxy-api.exe ./cmd/server`), run `start-usage-web.bat` and open http://127.0.0.1:8318.

**Remote monitoring (optional).** Deploy the cloud dashboard and connect it in the *Đồng bộ cloud* section; see [cloud/README.md](cloud/README.md).

**Where data is stored.**
- `config.yaml` and `usage-data/` (usage history, sync settings) sit next to `cli-proxy-api.exe`.
- Account tokens are in `%USERPROFILE%\.cli-proxy-api`.
- App settings are in `%APPDATA%\CLIProxy Usage`.

Uninstall from *Settings → Apps* (installer) or delete the portable exe; remove those folders to wipe all data.

## Control page sections
The control page is split into sidebar sections addressed by URL hash (`/#accounts`, `/#config`, …).
A status strip on top shows proxy state and port, accounts by status, today's tokens and connected
clients. `/#guide` (or `/#guide-<step>`) opens the setup wizard.

| Section | What it does |
| --- | --- |
| Overview (`#overview`) | Quick-start checklist (mirrors the wizard), recent activity, and: Start/stop/restart the proxy, list `/v1/models`, optional `--local-model`. |
| Accounts (`#accounts`) | OAuth accounts for every provider: login (browser, link, device code, optional login proxy), Vertex service-account import, list with status/quota, enable/disable, refresh, verify, models, plugin quota, delete. |
| Config (`#config`) | Basic config (port, client API key, management secret, strategy, retries, session affinity, auth-dir). Only these keys are edited; every other section is preserved. |
| Clients (`#clients`) | One-click client setup for Codex CLI (`~/.codex/config.toml`), Claude Code (`~/.claude/settings.json` env) and Gemini CLI (`~/.gemini/.env`). Existing files are backed up first. Endpoint + masked API key for any other OpenAI-compatible client. |
| Logs (`#logs`) | Live activity log. |
| Cloud (`#cloud`) | Cloud sync (see below). |
| API keys (`#apikeys`) | API-key providers under `api-keys:` (Gemini, Claude, Codex, Vertex, xAI, Meta, Interactions, OpenAI-compatible): add, remove, enable/disable (OpenAI-compatible only). Keys are masked in the UI and API. |
| Config (`#config`) | Advanced config: upstream `requests.proxy-url`, logging toggles, routing options, OAuth model aliases and excluded models, and a raw YAML editor with validation, automatic backups (10 kept) and restore. |
| Tools (`#tools`) | Proxy tools: proxy log, request error logs, model definitions per provider, catalog refresh, cooldown/quota reset, plugins, latest version. |

**How changes are written.** When the GUI-started proxy is running, accounts, logins and config edits
go through the v8 management API (`/v8/management/credentials`, `/oauth/auth-url` with `is_webui`,
`/config/<path>`, `/config.yaml`), so the proxy validates and hot-reloads them. When it is stopped, logins
spawn `cli-proxy-api.exe --<provider>-login`, account toggles edit the auth file, and config edits use a
built-in YAML editor (`gui/yaml-lite.mjs`) that changes only the target key and keeps comments and other
sections. `config.yaml` is backed up before every GUI write.

## How it works
- `gui/server.mjs` (Node, no dependencies) serves the control page (`/`) and the usage dashboard (`/usage`).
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

## Web version
Run `start-usage-web.bat` (or `node gui/server.mjs`) and open http://127.0.0.1:8318/usage.

Environment variables: `CLIPROXY_GUI_PORT` (default 8318), `CLIPROXY_GUI_HOST` (default 127.0.0.1),
`CLIPROXY_GUI_TOKEN` (required when the host is not loopback; open `/usage?token=...` once),
`CLIPROXY_ROOT` (folder with `cli-proxy-api.exe`), `CLIPROXY_USAGE_DIR`, `CLIPROXY_MANAGEMENT_KEY`,
`CLIPROXY_CLIENT_HOME` (home folder used by the client setup helpers; default: your user profile).

## Desktop version (Electron)
```bash
cd gui/desktop
npm install
npm start          # dev run
npm run build      # dist/CLIProxyUsage-<ver>-portable.exe and -setup.exe
```
Place the portable exe next to `cli-proxy-api.exe`, or pick that folder on first launch (remembered).
Closing the window keeps it in the tray; "Thoát" in the tray menu stops the proxy it started.
If the web version already runs on the same port, the desktop app reuses it so only one collector drains the queue.

## Remote monitoring (cloud dashboard)
The local GUI can push usage data to a small, read-only, login-protected dashboard hosted on
Render, so usage can be checked from anywhere while the proxy and accounts stay on this PC.
- `gui/cloud/` contains the cloud server (`server.mjs`, zero dependencies), its Render Blueprint and
  `build-bundle.mjs` (creates a self-contained deploy folder `gui/cloud/dist-bundle/`).
- `gui/cloud-sync.mjs` is the pusher; configure it in card **6. Đồng bộ lên cloud** of the control page,
  or with `CLIPROXY_CLOUD_URL` / `CLIPROXY_CLOUD_TOKEN`. Settings are stored in `usage-data/cloud-sync.json`.
- Full guide (architecture, what data leaves the PC, step-by-step Render deploy, troubleshooting):
  [cloud/DEPLOY.md](cloud/DEPLOY.md).

## Tests
```bash
node --test gui/tests/                 # all tests in one process
node --test "gui/tests/*.test.mjs"     # one process per file
```
Tests use temp folders (`CLIPROXY_TEST_TMP` overrides the base), ephemeral ports, port 8391 for the
local GUI end-to-end test and a fake management API on port 8396; they never start the real proxy.
`gui/tests/real-exe-login.test.mjs` is skipped unless `CLIPROXY_TEST_REAL_EXE=1`: it runs the real
`cli-proxy-api.exe --<provider>-login --no-browser` with a temp config and auth-dir, captures the login URL
and kills the process immediately.
