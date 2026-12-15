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

## Update 2026-12-13 — UI redesign + onboarding (DONE, committed)

Done and pushed to the user's fork `lythanhlap/CLIProxyAPI` (remote `origin`, branch `main`; `upstream` = router-for-me, push disabled):
- c8bdda0 GUI + desktop + cloud; 136d94a install guide, random first-run secrets;
- ac2be27 full upstream provider/management parity (see gui/PARITY.md); 5ac5ab6 desktop 1.1.0; 5e82fb0 README links -> releases/latest.
- Public release `gui-v1.1.0` (setup + portable + SHA256SUMS) on lythanhlap/CLIProxyAPI. Desktop 1.1.0 installed locally.
- Running on the user's PC: web GUI (cmd window "CLIProxy Web", node gui/server.mjs, port 8318) with the proxy on 8327 (8317 is used by Antigravity).

In progress (uncommitted working tree), task given to the builder subagent:
- Part A: redesign theme.css / shell.js / index.html / usage.html (sidebar sections, status header, toasts top-center, dark+light, 1024px and 390px mobile for /usage).
- Part B: first-run onboarding wizard with 8 live-checked steps (exe, config, add account, start proxy, connect client, "Gửi request thử" endpoint, view usage, optional cloud), contextual empty states, gui/ONBOARDING_VI.md + gui/ONBOARDING.md with screenshots in gui/docs/img/.
- Agent screenshots are under the session scratchpad, agent/shots-full/ (may be gone after a reboot).

To resume:
1. `git status` / `git diff --stat` to see what exists. Check onboarding wizard, the test-request endpoint, ONBOARDING docs, gui/docs/img.
2. Finish the missing parts, then `node --test gui/tests/` (was 63 pass / 3 skipped before this task).
3. Take headless Edge screenshots on ports 8390-8396 (never touch 8318/8327/8322) and show them to the user. **Wait for the user's approval of the new UI before committing.**
4. After approval: commit (NO Co-Authored-By Claude line), push to origin main, `node gui/desktop/prepare.mjs`, bump desktop version, build, reinstall, release gui-v1.2.0 if the user wants.
- Never commit gui/cloud/landing.html (another session's edits) or shutdown-3am.log.

## Update 2026-12-13 (evening): multi-user cloud accounts (IN PROGRESS, uncommitted)

User asked for self-service accounts: sign-up on the web (email+password or Google) and "sign in
to sync" in the app. Implemented, not committed, not deployed:
- Cloud: gui/cloud/server.mjs (rewritten), db.mjs (file + Postgres drivers), pages.mjs (login,
  signup, /link consent, /account), commands.mjs (device-targeted), login.html is now the shared
  page shell (<!--TITLE--> / <!--CARD-->). package.json depends on `pg`; render.yaml builds with
  `npm install --omit=dev` and lists DATABASE_URL, PUBLIC_URL, GOOGLE_CLIENT_ID/SECRET, ALLOW_SIGNUP.
- App: cloud-sync.mjs beginLink/completeLink/unlink, gui/server.mjs /cloud-link/callback +
  /api/cloud-sync/link/start + /unlink, index.html "Đăng nhập để đồng bộ" card (manual URL/token
  moved under "Nâng cao"). DEFAULT_CLOUD_URL = https://token-usage-monitor.onrender.com.
- Tests: gui/tests/cloud-accounts.test.mjs (PGlite devDependency in gui/tests for the Postgres
  driver). Full suite 77 pass / 3 skipped. Real-browser flow verified with headless Edge (CDP).
- Docs: gui/cloud/README.md and DEPLOY.md (accounts, Neon Postgres, Google setup).

Next:
1. User creates a Neon Postgres (DATABASE_URL) and optionally a Google OAuth client
   (redirect URI https://token-usage-monitor.onrender.com/auth/google/callback), sets env vars on Render.
2. After user approval: commit (no Co-Authored-By Claude; never landing.html / shutdown-3am.log),
   push origin main, `node gui/cloud/build-bundle.mjs`, commit + push in gui/cloud/dist-bundle
   (Render auto-deploys), rebuild desktop (prepare.mjs, bump 1.2.0), release if wanted.

## Update 2026-12-13 (late): accounts DEPLOYED
- Committed 606f709 (main, pushed to lythanhlap/CLIProxyAPI); bundle 7704930 pushed to
  token-usage-monitor; Render live with multi-user accounts on Neon Postgres (project
  polished-mountain-83060074, org org-quiet-pond-14464047; `neon init` ran in gui/cloud, secrets in
  gui/cloud/.env.local, gitignored). Verified: a sign-up on Render lands in Neon.
- Done since: Google OAuth env vars set on Render (Google sign-in live); desktop 1.2.0 released; local GUI restarted.

- 2026-12-13: desktop 1.2.0 built, installed locally (app on 8318), released as gui-v1.2.0 (latest). Commit dd92670.
- 2026-12-14: guided UI tour (gui/tour.js, "🧭 Hướng dẫn" button on control + usage pages, auto-shown once for new cloud accounts); desktop 1.2.1.
- 2026-12-14: landing download section (/download/setup|portable|info, GitHub redirect fallback) and install guide video (gui/install-guide.mp4, shared by landing and app). Commit e11218f.
- 2026-12-14: video guide in the desktop/local GUI; usage by plan ("Theo gói") and remaining Codex/Claude quota ("Hạn mức còn lại", gui/quota.js) on local and cloud. Commit 9d228ad; deployed to Render (bundle 3c6e547).
- 2026-12-14: READMEs rewritten (2f8a474). Desktop bumped to 1.2.2 for release gui-v1.2.2 (video guide, plan and quota cards).
- 2026-12-14: desktop 1.2.2 built, installed locally, released as gui-v1.2.2.
- 2026-12-14: Codex CLI >= 0.17x rejects the legacy top-level `profile = "cliproxy"`; "Cấu hình Codex CLI" now writes top-level `model_provider`/`model` and keeps other settings (providers.buildCodexConfig); legacy files show "Cấu hình kiểu cũ". Configure & use video (gui/usage-guide.mp4, 1:40) added to the app video modal (tabs) and the landing page. Desktop 1.2.3.
- 2026-12-14: Codex CLI follows the proxy (providers.setCodexProxyActive): proxy start -> top-level CLIProxy selection active; stop/exit/app start without proxy -> lines commented with `# [cliproxy-off]` so `codex` uses its own ChatGPT login. Desktop 1.2.4.
- 2026-12-15: macOS (beta). Proxy binary cli-proxy-api on macOS/Linux (exec bit + quarantine removed before start), Codex key as experimental_bearer_token without setx, dmg target (ad-hoc signed). macOS CI: codemagic.yaml (M2; GitHub macOS runners dropped jobs for capacity) and .github/workflows/gui-macos.yml; both attach the arm64/x64 .dmg files to gui-v* releases. Landing shows the macOS block once a release has the .dmg files; /download/mac-arm64, /download/mac-x64. Desktop 1.2.5.
