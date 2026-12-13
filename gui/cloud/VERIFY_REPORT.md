# Independent verification report: remote monitoring (cloud sync + cloud dashboard)

Date: 2026-12-13. Environment: Windows 11, Node v24.22.3, headless Microsoft Edge (CDP).
All servers ran on ports 8390-8396 only. Temp data lived under the session scratchpad
(`.../scratchpad/verify`). No proxy (`cli-proxy-api.exe`) was started, and no external network
calls, deploys or commits were made.

## 1. Test results

| Run | Result |
| --- | --- |
| `node --test gui/tests/` (as delivered) | 28 tests, 28 pass, 0 fail |
| `node --test gui/tests/` (after fixes) | **31 tests, 31 pass, 0 fail** |
| `node --test "gui/tests/*.test.mjs"` (after fixes) | 31 tests, 31 pass, 0 fail |
| Pre-fix code + new tests (scratch copy) | 31 tests, 28 pass, 3 fail. The 3 failures are the new regression tests, which shows they catch the bugs. |
| `node --check` on every `.mjs` under `gui/` (excluding `node_modules`, `desktop/dist`) | all OK (also `desktop/app/*.mjs` after regeneration) |

## 2. Checks

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| 2.1 | Every `/usage`, `/api/usage/*`, `/api/cloud/*` route needs a session | PASS | Routing is deny-by-default: only `/healthz`, `/api/sync/*`, `/theme.css`, `/shell.js`, `/login` and `/logout` skip the session check. I sent 160 unauthenticated probes (GET/HEAD/OPTIONS/POST × 40 paths): trailing slash, `//`, `/./`, `/x/../`, `%2e%2e`, `%73ummary`, upper case, query strings, `/usage.html`, `/server.mjs`, `/data/usage.jsonl`, `/meta.json`. I also sent raw request lines (`GET http://evil/...`, `GET *`, backslashes). The only non-401/404 answers were `303 → /login` (`/`, `/usage`, `//usage`, `/usage?x=1`), `200` for `/theme.css`, `/shell.js` and `/healthz`. |
| 2.2 | `/api/sync/*` needs `SYNC_TOKEN`, compared in constant time | PASS | `safeEqual` compares SHA-256 digests with `crypto.timingSafeEqual`. A wrong token, a missing `Bearer` prefix or an 8 KB header gets 401; `bearer` (lower case) is accepted. The token only allows pushing data plus `state` (count, lastTs, lastIds); it cannot read usage. |
| 2.3 | Static serving cannot escape its folder | PASS | Static files come from a fixed two-entry map (`STATIC_ASSETS`), so there is no filesystem path built from the URL. All traversal probes returned 404. |
| 2.4 | Password and token are never logged or returned | PASS | I grepped every server log from the run for the admin password and both sync tokens: no hits. Local `GET /api/cloud-sync` returns `e2e-••••fXYZ` (first 4 + last 4 characters). `/api/status` and the GUI log do not contain the token. The token is stored in plain text in `usage-data/cloud-sync.json` (mode 0600, which Windows ignores). |
| 2.5 | Body limits are enforced while streaming | PASS | A declared 6 MB `Content-Length` gets 413 before reading. A chunked 8 MB upload is rejected at 5 MB with chunks discarded, so memory stays bounded. Login with CL 20 KB gets 413. 5001 records get 413. On the local GUI, a 2 MB body is cut off at 1 MB (pre-existing `readJsonBody`) and the server survives. |
| 2.6 | Malformed input causes no crash | PASS (cloud) / FIXED (local) | Cloud: garbage JSON → 400; `null`, `[1,2]`, object or string `records` → 400; junk entries are rejected per record. 1e308 and negative values are clamped. 600k-deep nested arrays are handled. `__proto__` and `constructor` keys are dropped or stay harmless own properties. An aborted body is logged as `error: aborted` and the server keeps running. Local: `null`, `[1]`, `"text"` and invalid JSON bodies on `/api/cloud-sync(/test)` returned **HTTP 500** with a raw JS error message → fixed to 400 (fix B). `range=__proto__`/`constructor`/`toString` produced a broken summary → fixed (fix C). |
| 2.7 | Session cookie flags | PASS | `cp_sid=<32 random bytes, base64url>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`. `Secure` is added over HTTPS or with `TRUST_PROXY=1` + `X-Forwarded-Proto: https` (covered by a test). `document.cookie` is empty in the browser. |
| 2.8 | Login lockout | **FIXED** | Sequential lockout worked. In parallel, though, 40 simultaneous wrong logins were **all evaluated by scrypt** (40 `login failed` log lines), and a correct password inside a burst would have been accepted. The limit of 5 guesses per 15 minutes could therefore be bypassed with concurrency. After fix A, 40 parallel attempts → exactly 5 evaluated, all 429, and the correct password afterwards → 429. |
| 2.9 | CSRF checks do not break the real browser | PASS | Headless Edge (CDP) loaded `/usage` → redirect to `/login`, filled the real form and submitted → `/usage` (cookie set). Clicking "Đăng xuất" → `/login`, and the API then returns `login required`. Curl: `Sec-Fetch-Site: cross-site` → 403, `same-site` → 403, `Origin: https://evil.example` → 403, `Origin: null` without Fetch Metadata → 403. Local control page in Edge: filling card 6, then "Kiểm tra kết nối" and "Lưu" all work (`✓ Kết nối thành công…`, pill `Đang đồng bộ`). This still holds after fix B. |
| 2.10 | XSS in cloud mode | PASS | I pushed records, credentials and a heartbeat containing `<img src=x onerror=alert(n)>`, `<script>`, `"><svg onload=…>`, `<iframe src=javascript:…>` and `<b>`, in model, provider, authIndex, endpoint, key, effort, error, email, name, status, statusMessage, quota-signal keys and values, and lastError. The rendered DOM after a real login has 0 `img[src=x]`, 0 `[onerror]`, 0 `svg[onload]`, 0 iframes and only the 2 page scripts. No alert or dialog fired, and the payloads show up as text. Code review: every server string goes through `esc()` or `textContent`. Values not escaped are numbers or constants. The CSP has a per-response nonce and no `unsafe-inline` for scripts. |
| 2.11 | The pusher only accepts https or localhost | PASS | `validateCloudUrl` accepts `https:` anywhere and `http:` only for `localhost`, `127.0.0.1` and `[::1]`. It rejects `http://10.0.0.1`, `http://0.0.0.0`, `http://[::ffff:127.0.0.1]`, `file:`, and URLs containing credentials. It uses `redirect: "error"`. |
| 2.12 | SSRF surface of the local test endpoint | NOTE | `POST /api/cloud-sync/test` can GET `<any https host or http://localhost:<any port>>/<path>/api/sync/state` with `Authorization: Bearer <token>`, and returns up to 200 characters of a non-2xx body. This can only be called same-origin from a loopback Host (after fix B), so only the local user, who already controls the machine, can use it. |
| 2.13 | **DNS rebinding of local settings** | **FIXED** | A page on an attacker domain that re-resolves to 127.0.0.1 sends a matching `Host`/`Origin` (`attacker.example:8318`). That passed `isSameOriginJson`, and the URL was changed to `https://attacker.example` (verified: HTTP 200). Because a blank token keeps the saved one, the pusher would then send the **real SYNC_TOKEN and all usage data** to the attacker. After fix B, this gets 403 for both POST and GET. |
| 2.14 | Unhandled rejections or exceptions | PASS | Both request handlers wrap everything in try/catch. `syncOnce` never throws, and the scheduler awaits it. `IncomingMessage` only emits `error` when it has listeners, so an aborted body on the local server does not crash it (tested). Both servers stayed up through all probes. |

## 3. Functional end-to-end (my own run, not the test suite)

1. **Bundle.** `node gui/cloud/build-bundle.mjs` produced `dist-bundle/` with `server.mjs`, `sanitize.mjs`, `login.html`, `usage-store.mjs`, `usage.html`, `theme.css`, `shell.js`, `package.json`, `render.yaml`, `DEPLOY.md`, `README.md` and `.gitignore`. Every static and dynamic import of `server.mjs` resolves inside the bundle: `./sanitize.mjs`, `./usage-store.mjs` (the `SHARED_DIR` detection picks the bundle folder), and `node:` built-ins only.
2. **`render.yaml`.** It is valid Blueprint structure: `services: - type: web`, `runtime: node`, `plan: free`, `buildCommand`, `startCommand: node server.mjs`, `healthCheckPath: /healthz`, `envVars` with `ADMIN_PASSWORD sync: false`, `SYNC_TOKEN generateValue: true`, `TRUST_PROXY "1"` and `NODE_VERSION "22"`. The disk block is commented out. One nit: the bundle's `package.json` script `"bundle": "node build-bundle.mjs"` points to a file that is not in the bundle; it is harmless.
3. **Setup.**
   - Cloud: started from `dist-bundle/server.mjs` on 8394 with an empty `DATA_DIR`.
   - Local GUI: started on 8391 with `CLIPROXY_ROOT` set to a temp dir. That dir had no exe and a `config.yaml` with port 8396 and an empty secret, so the collector never touched 8317.
   - Data: `usage.jsonl` was seeded with 3000 compact records over 30 days, including XSS strings.
4. **Configure and push.** In headless Edge I configured sync on the real control page (card 6: URL, token, Test, enable, Save). Result: `Đã gửi 3000 bản ghi · cloud có 3000`. The cloud log shows `+2000`, then `+1000`.
5. **Compare.** After login, the cloud summary equals the local one for 1h, 24h, 7d, 30d and 90d: 4/99/699/2999/3000 requests, with matching in/out/cached/reasoning/total and `byModel`. The CSV export has 3001 lines.
6. **Resync.** I killed the cloud and restarted it on the same port with an **empty** `DATA_DIR`. The local GUI resent everything automatically (new epoch, `+2000`, `+1000`) within about 2–10 s, and the summaries match again.
7. **Restart from a populated cloud.** I restarted the local GUI (fixed code) against the populated cloud: `Đã gửi 0 bản ghi · cloud có 3000`, so there were no duplicate resends.

## 4. Local GUI regression and desktop

- Local GUI on 8391: `GET /` 200, `/usage` 200, `/theme.css` 200, `/shell.js` 200, `/api/usage/summary?range=90d` 200 (3000 records), `/api/cloud-sync` 200. Local `/usage` has no `data-mode="cloud"`, and the control page and "Xoá lịch sử" are still present.
- Screenshots (headless Edge, 1440×1800), all inspected:
  - `<scratchpad>\verify\local-usage.png`: local dashboard, normal mode.
  - `<scratchpad>\verify\local-index.png`: control page with card 6 showing "Đang đồng bộ".
  - `<scratchpad>\verify\cloud-usage-e2e.png`: cloud dashboard after a real login; the numbers match local; "Đăng xuất" is shown and there is no control link.
  - `<scratchpad>\verify\cloud-usage-xss.png`: XSS payloads rendered as inert text.
- `node gui/desktop/prepare.mjs` copies `server.mjs`, `usage-store.mjs`, `cloud-sync.mjs`, `index.html`, `usage.html`, `theme.css` and `shell.js`, which is everything the server imports. All copies are byte-identical to the sources after my fixes. I imported `desktop/app/server.mjs` and called `startGuiServer()` on 8396: `/api/cloud-sync` and `/usage` returned 200, then I stopped it. Electron was not run.

## 5. Fixes made

| ID | File | Change | Regression test |
| --- | --- | --- | --- |
| A (High) | `gui/cloud/server.mjs` (`handleLogin`) | Count the login attempt (`noteFailure`) **before** the async scrypt check, so parallel requests cannot exceed the 5-guess lockout. A successful login still clears the counter. Sequential behaviour is unchanged. | `cloud-server.test.mjs`: "parallel wrong logins cannot exceed the lockout limit" (21 parallel attempts including the correct password: no 303, at most 5 evaluated, IP stays locked). |
| B (High) | `gui/server.mjs` | New `isTrustedHost()` DNS-rebinding guard. When no `CLIPROXY_GUI_TOKEN` is set, `Host` must be `127.0.0.1`, `localhost` or `[::1]` for `GET /api/cloud-sync` and for both POST endpoints (via `isSameOriginJson`). POST bodies that are not valid JSON or not a JSON object now return 400 with a Vietnamese message instead of 500 with a raw JS error. | `gui-e2e.test.mjs`: "cloud-sync settings reject rebinding Hosts and malformed bodies". |
| C (Low) | `gui/usage-store.mjs` (`summarizeRecords`) | `Object.hasOwn(RANGES, rangeKey)` instead of a truthy lookup, so `range=__proto__`, `constructor`, … fall back to 24h instead of returning an empty summary with no `bucketMs`. This affects both local and cloud. | `usage-store.test.mjs`: "summarizeRecords treats prototype names as unknown ranges". |

`dist-bundle/` and `desktop/app/` were regenerated and match the fixed sources.

I tried, and then reverted, sending `Connection: close` on 413 responses. It made real clients that were still uploading see `ECONNRESET` instead of the 413. The keep-alive problem I first observed only happens when a client declares a body it never sends, so the original behaviour is kept.

## 6. Remaining risks (not fixed)

1. **Pre-existing, high: the rest of the local GUI API has no CSRF or DNS-rebinding protection.** This is outside the new feature, so I left it unchanged.
   - `/api/config/save`, `/api/proxy/*`, `/api/accounts/delete`, `/api/codex-cli/configure`, `/api/usage/clear` and others parse JSON regardless of `Content-Type`. That makes them reachable from a cross-site `<form enctype="text/plain">`.
   - Under DNS rebinding, `GET /api/status` exposes the management secret and the client API key.
   - Recommendation: apply `isTrustedHost()` to every request, and the JSON content-type plus Origin check to every POST.
2. **Medium: `TRUST_PROXY=1` uses the first `X-Forwarded-For` hop** (this is documented). If Render or Cloudflare append rather than replace that header, a client can rotate fake IPs and defeat the per-IP lockout. Each guess still costs one scrypt. Mitigation: a long random `ADMIN_PASSWORD`. A global failure cap would close this, at the cost of letting an attacker block admin logins.
3. **Low:**
   - Sessions and lockouts are in memory, and the `failures` map is only swept when it reaches 10000 entries, so it can grow past that with spoofed IPs.
   - Anyone holding `SYNC_TOKEN` can inject fake usage (values clamped to 1e12) or overwrite the credential snapshot.
   - The masked token reveals 8 characters.
   - `pushedCount` on the local card adds up across full resends (it showed "Đã gửi 6000" after one resync of 3000), which is cosmetic.
4. **Low:** if the local machine is not running the proxy, credentials are never pushed and the cloud shows "Chưa có danh sách tài khoản". This is the expected behaviour.

All processes I started (cloud servers, local GUIs, headless Edge) were stopped. No process listens on 8390-8396 at the end of the run.

## Follow-up fix (after verification)
- **FIXED – pre-existing high: local GUI API had no rebinding / cross-site protection.** `gui/server.mjs` now applies
  `isTrustedHost()` to every `/api/*` request and requires same-origin JSON (`isSameOriginJson()`) for every non-GET
  `/api/*` request. `gui/usage.html` sends JSON for its clear/poll POSTs. Regression test:
  "local control API rejects rebinding Hosts and cross-site posts" (gui/tests/gui-e2e.test.mjs).
  Suite: 32/32 pass. Bundle and desktop app regenerated.

---

# Remote control verification (start / stop / restart)

Date: 2026-12-13. Second independent pass after the builder added limited remote control and the
coordinator applied the Host and same-origin guard to every local `/api/*` route.

## Test results

| Run | Result |
| --- | --- |
| `node --test gui/tests/` (as delivered) | 38 tests, 38 pass, 0 fail, 0 skipped. Claim confirmed. |
| `node --test gui/tests/` (after fixes) | **40 tests, 40 pass, 0 fail, 0 skipped** |
| `node --test "gui/tests/*.test.mjs"` (after fixes) | 40 tests, 40 pass, 0 fail, 0 skipped |
| Pre-fix code + the 2 new tests (scratch copy) | `remote-control.test.mjs`: 7 tests, 5 pass, 2 fail. Only the new regression tests fail, so they catch the bugs. |
| `node --check` | OK on all 24 `.mjs` files under `gui/`, including `dist-bundle/` and `desktop/app/` |
| Leftover stub `cli-proxy-api.exe` after the suite | none |

## Attack results

| Area | Result | Evidence |
| --- | --- | --- |
| Lockout on the command password | PASS | 20 parallel wrong command passwords: only 5 were evaluated, and all 20 returned 429. Afterwards both login and commands answer 429 (the counter is shared). A correct password clears the counter, as it does for login. Brute force needs the password and a session cookie, and is limited to 5 guesses per 15 minutes per IP. The `TRUST_PROXY` X-Forwarded-For caveat from the first report still applies. |
| Cloud-side allowlist | PASS | With the correct password, `START`, `exec`, `["start"]`, `"start "`, `__proto__` and `restart\u0000` all return 400 `invalid_action`. |
| Local allowlist against a malicious cloud | PASS (+ FIXED) | My own fake cloud returned `START`, `["start"]`, `isRunning`, `__proto__`, `constructor`, Cyrillic `ѕtart`, `start\0` and `" start"`; all were rejected, and the proxy callbacks were never called. The allowlist is a strict `includes` before `proxyControl[action]` is called. A malformed id such as `../../etc/passwd` or uppercase hex was skipped. **Bug:** `{"toString":"start"}` as the action made `String()` throw, which aborted the whole batch; this is a denial of service only (fix E). |
| Expiry | **FIXED** | `ageMs: 999999` → expired. **Bug:** `ageMs: -5e9`, or no `ageMs` with a future `createdAt`, passed the check (`age > max` only), and the stub proxy really started. Fixed: the age must be within [0, 2 min] (fix D). A SYNC_TOKEN holder cannot change `ageMs`, which the cloud computes. A compromised cloud is trusted to issue commands anyway, so expiry protects only against stale commands. |
| Replay | PASS | Duplicate ids in one fetch ran once. The same list redelivered on every cycle never re-ran. After a GUI restart, executed ids are remembered (`cloud-commands.json`). An entry left `running`, which I planted to simulate a crash mid-run, was reported `failed` ("Bị gián đoạn…") and not re-run. Cloud final statuses cannot change: a second forged result is ignored. |
| `allowRemoteControl=false` | PASS | A fake cloud logged every request: with the option off it saw 3 sync cycles and zero `GET /api/sync/commands`. The heartbeat reports `remoteControlEnabled:false`. Without `proxyControl` the option has no effect (covered by a test). |
| Password in the audit log | PASS | `commands.jsonl` keys: id, ts, action, ip, status, result, accepted, proxyRunning, updatedAt. None of the correct or wrong passwords appear in the file, the server log or the rendered DOM. |
| XSS in the remote card | PASS | An action named `<img src=x onerror=alert(1)>` (stored via a wrong-password rejection) and a forged result `<b>forged</b>` render as text: 0 `img[src=x]`, 0 `[onerror]`, no alerts or dialogs. Every audit field goes through `esc()`, and status/class values come from a server-side fixed set. |
| CSRF on `POST /api/cloud/commands` | PASS | `Sec-Fetch-Site: cross-site` → 403, `same-site` → 403, `Origin: https://evil.example` → 403, `text/plain` → 403. Bodies over 16 KB → 413; bad JSON → 400. The real modal works in Edge. |
| One pending command, race-free | PASS | 4 parallel correct requests → exactly one 202 and three 409 `busy`. After the password `await`, the check and the insert run synchronously. |
| What a SYNC_TOKEN-only attacker can do | NOTE | It **cannot** queue commands or read the audit (401 on `/api/cloud/commands`). It **can**: (a) read queued command ids and actions via `GET /api/sync/commands`; (b) post a forged final result, which marks a command `done` so the PC never runs it, with an attacker-chosen (escaped) message, verified; (c) send a fake heartbeat claiming the PC is online, opted in, or running. That only lets the admin queue a command; the PC still refuses unless opted in locally. All of this is integrity/DoS of the dashboard, not execution. Already listed under known limitations in BUILD_NOTES. |
| Local GUI tricked through results or heartbeat | PASS | The pusher ignores the bodies of heartbeat and result responses. The only cloud data that drives execution is the command list, which goes through the allowlist and the expiry and run-once checks. |
| Local `/api/*` guard (coordinator's change) | PASS | The real browser still works: card 6 save, Test, reload. The existing test "local control API rejects rebinding Hosts and cross-site posts" passes. |
| Audit trimming | **FIXED** | **Bug:** the 200-entry audit window evicted the oldest entries regardless of status. A burst of rejected requests (for example while locked, which still writes audit entries) could evict an active command. The one-active-command rule then no longer saw it, and the PC's later result got 404. Fixed: trimming never drops `pending` or `sent` entries (fix F). |

## End-to-end run (real bundle, real browser, stub proxy)

1. **Setup.**
   - Ran `node gui/cloud/build-bundle.mjs`; the cloud ran from `dist-bundle/server.mjs` on 8394 (`ADMIN_PASSWORD`, `SYNC_TOKEN`, empty `DATA_DIR`).
   - Local GUI on 8391 with `CLIPROXY_ROOT` set to a temp dir. That dir held a stub `cli-proxy-api.exe` (compiled with the builder's `buildStubProxy`/csc approach; it sleeps until killed), a `config.yaml` with port 8396 and an empty secret, and 3000 seeded records.
2. **Card 6 in headless Edge.** I filled URL and token, ticked "Bật đồng bộ" and "Cho phép điều khiển từ xa", clicked Lưu, then reloaded the page. Both checkboxes were still ticked and the URL kept. `/api/cloud-sync` reports `allowRemoteControl:true` with the token masked. The status line reads "… · Điều khiển từ xa: BẬT". Screenshot: `<scratchpad>\verify\rc-local-card6.png`.
3. **Commands from the cloud UI.** In headless Edge I logged in for real, then clicked Bật, Khởi động lại and Tắt in the remote card, typing the password into the modal each time.

   | Action | Audit status | Local proxy state | Time |
   | --- | --- | --- | --- |
   | start | `done` "Proxy đang chạy (PID 3800)" | running, PID 3800 | ~12 s |
   | restart | `done` "Proxy đang chạy (PID 25308)" | running, new PID 25308 | ~20 s |
   | stop | `done` "Đã dừng proxy." | not running | ~18 s |

   A wrong password in the modal showed "Sai mật khẩu." Screenshot: `<scratchpad>\verify\rc-cloud-remote.png`.
4. **Headless artifact.** In headless Edge the page became `document.hidden` after a few seconds, so the 5-second refresh paused. The runner called `load()` itself. In a visible browser this does not happen, so it is not a product bug.

## Fixes made in this pass

| ID | File | Change | Regression test |
| --- | --- | --- | --- |
| D (Medium) | `gui/cloud-sync.mjs` (`runCommand`) | A negative age (`ageMs < 0`, or a future `createdAt` fallback) is treated as expired. | `remote-control.test.mjs`: "local executor rejects negative ages and survives crafted action objects" |
| E (Low) | `gui/cloud-sync.mjs` (`processCommands`) | Read the action with a `typeof … === "string"` check instead of `String(raw.action)`, so a crafted object cannot throw and abort the batch. | same test |
| F (Low) | `gui/cloud/commands.mjs` (`trim`) | Trimming skips `pending` and `sent` entries. | `remote-control.test.mjs`: "audit trimming never evicts an active command" |

I regenerated `gui/cloud/dist-bundle/` (byte-identical to the sources; its git state was left untouched, only the files were rewritten) and `gui/desktop/app/` (via `prepare.mjs`).

## Remaining risks (remote control)

1. **Low–Medium: a SYNC_TOKEN holder can forge command results and heartbeats.** That means fake "done" audit entries, suppressed commands, and a misleading proxy state. It cannot cause execution. Keep the token secret; a signed result protocol would be needed to close this.
2. **Low: rejected command requests always write an audit line**, including while locked, so the file grows. This needs a valid session. The file is compacted only on load (when it holds more than 1000 lines).
3. **Low: the cloud is the trust root for commands.** A compromised cloud (or its operator) can start, stop or restart the proxy on any PC that opted in, and could set `ageMs: 0` on old commands. The local allowlist still limits it to these three actions.
4. **Unchanged from the first pass:** the `TRUST_PROXY` X-Forwarded-For lockout caveat, in-memory sessions and lockouts, and plain-text storage of the token in `cloud-sync.json`.

All processes started for this pass were stopped: fake cloud, bundle cloud, local GUIs, headless Edge, and stub proxies (none left in `tasklist`). No process listens on 8390–8396.
