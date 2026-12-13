import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createUsageStore } from "./usage-store.mjs";
import { createCloudSync } from "./cloud-sync.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(process.env.CLIPROXY_ROOT || path.join(__dirname, ".."));
const EXE_PATH = path.join(ROOT_DIR, "cli-proxy-api.exe");
const CONFIG_PATH = path.join(ROOT_DIR, "config.yaml");
const INDEX_PATH = path.join(__dirname, "index.html");
const USAGE_PATH = path.join(__dirname, "usage.html");
const STATIC_ASSETS = {
  "/theme.css": ["theme.css", "text/css; charset=utf-8"],
  "/shell.js": ["shell.js", "text/javascript; charset=utf-8"],
};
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

let proxyProc = null;
let proxyStartedAt = null;
let loginProc = null;
let loginInfo = { running: false, mode: "", url: "", deviceCode: "", startedAt: null };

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

function parseSimpleConfig() {
  const defaults = {
    host: "127.0.0.1",
    port: 8317,
    apiKey: "",
    strategy: "round-robin",
    sessionAffinity: false,
    requestRetry: 3,
    authDir: "~/.cli-proxy-api",
    managementSecret: "",
  };
  if (!fs.existsSync(CONFIG_PATH)) return defaults;
  const raw = fs.readFileSync(CONFIG_PATH, "utf8");

  const getMatch = (re) => {
    const m = raw.match(re);
    return m ? m[1].trim() : null;
  };

  const host = getMatch(/^\s*host:\s*"?([^"\r\n#]*)"?/m);
  const port = getMatch(/^\s*port:\s*(\d+)/m);
  const strategy = getMatch(/^\s*strategy:\s*"?([^"\r\n#]+)"?/m);
  const sessionAffinity = getMatch(/^\s*session-affinity:\s*(true|false)/m);
  const requestRetry = getMatch(/^\s*request-retry:\s*(\d+)/m);
  const authDir = getMatch(/^\s*auth-dir:\s*"?([^"\r\n#]+)"?/m);
  const managementSecret = getMatch(/^\s*secret-key:\s*"?([^"\r\n#]*)"?/m);
  const apiKeyMatch = raw.match(/api-keys:\s*\r?\n\s*-\s*"?([^"\r\n#]+)"?/m);

  return {
    host: host !== null && host !== "" ? host : defaults.host,
    port: port ? Number(port) : defaults.port,
    apiKey: apiKeyMatch ? apiKeyMatch[1].trim() : defaults.apiKey,
    strategy: strategy || defaults.strategy,
    sessionAffinity: sessionAffinity ? sessionAffinity === "true" : defaults.sessionAffinity,
    requestRetry: requestRetry ? Number(requestRetry) : defaults.requestRetry,
    authDir: authDir || defaults.authDir,
    managementSecret: managementSecret !== null ? managementSecret : defaults.managementSecret,
  };
}

function saveSimpleConfig(next) {
  const safeHost = String(next.host || "127.0.0.1").replace(/"/g, "");
  const safePort = Math.max(1, Math.min(65535, Number(next.port) || 8317));
  // Never ship well-known defaults: an empty key/secret gets a random value.
  const safeApiKey = String(next.apiKey || `sk-cliproxy-${crypto.randomBytes(18).toString("hex")}`).replace(/"/g, "");
  const safeStrategy = ["round-robin", "fill-first", "weighted-round-robin"].includes(next.strategy)
    ? next.strategy
    : "round-robin";
  const safeAffinity = Boolean(next.sessionAffinity);
  const safeRetry = Math.max(0, Math.min(20, Number(next.requestRetry ?? 3)));
  const safeAuthDir = String(next.authDir || "~/.cli-proxy-api").replace(/"/g, "");
  const safeSecret = String(next.managementSecret || crypto.randomBytes(18).toString("hex")).replace(/"/g, "");

  const content = `# CLIProxyAPI v8 configuration for multi-account ChatGPT / Codex
config-version: 8

server:
  host: "${safeHost}"
  port: ${safePort}

management:
  allow-remote: false
  secret-key: "${safeSecret}"
  disable-control-panel: false

access:
  api-keys:
    - "${safeApiKey}"

routing:
  strategy: "${safeStrategy}" # "round-robin" or "fill-first"
  session-affinity: ${safeAffinity}
  session-affinity-ttl: "1h"
  retry:
    request-retry: ${safeRetry}
    max-retry-credentials: 0
    max-retry-interval: 30
  cooldown:
    disable-cooling: false
    save-cooldown-status: false

oauth:
  auth-dir: "${safeAuthDir}"

observability:
  usage:
    # Required by the usage dashboard (GUI drains the usage queue every few seconds).
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
`;
  fs.writeFileSync(CONFIG_PATH, content, "utf8");
  addLog("GUI", "Đã lưu cấu hình vào config.yaml");
  return parseSimpleConfig();
}

function listAccounts() {
  const cfg = parseSimpleConfig();
  const dir = expandHome(cfg.authDir);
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
    const email = parsed.email || parsed.user_email || parsed.account_email || "";
    const type = parsed.type || (file.toLowerCase().startsWith("codex") ? "codex" : "oauth");
    const plan = parsed.plan_type || parsed.plan || "";
    const expired = parsed.expired || parsed.expires_at || "";
    const disabled = Boolean(parsed.disabled);
    return {
      file,
      type,
      email,
      plan,
      expired,
      disabled,
      updatedAt: stat.mtime.toISOString(),
    };
  });

  accounts.sort((a, b) => a.file.localeCompare(b.file));
  return { dir, accounts };
}

function startProxy() {
  if (proxyProc) return { ok: true, message: "Proxy đang chạy rồi." };
  if (!fs.existsSync(EXE_PATH)) {
    return { ok: false, message: `Không tìm thấy ${EXE_PATH}` };
  }
  const proc = spawn(EXE_PATH, ["--config", CONFIG_PATH], {
    cwd: ROOT_DIR,
    windowsHide: true,
    env: { ...process.env, MANAGEMENT_PASSWORD: SESSION_MGMT_KEY },
  });
  proxyProc = proc;
  proxyStartedAt = new Date().toISOString();
  addLog("GUI", `Khởi động CLIProxyAPI (PID: ${proc.pid})`);

  proc.stdout.on("data", (d) => addLog("PROXY", d.toString()));
  proc.stderr.on("data", (d) => addLog("PROXY", d.toString()));
  proc.on("exit", (code, sig) => {
    addLog("GUI", `CLIProxyAPI đã dừng (code=${code}, signal=${sig || "none"})`);
    if (proxyProc === proc) {
      proxyProc = null;
      proxyStartedAt = null;
    }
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
  addLog("GUI", `Đã gửi lệnh dừng CLIProxyAPI (PID: ${pid})`);
  return { ok: true };
}

function startCodexLogin(mode) {
  if (loginProc) {
    return { ok: false, message: "Đang có tiến trình đăng nhập khác chạy. Hãy hoàn tất hoặc bấm Huỷ trước." };
  }
  if (!fs.existsSync(EXE_PATH)) {
    return { ok: false, message: `Không tìm thấy ${EXE_PATH}` };
  }

  const args = ["--config", CONFIG_PATH];
  if (mode === "device") {
    args.push("--codex-device-login", "--no-browser");
  } else if (mode === "nobrowser") {
    args.push("--codex-login", "--no-browser");
  } else {
    args.push("--codex-login");
  }

  const proc = spawn(EXE_PATH, args, {
    cwd: ROOT_DIR,
    windowsHide: true,
  });
  loginProc = proc;
  loginInfo = {
    running: true,
    mode,
    url: "",
    deviceCode: "",
    startedAt: new Date().toISOString(),
  };
  addLog("LOGIN", `Bắt đầu đăng nhập tài khoản ChatGPT (${mode})...`);

  const handleOutput = (chunk) => {
    const str = chunk.toString();
    addLog("LOGIN", str);
    const clean = str.replace(/\x1b\[[0-9;]*m/g, "");
    const urlMatch = clean.match(/https?:\/\/[^\s"'<>]+/);
    if (urlMatch && !loginInfo.url) {
      loginInfo.url = urlMatch[0];
    }
    const codeMatch = clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/);
    if (codeMatch) {
      loginInfo.deviceCode = codeMatch[1];
    }
  };

  proc.stdout.on("data", handleOutput);
  proc.stderr.on("data", handleOutput);
  proc.on("exit", (code) => {
    addLog("LOGIN", `Tiến trình đăng nhập kết thúc (code=${code}).`);
    if (loginProc === proc) {
      loginProc = null;
      loginInfo.running = false;
    }
  });
  proc.on("error", (err) => {
    addLog("LOGIN", `Lỗi đăng nhập: ${err.message}`);
    if (loginProc === proc) {
      loginProc = null;
      loginInfo.running = false;
    }
  });

  return { ok: true };
}

function cancelLogin() {
  if (!loginProc) return { ok: true };
  try {
    loginProc.kill();
  } catch {
    // ignore
  }
  loginProc = null;
  loginInfo = { running: false, mode: "", url: "", deviceCode: "", startedAt: null };
  addLog("LOGIN", "Đã huỷ tiến trình đăng nhập.");
  return { ok: true };
}

function getCodexCliStatus() {
  const codexDir = path.join(os.homedir(), ".codex");
  const configToml = path.join(codexDir, "config.toml");
  let exists = false;
  let configuredForProxy = false;
  let model = "gpt-5-codex";
  if (fs.existsSync(configToml)) {
    exists = true;
    const raw = fs.readFileSync(configToml, "utf8");
    configuredForProxy = raw.includes("[model_providers.cliproxy]") || raw.includes("127.0.0.1:8317") || raw.includes("localhost:8317");
    const m = raw.match(/^\s*model\s*=\s*"([^"]+)"/m);
    if (m) model = m[1];
  }
  return { configToml, exists, configuredForProxy, model };
}

function configureCodexCli(modelName) {
  return new Promise((resolve) => {
    const cfg = parseSimpleConfig();
    const codexDir = path.join(os.homedir(), ".codex");
    const configToml = path.join(codexDir, "config.toml");
    const safeModel = String(modelName || "gpt-5-codex").trim() || "gpt-5-codex";

    fs.mkdirSync(codexDir, { recursive: true });
    if (fs.existsSync(configToml)) {
      const backupPath = `${configToml}.bak-${Date.now()}`;
      fs.copyFileSync(configToml, backupPath);
      addLog("GUI", `Đã sao lưu config.toml cũ tại ${backupPath}`);
    }

    const toml = `profile = "cliproxy"

[model_providers.cliproxy]
name = "CLI Proxy"
base_url = "http://127.0.0.1:${cfg.port}/v1"
env_key = "CLIPROXY_API_KEY"
wire_api = "responses"

[profiles.cliproxy]
model_provider = "cliproxy"
model = "${safeModel}"
`;
    fs.writeFileSync(configToml, toml, "utf8");
    addLog("GUI", `Đã ghi cấu hình Codex CLI tại ${configToml}`);

    execFile("setx", ["CLIPROXY_API_KEY", cfg.apiKey], { windowsHide: true }, (err) => {
      if (err) {
        addLog("GUI", `Cảnh báo: không đặt được biến môi trường CLIPROXY_API_KEY (${err.message})`);
        resolve({ ok: true, warning: err.message, configToml });
      } else {
        addLog("GUI", `Đã đặt biến môi trường User CLIPROXY_API_KEY=${cfg.apiKey}`);
        resolve({ ok: true, configToml });
      }
    });
  });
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${GUI_PORT}`);

  try {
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

    if (req.method === "GET" && STATIC_ASSETS[url.pathname]) {
      const [file, type] = STATIC_ASSETS[url.pathname];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(path.join(__dirname, file)));
    }

    if (req.method === "GET" && url.pathname === "/api/usage/summary") {
      return sendJson(res, 200, usageStore.summary(url.searchParams.get("range") || "24h"));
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
        login: loginInfo,
        config: cfg,
        authDirResolved: dir,
        accounts,
        codexCli: getCodexCliStatus(),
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

    if (req.method === "POST" && url.pathname === "/api/login/start") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, startCodexLogin(body.mode || "browser"));
    }

    if (req.method === "POST" && url.pathname === "/api/login/cancel") {
      return sendJson(res, 200, cancelLogin());
    }

    if (req.method === "POST" && url.pathname === "/api/accounts/delete") {
      const body = await readJsonBody(req);
      const file = path.basename(String(body.file || ""));
      if (!file || !file.toLowerCase().endsWith(".json")) {
        return sendJson(res, 400, { ok: false, message: "Tên file không hợp lệ." });
      }
      const cfg = parseSimpleConfig();
      const target = path.join(expandHome(cfg.authDir), file);
      if (!fs.existsSync(target)) {
        return sendJson(res, 404, { ok: false, message: "Không tìm thấy file tài khoản." });
      }
      fs.unlinkSync(target);
      addLog("GUI", `Đã xoá tài khoản: ${file}`);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/api/config/save") {
      const body = await readJsonBody(req);
      const saved = saveSimpleConfig(body);
      return sendJson(res, 200, { ok: true, config: saved });
    }

    if (req.method === "POST" && url.pathname === "/api/codex-cli/configure") {
      const body = await readJsonBody(req);
      const result = await configureCodexCli(body.model);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && url.pathname === "/api/models") {
      const result = await fetchModels();
      return sendJson(res, 200, result);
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
  cancelLogin();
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
