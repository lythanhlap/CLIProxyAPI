# Getting started with the CLIProxy GUI

The GUI opens a **setup wizard** on first run, when there are no accounts yet or the proxy has never been started. Reopen it any time from **Hướng dẫn** in the sidebar.

The Vietnamese guide [ONBOARDING_VI.md](ONBOARDING_VI.md) has the full walkthrough with screenshots. The screenshots use synthetic data.

![Setup wizard](docs/img/wizard-1-exe.png)

## How the wizard works

- Every step has a live check. The GUI polls the existing local APIs every 3 seconds and turns the check green on its own.
- **"Không tự mở lại"** ("don't open automatically again") is saved in two places: the browser's `localStorage` and `usage-data/gui-settings.json`.

## The eight steps

| # | Step | Turns green when |
| --- | --- | --- |
| 1 | Find `cli-proxy-api.exe` | the exe is next to the GUI. If it is missing, the wizard links to the releases page |
| 2 | `config.yaml` ready | the config parses and has a client API key. It is generated on first run |
| 3 | Add the first account | at least one OAuth account or API-key provider exists. The provider picker is built into the step |
| 4 | Start the proxy | the proxy was started from the GUI |
| 5 | Connect a client | Codex CLI, Claude Code or Gemini CLI points at the proxy, or the endpoint/API key was copied |
| 6 | Send a test request | `POST /api/test-request` succeeded (see below) |
| 7 | View usage | the usage page was opened |
| 8 | Cloud sync (optional) | cloud sync is enabled |

## Test request endpoint

`POST /api/test-request` (JSON body `{ "model"?: string }`):

- It has the same guards as every other control endpoint:
  - a loopback `Host`;
  - JSON content type;
  - a same-origin `Sec-Fetch-Site`/`Origin`.
- It lists `/v1/models` on the local proxy and picks the requested model if listed, otherwise the first one.
- It sends one chat completion with `max_tokens: 16` and the client API key.
- It returns `{ model, latencyMs, usage: { in, out, total }, reply }`.
- The API key is never part of the response or the GUI log. Upstream error text is scrubbed of the key.

`GET /api/onboarding` returns the live state for the wizard. Paths inside the user profile are shown as `%USERPROFILE%\...`. `POST /api/onboarding {dismissed}` stores the dismissed flag.

## Empty states

- No accounts: the accounts table links to wizard step 3.
- No usage data: the usage page shows **Gửi request thử**, which opens `/#guide-6` (wizard step 6).
