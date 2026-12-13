# CLIProxyAPI usage dashboard (web + desktop)

Tracks token usage, requests, latency, errors and account status for the local CLIProxyAPI.

User guide in Vietnamese: [README_VI.md](README_VI.md).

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
`CLIPROXY_ROOT` (folder with `cli-proxy-api.exe`), `CLIPROXY_USAGE_DIR`, `CLIPROXY_MANAGEMENT_KEY`.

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
Tests use temp folders (`CLIPROXY_TEST_TMP` overrides the base), ephemeral ports and port 8391 for the
local GUI end-to-end test; they never start `cli-proxy-api.exe`.
