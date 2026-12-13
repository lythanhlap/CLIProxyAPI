# Build notes: remote monitoring with login

## What was built

- **Cloud dashboard** (`gui/cloud/server.mjs`, zero dependencies, Node >= 20): a read-only usage
  dashboard with a single admin login. The local GUI pushes data to it over `/api/sync/*`
  (Bearer `SYNC_TOKEN`). Browsers log in at `/login` and view `/usage`, which is the same
  `usage.html` served in "cloud mode".
- **Pusher** (`gui/cloud-sync.mjs`): runs inside the local GUI server every 10 s. It pushes new
  usage records in batches of 2000, the credential snapshot every 30 s and a heartbeat on each
  cycle, and backs off exponentially on errors (max 5 minutes).
- **Local UI**: card "6. Đồng bộ lên cloud" on the control page, with URL, token, enable, Save,
  Test and a status line.
- **Deployment**: `gui/cloud/package.json`, `gui/cloud/render.yaml` (Render Blueprint) and
  `gui/cloud/build-bundle.mjs`. The builder writes a self-contained `gui/cloud/dist-bundle/`
  with `render.yaml` at its root. That folder is git-ignored.
- **Docs**: `gui/cloud/DEPLOY.md`, which covers architecture, the security model, Render steps,
  troubleshooting and a Vietnamese quick start. There is also a new section in `gui/README.md`.

## Design decisions

- **Shared aggregation.** `usage-store.mjs` now exports `summarizeRecords(records, range, now)`,
  `recordsToCsv`, `createRecordStore(file)` (JSONL + 90-day retention), `recordKey` and `RANGES`.
  `createUsageStore` uses them internally, so the local summary shape is unchanged (`collector`
  is still included). New read-only accessors: `allRecords()`, `recordsSince(ts)` and `status()`.
- **Self-contained cloud folder.** `server.mjs` loads `usage-store.mjs`, `usage.html`,
  `theme.css` and `shell.js` from its own folder when they are present (bundle). Otherwise it
  loads them from `..` (repository).
- **Cloud mode without duplicating `usage.html`.** The server rewrites
  `<body data-page="usage">` to add `data-mode="cloud"` and adds a per-response CSP nonce to every
  `<script>`. In cloud mode:
  - `usage.html` removes "Xoá lịch sử" and the refresh-poll button.
  - It shows the last sync time and heartbeat, plus stale notices such as "Máy local chưa đồng bộ
    trong X phút".
  - It redirects to `/login` on 401.
  - `shell.js` hides the control-page link and shows an "Đăng xuất" form button.
- **CSP.** `script-src 'self' 'nonce-…'` (no `unsafe-inline` for scripts). `style-src` still
  allows `'unsafe-inline'` because the dashboard renders inline style attributes for bars and
  charts.
- **CSRF.** The login and logout POSTs check `Sec-Fetch-Site` first, then `Origin`. With
  `Referrer-Policy: no-referrer`, browsers send `Origin: null` on form posts, so an Origin-only
  check would break the login form. Clients that send neither header (curl) are allowed; the
  session cookie is `SameSite=Lax`.
- **Local settings endpoints.** `POST /api/cloud-sync` and `/api/cloud-sync/test` require
  `Content-Type: application/json` and a same-origin `Origin`/`Sec-Fetch-Site`. Without this, any
  website could redirect the user's usage data to another server. The existing local endpoints
  were left unchanged.
- **Resync protocol.**
  - `GET /api/sync/state` returns `{epoch, count, lastTs, lastIds}`. `epoch` is a random id
    stored in `DATA_DIR/meta.json`; a wiped disk produces a new epoch, which triggers an immediate
    full resend.
  - The pusher keeps an in-memory set of record keys the cloud is known to hold. On its first run
    against a cloud that already has data, it builds that set from `lastTs`/`lastIds`. This also
    catches records that arrive late with older timestamps.
  - A full resend also happens when the cloud count is 0, when the cloud's `lastTs` is newer than
    the local newest record, or when the cloud holds fewer records (up to `lastTs`) than the local
    store. After the first cycle, these resends happen at most every 10 minutes, so records the
    cloud rejects cannot cause a resend loop.
- **Network retry.** A GET that fails with a network error is retried once, because a keep-alive
  socket can be stale after the cloud restarts.
- **Settings precedence.** The env variables `CLIPROXY_CLOUD_URL` and `CLIPROXY_CLOUD_TOKEN`
  override `cloud-sync.json`. When both are set, sync is enabled. A blank token on Save keeps the
  saved token, because the browser only ever sees it masked.
- **CSV export.** Text cells that start with `= + - @` are prefixed with `'` (CSV-injection
  guard). This applies to both the local and the cloud export.
- **Test runner.** `node --test gui/tests/` does not accept a directory on Node 24; it resolves
  the path as a module. `gui/tests/package.json` (`"main": "index.mjs"`) makes that exact command
  work by loading every `*.test.mjs`. `node --test "gui/tests/*.test.mjs"` also works and runs
  one process per file.

## Files

Added:
- `gui/cloud-sync.mjs`
- `gui/cloud/server.mjs`, `gui/cloud/sanitize.mjs`, `gui/cloud/login.html`
- `gui/cloud/package.json`, `gui/cloud/render.yaml`, `gui/cloud/build-bundle.mjs`
- `gui/cloud/DEPLOY.md`, `gui/cloud/BUILD_NOTES.md`
- `gui/tests/helpers.mjs`, `gui/tests/index.mjs`, `gui/tests/package.json`
- `gui/tests/usage-store.test.mjs`, `gui/tests/sanitize.test.mjs`
- `gui/tests/cloud-server.test.mjs`, `gui/tests/cloud-sync.test.mjs`, `gui/tests/gui-e2e.test.mjs`

Modified:
- `gui/usage-store.mjs`: refactor and accessors.
- `gui/server.mjs`: cloud-sync wiring and the `/api/cloud-sync*` endpoints.
- `gui/index.html`: card 6, plus the `CLOUD` log colour.
- `gui/usage.html`: cloud mode.
- `gui/shell.js`: cloud flag and logout button.
- `gui/theme.css`: `.logout-form`.
- `gui/desktop/prepare.mjs`: copies `cloud-sync.mjs`. `desktop/app` was regenerated.
- `gui/README.md`.
- `.gitignore`: `/gui/cloud/dist-bundle/`, `/gui/cloud/data/`.

No Go code, `config.yaml`, `internal/`, `sdk/` or `cmd/` files were touched.

## How to run the tests

```bash
node --test gui/tests/
# or
node --test "gui/tests/*.test.mjs"
```

Optional: set `CLIPROXY_TEST_TMP` to choose the temp base folder (default: OS temp). The tests
use ephemeral ports, plus port 8391 for the local GUI end-to-end test. They never bind 8317 or
8318 and never start `cli-proxy-api.exe`: the e2e test uses a temp `CLIPROXY_ROOT` with an empty
management secret, so the collector makes no network calls.

## Test results (final run, 2026-12-13)

```
✔ refuses to start without a strong password or sync token
✔ healthz is public and every response has security headers
✔ unauthenticated browsers are redirected and APIs return 401
✔ login success sets a secure session cookie and serves the cloud dashboard
✔ logout requires same-origin and clears the session
✔ cross-site login posts are rejected
✔ wrong credentials fail and 5 failures lock the IP for 15 minutes
✔ sync API requires the bearer token
✔ records ingest validates, dedupes, persists and reports state
✔ oversized sync bodies get 413
✔ credentials and heartbeat snapshots are sanitised and readable after login
✔ data survives a restart with the same epoch
✔ validateCloudUrl and maskToken
✔ settings are validated, persisted and the token is never returned in full
✔ end-to-end push: initial sync, dedupe, incremental, out-of-order, reset and summary parity
✔ cloud newer than local or holding fewer records triggers a full resend
✔ errors are reported and back off; wrong token is rejected
✔ local GUI pushes its history to the cloud and both summaries agree
✔ sanitizeRecord keeps valid records intact
✔ sanitizeRecord rejects bad timestamps and non-objects
✔ sanitizeRecord coerces types, clamps numbers and truncates strings
✔ sanitizeCredentials whitelists fields and bounds signals
✔ sanitizeHeartbeat and cleanString
✔ summarizeRecords aggregates totals, groups and series
✔ summarizeRecords filters by range and falls back to 24h
✔ recordsToCsv escapes quotes and neutralises formulas
✔ createRecordStore loads, prunes old records and rewrites the file
✔ createUsageStore keeps the local summary shape and exposes record accessors
ℹ tests 28  pass 28  fail 0
```

Both invocation styles pass 28/28.

Other checks:
- `node --check` passes on every `.mjs` file. The inline scripts in `index.html` and
  `usage.html` and `shell.js` parse.
- Manual run: the cloud server was started from `dist-bundle/` on port 8390 and exercised with
  curl:
  - `/healthz` returns 200.
  - `/usage` returns 303 to `/login`.
  - `/api/usage/summary` returns 401.
  - A bad sync token gets 401; `/api/sync/state` returns 200.
  - The security headers are present.
  - A bad login gets 401; a good login gets 303 with an `HttpOnly; SameSite=Lax` cookie.
- Data was seeded through the real pusher (1920 records), and screenshots were taken with
  headless Edge over CDP. The cookie came from a real login, not a backdoor.

## Known limitations

- Sessions and the login lockout live in memory: a restart logs everyone out and clears locks.
  On the free plan, data is also wiped on restart; the pusher restores it from the PC (up to 90
  days).
- With `TRUST_PROXY=1`, the lockout uses the first `X-Forwarded-For` hop, as specified. A client
  that can spoof that header can rotate IPs, so a strong password matters.
- One local machine per cloud instance. Several PCs pushing to the same cloud would confuse the
  watermark logic.
- Credential success/failure counters are the proxy's in-memory counters at push time, the same
  as in the local dashboard.
- The pusher's "already pushed" set is in memory. After a local restart it relies on the cloud
  watermark and count check, so a gap older than the cloud's newest record is repaired within 10
  minutes rather than immediately.
- (Resolved later by the verifier: the local GUI now applies `isTrustedHost()` to every `/api/*`
  request and same-origin JSON to every non-GET `/api/*` request; see `VERIFY_REPORT.md`.)
- Nothing was deployed and no GitHub repository was created, as required.

## Update: limited remote control (start / stop / restart)

### What was added

- **Cloud command queue and audit log** (`gui/cloud/commands.mjs`, used by `server.mjs`):
  - `POST /api/cloud/commands` needs a session, a same-site JSON request and the admin password
    re-entered. The password check is constant time and shares the login lockout counter; the
    attempt is counted before the async check, as the verifier did for login.
  - The request is checked in this order: allowlist (`start`/`stop`/`restart`), remote control
    enabled on the PC (from the heartbeat), PC online (heartbeat within 60 s), at most one
    pending command, at most 10 accepted per 10 minutes.
  - `GET /api/cloud/commands` (session) returns the PC state and the latest 50 audit entries.
  - `GET /api/sync/commands` (`SYNC_TOKEN`) delivers pending and sent commands, marking them
    `sent` and including `ageMs`.
  - `POST /api/sync/commands/:id/result` (`SYNC_TOKEN`) stores the result. Final statuses never
    change.
  - Pending or sent commands older than 2 minutes become `expired` on the cloud.
  - Every request, rejected ones included, is appended to `DATA_DIR/commands.jsonl` as an entry
    snapshot: ts, action, ip, status, result. The password is never written.
- **Local executor** (`gui/cloud-sync.mjs`):
  - New setting `allowRemoteControl` (default `false`) in `cloud-sync.json`. The heartbeat now
    reports `remoteControlEnabled`.
  - Commands are fetched only when the option is on **and** `server.mjs` passed `proxyControl`
    callbacks.
  - Allowlist is enforced again locally. Commands older than 2 minutes are reported `expired`
    (age comes from the cloud's `ageMs`, so clock skew does not matter).
  - Each id runs at most once. The id is persisted in `cloud-commands.json` (last 200) before
    executing; an interrupted run is reported `failed`, never re-run. The result includes
    `proxyRunning`.
  - Each cycle now runs commands first, then heartbeat, records and credentials.
- **`gui/server.mjs`**: `proxyControl` callbacks map onto the existing `startProxy()` and
  `stopProxy()`. Restart is stop, then 400 ms, then start, as in the local button. A start that
  exits within 800 ms is reported as failed. Each remote action is written to the GUI log
  (`[CLOUD] Lệnh từ xa: …`). No HTTP call to itself.
- **UI**:
  - Card 6 of `index.html` has the checkbox "Cho phép điều khiển từ xa (bật/tắt/khởi động lại
    proxy)". The status line shows the setting and the last remote command.
  - In cloud mode only, `usage.html` builds a "Điều khiển từ xa" card with proxy state, PC
    remote-control state, online state, last heartbeat, the Bật / Tắt / Khởi động lại buttons
    and the audit table, plus a confirmation modal that asks for the password again.
  - Buttons are disabled while the PC is offline, the option is off, or a command is pending.
    All values are escaped or set via `textContent`.
- **`build-bundle.mjs`** copies `commands.mjs`.

### Decisions

- **Retry policy.** The pusher's single retry on a network error now applies to every method,
  not only GET. The first request of a cycle is now a POST (heartbeat or commands), and a stale
  keep-alive socket after a cloud restart otherwise failed the whole cycle. All sync calls are
  idempotent.
- **Cloud checks state too.** The cloud refuses commands when the PC has not opted in or is
  offline, even though the UI already disables the buttons.
- **Successful password clears the counter.** A correct command password clears the IP's
  failure counter, the same as a successful login.
- **E2E stub.** The E2E test compiles a stub `cli-proxy-api.exe` that just sleeps until killed,
  using the built-in .NET Framework `csc.exe`, into the temp `CLIPROXY_ROOT`. The real proxy is
  never spawned. The test skips if `csc.exe` is missing.

### Files

- New: `gui/cloud/commands.mjs`, `gui/tests/remote-control.test.mjs`.
- Changed: `gui/cloud/server.mjs`, `gui/cloud/sanitize.mjs` (heartbeat
  `remoteControlEnabled`), `gui/cloud/build-bundle.mjs`, `gui/cloud-sync.mjs`, `gui/server.mjs`,
  `gui/index.html`, `gui/usage.html`, `gui/tests/helpers.mjs` (`buildStubProxy`),
  `gui/tests/gui-e2e.test.mjs` (E2E), `gui/tests/cloud-sync.test.mjs`,
  `gui/tests/sanitize.test.mjs` (new fields), `gui/cloud/DEPLOY.md`.

### Test results (2026-12-13)

`node --test gui/tests/` → **38 tests, 38 pass, 0 fail, 0 skipped**. The same result for
`node --test "gui/tests/*.test.mjs"`.

New tests:
- remote control: cloud queues start/stop, the local GUI runs them on a stub proxy, audit shows
  results
- cloud command API: auth, CSRF, password, allowlist, state checks and audit
- wrong command passwords share the login lockout counter
- cloud expires undelivered commands and rate-limits to 10 per 10 minutes
- local executor: opt-in, allowlist, expiry and run-once (persisted)
- executed-id memory is capped at 200 entries

### Known limitations

- Only a proxy started by the local GUI can be stopped or restarted. An externally started
  proxy reports "Proxy hiện không chạy."
- The latency between clicking and running is up to one sync cycle (10 s), plus backoff if the
  cloud was unreachable.
- A `SYNC_TOKEN` holder can see queued commands and post fake results or heartbeats, but cannot
  queue commands.
- Cloud-side expiry and online detection use the cloud clock; the local side uses `ageMs` from
  the cloud.
