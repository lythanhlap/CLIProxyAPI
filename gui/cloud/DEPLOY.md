# CLIProxy usage cloud dashboard: deployment guide

A small, login-protected web dashboard that shows the usage of your local CLIProxyAPI from
anywhere (phone, another PC). The proxy and your ChatGPT/Codex accounts stay on your PC. The
local GUI **pushes** usage data to the cloud; the cloud never opens a connection to your PC.
Optionally (off by default) the dashboard can ask the PC to **start, stop or restart the proxy**;
see [Remote control](#remote-control-opt-in).

Anyone can create an account (email + password, or Google) and only ever sees the data of their
own linked PCs; see [Accounts and linked devices](#accounts-and-linked-devices).

## Architecture

```
            Your PC (stays private)                               Render (cloud)
 +--------------------------------------------+         +-------------------------------+
 |  cli-proxy-api.exe  (port 8317)            |         |  gui/cloud/server.mjs         |
 |    OAuth tokens, config.yaml, API keys     |         |  (zero-dependency Node)       |
 |          | usage queue (management API)    |         |                               |
 |          v                                 |  HTTPS  |  /api/sync/*  Bearer SYNC_TOKEN|
 |  gui/server.mjs (port 8318, localhost)     | ------> |    state / records /          |
 |    usage-store.mjs -> usage-data/*.jsonl   |  push   |    credentials / heartbeat    |
 |    cloud-sync.mjs  (every 10 s)            |  only   |  DATA_DIR/usage.jsonl         |
 +--------------------------------------------+         |                               |
                                                        |  /login  (admin, session)     |
          Browser anywhere  --------- HTTPS ----------> |  /usage  dashboard            |
                                                        |  POST /api/cloud/commands     |
                                                        |   (session + admin password)  |
                                                        +-------------------------------+
  Optional remote control: the PC *pulls* queued start/stop/restart commands with
  GET /api/sync/commands on its normal 10 s cycle and posts the result back. Nothing connects
  into the PC.
```

## Security model

**Data that leaves your PC** (pushed to the cloud):

- Usage records: timestamp, request id, model names, provider, token counts (input, output,
  reasoning, cached), latency, status code, stream flag, reasoning effort, service tier,
  session id, a short user-agent string.
- Account identifiers: auth index/id/file name, account e-mail, provider, status, status
  message, quota signals, success/failure counters.
- **Masked** client API keys (for example `sk-c…ocal`, first 4 and last 4 characters only).
- Error snippets returned by upstream (truncated to 300 characters).
- A heartbeat: whether the proxy runs, whether the collector works, last collector error.

**Data that never leaves your PC:** OAuth access/refresh tokens and the auth JSON files,
`config.yaml`, full API keys, the management key, request/response bodies (prompts and answers).

**Protections on the cloud side**

- Single admin account (`ADMIN_USERNAME` / `ADMIN_PASSWORD`, at least 10 characters). The
  password is compared via scrypt hashes with `crypto.timingSafeEqual`.
- Sessions: random 32-byte id, cookie `HttpOnly; SameSite=Lax`, `Secure` over HTTPS, 7-day
  expiry, kept in memory (a restart logs you out).
- Brute-force protection: 5 failed logins from one IP lock that IP for 15 minutes.
- Ingest API protected by `SYNC_TOKEN` (at least 24 characters, constant-time compare);
  bodies above 5 MB or more than 5000 records per request are rejected (413); every field is
  validated, type-checked and truncated; records are de-duplicated by id + timestamp.
- Security headers on every response: Content-Security-Policy (self only, inline scripts need a
  per-response nonce), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, HSTS over HTTPS. Logout/login reject cross-site posts.
- Usage data is read-only on the cloud: there is no clear-history or poll endpoint. The only
  action is the opt-in remote control described below.
- The server refuses to start if `ADMIN_PASSWORD` or `SYNC_TOKEN` is missing or too short, and
  never logs passwords or tokens.

**Protections on the local side**: the sync URL must be `https://` (plain `http://` only for
`localhost`/`127.0.0.1`), the token is stored in `usage-data/cloud-sync.json` and is only ever
shown masked in the browser, and the settings endpoints reject cross-site requests.

**Caveats**: anyone who has the `SYNC_TOKEN` can push (but not read) data, so keep it secret
and rotate it in Render if it leaks. With `TRUST_PROXY=1` the client IP for the lockout is the
first `X-Forwarded-For` entry; if a client can spoof that header the per-IP lockout can be
bypassed, so always use a long, unique password.

## Remote control (opt-in)

**What it can do.** Exactly three actions: start, stop and restart the proxy process that the
local GUI manages. They map onto the same functions as the local "Khởi động / Dừng /
Khởi động lại" buttons.

**What it cannot do.** It cannot run any other program or command, change `config.yaml`, add
or delete accounts, read files, or see OAuth tokens or API keys. Any other action name is
rejected by the cloud and again by the PC, and reported as `rejected`. The cloud never connects
to the PC; the PC polls for commands only while the option is on.

**How it is protected**

- **Off by default.** Enable it on the PC: control page → *Đồng bộ cloud* section → tick
  **"Cho phép điều khiển từ xa (bật/tắt/khởi động lại proxy)"** → **Lưu**. This is stored as
  `allowRemoteControl` in `usage-data/cloud-sync.json`. While it is off the PC does not even fetch
  commands, and the cloud refuses to queue any (409).
- **Who can queue a command.** Queuing requires a logged-in session plus re-entering the admin
  password in a confirmation dialog. The password is checked in constant time and wrong
  passwords count toward the same 5-tries / 15-minute IP lockout as the login page. Cross-site
  and non-JSON requests are refused (403).
- **Limits.** At most one command is pending at a time, and at most 10 are accepted per 10
  minutes. Commands are refused when the PC is offline (no heartbeat for 60 s).
- **Freshness and run-once.** Each command has a random id and a creation time. The PC ignores
  commands older than 2 minutes (reported as `expired`). It runs each id at most once and
  remembers the last 200 ids in `usage-data/cloud-commands.json`, so a command survives neither a
  replay nor a restart.
- **Audit log.** Every request, including rejected and wrong-password attempts, is appended to
  `DATA_DIR/commands.jsonl` with time, action, requester IP, status and result. The password is
  never stored or logged. The dashboard shows the latest 50 entries with these statuses:
  pending, sent, done, failed, expired, rejected.
- **What `SYNC_TOKEN` allows.** A holder of the sync token cannot queue commands. It can,
  however, see queued commands, post fake results, or send a fake heartbeat (for example
  showing "proxy running"). Keep the token secret.

**How to disable it**

- Untick the checkbox in the *Đồng bộ cloud* section and click **Lưu**. The next heartbeat (within about 10 s)
  tells the cloud, and the buttons are disabled.
- To stop everything at once, untick **Bật đồng bộ tự động** too, or stop the local GUI.
- On the cloud side, rotating `SYNC_TOKEN` cuts off the PC until you paste the new token.

**Limitations**

- Only a proxy started by the local GUI can be stopped or restarted. A proxy started some other
  way is not managed by the GUI, so "stop" reports that it is not running.
- If the start or restart fails, for example because `cli-proxy-api.exe` is missing or exits
  immediately, the result is `failed` with the reason.

## Accounts and linked devices

**Who can log in**

- Self-service accounts: `/signup` (email + password, at least 8 characters) or "Đăng nhập bằng
  Google" when `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are set. `ALLOW_SIGNUP=0` stops new
  accounts; `MAX_USERS` caps the total (default 1000). Sign-ups are limited to 5 per IP per hour.
- The optional built-in admin (`ADMIN_USERNAME` / `ADMIN_PASSWORD`) keeps working, together
  with the legacy shared `SYNC_TOKEN` for the admin's own PC.

**Linking a PC ("Đăng nhập để đồng bộ")**

1. The local GUI creates a random `state` and a PKCE verifier, then opens
   `<cloud>/link?callback=http://127.0.0.1:<gui-port>/cloud-link/callback&state=…&challenge=…&name=<hostname>`
   in the browser. The cloud only accepts loopback `http` callbacks with exactly that path.
2. The user logs in (or signs up) and clicks **Cho phép** on a consent page that names the PC.
3. The cloud redirects to the loopback callback with a one-time code (valid 5 minutes).
4. The local GUI posts `{ code, verifier }` to `/api/link/exchange` and receives a device token
   (`cpd_…`, stored only as a SHA-256 hash on the cloud). The code is burnt on the first
   attempt, right or wrong.

Each PC has its own token: removing it on **/account** cuts it off at once. Records, credential
snapshots, heartbeats and remote commands are stored per account; commands are addressed to one
PC of the account and only that PC can fetch them or report the result.

**Account safety**

- Passwords: scrypt with a per-user salt; login and remote-command confirmations share the
  5-tries / 15-minute IP lockout. Error messages do not reveal whether an email exists on login.
- Google: authorization code flow with `state` (HttpOnly cookie) and PKCE; the email must be
  verified by Google. Signing in with Google to an email that was registered with an
  (unverified) password drops that password, its sessions and its linked PCs, so a squatter
  cannot keep access.
- Accounts without a password (Google only) confirm remote commands with a sign-in from the last
  15 minutes instead of a password.
- **/account** lists linked PCs (unlink) and deletes the account with all its cloud data after the
  user types the email.

**Storage**

Without `DATABASE_URL`, accounts, sessions and data live in files under `DATA_DIR`
(`accounts.json`, `sessions.json`, `users/<id>/…`; the admin keeps the historical files in the
root). Render's free disk is wiped on every restart, so **set `DATABASE_URL` as soon as other
people use the dashboard**: a free Neon or Supabase Postgres is enough. Tables (`cp_users`,
`cp_sessions`, `cp_devices`, `cp_records`, `cp_kv`) are created on start. Sessions persist,
so users stay logged in across restarts.

**Google setup**

1. Google Cloud Console → **APIs & Services → OAuth consent screen**: External, app name, support
   email; scopes `openid`, `email`, `profile` only; publish the app (no verification needed for
   these scopes).
2. **Credentials → OAuth client ID → Web application**, authorized redirect URI
   `https://<your-app>.onrender.com/auth/google/callback`.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `PUBLIC_URL=https://<your-app>.onrender.com`.

## Step-by-step deploy on Render (free plan)

1. **Build the bundle** on your PC (from the repository root):

   ```bash
   node gui/cloud/build-bundle.mjs
   ```

   This creates `gui/cloud/dist-bundle/` containing `server.mjs`, `sanitize.mjs`, `login.html`,
   copies of `usage.html`, `theme.css`, `shell.js`, `usage-store.mjs`, plus `package.json`,
   `render.yaml`, `.gitignore` and this guide. The folder is ignored by the main repository.

2. **Create a private GitHub repository** with only the bundle:

   ```bash
   cd gui/cloud/dist-bundle
   git init -b main
   git add .
   git commit -m "CLIProxy usage cloud dashboard"
   git remote add origin https://github.com/<you>/token-usage-monitor.git   # create it as PRIVATE first
   git push -u origin main
   ```

   `render.yaml` must be at the **root** of this repository (the bundle already puts it there).
   Re-run `build-bundle.mjs` after updating the GUI, then commit and push again (an existing
   `.git` folder inside `dist-bundle/` is preserved).

3. **Create the service on Render**: Dashboard → **New** → **Blueprint** → connect the private
   repository → Render reads `render.yaml` and proposes the web service
   `token-usage-monitor`.

4. **Set `ADMIN_PASSWORD`** when Render asks for it (it is `sync: false`, so it is never stored
   in the repo). Use at least 10 characters, ideally a long random passphrase. Optionally change
   `ADMIN_USERNAME` (default `admin`). Click **Apply**.

5. **Copy `SYNC_TOKEN`**: open the service → **Environment** → reveal `SYNC_TOKEN` (generated
   by Render) and copy it.

6. **Connect your PC**: open the local control page `http://127.0.0.1:8318/`, card
   **"6. Đồng bộ lên cloud"**: paste the service URL (for example
   `https://token-usage-monitor.onrender.com`) and the token, click **Kiểm tra kết nối**, tick
   **Bật đồng bộ tự động** and click **Lưu**. Within ~10 seconds your history appears in the
   cloud. Alternatively set `CLIPROXY_CLOUD_URL` and `CLIPROXY_CLOUD_TOKEN` before starting the
   local GUI (environment variables override the saved settings and enable sync).

7. **Open the dashboard** at `https://<your-service>.onrender.com/` and log in.

### Free plan vs. persistent disk

The free plan has an **ephemeral disk** and sleeps after inactivity: every restart or redeploy
wipes `DATA_DIR`. This is handled automatically: the cloud generates a new data-set id (epoch)
on an empty disk, the local pusher notices it (or notices that the cloud has fewer records than
expected) and resends its full local history (up to 90 days, in batches of 2000). The only
data that cannot be restored is data your PC no longer has.

For durable storage, switch the service to a paid plan, uncomment the `disk:` block in
`render.yaml` and set `DATA_DIR` to `/var/data`.

### Alternative: deploy from this repository

If you prefer to deploy straight from a copy of this repository instead of the bundle, create a
Render web service manually with **Root Directory** `gui`, start command
`node cloud/server.mjs` and the same environment variables. The server finds the shared files
one folder up. The bundle is recommended because the cloud repository then contains only what
it needs.

## Running it locally

```bash
ADMIN_PASSWORD='a-long-password' SYNC_TOKEN='at-least-24-characters-long-token' PORT=8390 DATA_DIR=./data node gui/cloud/server.mjs
```

Then open `http://127.0.0.1:8390/login`. In the local control page use
`http://127.0.0.1:8390` as the cloud URL.

Environment variables: `PORT` (default 10000), `HOST` (default 0.0.0.0), `ADMIN_USERNAME`
(default `admin`), `ADMIN_PASSWORD` (required, at least 10), `SYNC_TOKEN` (required, at least
24), `DATA_DIR` (default `./data`), `TRUST_PROXY=1` (behind Render's proxy: honour
`X-Forwarded-For`/`X-Forwarded-Proto`), `DOWNLOAD_REPO` (default `lythanhlap/CLIProxyAPI`: the landing
page download buttons, `/download/setup` and `/download/portable`, redirect to the newest `gui-v*` release).

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Render deploy fails with `Refusing to start: ADMIN_PASSWORD ...` | Set `ADMIN_PASSWORD` (10+ characters) in the service's Environment and redeploy. |
| The local *Đồng bộ cloud* section shows `Cloud từ chối token đồng bộ (HTTP 401)` | The token does not match the service's `SYNC_TOKEN`; copy it again (no spaces). |
| `URL phải dùng https://` | Use the `https://...onrender.com` URL; plain http is only allowed for localhost. |
| `Không kết nối được cloud: ... hết thời gian chờ` | Free services sleep; the first request wakes them (up to ~1 minute). The pusher retries with exponential backoff (max 5 minutes). |
| Dashboard says "Máy local chưa đồng bộ trong X phút" | The PC is off, the local GUI is not running, or the network is down. Data catches up automatically when it is back. |
| Dashboard warns "proxy chưa chạy" / "không đọc được usage" | The local proxy or its usage collector has a problem; check the local control page. |
| "Đăng nhập sai quá nhiều lần" | 5 wrong logins locked your IP for 15 minutes; wait, or restart the service to clear the lock. |
| Logged out after a while | Sessions last 7 days and are lost on every restart/redeploy (free plan restarts often). |
| Data disappeared after a redeploy | Expected on the free plan; the local GUI resends its history within a few cycles. |
| Remote-control buttons are greyed out | The PC is offline, or "Cho phép điều khiển từ xa" is off in the *Đồng bộ cloud* section, or another command is still pending. |
| A command shows "Hết hạn" (expired) | The PC did not pick it up within 2 minutes (PC asleep, GUI closed, or remote control off). |
| A command shows "Bị từ chối" (rejected) | Wrong password, lockout, invalid action, or a rate/one-at-a-time limit; the "Kết quả" column says which. |

## Hướng dẫn nhanh (tiếng Việt)

1. Trên máy tính: `node gui/cloud/build-bundle.mjs` → tạo thư mục `gui/cloud/dist-bundle/`.
2. Tạo repo GitHub **riêng tư** chỉ chứa thư mục đó (lệnh `git init` ... `git push` ở bước 2 phía trên).
3. Render → **New** → **Blueprint** → chọn repo → nhập `ADMIN_PASSWORD` (ít nhất 10 ký tự) → **Apply**.
4. Vào **Environment** của service, copy giá trị `SYNC_TOKEN`.
5. Mở `http://127.0.0.1:8318/` → mục **6. Đồng bộ lên cloud** → dán URL `https://<tên>.onrender.com` và token
   → **Kiểm tra kết nối** → tick **Bật đồng bộ tự động** → **Lưu**.
6. Mở `https://<tên>.onrender.com/` ở bất kỳ đâu và đăng nhập bằng `admin` / mật khẩu đã đặt.

Gói free xoá dữ liệu mỗi lần khởi động lại; máy local sẽ tự gửi lại toàn bộ lịch sử (tối đa 90 ngày).
Token OAuth, config.yaml và API key đầy đủ **không bao giờ** rời khỏi máy của bạn.

**Điều khiển từ xa (tuỳ chọn, mặc định tắt):** tick “Cho phép điều khiển từ xa” ở mục *Đồng bộ cloud* rồi bấm Lưu.
Dashboard cloud khi đó có thẻ “Điều khiển từ xa” với 3 nút Bật / Tắt / Khởi động lại. Mỗi lệnh phải
nhập lại mật khẩu quản trị, chỉ có hiệu lực trong 2 phút và được ghi vào nhật ký. Bỏ tick để tắt ngay.
