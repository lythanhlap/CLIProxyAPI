# Handoff — CLIProxy usage dashboard (status at 2026-12-13)

## Done
- Local GUI (`gui/server.mjs`, port 8318): control page `/` + usage dashboard `/usage`. Collector drains the proxy usage queue into `usage-data/usage.jsonl`.
  - The proxy is launched with `MANAGEMENT_PASSWORD` set to a per-session key.
  - Every `/api/*` request must use a loopback Host, and every POST must be same-origin JSON.
- Shared UI: `gui/theme.css` and `gui/shell.js` (sidebar, dark/light).
- Desktop app: `gui/desktop/`, Electron. Already installed; the portable build is `D:\CLI_Proxy\CLIProxyUsage.exe`.
- Web launcher: `start-usage-web.bat`.
- Cloud dashboard (`gui/cloud/`): login-protected and read-only. The PC pushes data to it from card 6 of the control page.
  - Deploy bundle: `node gui/cloud/build-bundle.mjs` writes `gui/cloud/dist-bundle/`.
  - That folder is a git repo connected to the private GitHub repo `lythanhlap/token-usage-monitor`. Only the first version has been pushed so far.
  - Render deploys from that repo. Steps are in `gui/cloud/DEPLOY.md`.
- Limited remote control (start/stop/restart proxy only, opt-in on the PC, admin password re-entered, audit log) is built. The builder reported 38/38 tests passing. Details are in `gui/cloud/BUILD_NOTES.md`.

## Update (resumed session)
- Verifier done: 3 remote-control bugs fixed, 40/40 tests pass (see VERIFY_REPORT.md).
- The bundle, including remote control and a landing page, is already pushed to GitHub (commit 46955dc).
- The desktop app was rebuilt and reinstalled, the portable exe updated, and the web GUI restarted on 8318.
- Remaining: the user deploys on Render and fills in card 6 (sync is not configured yet).

## In progress when the session stopped (old)
- The verifier was checking remote control. Its result is appended to `gui/cloud/VERIFY_REPORT.md` under "Remote control verification"; if that section is missing, the run did not finish.

## Next steps
1. `node --test gui/tests/`: everything must pass.
2. Read the "Remote control verification" section of `gui/cloud/VERIFY_REPORT.md` and fix anything still open.
3. `node gui/cloud/build-bundle.mjs`, then in `gui/cloud/dist-bundle`: `git add -A && git commit -m "..." && git push`. Render redeploys automatically.
4. `node gui/desktop/prepare.mjs`, then in `gui/desktop` run `npm run build` and reinstall `dist/CLIProxyUsage-1.0.0-setup.exe` (close the app first).
5. Restart the local web GUI (close the "CLIProxy Web" window, then run `start-usage-web.bat`).
6. User: deploy on Render (New → Blueprint → repo `token-usage-monitor`, set `ADMIN_PASSWORD`). Then put the URL and `SYNC_TOKEN` into card 6 and tick "Cho phép điều khiển từ xa" if remote control is wanted.

## Not committed
Nothing in the main repo `D:\CLI_Proxy` is committed (`gui/`, `start-*.bat`, `.gitignore`). `config.yaml` was edited to add `observability.usage`.
