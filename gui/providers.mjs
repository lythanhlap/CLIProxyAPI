// Provider metadata and pure helpers shared by the local GUI server and its tests.
// Nothing here touches the network; file helpers take explicit paths so tests can use temp dirs.
import fs from "node:fs";
import path from "node:path";
import * as Y from "./yaml-lite.mjs";

// OAuth / file-backed providers. `flag` is the cli-proxy-api login flag, `api` the provider name
// accepted by POST /v8/management/oauth/auth-url, `device` marks device-code-only flows.
export const OAUTH_PROVIDERS = [
  { id: "codex", label: "ChatGPT / Codex", flag: "--codex-login", deviceFlag: "--codex-device-login", api: "codex" },
  { id: "claude", label: "Claude", flag: "--claude-login", api: "claude" },
  { id: "antigravity", label: "Antigravity", flag: "--antigravity-login", api: "antigravity" },
  { id: "google-ultra", label: "Google AI Ultra", flag: "--google-ultra-login", api: "google-ultra" },
  { id: "xai", label: "xAI / Grok Build", flag: "--xai-login", api: "xai" },
  { id: "copilot", label: "GitHub Copilot", flag: "--copilot-login", api: "copilot", device: true },
  { id: "kimi", label: "Kimi", flag: "--kimi-login", api: "kimi" },
  { id: "kimi-ai", label: "Kimi.ai", flag: "--kimi-ai-login", api: "kimi-ai" },
  { id: "devin", label: "Devin", flag: "--devin-login", api: "devin" },
  { id: "meta", label: "Meta AI", flag: "--meta-login", api: "meta" },
];

// Display names for every provider id that can appear in credentials or usage records.
export const PROVIDER_LABELS = {
  codex: "ChatGPT / Codex",
  openai: "OpenAI",
  claude: "Claude",
  anthropic: "Claude",
  antigravity: "Antigravity",
  "google-ultra": "Google AI Ultra",
  gemini: "Gemini",
  "gemini-cli": "Gemini CLI",
  aistudio: "AI Studio",
  vertex: "Vertex AI",
  interactions: "Gemini Interactions",
  xai: "xAI / Grok",
  copilot: "GitHub Copilot",
  kimi: "Kimi",
  "kimi-ai": "Kimi.ai",
  devin: "Devin",
  meta: "Meta AI",
  "openai-compatibility": "OpenAI-compatible",
};

export function providerLabel(id) {
  const key = String(id || "").toLowerCase();
  return PROVIDER_LABELS[key] || (key ? key : "khác");
}

// API-key provider groups under the top-level `api-keys:` section.
export const API_KEY_TYPES = ["gemini", "claude", "codex", "vertex", "xai", "meta", "interactions", "openai-compatibility"];

// Channels accepted by oauth.model-alias / oauth.excluded-models.
export const OAUTH_CHANNELS = ["codex", "claude", "antigravity", "vertex", "aistudio", "kimi", "xai", "meta", "copilot", "devin"];

const URL_RE = /^(https?|socks5h?):\/\/[^\s"'<>]+$/i;

export function validateProxyUrl(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s === "direct") return s;
  if (!URL_RE.test(s)) throw new Error("Proxy URL phải dạng http://, https://, socks5:// hoặc \"direct\"");
  return s;
}

// Arguments for `cli-proxy-api.exe` when logging in without the management API.
export function buildLoginArgs({ provider, mode = "browser", configPath, loginProxy = "" }) {
  const p = OAUTH_PROVIDERS.find((x) => x.id === provider);
  if (!p) throw new Error(`Provider không hỗ trợ: ${provider}`);
  const args = [];
  if (configPath) args.push("--config", configPath);
  if (mode === "device" && p.deviceFlag) args.push(p.deviceFlag, "--no-browser");
  else {
    args.push(p.flag);
    if (mode !== "browser" || p.device) args.push("--no-browser");
  }
  const proxy = validateProxyUrl(loginProxy);
  if (proxy && proxy !== "direct") args.push("--login-proxy", proxy);
  return args;
}

// Arguments for a Vertex service-account import.
export function buildVertexImportArgs({ configPath, file, prefix = "" }) {
  const args = [];
  if (configPath) args.push("--config", configPath);
  args.push("--vertex-import", file);
  const pfx = String(prefix || "").trim();
  if (pfx) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(pfx)) throw new Error("Prefix chỉ gồm chữ, số, . _ -");
    args.push("--vertex-import-prefix", pfx);
  }
  return args;
}

// Extracts the login URL and device code from login process output.
export function parseLoginOutput(text) {
  const clean = String(text).replace(/\x1b\[[0-9;]*m/g, "");
  const url = (clean.match(/https?:\/\/[^\s"'<>]+/) || [])[0] || "";
  const code = (clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/) || [])[1] || "";
  return { url, code };
}

// Masks a secret for display: keeps a short prefix/suffix only.
export function maskKey(v) {
  const s = String(v ?? "");
  if (!s) return "";
  if (s.length <= 8) return "•".repeat(s.length);
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

// Validates a Vertex service-account key (decoded JSON object) without exposing its contents.
export function validateVertexKey(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("File không phải JSON object");
  if (obj.type !== "service_account") throw new Error('Thiếu "type": "service_account"');
  for (const k of ["project_id", "private_key", "client_email"]) {
    if (typeof obj[k] !== "string" || !obj[k].trim()) throw new Error(`Thiếu trường ${k}`);
  }
  return { projectId: obj.project_id, clientEmail: obj.client_email };
}

// Decodes an upload sent as base64 (or raw JSON text) with a size limit.
export function decodeUpload(b64, maxBytes = 64 * 1024) {
  const s = String(b64 || "").trim();
  if (!s) throw new Error("Chưa chọn file");
  if (s.length > Math.ceil((maxBytes * 4) / 3) + 8) throw new Error("File quá lớn");
  let text;
  if (s.startsWith("{")) text = s;
  else {
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(s)) throw new Error("Dữ liệu base64 không hợp lệ");
    text = Buffer.from(s, "base64").toString("utf8");
  }
  if (Buffer.byteLength(text) > maxBytes) throw new Error("File quá lớn");
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("File không phải JSON hợp lệ");
  }
}

// ---------- config.yaml views ----------

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v : []);

// Masked view of all api-keys groups.
export function apiKeyProvidersView(cfg) {
  const root = isObj(cfg?.["api-keys"]) ? cfg["api-keys"] : {};
  const out = [];
  for (const type of API_KEY_TYPES) {
    asList(root[type]).forEach((g, index) => {
      if (!isObj(g)) return;
      out.push({
        type,
        index,
        name: String(g.name ?? ""),
        label: providerLabel(type),
        baseUrl: String(g["base-url"] ?? ""),
        prefix: String(g.prefix ?? ""),
        proxyUrl: String(g["proxy-url"] ?? ""),
        disabled: type === "openai-compatibility" && g.disabled === true,
        keys: asList(g.keys).map((k) => maskKey(isObj(k) ? k["api-key"] : k)),
        models: asList(g.models).map((m) => (isObj(m) ? { name: String(m.name ?? ""), alias: String(m.alias ?? "") } : { name: String(m), alias: "" })),
        excludedModels: asList(g["excluded-models"]).map(String),
      });
    });
  }
  return out;
}

function splitList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || "")
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

// Builds one api-keys group from form input. `models` accepts "name" or "name=alias" entries.
export function buildApiKeyGroup(type, input) {
  if (!API_KEY_TYPES.includes(type)) throw new Error("Loại provider không hợp lệ");
  const name = String(input.name || "").trim();
  const baseUrl = String(input.baseUrl || "").trim();
  const keys = splitList(input.apiKeys ?? input.apiKey);
  if (!name) throw new Error("Cần nhập tên nhóm");
  if (!/^[\w.@ -]{1,64}$/.test(name)) throw new Error("Tên nhóm chỉ gồm chữ, số, khoảng trắng, . _ - @");
  if (!keys.length) throw new Error("Cần ít nhất 1 API key");
  if (keys.some((k) => /[\s"']/.test(k) || k.length > 512)) throw new Error("API key không hợp lệ");
  if (type === "openai-compatibility" && !baseUrl) throw new Error("OpenAI-compatible cần base-url");
  if (baseUrl && !/^https?:\/\/[^\s"'<>]+$/i.test(baseUrl)) throw new Error("Base URL phải bắt đầu bằng http:// hoặc https://");
  const group = { name };
  const prefix = String(input.prefix || "").trim();
  if (prefix) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(prefix)) throw new Error("Prefix chỉ gồm chữ, số, . _ -");
    group.prefix = prefix;
  }
  if (baseUrl) group["base-url"] = baseUrl;
  const proxy = validateProxyUrl(input.proxyUrl);
  if (proxy) group["proxy-url"] = proxy;
  const models = splitList(input.models).map((m) => {
    const [n, a] = m.split("=").map((x) => x.trim());
    if (!n || /[\s"']/.test(n) || (a && /[\s"']/.test(a))) throw new Error(`Model không hợp lệ: ${m}`);
    return a ? { name: n, alias: a } : { name: n };
  });
  if (models.length) group.models = models;
  const excluded = splitList(input.excludedModels);
  if (excluded.length) group["excluded-models"] = excluded;
  group.keys = keys.map((k) => ({ "api-key": k }));
  return group;
}

// Common settings exposed by the structured editor: id -> [yaml path, kind].
export const SETTINGS = {
  proxyUrl: [["requests", "proxy-url"], "proxy"],
  debug: [["observability", "logs", "debug"], "bool"],
  loggingToFile: [["observability", "logs", "logging-to-file"], "bool"],
  requestLog: [["observability", "logs", "request-log"], "bool"],
  usageStatistics: [["observability", "usage", "usage-statistics-enabled"], "bool"],
  disableCooling: [["routing", "cooldown", "disable-cooling"], "bool"],
  maxRetryCredentials: [["routing", "retry", "max-retry-credentials"], "int"],
  maxRetryInterval: [["routing", "retry", "max-retry-interval"], "int"],
  forceModelPrefix: [["routing", "force-model-prefix"], "bool"],
  allowRemoteManagement: [["management", "allow-remote"], "bool"],
};

export function settingsView(cfg) {
  const out = {};
  for (const [id, [p, kind]] of Object.entries(SETTINGS)) {
    const v = Y.getIn(cfg, p);
    out[id] = kind === "bool" ? v === true : kind === "int" ? (Number.isFinite(v) ? v : null) : v == null ? "" : String(v);
  }
  const alias = Y.getIn(cfg, ["oauth", "model-alias"]);
  const excluded = Y.getIn(cfg, ["oauth", "excluded-models"]);
  out.modelAlias = {};
  out.excludedModels = {};
  for (const ch of new Set([...OAUTH_CHANNELS, ...Object.keys(isObj(alias) ? alias : {}), ...Object.keys(isObj(excluded) ? excluded : {})])) {
    const a = asList(isObj(alias) ? alias[ch] : null).filter(isObj).map((m) => ({ name: String(m.name ?? ""), alias: String(m.alias ?? "") }));
    const e = asList(isObj(excluded) ? excluded[ch] : null).map(String);
    if (a.length) out.modelAlias[ch] = a;
    if (e.length) out.excludedModels[ch] = e;
  }
  return out;
}

// Validates one structured-setting change and returns [path, value] (value undefined = delete).
export function settingChange(id, value) {
  const def = SETTINGS[id];
  if (def) {
    const [p, kind] = def;
    if (kind === "bool") return [p, Boolean(value)];
    if (kind === "int") {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 100000) throw new Error("Giá trị phải là số nguyên ≥ 0");
      return [p, n];
    }
    const v = validateProxyUrl(value);
    return [p, v || undefined];
  }
  const m = /^(modelAlias|excludedModels)\.([a-z0-9_-]{1,40})$/.exec(String(id));
  if (!m) throw new Error("Thiết lập không hỗ trợ");
  const key = m[1] === "modelAlias" ? "model-alias" : "excluded-models";
  const p = ["oauth", key, m[2]];
  if (m[1] === "excludedModels") {
    const list = splitList(value);
    if (list.some((x) => /[\s"']/.test(x))) throw new Error("Tên model không hợp lệ");
    return [p, list.length ? list : undefined];
  }
  const list = splitList(value).map((line) => {
    const [n, a] = line.split("=").map((x) => x.trim());
    if (!n || !a || /[\s"']/.test(n + a)) throw new Error(`Dòng alias phải dạng model=alias: ${line}`);
    return { name: n, alias: a };
  });
  return [p, list.length ? list : undefined];
}

// Applies the card-3 basic settings to the existing config text, keeping every other section.
export function applyBasicConfig(text, next, randomHex) {
  const rnd = randomHex || ((n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join(""));
  let out = String(text || "");
  const port = Math.max(1, Math.min(65535, Number(next.port) || 8317));
  const strategy = ["round-robin", "fill-first", "weighted-round-robin"].includes(next.strategy) ? next.strategy : "round-robin";
  const retry = Math.max(0, Math.min(20, Number(next.requestRetry ?? 3) || 0));
  const apiKey = String(next.apiKey || "").replace(/["\s]/g, "") || `sk-cliproxy-${rnd(36)}`;
  const secret = String(next.managementSecret || "").replace(/["\s]/g, "");
  const parsed = out.trim() ? Y.parse(out) : {};
  if (!out.trim()) out = "# CLIProxyAPI v8 configuration (managed by the GUI; other sections are preserved)\nconfig-version: 8\n";
  if (next.host) out = Y.setIn(out, ["server", "host"], String(next.host).replace(/["\s]/g, ""));
  else if (Y.getIn(parsed, ["server", "host"]) === undefined) out = Y.setIn(out, ["server", "host"], "127.0.0.1");
  out = Y.setIn(out, ["server", "port"], port);
  // Keep an existing (possibly bcrypt-hashed) secret unless a new one was typed.
  const curSecret = Y.getIn(parsed, ["management", "secret-key"]);
  if (secret) out = Y.setIn(out, ["management", "secret-key"], secret);
  else if (!curSecret) out = Y.setIn(out, ["management", "secret-key"], rnd(36));
  // Replace only the first client key; extra keys are kept.
  const keys = asList(Y.getIn(parsed, ["access", "api-keys"]));
  out = Y.setIn(out, ["access", "api-keys"], [apiKey, ...keys.slice(1)]);
  out = Y.setIn(out, ["routing", "strategy"], strategy);
  out = Y.setIn(out, ["routing", "session-affinity"], Boolean(next.sessionAffinity));
  out = Y.setIn(out, ["routing", "retry", "request-retry"], retry);
  if (next.authDir) out = Y.setIn(out, ["oauth", "auth-dir"], String(next.authDir).replace(/"/g, ""));
  else if (Y.getIn(parsed, ["oauth", "auth-dir"]) === undefined) out = Y.setIn(out, ["oauth", "auth-dir"], "~/.cli-proxy-api");
  // The usage dashboard depends on the usage queue.
  out = Y.setIn(out, ["observability", "usage", "usage-statistics-enabled"], true);
  if (Y.getIn(parsed, ["observability", "usage", "redis-usage-queue-retention-seconds"]) === undefined) {
    out = Y.setIn(out, ["observability", "usage", "redis-usage-queue-retention-seconds"], 3600);
  }
  Y.parse(out);
  return out;
}

// Reads the basic values shown in card 3.
export function basicConfigView(cfg) {
  const keys = asList(Y.getIn(cfg, ["access", "api-keys"]));
  const port = Number(Y.getIn(cfg, ["server", "port"]));
  const retry = Number(Y.getIn(cfg, ["routing", "retry", "request-retry"]));
  const secret = Y.getIn(cfg, ["management", "secret-key"]);
  return {
    host: String(Y.getIn(cfg, ["server", "host"]) || "127.0.0.1"),
    port: Number.isInteger(port) && port > 0 ? port : 8317,
    apiKey: keys.length ? String(keys[0]) : "",
    strategy: String(Y.getIn(cfg, ["routing", "strategy"]) || "round-robin"),
    sessionAffinity: Y.getIn(cfg, ["routing", "session-affinity"]) === true,
    requestRetry: Number.isInteger(retry) ? retry : 3,
    authDir: String(Y.getIn(cfg, ["oauth", "auth-dir"]) || "~/.cli-proxy-api"),
    managementSecret: secret == null ? "" : String(secret),
  };
}

// Validates a full config.yaml text for the raw editor.
export function validateConfigText(text) {
  const s = String(text ?? "");
  if (s.length > 2 * 1024 * 1024) throw new Error("File quá lớn");
  const cfg = Y.parse(s);
  if (!isObj(cfg)) throw new Error("config.yaml phải là một mapping (khoá: giá trị)");
  const port = Y.getIn(cfg, ["server", "port"]);
  if (port !== undefined && port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    throw new Error("server.port phải là số 1–65535");
  }
  for (const t of API_KEY_TYPES) {
    const v = Y.getIn(cfg, ["api-keys", t]);
    if (v !== undefined && v !== null && !Array.isArray(v)) throw new Error(`api-keys.${t} phải là danh sách`);
  }
  return cfg;
}

// ---------- Backups ----------

export function backupFile(file, keep = 10) {
  if (!fs.existsSync(file)) return "";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = `${file}.bak-${stamp}`;
  fs.copyFileSync(file, dest);
  const dir = path.dirname(file);
  const base = path.basename(file) + ".bak-";
  const olds = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(base))
    .sort()
    .reverse();
  for (const f of olds.slice(keep)) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      // ignore
    }
  }
  return dest;
}

export function listBackups(file) {
  const dir = path.dirname(file);
  const base = path.basename(file) + ".bak-";
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(base))
    .sort()
    .reverse()
    .map((name) => ({ name, size: fs.statSync(path.join(dir, name)).size, mtime: fs.statSync(path.join(dir, name)).mtime.toISOString() }));
}

// ---------- Client setup helpers (Claude Code, Gemini CLI, Codex CLI) ----------

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

export function pointsAtPort(text, port) {
  return LOOPBACK.some((h) => String(text).includes(`${h}:${port}`));
}

// Claude Code reads env overrides from ~/.claude/settings.json.
export function claudeCodeStatus(home, port) {
  const file = path.join(home, ".claude", "settings.json");
  let configured = false;
  if (fs.existsSync(file)) {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      configured = pointsAtPort(j?.env?.ANTHROPIC_BASE_URL || "", port);
    } catch {
      // malformed settings: report not configured
    }
  }
  return { file, exists: fs.existsSync(file), configured };
}

export function configureClaudeCode(home, port, apiKey) {
  const file = path.join(home, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let j = {};
  let backup = "";
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8");
    try {
      j = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new Error("~/.claude/settings.json không phải JSON hợp lệ; hãy sửa tay trước");
    }
    if (!isObj(j)) throw new Error("~/.claude/settings.json không phải JSON object");
    backup = backupFile(file);
  }
  j.env = { ...(isObj(j.env) ? j.env : {}), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_AUTH_TOKEN: apiKey };
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n", "utf8");
  return { file, backup };
}

// Gemini CLI loads ~/.gemini/.env; GOOGLE_GEMINI_BASE_URL points it at the proxy.
export function geminiCliStatus(home, port) {
  const file = path.join(home, ".gemini", ".env");
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const m = raw.match(/^\s*GOOGLE_GEMINI_BASE_URL\s*=\s*"?([^"\r\n]*)"?/m);
  return { file, exists: Boolean(raw), configured: Boolean(m && pointsAtPort(m[1], port)) };
}

export function configureGeminiCli(home, port, apiKey) {
  const file = path.join(home, ".gemini", ".env");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let lines = [];
  let backup = "";
  if (fs.existsSync(file)) {
    backup = backupFile(file);
    lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  }
  const set = { GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}`, GEMINI_API_KEY: apiKey };
  for (const [k, v] of Object.entries(set)) {
    const i = lines.findIndex((l) => new RegExp(`^\\s*(export\\s+)?${k}\\s*=`).test(l));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return { file, backup };
}

// Splits a TOML file into its top-level lines and its tables ({ header, lines }).
function splitToml(text) {
  const top = [];
  const tables = [];
  for (const line of String(text || "").replace(/\r\n/g, "\n").split("\n")) {
    const h = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/);
    if (h) tables.push({ header: h[1], lines: [line] });
    else if (tables.length) tables.at(-1).lines.push(line);
    else top.push(line);
  }
  return { top, tables };
}

const isCliproxyTable = (header) => /^(model_providers|profiles)\.("?)cliproxy\2(\.|$)/.test(header);

// Marker for the top-level lines that select CLIProxy while the proxy is stopped: Codex then
// falls back to its own ChatGPT login instead of failing to reach a stopped proxy.
export const CODEX_OFF_MARK = "# [cliproxy-off] ";

// Codex CLI >= 0.17x rejects the legacy top-level `profile = "..."` key, so the provider is
// selected with top-level `model_provider` / `model`. Other settings of the file are kept.
// With bearerToken (macOS / Linux, which have no `setx`) the client key is stored in the provider
// block; otherwise Codex reads it from the CLIPROXY_API_KEY environment variable.
export function buildCodexConfig(existing, port, model, bearerToken = "") {
  const { top, tables } = splitToml(existing);
  const keepTop = top.filter((l) => !/^\s*(model_provider|model)\s*=/.test(l) && !/^\s*profile\s*=\s*["']cliproxy["']/.test(l) && !l.startsWith(CODEX_OFF_MARK));
  while (keepTop.length && !keepTop[0].trim()) keepTop.shift();
  while (keepTop.length && !keepTop.at(-1).trim()) keepTop.pop();
  const keepTables = tables.filter((t) => !isCliproxyTable(t.header)).map((t) => t.lines.join("\n").trimEnd());
  const parts = [`model_provider = "cliproxy"\nmodel = "${model}"` + (keepTop.length ? "\n" + keepTop.join("\n") : "")];
  parts.push(...keepTables);
  parts.push(`[model_providers.cliproxy]
name = "CLI Proxy"
base_url = "http://127.0.0.1:${port}/v1"
${bearerToken ? `experimental_bearer_token = "${String(bearerToken).replace(/["\\\r\n]/g, "")}"` : 'env_key = "CLIPROXY_API_KEY"'}
wire_api = "responses"`);
  return parts.join("\n\n") + "\n";
}

// Pure text transform behind setCodexProxyActive: comments out (active=false) or restores
// (active=true) the top-level lines that select CLIProxy. Files without the provider are untouched.
export function toggleCodexProxy(text, active) {
  const raw = String(text || "");
  const { top, tables } = splitToml(raw);
  if (!tables.some((t) => /^model_providers\.("?)cliproxy\1$/.test(t.header))) return raw;
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const selecting = active ? false : top.some((l) => /^\s*model_provider\s*=\s*["']cliproxy["']/.test(l));
  const newTop = top.map((l) => {
    if (active) return l.startsWith(CODEX_OFF_MARK) ? l.slice(CODEX_OFF_MARK.length) : l;
    return selecting && /^\s*(model_provider|model)\s*=/.test(l) ? CODEX_OFF_MARK + l : l;
  });
  return [...newTop, ...tables.flatMap((t) => t.lines)].join(nl);
}

// Points `codex` at CLIProxy while the proxy runs and back at its own login when it stops.
// Returns true when the file changed.
export function setCodexProxyActive(home, active) {
  const file = path.join(home, ".codex", "config.toml");
  if (!fs.existsSync(file)) return false;
  const raw = fs.readFileSync(file, "utf8");
  const next = toggleCodexProxy(raw, active);
  if (next === raw) return false;
  fs.writeFileSync(file, next, "utf8");
  return true;
}

export function codexCliStatus(home, port) {
  const configToml = path.join(home, ".codex", "config.toml");
  let model = "gpt-5-codex";
  let configured = false;
  let legacy = false;
  let paused = false;
  const exists = fs.existsSync(configToml);
  if (exists) {
    const { top, tables } = splitToml(fs.readFileSync(configToml, "utf8"));
    const provider = tables.find((t) => /^model_providers\.("?)cliproxy\1$/.test(t.header));
    legacy = top.some((l) => /^\s*profile\s*=/.test(l));
    const live = top.filter((l) => !l.startsWith(CODEX_OFF_MARK));
    const off = top.filter((l) => l.startsWith(CODEX_OFF_MARK)).map((l) => l.slice(CODEX_OFF_MARK.length));
    const selects = (lines) => lines.some((l) => /^\s*model_provider\s*=\s*["']cliproxy["']/.test(l));
    paused = !selects(live) && selects(off);
    configured = Boolean(provider) && (selects(live) || paused) && !legacy && pointsAtPort(provider.lines.join("\n"), port);
    const m = (paused ? off : live).join("\n").match(/^\s*model\s*=\s*"([^"]+)"/m);
    if (m) model = m[1];
  }
  return { configToml, exists, configuredForProxy: configured, legacy, paused, model };
}
