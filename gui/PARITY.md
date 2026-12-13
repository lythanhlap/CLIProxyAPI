# GUI parity checklist with upstream CLIProxyAPI

Sources: `cmd/server/main.go` flags, `internal/api/server_management_v8.go` routes and the
handlers in `internal/api/handlers/management/*`, the top-level sections of `config.example.yaml`,
and the README feature list (EasyCLIProxyAPI: graphical config, tray, one-click start/stop).

Legend: [x] supported and verified, N/A not applicable (reason given).
Verification: `node --test gui/tests/` (unit tests in `providers.test.mjs`, end-to-end tests in
`providers-e2e.mjs` run by `gui-e2e.test.mjs` against a temp root and a fake v8 management API),
the opt-in real-exe login-URL test (`real-exe-login.test.mjs`), and headless-Edge screenshots of
Accounts section, 7, 8 and 9 and the `/usage` provider breakdown.

When the GUI-started proxy is running, the GUI uses the v8 management API. When it is stopped,
the GUI falls back to the CLI flags and to direct, backed-up file edits.

## 1. CLI flags (`cmd/server/main.go`)

| Flag | Status | GUI |
| --- | --- | --- |
| `--config` | [x] | always passed (`config.yaml` next to the exe) |
| `--codex-login`, `--codex-device-login` | [x] | Accounts section provider picker: ChatGPT / Codex (browser, link, device code) |
| `--claude-login` | [x] | Accounts section: Claude |
| `--antigravity-login` | [x] | Accounts section: Antigravity (real-exe URL capture test passes) |
| `--google-ultra-login` | [x] | Accounts section: Google AI Ultra |
| `--xai-login` | [x] | Accounts section: xAI / Grok Build |
| `--copilot-login` | [x] | Accounts section: GitHub Copilot (device code is forced) |
| `--kimi-login`, `--kimi-ai-login` | [x] | Accounts section: Kimi, Kimi.ai |
| `--devin-login` | [x] | Accounts section: Devin |
| `--meta-login` | [x] | Accounts section: Meta AI |
| `--no-browser` | [x] | "Lấy link" and "Mã thiết bị" methods |
| `--login-proxy <url>` | [x] | Accounts section login-proxy field (sent as `proxy_url` to the management API) |
| `--vertex-import <file>`, `--vertex-import-prefix` | [x] | Accounts section Vertex import: file picker, prefix, location. The key is passed through a private temp file that is deleted after use, and never logged. |
| `--local-model` | [x] | Overview section checkbox (stored in `usage-data/gui-settings.json`) |
| `--siwc-bind` | N/A | Sign-in-with-ChatGPT binding is an advanced Codex flow with its own session API; out of scope for a single-user desktop GUI |
| `--discover`, `--discover-json`, `--discover-service-type` | N/A | one-shot LAN gateway discovery diagnostic |
| `--password`, `--home-jwt`, `--home-disable-cluster-discovery` | N/A | CLIProxyAPIHome control plane (multi-node cluster) |
| `--tui`, `--standalone`, `--management-base-url` | N/A | terminal UI; this GUI replaces it |

## 2. Management API v8 routes

| Route | Status | GUI |
| --- | --- | --- |
| `POST /oauth/auth-url` (`is_webui: true`), `GET /oauth/status`, `DELETE /oauth/session` | [x] | Accounts section login while the proxy runs, with status polling and cancel |
| `POST /oauth/import?provider=vertex` | [x] | Vertex import while the proxy runs (multipart) |
| `GET /credentials` | [x] | Accounts section live list: status, quota, cooldown, plan |
| `PATCH /credentials/status` | [x] | enable/disable (the auth file is edited when the proxy is stopped) |
| `DELETE /credentials?name=` | [x] | delete (the file is deleted when the proxy is stopped) |
| `GET /credentials/models` | [x] | "Models" button per account |
| `POST /credentials/refresh` | [x] | "Làm mới" per account |
| `POST /credentials/verify` | [x] | "Kiểm tra" per account |
| `PUT/DELETE /config/*path` | [x] | API keys section and 8 write single paths |
| `GET/PUT /config.yaml` | [x] | raw YAML editor save and restore |
| `GET /observability/logs` | [x] | Tools section "Xem log proxy" (needs logging-to-file, toggle in Config section (advanced)) |
| `GET /observability/logs/errors`, `/errors/:name` | [x] | Tools section request error logs list and viewer |
| `POST /routing/cooldown/reset` | [x] | Tools section "Reset cooldown / quota" |
| `GET /routing/model-definitions/:channel` | [x] | Tools section "Model theo provider" |
| `POST /models/refresh` | [x] | Tools section "Làm mới catalog model" |
| `GET /plugins`, `GET /plugins/:id/quota?auth_index=` | [x] | Tools section plugin list; "Quota" button on accounts that have a quota plugin |
| `GET /server/latest-version` | [x] | Tools section "Phiên bản mới nhất" |
| `GET /observability/usage/queue` | [x] | usage collector |
| `DELETE /observability/logs`, `/logs/errors` | N/A | deleting the proxy's log files is left to the upstream panel; the GUI only reads them |
| `GET /observability/logs/requests/:id` | N/A | needs a request id that the usage records do not carry |
| `GET /observability/usage/api-keys`, `/requests/in-flight` | N/A | the usage dashboard already aggregates per client key from the queue |
| `PATCH /credentials/fields` | N/A | per-credential metadata (priority, prefix, proxy) is advanced; auth JSON is not edited beyond `disabled` |
| `GET /credentials/download`, `POST /credentials` | N/A | token material never passes through the GUI |
| `GET/DELETE /routing/session-affinity`, `POST /requests/api-call`, `GET /server/server-id` | N/A | runtime debugging tools |
| `GET /plugins/store`, `POST /plugins/store/:id/install`, `DELETE /plugins/:id` | N/A | installing plugins downloads remote code; left to the upstream panel |
| `/oauth/siwc/*`, `/credentials/siwc/status` | N/A | see `--siwc-bind` |

## 3. config.yaml sections (`config.example.yaml`, v8)

| Section | Status | GUI |
| --- | --- | --- |
| `server.host/port` | [x] | Config section (key-preserving edit; a regression test proves provider sections survive) |
| `management.secret-key` | [x] | Config section (an existing bcrypt hash is kept unless a new secret is typed) |
| `management.allow-remote` | [x] | Config section (advanced) toggle |
| `access.api-keys` | [x] | Config section edits the first key; extra keys are kept |
| `routing.strategy/session-affinity/retry.request-retry` | [x] | Config section |
| `routing.retry.max-retry-credentials/max-retry-interval`, `routing.cooldown.disable-cooling`, `routing.force-model-prefix` | [x] | Config section (advanced) |
| `requests.proxy-url` | [x] | Config section (advanced) (empty deletes the key) |
| `api-keys.gemini/claude/codex/vertex/xai/meta/interactions` | [x] | API keys section: list (masked keys), add, remove |
| `api-keys.openai-compatibility` | [x] | API keys section: name, base-url, keys, models with aliases, excluded models, prefix, proxy, enable/disable |
| `oauth.auth-dir` | [x] | Config section |
| `oauth.model-alias.<channel>` | [x] | Config section (advanced) alias editor (`model=alias` per line) |
| `oauth.excluded-models.<channel>` | [x] | Config section (advanced) excluded-models editor |
| `observability.logs.debug/logging-to-file/request-log` | [x] | Config section (advanced) toggles |
| `observability.usage.usage-statistics-enabled` | [x] | Config section (advanced) toggle (Config section save always keeps it on for the dashboard) |
| `server.tls`, `kv-store`, `discovery`, `client`, `upstream`, `oauth.settings`, `oauth.providers`, `multimedia`, `models`, `plugins`, `observability.pprof` | [x] | raw YAML editor: validation, backup (10 kept) and restore |
| `credentials` (concurrency) | N/A | CLIProxyAPIHome mode only (still editable in the raw editor) |

## 4. README / EasyCLIProxyAPI features

| Feature | Status | GUI |
| --- | --- | --- |
| One-click start/stop/restart | [x] | Overview section |
| Graphical configuration | [x] | Config section, 7 and 8 |
| Tray integration | [x] | desktop app |
| Multiple accounts per provider, round-robin | [x] | Accounts section plus the Config section strategy |
| OpenAI-compatible upstreams (OpenRouter...) | [x] | API keys section |
| Usage statistics per provider | [x] | `/usage`: "Theo provider" ranking and a provider filter (local and cloud) |
| Quota signals and retry time (Codex, Antigravity, Gemini, Claude...) | [x] | `/usage` account cards; the cloud sanitizer accepts `nextRetryAfter` |
| Client setup: Codex CLI | [x] | Clients section (status now checks the configured port, not a hard-coded 8317) |
| Client setup: Claude Code | [x] | Clients section (`~/.claude/settings.json` env, other settings kept, backup) |
| Client setup: Gemini CLI | [x] | Clients section (`~/.gemini/.env`, backup) |
| Automatic updates | N/A | the GUI never downloads binaries; Tools section shows the latest version |

## Known limits
- The built-in YAML parser (`gui/yaml-lite.mjs`) rejects anchors/aliases, tags and multi-document
  files. If `config.yaml` uses them, the GUI refuses to write it (no data loss) and the file must be
  edited by hand. The user's current `config.yaml` parses fine.
- Only `openai-compatibility` groups have an upstream `disabled` flag. Other API-key groups can be
  removed and re-added, but not paused.
