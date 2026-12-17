import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFile, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createUsageStore } from "./usage-store.mjs";
import { createCloudSync } from "./cloud-sync.mjs";
import * as P from "./providers.mjs";
import * as Y from "./yaml-lite.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(process.env.CLIPROXY_ROOT || path.join(__dirname, ".."));
// The proxy release ships cli-proxy-api.exe on Windows and cli-proxy-api on macOS / Linux.
const IS_WINDOWS = process.platform === "win32";
const EXE_PATH = path.join(ROOT_DIR, IS_WINDOWS ? "cli-proxy-api.exe" : "cli-proxy-api");

// Makes a downloaded proxy binary runnable on macOS / Linux: archives may drop the exec bit, and
// macOS Gatekeeper refuses to run a browser-downloaded binary that still has the quarantine flag.
// Returns an error message, or "" when the binary can be started.
function prepareProxyExe() {
  if (!fs.existsSync(EXE_PATH)) return `Không tìm thấy ${EXE_PATH}`;
  if (IS_WINDOWS) return "";
  try {
    if ((fs.statSync(EXE_PATH).mode & 0o111) === 0) fs.chmodSync(EXE_PATH, 0o755);
  } catch (err) {
    return `Không cấp được quyền chạy cho ${EXE_PATH}: ${err.message}`;
  }
  if (process.platform === "darwin") {
    try {
      execFileSync("xattr", ["-d", "com.apple.quarantine", EXE_PATH], { stdio: "ignore" });
      addLog("GUI", "Đã gỡ cờ quarantine của macOS khỏi cli-proxy-api");
    } catch {
      // Not quarantined (xattr exits non-zero when the attribute is missing).
    }
  }
  return "";
}
const CONFIG_PATH = path.join(ROOT_DIR, "config.yaml");
const INDEX_PATH = path.join(__dirname, "index.html");
const USAGE_PATH = path.join(__dirname, "usage.html");
const STATIC_ASSETS = {
  "/theme.css": ["theme.css", "text/css; charset=utf-8"],
  "/shell.js": ["shell.js", "text/javascript; charset=utf-8"],
  "/tour.js": ["tour.js", "text/javascript; charset=utf-8"],
  "/quota.js": ["quota.js", "text/javascript; charset=utf-8"],
};
// Served with byte-range support so the video player can seek.
const MEDIA_ASSETS = {
  "/install-guide.mp4": ["install-guide.mp4", "video/mp4"],
  "/install-guide-poster.jpg": ["install-guide-poster.jpg", "image/jpeg"],
  "/install-guide-mac.mp4": ["install-guide-mac.mp4", "video/mp4"],
  "/install-guide-mac-poster.jpg": ["install-guide-mac-poster.jpg", "image/jpeg"],
  "/usage-guide.mp4": ["usage-guide.mp4", "video/mp4"],
  "/usage-guide-poster.jpg": ["usage-guide-poster.jpg", "image/jpeg"],
};

function sendMedia(req, res, file, type) {
  const full = path.join(__dirname, file);
  if (!fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: "not found" });
  const data = fs.readFileSync(full);
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
    if (start > end || start >= data.length) {
      res.writeHead(416, { "Content-Range": `bytes */${data.length}` });
      return res.end();
    }
    res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${data.length}`, "Content-Length": end - start + 1 });
    return res.end(req.method === "HEAD" ? undefined : data.subarray(start, end + 1));
  }
  res.writeHead(200, { ...head, "Content-Length": data.length });
  return res.end(req.method === "HEAD" ? undefined : data);
}
const GUI_PORT = Number(process.env.CLIPROXY_GUI_PORT || 8318);
// Bind address for the web dashboard. Set CLIPROXY_GUI_HOST=0.0.0.0 to view it from other
// devices on the LAN; a non-loopback bind requires CLIPROXY_GUI_TOKEN.
const GUI_HOST = process.env.CLIPROXY_GUI_HOST || "127.0.0.1";
const GUI_TOKEN = process.env.CLIPROXY_GUI_TOKEN || "";
// The proxy bcrypt-hashes management.secret-key inside config.yaml on startup, so the GUI cannot
// rely on it. Instead the proxy is launched with MANAGEMENT_PASSWORD set to this key.
const SESSION_MGMT_KEY =
  process.env.CLIPROXY_MANAGEMENT_KEY || process.env.MANAGEMENT_PASSWORD || crypto.randomBytes(24).toString("hex");
const USAGE_DATA_DIR = path.resolve(process.env.CLIPROXY_USAGE_DIR || path.join(ROOT_DIR, "usage-data"));
// Home directory whose client configs (~/.codex, ~/.claude, ~/.gemini) the setup helpers edit.
const CLIENT_HOME = path.resolve(process.env.CLIPROXY_CLIENT_HOME || os.homedir());
const GUI_SETTINGS_PATH = path.join(USAGE_DATA_DIR, "gui-settings.json");

let proxyProc = null;
let proxyStartedAt = null;
let loginProc = null;
let loginInfo = emptyLogin();
let loginPoll = null;
function emptyLogin() {
  return { running: false, provider: "", label: "", mode: "", via: "", state: "", url: "", deviceCode: "", startedAt: null, result: "", error: "" };
}

const MAX_LOGS = 400;
const logs = [];
function addLog(source, text) {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, "");
  for (const line of clean.split(/\r?\n/)) {
    if (!line.trim()) continue;
    logs.push({
      ts: new Date().toLocaleTimeString("vi-VN", { hour12: false }),
      source,
      text: line,
    });
    if (logs.length > MAX_LOGS) logs.shift();
  }
}

function expandHome(p) {
  if (!p) return path.join(os.homedir(), ".cli-proxy-api");
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  if (p === "~") return os.homedir();
  return path.isAbsolute(p) ? p : path.resolve(ROOT_DIR, p);
}

function readConfigText() {
  return fs.existsSync(CONFIG_PATH) ? fs.readFileSync(CONFIG_PATH, "utf8") : "";
}

// Parsed config.yaml, or null when it cannot be parsed by the built-in YAML reader.
function readConfigObject() {
  try {
    return Y.parse(readConfigText());
  } catch {
    return null;
  }
}

// Regex fallback used only when config.yaml contains YAML the built-in reader rejects.
function parseSimpleConfigRegex(raw) {
  const getMatch = (re) => {
    const m = raw.match(re);
    return m ? m[1].trim() : null;
  };
  const port = getMatch(/^\s*port:\s*(\d+)/m);
  const retry = getMatch(/^\s*request-retry:\s*(\d+)/m);
  const apiKeyMatch = raw.match(/api-keys:\s*\r?\n\s*-\s*"?([^"\r\n#]+)"?/m);
  return {
    host: getMatch(/^\s*host:\s*"?([^"\r\n#]*)"?/m) || "127.0.0.1",
    port: port ? Number(port) : 8317,
    apiKey: apiKeyMatch ? apiKeyMatch[1].trim() : "",
    strategy: getMatch(/^\s*strategy:\s*"?([^"\r\n#]+)"?/m) || "round-robin",
    sessionAffinity: getMatch(/^\s*session-affinity:\s*(true|false)/m) === "true",
    requestRetry: retry ? Number(retry) : 3,
    authDir: getMatch(/^\s*auth-dir:\s*"?([^"\r\n#]+)"?/m) || "~/.cli-proxy-api",
    managementSecret: getMatch(/^\s*secret-key:\s*"?([^"\r\n#]*)"?/m) || "",
  };
}

function parseSimpleConfig() {
  const raw = readConfigText();
  if (!raw) return P.basicConfigView({});
  const cfg = readConfigObject();
  return cfg ? P.basicConfigView(cfg) : parseSimpleConfigRegex(raw);
}

// Writes config.yaml after a backup. Never used to create sections it does not own.
function writeConfigText(text, why) {
  P.validateConfigText(text);
  const backup = P.backupFile(CONFIG_PATH);
  fs.writeFileSync(CONFIG_PATH, text, "utf8");
  addLog("GUI", `Đã lưu config.yaml (${why})` + (backup ? ` — bản sao lưu: ${path.basename(backup)}` : ""));
}

// Card 3: updates only the basic keys and keeps every other section (providers, comments...).
function saveSimpleConfig(next) {
  const current = readConfigText();
  if (current.trim()) {
    try {
      Y.parse(current);
    } catch (err) {
      throw new Error(`config.yaml có cú pháp GUI chưa đọc được (${err.message}). Hãy sửa bằng trình sửa YAML thô.`);
    }
  }
  const text = P.applyBasicConfig(current, next, (n) => crypto.randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n));
  writeConfigText(text, "cấu hình cơ bản");
  return parseSimpleConfig();
}

// ---------- Proxy management API (v8) ----------

// Calls the running proxy's management API. Resolves { ok, status, data, offline }.
async function mgmt(method, p, { body, json = true, form, timeoutMs = 10000 } = {}) {
  const key = managementKey();
  if (!key) return { ok: false, offline: true, status: 0, data: { error: "no_management_key" } };
  const port = parseSimpleConfig().port;
  const headers = { Authorization: `Bearer ${key}` };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = json ? "application/json" : "application/yaml";
    payload = json ? JSON.stringify(body) : String(body);
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v8/management${p}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = text;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      // keep text (YAML or log payload)
    }
    return { ok: res.ok, status: res.status, data, headers: res.headers };
  } catch (err) {
    return { ok: false, offline: true, status: 0, data: { error: err.message } };
  }
}

function mgmtError(r) {
  if (r.offline) return "Proxy chưa chạy hoặc chưa có khoá quản lý (hãy khởi động proxy bằng GUI).";
  const d = r.data && typeof r.data === "object" ? r.data : {};
  return `Proxy trả lỗi ${r.status}: ${d.message || d.error || String(r.data).slice(0, 200)}`;
}

// Sets (value !== undefined) or deletes a config path. Uses the management API when the proxy
// is reachable (it validates and hot-reloads), otherwise edits config.yaml in place.
async function writeConfigPath(pathArr, value, why) {
  const route = "/config/" + pathArr.map(encodeURIComponent).join("/");
  if (managementKey()) {
    const r = value === undefined ? await mgmt("DELETE", route) : await mgmt("PUT", route, { body: value });
    if (!r.offline) {
      if (r.ok || (value === undefined && r.status === 404)) {
        addLog("GUI", `Đã cập nhật ${pathArr.join(".")} qua API quản lý (${why})`);
        return { ok: true, via: "api" };
      }
      throw new Error(mgmtError(r));
    }
  }
  const current = readConfigText();
  const next = value === undefined ? Y.deleteIn(current, pathArr) : Y.setIn(current, pathArr, value);
  if (next !== current) writeConfigText(next, why);
  return { ok: true, via: "file" };
}

function authDirPath() {
  return expandHome(parseSimpleConfig().authDir);
}

// Reads credential files from the auth directory (used when the proxy is not reachable).
// Only display fields are extracted; token values never leave this function.
function listAccounts() {
  const dir = authDirPath();
  if (!fs.existsSync(dir)) return { dir, accounts: [] };
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json"));
  const accounts = files.map((file) => {
    const full = path.join(dir, file);
    const stat = fs.statSync(full);
    let parsed = {};
    try {
      parsed = JSON.parse(fs.readFileSync(full, "utf8"));
    } catch {
      // ignore malformed json
    }
    const prefixType = file.toLowerCase().split(/[-_.]/)[0];
    const type = String(parsed.type || parsed.provider || prefixType || "oauth");
    return {
      file,
      name: file,
      type,
      provider: type,
      label: P.providerLabel(type),
      email: parsed.email || parsed.user_email || parsed.account_email || parsed.client_email || parsed.label || "",
      plan: parsed.plan_type || parsed.plan || parsed.account_type || "",
      expired: parsed.expired || parsed.expires_at || "",
      disabled: Boolean(parsed.disabled),
      status: parsed.disabled ? "disabled" : "",
      statusMessage: "",
      updatedAt: stat.mtime.toISOString(),
      source: "file",
    };
  });
  accounts.sort((a, b) => a.label.localeCompare(b.label) || a.file.localeCompare(b.file));
  return { dir, accounts };
}

// Accounts with live status from the management API when available, else from files.
async function listAccountsLive() {
  const r = await mgmt("GET", "/credentials");
  if (!r.ok || !Array.isArray(r.data?.files)) return { live: false, ...listAccounts() };
  const accounts = r.data.files.map((f) => {
    const type = String(f.provider || f.type || "");
    const quota = f.quota && typeof f.quota === "object" ? f.quota : null;
    return {
      file: String(f.name || f.id || ""),
      name: String(f.name || f.id || ""),
      authIndex: f.auth_index ?? "",
      type,
      provider: type,
      label: P.providerLabel(type),
      email: String(f.email || f.account || f.label || ""),
      plan: String(f.account_type || f.plan_type || ""),
      disabled: Boolean(f.disabled),
      unavailable: Boolean(f.unavailable),
      status: String(f.status || ""),
      statusMessage: String(f.status_message || ""),
      nextRetryAfter: f.next_retry_after || "",
      quotaExceeded: Boolean(quota && quota.exceeded),
      quotaReason: quota ? String(quota.reason || "") : "",
      success: Number(f.success || 0),
      failed: Number(f.failed || 0),
      runtimeOnly: Boolean(f.runtime_only),
      quotaPluginId: String(f.quota_plugin_id || ""),
      supportsQuota: Boolean(f.supports_quota),
      updatedAt: f.updated_at || f.modtime || f.last_refresh || "",
      source: "api",
    };
  });
  accounts.sort((a, b) => a.label.localeCompare(b.label) || a.file.localeCompare(b.file));
  return { live: true, dir: authDirPath(), accounts };
}

function safeAuthFile(name) {
  const file = path.basename(String(name || ""));
  if (!file || file !== String(name) || !file.toLowerCase().endsWith(".json")) throw new Error("Tên file không hợp lệ.");
  const target = path.join(authDirPath(), file);
  return { file, target };
}

// Enable/disable: management API first, else flip the "disabled" field in the file.
async function setAccountDisabled(name, disabled) {
  const r = await mgmt("PATCH", "/credentials/status", { body: { name: String(name), disabled: Boolean(disabled) } });
  if (r.ok) return { ok: true, via: "api" };
  if (!r.offline) throw new Error(mgmtError(r));
  const { file, target } = safeAuthFile(name);
  if (!fs.existsSync(target)) throw new Error("Không tìm thấy file tài khoản.");
  const j = JSON.parse(fs.readFileSync(target, "utf8"));
  if (disabled) j.disabled = true;
  else delete j.disabled;
  fs.writeFileSync(target, JSON.stringify(j, null, 2), "utf8");
  addLog("GUI", `${disabled ? "Đã tắt" : "Đã bật"} tài khoản ${file}`);
  return { ok: true, via: "file" };
}

async function deleteAccount(name) {
  const r = await mgmt("DELETE", `/credentials?name=${encodeURIComponent(String(name))}`);
  if (r.ok) {
    addLog("GUI", `Đã xoá tài khoản: ${name}`);
    return { ok: true, via: "api" };
  }
  if (!r.offline && r.status !== 404) throw new Error(mgmtError(r));
  const { file, target } = safeAuthFile(name);
  if (!fs.existsSync(target)) throw new Error("Không tìm thấy file tài khoản.");
  fs.unlinkSync(target);
  addLog("GUI", `Đã xoá tài khoản: ${file}`);
  return { ok: true, via: "file" };
}

// Actions that need the running proxy: refresh token, verify, list models.
async function accountAction(action, name, model) {
  const q = `name=${encodeURIComponent(String(name))}`;
  let r;
  if (action === "refresh") r = await mgmt("POST", `/credentials/refresh?${q}`, { body: { name: String(name) }, timeoutMs: 60000 });
  else if (action === "verify") r = await mgmt("POST", `/credentials/verify?${q}${model ? `&model=${encodeURIComponent(model)}` : ""}`, { body: {}, timeoutMs: 90000 });
  else if (action === "models") r = await mgmt("GET", `/credentials/models?${q}`);
  else throw new Error("Thao tác không hỗ trợ");
  if (!r.ok) throw new Error(mgmtError(r));
  if (action === "models") {
    const list = Array.isArray(r.data?.models) ? r.data.models : [];
    return { ok: true, models: list.map((m) => (typeof m === "string" ? m : m.id || m.name)).filter(Boolean) };
  }
  const d = r.data && typeof r.data === "object" ? r.data : {};
  addLog("GUI", `${action === "refresh" ? "Làm mới token" : "Kiểm tra"} ${name}: ${d.status || "ok"}`);
  return { ok: true, result: { status: d.status || "ok", verified: d.verified, message: d.message || d.error || "" } };
}

// Codex CLI follows the proxy: through CLIProxy while it runs, its own ChatGPT login otherwise.
function syncCodexWithProxy(active) {
  try {
    if (P.setCodexProxyActive(CLIENT_HOME, active)) {
      addLog("GUI", active ? "Codex CLI: đi qua CLIProxy" : "Codex CLI: tạm dùng đăng nhập ChatGPT của Codex (proxy đã dừng)");
    }
  } catch (err) {
    addLog("GUI", `Không cập nhật được cấu hình Codex CLI: ${err.message}`);
  }
}

function startProxy() {
  if (proxyProc) return { ok: true, message: "Proxy đang chạy rồi." };
  const exeError = prepareProxyExe();
  if (exeError) return { ok: false, message: exeError };
  const args = ["--config", CONFIG_PATH];
  if (readGuiSettings().localModel) args.push("--local-model");
  const proc = spawn(EXE_PATH, args, {
    cwd: ROOT_DIR,
    windowsHide: true,
    env: { ...process.env, MANAGEMENT_PASSWORD: SESSION_MGMT_KEY },
  });
  proxyProc = proc;
  proxyStartedAt = new Date().toISOString();
  syncCodexWithProxy(true);
  if (!readGuiSettings().proxyEverStarted) writeGuiSettings({ proxyEverStarted: true });
  addLog("GUI", `Khởi động CLIProxyAPI (PID: ${proc.pid})`);

  proc.stdout.on("data", (d) => addLog("PROXY", d.toString()));
  proc.stderr.on("data", (d) => addLog("PROXY", d.toString()));
  proc.on("exit", (code, sig) => {
    addLog("GUI", `CLIProxyAPI đã dừng (code=${code}, signal=${sig || "none"})`);
    if (proxyProc === proc) {
      proxyProc = null;
      proxyStartedAt = null;
    }
    // A restart has already spawned the next proxy: keep Codex on it.
    if (!proxyProc) syncCodexWithProxy(false);
  });
  proc.on("error", (err) => {
    addLog("GUI", `Lỗi khởi chạy proxy: ${err.message}`);
  });
  return { ok: true, pid: proc.pid };
}

function stopProxy() {
  if (!proxyProc) return { ok: true, message: "Proxy hiện không chạy." };
  const pid = proxyProc.pid;
  try {
    proxyProc.kill();
  } catch {
    // ignore
  }
  proxyProc = null;
  proxyStartedAt = null;
  syncCodexWithProxy(false);
  addLog("GUI", `Đã gửi lệnh dừng CLIProxyAPI (PID: ${pid})`);
  return { ok: true };
}

// Starts an OAuth login for any provider. Prefers the running proxy's management API
// (is_webui: the proxy forwards the provider callback itself); otherwise spawns
// cli-proxy-api.exe with the provider's login flag.
async function startLogin({ provider = "codex", mode = "browser", loginProxy = "" } = {}) {
  const meta = P.OAUTH_PROVIDERS.find((p) => p.id === provider);
  if (!meta) return { ok: false, message: "Provider không hỗ trợ." };
  if (loginInfo.running) {
    return { ok: false, message: "Đang có tiến trình đăng nhập khác chạy. Hãy hoàn tất hoặc bấm Huỷ trước." };
  }
  let proxyUrl = "";
  try {
    proxyUrl = P.validateProxyUrl(loginProxy);
  } catch (err) {
    return { ok: false, message: err.message };
  }
  const effectiveMode = meta.device ? "device" : mode;

  if (managementKey()) {
    const body = { provider: meta.api, is_webui: true };
    if (proxyUrl) body.proxy_url = proxyUrl;
    const r = await mgmt("POST", "/oauth/auth-url", { body });
    if (r.ok && r.data && r.data.url) {
      loginInfo = {
        ...emptyLogin(),
        running: true,
        provider: meta.id,
        label: meta.label,
        mode: effectiveMode,
        via: "api",
        state: String(r.data.state || ""),
        url: String(r.data.url),
        deviceCode: String(r.data.user_code || ""),
        startedAt: new Date().toISOString(),
      };
      addLog("LOGIN", `Bắt đầu đăng nhập ${meta.label} qua API quản lý của proxy.`);
      startLoginPoll();
      return { ok: true, via: "api", url: loginInfo.url, deviceCode: loginInfo.deviceCode, openBrowser: effectiveMode === "browser" };
    }
    if (!r.offline) return { ok: false, message: mgmtError(r) };
  }

  const exeError = prepareProxyExe();
  if (exeError) return { ok: false, message: exeError };
  let args;
  try {
    args = P.buildLoginArgs({ provider: meta.id, mode: effectiveMode, configPath: CONFIG_PATH, loginProxy: proxyUrl });
  } catch (err) {
    return { ok: false, message: err.message };
  }
  const proc = spawn(EXE_PATH, args, { cwd: ROOT_DIR, windowsHide: true });
  loginProc = proc;
  loginInfo = {
    ...emptyLogin(),
    running: true,
    provider: meta.id,
    label: meta.label,
    mode: effectiveMode,
    via: "cli",
    startedAt: new Date().toISOString(),
  };
  addLog("LOGIN", `Bắt đầu đăng nhập ${meta.label} (${effectiveMode})...`);

  const handleOutput = (chunk) => {
    const str = chunk.toString();
    addLog("LOGIN", str);
    const { url, code } = P.parseLoginOutput(str);
    if (url && !loginInfo.url) loginInfo.url = url;
    if (code) loginInfo.deviceCode = code;
  };
  proc.stdout.on("data", handleOutput);
  proc.stderr.on("data", handleOutput);
  proc.on("exit", (code) => {
    addLog("LOGIN", `Tiến trình đăng nhập kết thúc (code=${code}).`);
    if (loginProc === proc) {
      loginProc = null;
      loginInfo.running = false;
      loginInfo.result = code === 0 ? "ok" : "error";
    }
  });
  proc.on("error", (err) => {
    addLog("LOGIN", `Lỗi đăng nhập: ${err.message}`);
    if (loginProc === proc) {
      loginProc = null;
      loginInfo.running = false;
      loginInfo.result = "error";
      loginInfo.error = err.message;
    }
  });
  return { ok: true, via: "cli" };
}

// Kept for older callers (desktop shortcuts): Codex login by mode.
function startCodexLogin(mode) {
  return startLogin({ provider: "codex", mode });
}

function stopLoginPoll() {
  if (loginPoll) clearInterval(loginPoll);
  loginPoll = null;
}

function startLoginPoll() {
  stopLoginPoll();
  const state = loginInfo.state;
  const deadline = Date.now() + 15 * 60 * 1000;
  loginPoll = setInterval(async () => {
    if (!loginInfo.running || loginInfo.state !== state) return stopLoginPoll();
    if (Date.now() > deadline) {
      addLog("LOGIN", "Hết thời gian chờ đăng nhập.");
      await cancelLogin();
      return;
    }
    const r = await mgmt("GET", `/oauth/status?state=${encodeURIComponent(state)}`);
    if (!loginInfo.running || loginInfo.state !== state) return;
    const st = r.ok ? String(r.data?.status || "") : r.offline ? "" : "error";
    if (st === "ok") {
      loginInfo.running = false;
      loginInfo.result = "ok";
      addLog("LOGIN", `Đăng nhập ${loginInfo.label} thành công.`);
      stopLoginPoll();
    } else if (st === "error") {
      loginInfo.running = false;
      loginInfo.result = "error";
      loginInfo.error = String(r.data?.error || r.data?.message || "lỗi không rõ");
      addLog("LOGIN", `Đăng nhập ${loginInfo.label} thất bại: ${loginInfo.error}`);
      stopLoginPoll();
    }
  }, 2000);
  loginPoll.unref?.();
}

async function cancelLogin() {
  stopLoginPoll();
  if (loginInfo.via === "api" && loginInfo.running && loginInfo.state) {
    await mgmt("DELETE", `/oauth/session?state=${encodeURIComponent(loginInfo.state)}`);
  }
  if (loginProc) {
    try {
      loginProc.kill();
    } catch {
      // ignore
    }
    loginProc = null;
  }
  const wasRunning = loginInfo.running;
  loginInfo = emptyLogin();
  if (wasRunning) addLog("LOGIN", "Đã huỷ tiến trình đăng nhập.");
  return { ok: true };
}

// Imports a Vertex service-account key. The key content is never logged; a CLI import uses a
// private temp file that is deleted right after the process exits.
async function importVertex({ contentBase64, prefix = "", location = "" }) {
  const sa = P.decodeUpload(contentBase64);
  const info = P.validateVertexKey(sa);
  const loc = String(location || "").trim();
  if (loc && !/^[a-z0-9-]{2,40}$/.test(loc)) throw new Error("Location không hợp lệ (ví dụ us-central1).");
  if (managementKey()) {
    const form = new FormData();
    form.append("file", new Blob([JSON.stringify(sa)], { type: "application/json" }), "service-account.json");
    if (loc) form.append("location", loc);
    const r = await mgmt("POST", "/oauth/import?provider=vertex", { form });
    if (r.ok) {
      addLog("GUI", `Đã nhập Vertex service account cho project ${info.projectId}`);
      return { ok: true, via: "api", projectId: info.projectId };
    }
    if (!r.offline) throw new Error(mgmtError(r));
  }
  const exeError = prepareProxyExe();
  if (exeError) throw new Error(exeError);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cliproxy-vertex-"));
  const tmpFile = path.join(tmpDir, "service-account.json");
  fs.writeFileSync(tmpFile, JSON.stringify(sa), { mode: 0o600 });
  const args = P.buildVertexImportArgs({ configPath: CONFIG_PATH, file: tmpFile, prefix });
  try {
    const code = await new Promise((resolve) => {
      const proc = spawn(EXE_PATH, args, { cwd: ROOT_DIR, windowsHide: true });
      proc.stdout.on("data", (d) => addLog("LOGIN", d.toString()));
      proc.stderr.on("data", (d) => addLog("LOGIN", d.toString()));
      proc.on("exit", resolve);
      proc.on("error", () => resolve(-1));
    });
    if (code !== 0) throw new Error(`Nhập Vertex thất bại (code=${code}), xem nhật ký.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  addLog("GUI", `Đã nhập Vertex service account cho project ${info.projectId}`);
  return { ok: true, via: "cli", projectId: info.projectId };
}

function clientKey() {
  const key = parseSimpleConfig().apiKey;
  if (!key) throw new Error("Chưa có API key trong config.yaml (mục Cấu hình).");
  return key;
}

function clientStatus() {
  const port = parseSimpleConfig().port;
  return {
    codex: P.codexCliStatus(CLIENT_HOME, port),
    claude: P.claudeCodeStatus(CLIENT_HOME, port),
    gemini: P.geminiCliStatus(CLIENT_HOME, port),
  };
}

function getCodexCliStatus() {
  return P.codexCliStatus(CLIENT_HOME, parseSimpleConfig().port);
}

function configureCodexCli(modelName) {
  return new Promise((resolve) => {
    const cfg = parseSimpleConfig();
    const codexDir = path.join(CLIENT_HOME, ".codex");
    const configToml = path.join(codexDir, "config.toml");
    const safeModel = String(modelName || "gpt-5-codex").trim().replace(/["\\\r\n]/g, "") || "gpt-5-codex";

    fs.mkdirSync(codexDir, { recursive: true });
    let existing = "";
    if (fs.existsSync(configToml)) {
      existing = fs.readFileSync(configToml, "utf8");
      const backupPath = P.backupFile(configToml);
      addLog("GUI", `Đã sao lưu config.toml cũ tại ${backupPath}`);
    }

    fs.writeFileSync(configToml, P.buildCodexConfig(existing, cfg.port, safeModel, IS_WINDOWS ? "" : cfg.apiKey), "utf8");
    addLog("GUI", `Đã ghi cấu hình Codex CLI tại ${configToml}`);
    if (!proxyProc) syncCodexWithProxy(false);
    if (process.env.CLIPROXY_SKIP_SETX === "1" || process.platform !== "win32") {
      const message = IS_WINDOWS ? "Đã cấu hình Codex CLI. Đặt biến CLIPROXY_API_KEY bằng API key ở mục Cấu hình." : "Đã cấu hình Codex CLI.";
      return resolve({ ok: true, configToml, message });
    }
    execFile("setx", ["CLIPROXY_API_KEY", cfg.apiKey], { windowsHide: true }, (err) => {
      if (err) {
        addLog("GUI", `Cảnh báo: không đặt được biến môi trường CLIPROXY_API_KEY (${err.message})`);
        resolve({ ok: true, warning: err.message, configToml });
      } else {
        addLog("GUI", `Đã đặt biến môi trường User CLIPROXY_API_KEY=${P.maskKey(cfg.apiKey)}`);
        resolve({ ok: true, configToml });
      }
    });
  });
}

function configureClient(client) {
  const port = parseSimpleConfig().port;
  const key = clientKey();
  let r;
  if (client === "claude") r = P.configureClaudeCode(CLIENT_HOME, port, key);
  else if (client === "gemini") r = P.configureGeminiCli(CLIENT_HOME, port, key);
  else throw new Error("Client không hỗ trợ");
  addLog("GUI", `Đã cấu hình ${client === "claude" ? "Claude Code" : "Gemini CLI"} tại ${r.file}` + (r.backup ? ` (sao lưu: ${path.basename(r.backup)})` : ""));
  return { ok: true, file: r.file, backup: r.backup };
}

// ---------- API-key providers (config.yaml api-keys) ----------

function apiKeyGroupsRaw(type) {
  const cfg = readConfigObject();
  if (!cfg) throw new Error("config.yaml có cú pháp GUI chưa đọc được; hãy dùng trình sửa YAML thô.");
  const list = Y.getIn(cfg, ["api-keys", type]);
  return Array.isArray(list) ? list : [];
}

async function addApiKeyGroup(type, input) {
  const group = P.buildApiKeyGroup(type, input || {});
  const list = apiKeyGroupsRaw(type);
  if (list.some((g) => g && g.name === group.name)) throw new Error(`Đã có nhóm tên "${group.name}" trong ${type}.`);
  await writeConfigPath(["api-keys", type], [...list, group], `thêm ${type}`);
  return { ok: true };
}

async function removeApiKeyGroup(type, index, name) {
  if (!P.API_KEY_TYPES.includes(type)) throw new Error("Loại provider không hợp lệ");
  const list = apiKeyGroupsRaw(type);
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= list.length || String(list[i]?.name ?? "") !== String(name ?? "")) {
    throw new Error("Nhóm không còn tồn tại (config đã thay đổi?). Hãy tải lại.");
  }
  const next = list.filter((_, k) => k !== i);
  await writeConfigPath(["api-keys", type], next.length ? next : undefined, `xoá ${type}`);
  return { ok: true };
}

async function toggleApiKeyGroup(type, index, name, disabled) {
  // Upstream only supports "disabled" on openai-compatibility groups.
  if (type !== "openai-compatibility") throw new Error("Chỉ nhóm OpenAI-compatible hỗ trợ bật/tắt; nhóm khác hãy xoá hoặc thêm lại.");
  const list = apiKeyGroupsRaw(type);
  const i = Number(index);
  if (!Number.isInteger(i) || !list[i] || String(list[i].name ?? "") !== String(name ?? "")) throw new Error("Nhóm không còn tồn tại.");
  const next = list.map((g, k) => {
    if (k !== i) return g;
    const copy = { ...g };
    if (disabled) copy.disabled = true;
    else delete copy.disabled;
    return copy;
  });
  await writeConfigPath(["api-keys", type], next, `${disabled ? "tắt" : "bật"} ${type}`);
  return { ok: true };
}

// ---------- GUI-only settings ----------

function readGuiSettings() {
  try {
    return JSON.parse(fs.readFileSync(GUI_SETTINGS_PATH, "utf8"));
  } catch {
    return {};
  }
}

function writeGuiSettings(next) {
  fs.mkdirSync(path.dirname(GUI_SETTINGS_PATH), { recursive: true });
  const cur = readGuiSettings();
  const out = { ...cur };
  // Whitelisted keys only.
  for (const k of ["localModel", "onboardingDismissed", "proxyEverStarted"]) {
    if (k in next) out[k] = Boolean(next[k]);
  }
  if (typeof next.testRequestOkAt === "string") out.testRequestOkAt = next.testRequestOkAt.slice(0, 40);
  fs.writeFileSync(GUI_SETTINGS_PATH, JSON.stringify(out, null, 2), "utf8");
  return out;
}

// Shows paths without the Windows user name (screenshots and shared logs stay anonymous).
function displayPath(p) {
  const home = os.homedir();
  const s = String(p || "");
  return home && s.toLowerCase().startsWith(home.toLowerCase()) ? (IS_WINDOWS ? "%USERPROFILE%" : "~") + s.slice(home.length) : s;
}

// Live state for the first-run onboarding wizard. Cheap: no management API calls except the
// account count when the proxy is reachable.
async function onboardingState() {
  const cfgText = readConfigText();
  const cfgObj = readConfigObject();
  const cfg = parseSimpleConfig();
  const gs = readGuiSettings();
  const live = managementKey() ? await listAccountsLive() : { live: false, ...listAccounts() };
  const clients = clientStatus();
  const usage = usageStore.status();
  const cloud = cloudSync.status();
  return {
    exe: { found: fs.existsSync(EXE_PATH), dir: displayPath(ROOT_DIR), file: path.basename(EXE_PATH) },
    config: { exists: Boolean(cfgText), parses: Boolean(cfgObj), hasApiKey: Boolean(cfg.apiKey), path: displayPath(CONFIG_PATH) },
    accounts: { count: live.accounts.length, live: live.live },
    proxy: { running: Boolean(proxyProc), everStarted: Boolean(gs.proxyEverStarted || proxyProc), port: cfg.port },
    clients: { codex: clients.codex.configuredForProxy, claude: clients.claude.configured, gemini: clients.gemini.configured },
    testRequest: { done: Boolean(gs.testRequestOkAt), at: gs.testRequestOkAt || "" },
    usage: { records: Number(usage.storedRecords || 0) },
    cloud: { enabled: Boolean(cloud.enabled) },
    endpoint: `http://127.0.0.1:${cfg.port}/v1`,
    apiKeyMasked: P.maskKey(cfg.apiKey),
    dismissed: Boolean(gs.onboardingDismissed),
  };
}

// Sends one minimal chat request through the local proxy with the client API key, using the
// requested model when it is listed, else the first listed model. The key is never returned.
async function sendTestRequest(requested) {
  const cfg = parseSimpleConfig();
  if (!cfg.apiKey) throw new Error("Chưa có API key client trong config.yaml.");
  const list = await fetchModels();
  if (!list.ok) throw new Error("Proxy chưa chạy hoặc chưa sẵn sàng — hãy bật proxy trước.");
  if (!list.models.length) throw new Error("Proxy chưa có model nào — hãy thêm ít nhất 1 tài khoản.");
  const model = list.models.includes(requested) ? requested : list.models[0];
  const started = Date.now();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.port}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with exactly one word: OK" }], max_tokens: 16, stream: false }),
      signal: AbortSignal.timeout(120000),
    });
  } catch (err) {
    throw new Error(`Không gửi được request thử: ${err.message}`);
  }
  const text = await res.text();
  const scrub = (s) => String(s || "").split(cfg.apiKey).join("***").slice(0, 300);
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    // non-JSON error body
  }
  const latencyMs = Date.now() - started;
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || text;
    addLog("GUI", `Request thử (${model}) lỗi HTTP ${res.status}`);
    throw new Error(`Proxy trả lỗi ${res.status} với model ${model}: ${scrub(typeof msg === "string" ? msg : JSON.stringify(msg))}`);
  }
  const u = data.usage || {};
  const usage = {
    in: Number(u.prompt_tokens || u.input_tokens || 0),
    out: Number(u.completion_tokens || u.output_tokens || 0),
    total: Number(u.total_tokens || 0) || Number(u.prompt_tokens || 0) + Number(u.completion_tokens || 0),
  };
  const reply = scrub(data.choices?.[0]?.message?.content ?? "").slice(0, 200);
  writeGuiSettings({ testRequestOkAt: new Date().toISOString() });
  addLog("GUI", `Request thử thành công: ${model}, ${usage.total} token, ${latencyMs} ms`);
  // Pull the new usage record into the dashboard right away (best effort).
  setTimeout(() => usageStore.poll().catch(() => {}), 1000).unref?.();
  return { ok: true, model, status: res.status, latencyMs, usage, reply };
}

function fetchModels() {
  return new Promise((resolve) => {
    const cfg = parseSimpleConfig();
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: cfg.port,
        path: "/v1/models",
        method: "GET",
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        timeout: 4000,
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            const models = Array.isArray(parsed.data) ? parsed.data.map((m) => m.id) : [];
            resolve({ ok: res.statusCode === 200, status: res.statusCode, models });
          } catch {
            resolve({ ok: false, status: res.statusCode, error: body.slice(0, 300) });
          }
        });
      }
    );
    req.on("error", (err) => resolve({ ok: false, error: err.message }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "Hết thời gian kết nối tới proxy." });
    });
    req.end();
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 1024 * 1024) {
        reject(new Error("Body quá lớn"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

// Returns the key used for the proxy management API, or "" when none is usable.
function managementKey() {
  if (proxyProc || process.env.CLIPROXY_MANAGEMENT_KEY || process.env.MANAGEMENT_PASSWORD) return SESSION_MGMT_KEY;
  const secret = parseSimpleConfig().managementSecret;
  // A bcrypt hash ("$2a$...") cannot be used as a key.
  return secret && !secret.startsWith("$2") ? secret : "";
}

const usageStore = createUsageStore({
  dataDir: USAGE_DATA_DIR,
  getConfig: () => ({ port: parseSimpleConfig().port, managementKey: managementKey() }),
  log: (msg) => addLog("USAGE", msg),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits briefly after a start so a proxy that exits immediately is reported as a failure.
async function settleStart(result) {
  if (!result.ok) return result;
  await sleep(800);
  if (!proxyProc) return { ok: false, message: "Proxy dừng ngay sau khi khởi động (xem nhật ký)." };
  return { ok: true, message: result.message || `Proxy đang chạy (PID ${proxyProc.pid}).` };
}

// Remote control from the cloud dashboard (opt-in, allowlisted in cloud-sync.mjs): only these
// three actions exist, mapped onto the same functions as the local buttons.
const proxyControl = {
  start: async () => {
    addLog("CLOUD", "Lệnh từ xa: bật proxy");
    return settleStart(startProxy());
  },
  stop: async () => {
    addLog("CLOUD", "Lệnh từ xa: tắt proxy");
    const r = stopProxy();
    return { ok: r.ok, message: r.message || "Đã dừng proxy." };
  },
  restart: async () => {
    addLog("CLOUD", "Lệnh từ xa: khởi động lại proxy");
    stopProxy();
    await sleep(400);
    return settleStart(startProxy());
  },
  isRunning: () => Boolean(proxyProc),
};

const cloudSync = createCloudSync({
  dataDir: USAGE_DATA_DIR,
  usageStore,
  proxyControl,
  getHeartbeat: () => {
    const st = usageStore.status();
    return {
      proxyRunning: Boolean(proxyProc) || Boolean(st.lastOkAt && Date.now() - st.lastOkAt < 15000),
      collectorOk: Boolean(st.lastOkAt && Date.now() - st.lastOkAt < 15000),
      lastError: st.lastError,
    };
  },
  log: (msg) => addLog("CLOUD", msg),
});

// DNS-rebinding guard: without CLIPROXY_GUI_TOKEN the GUI only listens on loopback, so a
// legitimate request always carries a loopback Host. A rebound attacker domain does not.
function isTrustedHost(req) {
  if (GUI_TOKEN) return true; // every request is already token-authenticated
  let hostname = "";
  try {
    hostname = new URL(`http://${req.headers.host || ""}`).hostname;
  } catch {
    return false;
  }
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

// Settings endpoints that redirect data off the machine must not be callable cross-site:
// require a JSON content type (forces a CORS preflight) and a same-origin Origin when present.
function isSameOriginJson(req) {
  if (!isTrustedHost(req)) return false;
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) return false;
  const sfs = req.headers["sec-fetch-site"];
  if (sfs && sfs !== "same-origin" && sfs !== "none") return false;
  const origin = req.headers.origin;
  return !origin || origin === `http://${req.headers.host}`;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// When GUI_TOKEN is set, every request must carry it (query ?token=, X-GUI-Token header or cookie).
function isAuthorized(req, url) {
  if (!GUI_TOKEN) return true;
  const provided = url.searchParams.get("token") || req.headers["x-gui-token"] || parseCookies(req).gui_token || "";
  return provided === GUI_TOKEN;
}

function sendHtml(res, file, url) {
  const headers = { "Content-Type": "text/html; charset=utf-8" };
  if (GUI_TOKEN && url.searchParams.get("token")) {
    headers["Set-Cookie"] = `gui_token=${encodeURIComponent(GUI_TOKEN)}; Path=/; HttpOnly; SameSite=Strict`;
  }
  res.writeHead(200, headers);
  res.end(fs.readFileSync(file, "utf8"));
}

function isLoopbackHost(req) {
  try {
    const h = new URL(`http://${req.headers.host || ""}`).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
  } catch {
    return false;
  }
}

async function handleCloudLinkCallback(req, res, url) {
  if (!isLoopbackHost(req)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden");
  }
  const result = await cloudSync.completeLink({
    state: url.searchParams.get("state") || "",
    code: url.searchParams.get("code") || "",
    error: url.searchParams.get("error") || "",
  });
  if (result.ok) addLog("CLOUD", `Đã liên kết máy này với tài khoản cloud ${result.account}.`);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const title = result.ok ? "Đã liên kết thành công" : "Chưa liên kết được";
  const body = result.ok
    ? `Máy này sẽ đồng bộ usage vào tài khoản <b>${esc(result.account)}</b>. Bạn có thể đóng tab này và quay lại ứng dụng.<br><br><a href="${esc(result.url)}/usage">Mở dashboard cloud</a>`
    : esc(result.message);
  res.writeHead(result.ok ? 200 : 400, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "Referrer-Policy": "no-referrer",
  });
  return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CLIProxy — ${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#030014;color:#e5e7eb;font:15px/1.6 system-ui,sans-serif;padding:24px}
.card{max-width:440px;padding:28px;border-radius:16px;background:rgba(15,11,36,.8);border:1px solid rgba(192,132,252,.3)}h1{margin:0 0 10px;font-size:20px}a{color:#c084fc}</style></head>
<body><div class="card"><h1>${result.ok ? "✅" : "⚠️"} ${esc(title)}</h1><p>${body}</p></div></body></html>`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${GUI_PORT}`);

  try {
    // The browser returns here from the cloud after "Đăng nhập để đồng bộ". It cannot carry the
    // GUI token (it comes from the cloud page), so it is authenticated by the one-time link state
    // instead, and only answered on a loopback Host.
    if (req.method === "GET" && url.pathname === "/cloud-link/callback") {
      return handleCloudLinkCallback(req, res, url);
    }

    if (!isAuthorized(req, url)) {
      res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Unauthorized: thêm ?token=<CLIPROXY_GUI_TOKEN> vào URL.");
    }

    // Guard the whole local API (proxy control, config, accounts, cloud sync) against DNS
    // rebinding and cross-site form posts: loopback Host only, and POSTs must be same-origin JSON.
    if (url.pathname.startsWith("/api/")) {
      if (!isTrustedHost(req)) {
        return sendJson(res, 403, { ok: false, message: "Yêu cầu bị từ chối (Host không hợp lệ)." });
      }
      if (req.method !== "GET" && !isSameOriginJson(req)) {
        return sendJson(res, 403, { ok: false, message: "Yêu cầu bị từ chối (khác nguồn gốc)." });
      }
    }

    if (req.method === "GET" && url.pathname === "/") {
      return sendHtml(res, INDEX_PATH, url);
    }

    if (req.method === "GET" && url.pathname === "/usage") {
      return sendHtml(res, USAGE_PATH, url);
    }

    if ((req.method === "GET" || req.method === "HEAD") && MEDIA_ASSETS[url.pathname]) {
      return sendMedia(req, res, ...MEDIA_ASSETS[url.pathname]);
    }

    if (req.method === "GET" && STATIC_ASSETS[url.pathname]) {
      const [file, type] = STATIC_ASSETS[url.pathname];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(path.join(__dirname, file)));
    }

    if (req.method === "GET" && url.pathname === "/api/usage/summary") {
      return sendJson(res, 200, usageStore.summary(url.searchParams.get("range") || "24h", url.searchParams.get("provider") || ""));
    }

    if (req.method === "GET" && url.pathname === "/api/usage/credentials") {
      return sendJson(res, 200, await usageStore.credentials());
    }

    if (req.method === "GET" && url.pathname === "/api/usage/export.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="cliproxy-usage-${new Date().toISOString().slice(0, 10)}.csv"`,
      });
      return res.end(usageStore.exportCsv());
    }

    if (req.method === "POST" && url.pathname === "/api/usage/clear") {
      usageStore.clear();
      addLog("USAGE", "Đã xoá toàn bộ lịch sử usage.");
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/api/usage/poll") {
      await usageStore.poll();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/cloud-sync") {
      if (!isTrustedHost(req)) return sendJson(res, 403, { ok: false, message: "Yêu cầu bị từ chối (Host không hợp lệ)." });
      return sendJson(res, 200, cloudSync.status());
    }

    if (req.method === "POST" && url.pathname === "/api/cloud-sync/link/start") {
      let body = {};
      try {
        body = (await readJsonBody(req)) || {};
      } catch {
        return sendJson(res, 400, { ok: false, message: "Dữ liệu gửi lên không phải JSON hợp lệ." });
      }
      const result = cloudSync.beginLink({
        url: typeof body.url === "string" ? body.url : "",
        callbackBase: `http://127.0.0.1:${GUI_PORT}`,
        deviceName: os.hostname(),
      });
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === "POST" && url.pathname === "/api/cloud-sync/unlink") {
      return sendJson(res, 200, cloudSync.unlink());
    }

    if (req.method === "POST" && (url.pathname === "/api/cloud-sync" || url.pathname === "/api/cloud-sync/test")) {
      if (!isSameOriginJson(req)) {
        return sendJson(res, 403, { ok: false, message: "Yêu cầu bị từ chối (khác nguồn gốc)." });
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { ok: false, message: "Dữ liệu gửi lên không phải JSON hợp lệ." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, message: "Dữ liệu gửi lên không hợp lệ." });
      }
      if (url.pathname === "/api/cloud-sync/test") return sendJson(res, 200, await cloudSync.test(body));
      const result = cloudSync.saveSettings(body);
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      const cfg = parseSimpleConfig();
      const { dir, accounts } = listAccounts();
      return sendJson(res, 200, {
        proxy: {
          running: Boolean(proxyProc),
          pid: proxyProc ? proxyProc.pid : null,
          startedAt: proxyStartedAt,
          port: cfg.port,
        },
        managementAvailable: Boolean(managementKey()),
        login: loginInfo,
        config: cfg,
        authDirResolved: displayPath(dir),
        accounts,
        codexCli: { ...getCodexCliStatus(), configToml: displayPath(getCodexCliStatus().configToml) },
        clients: Object.fromEntries(Object.entries(clientStatus()).map(([k, v]) => [k, { ...v, file: displayPath(v.file), configToml: v.configToml && displayPath(v.configToml) }])),
        guiSettings: readGuiSettings(),
        logs,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/proxy/start") {
      return sendJson(res, 200, startProxy());
    }

    if (req.method === "POST" && url.pathname === "/api/proxy/stop") {
      return sendJson(res, 200, stopProxy());
    }

    if (req.method === "POST" && url.pathname === "/api/proxy/restart") {
      stopProxy();
      setTimeout(() => startProxy(), 400);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/providers") {
      return sendJson(res, 200, {
        oauth: P.OAUTH_PROVIDERS.map(({ id, label, device, deviceFlag }) => ({ id, label, device: Boolean(device), hasDevice: Boolean(deviceFlag || device) })),
        apiKeyTypes: P.API_KEY_TYPES.map((id) => ({ id, label: P.providerLabel(id) })),
        channels: P.OAUTH_CHANNELS,
      });
    }

    // Every remaining POST carries a JSON object body; handlers report bad input as 400.
    let body = {};
    if (req.method === "POST") {
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { ok: false, message: "Dữ liệu gửi lên không phải JSON hợp lệ." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, message: "Dữ liệu gửi lên không hợp lệ." });
      }
    }
    const handle = async (fn) => {
      try {
        return sendJson(res, 200, await fn());
      } catch (err) {
        return sendJson(res, 400, { ok: false, message: err.message });
      }
    };

    if (req.method === "POST" && url.pathname === "/api/login/start") {
      return handle(() => startLogin({ provider: body.provider || "codex", mode: body.mode || "browser", loginProxy: body.loginProxy || "" }));
    }

    if (req.method === "POST" && url.pathname === "/api/login/cancel") {
      return handle(() => cancelLogin());
    }

    if (req.method === "GET" && url.pathname === "/api/accounts") {
      const acc = await listAccountsLive();
      return sendJson(res, 200, { ...acc, dir: displayPath(acc.dir) });
    }

    if (req.method === "POST" && url.pathname === "/api/accounts/delete") {
      return handle(() => deleteAccount(body.name || body.file));
    }

    if (req.method === "POST" && url.pathname === "/api/accounts/status") {
      return handle(() => setAccountDisabled(body.name, Boolean(body.disabled)));
    }

    if (req.method === "POST" && url.pathname === "/api/accounts/action") {
      return handle(() => accountAction(String(body.action || ""), String(body.name || ""), String(body.model || "").trim()));
    }

    if (req.method === "POST" && url.pathname === "/api/vertex/import") {
      return handle(() => importVertex(body));
    }

    if (req.method === "POST" && url.pathname === "/api/config/save") {
      return handle(() => ({ ok: true, config: saveSimpleConfig(body) }));
    }

    if (req.method === "GET" && url.pathname === "/api/apikeys") {
      const cfg = readConfigObject();
      return sendJson(res, 200, {
        ok: Boolean(cfg),
        message: cfg ? "" : "config.yaml có cú pháp GUI chưa đọc được.",
        providers: cfg ? P.apiKeyProvidersView(cfg) : [],
      });
    }

    if (req.method === "POST" && url.pathname === "/api/apikeys/add") {
      return handle(() => addApiKeyGroup(String(body.type || ""), body));
    }

    if (req.method === "POST" && url.pathname === "/api/apikeys/remove") {
      return handle(() => removeApiKeyGroup(String(body.type || ""), body.index, body.name));
    }

    if (req.method === "POST" && url.pathname === "/api/apikeys/toggle") {
      return handle(() => toggleApiKeyGroup(String(body.type || ""), body.index, body.name, Boolean(body.disabled)));
    }

    if (req.method === "GET" && url.pathname === "/api/settings") {
      const cfg = readConfigObject();
      return sendJson(res, 200, { ok: Boolean(cfg), settings: cfg ? P.settingsView(cfg) : null, gui: readGuiSettings() });
    }

    if (req.method === "POST" && url.pathname === "/api/settings") {
      return handle(async () => {
        if (body.id === "localModel") return { ok: true, gui: writeGuiSettings({ localModel: Boolean(body.value) }) };
        const [p, value] = P.settingChange(String(body.id || ""), body.value);
        const r = await writeConfigPath(p, value, p.join("."));
        return { ok: true, via: r.via };
      });
    }

    if (req.method === "GET" && url.pathname === "/api/config/raw") {
      return sendJson(res, 200, { text: readConfigText(), path: displayPath(CONFIG_PATH), backups: P.listBackups(CONFIG_PATH) });
    }

    if (req.method === "POST" && url.pathname === "/api/config/validate") {
      return handle(() => {
        const cfg = P.validateConfigText(String(body.text ?? ""));
        return { ok: true, message: `Cú pháp hợp lệ (${Object.keys(cfg).length} mục cấp cao nhất).` };
      });
    }

    if (req.method === "POST" && (url.pathname === "/api/config/raw" || url.pathname === "/api/config/restore")) {
      return handle(async () => {
        let text;
        if (url.pathname === "/api/config/restore") {
          const name = path.basename(String(body.name || ""));
          if (!name.startsWith(path.basename(CONFIG_PATH) + ".bak-")) throw new Error("Bản sao lưu không hợp lệ.");
          const file = path.join(path.dirname(CONFIG_PATH), name);
          if (!fs.existsSync(file)) throw new Error("Không tìm thấy bản sao lưu.");
          text = fs.readFileSync(file, "utf8");
        } else {
          text = String(body.text ?? "");
        }
        P.validateConfigText(text);
        if (managementKey()) {
          const backup = P.backupFile(CONFIG_PATH);
          const r = await mgmt("PUT", "/config.yaml", { body: text, json: false });
          if (r.ok) {
            addLog("GUI", "Đã lưu config.yaml qua API quản lý" + (backup ? ` — bản sao lưu: ${path.basename(backup)}` : ""));
            return { ok: true, via: "api" };
          }
          if (!r.offline) throw new Error(mgmtError(r));
        }
        writeConfigText(text, url.pathname.endsWith("restore") ? "khôi phục bản sao lưu" : "trình sửa YAML");
        return { ok: true, via: "file" };
      });
    }

    if (req.method === "POST" && url.pathname === "/api/clients/configure") {
      const client = String(body.client || "");
      if (client === "codex") return handle(() => configureCodexCli(body.model));
      return handle(() => configureClient(client));
    }

    if (req.method === "POST" && url.pathname === "/api/codex-cli/configure") {
      return handle(() => configureCodexCli(body.model));
    }

    if (req.method === "GET" && url.pathname === "/api/onboarding") {
      return sendJson(res, 200, await onboardingState());
    }

    if (req.method === "POST" && url.pathname === "/api/onboarding") {
      return handle(() => ({ ok: true, dismissed: writeGuiSettings({ onboardingDismissed: Boolean(body.dismissed) }).onboardingDismissed }));
    }

    if (req.method === "POST" && url.pathname === "/api/test-request") {
      return handle(() => sendTestRequest(String(body.model || "")));
    }

    if (req.method === "GET" && url.pathname === "/api/models") {
      const result = await fetchModels();
      return sendJson(res, 200, result);
    }

    // Read-only proxy tools (management API; the proxy must be running).
    if (url.pathname.startsWith("/api/tools/")) {
      const tool = url.pathname.slice("/api/tools/".length);
      const q = url.searchParams;
      const routes = {
        "GET logs": () => `/observability/logs?limit=${Math.min(1000, Number(q.get("limit")) || 300)}`,
        "GET error-logs": () => "/observability/logs/errors",
        "GET error-log": () => `/observability/logs/errors/${encodeURIComponent(path.basename(q.get("name") || ""))}`,
        "GET model-defs": () => {
          const ch = String(q.get("channel") || "");
          if (!/^[a-z0-9_-]{1,40}$/.test(ch)) throw new Error("Channel không hợp lệ");
          return `/routing/model-definitions/${ch}`;
        },
        "POST models-refresh": () => "/models/refresh",
        "POST cooldown-reset": () => "/routing/cooldown/reset",
        "GET plugins": () => "/plugins",
        "GET plugin-quota": () => `/plugins/${encodeURIComponent(String(q.get("id") || ""))}/quota?auth_index=${encodeURIComponent(String(q.get("auth_index") || ""))}`,
        "GET version": () => "/server/latest-version",
      };
      const fn = routes[`${req.method} ${tool}`];
      if (!fn) return sendJson(res, 404, { ok: false, message: "Không có công cụ này." });
      return handle(async () => {
        const r = await mgmt(req.method, fn(), req.method === "POST" ? { body: {}, timeoutMs: 60000 } : {});
        if (!r.ok) throw new Error(mgmtError(r));
        const data = typeof r.data === "string" ? r.data.slice(0, 200000) : r.data;
        if (tool === "cooldown-reset" || tool === "models-refresh") addLog("GUI", `Đã chạy công cụ: ${tool}`);
        return { ok: true, data };
      });
    }

    if (req.method === "POST" && url.pathname === "/api/logs/clear") {
      logs.length = 0;
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

function isLoopback(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

let started = false;

// Starts the GUI HTTP server and the usage collector. Resolves with the dashboard URL.
// Rejects with the listen error (e.g. EADDRINUSE when another instance is already running).
// First run on a fresh install: write a starter config.yaml with random credentials.
function ensureConfig() {
  if (fs.existsSync(CONFIG_PATH) || !fs.existsSync(ROOT_DIR)) return;
  saveSimpleConfig({});
  addLog("GUI", `Đã tạo config.yaml mới tại ${CONFIG_PATH} (API key và mật khẩu quản lý ngẫu nhiên)`);
}

export function startGuiServer() {
  return new Promise((resolve, reject) => {
    if (started) return resolve(`http://127.0.0.1:${GUI_PORT}`);
    if (!isLoopback(GUI_HOST) && !GUI_TOKEN) {
      return reject(new Error("CLIPROXY_GUI_HOST không phải loopback: cần đặt CLIPROXY_GUI_TOKEN để bảo vệ dashboard."));
    }
    server.once("error", reject);
    server.listen(GUI_PORT, GUI_HOST, () => {
      started = true;
      server.off("error", reject);
      try {
        ensureConfig();
      } catch (err) {
        addLog("GUI", `Không tạo được config.yaml: ${err.message}`);
      }
      // The proxy is a child of this server, so none runs yet: undo a Codex switch left behind
      // by an app that was killed without stopping its proxy.
      if (!proxyProc) syncCodexWithProxy(false);
      usageStore.start();
      cloudSync.start();
      addLog("GUI", `Bảng điều khiển đang chạy tại http://${GUI_HOST}:${GUI_PORT}`);
      console.log(`CLIProxyAPI GUI running at http://${GUI_HOST}:${GUI_PORT} (usage: /usage)`);
      resolve(`http://127.0.0.1:${GUI_PORT}`);
    });
  });
}

export function stopGuiServer() {
  usageStore.stop();
  cloudSync.stop();
  stopProxy();
  cancelLogin().catch(() => {});
  server.close();
}

export const guiPort = GUI_PORT;
export const guiToken = GUI_TOKEN;

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const cleanup = () => {
    stopGuiServer();
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
  startGuiServer().catch((err) => {
    console.error(`Không khởi động được GUI: ${err.message}`);
    process.exit(1);
  });
}
