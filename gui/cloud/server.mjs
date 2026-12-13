// Read-only cloud dashboard for CLIProxyAPI usage. The local GUI pushes usage records,
// credential snapshots and heartbeats here (Bearer SYNC_TOKEN); browsers log in with a single
// admin account to view them. Zero dependencies: runs on plain Node >= 20.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sanitizeRecord, sanitizeCredentials, sanitizeHeartbeat } from "./sanitize.mjs";
import { createCommandQueue, ACTIONS } from "./commands.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Shared files (usage.html, theme.css, shell.js, usage-store.mjs) live next to this file in a
// deploy bundle, or one folder up inside the repository (gui/).
const SHARED_DIR = fs.existsSync(path.join(here, "usage-store.mjs")) ? here : path.resolve(here, "..");
const { createRecordStore, summarizeRecords, recordsToCsv, recordKey } = await import(
  pathToFileURL(path.join(SHARED_DIR, "usage-store.mjs")).href
);

const scrypt = promisify(crypto.scrypt);

const RETENTION_DAYS = 90;
const SESSION_TTL_MS = 7 * 24 * 3600e3;
const SESSION_COOKIE = "cp_sid";
const LOCK_MAX_FAILS = 5;
const LOCK_MS = 15 * 60e3;
const MAX_SYNC_BODY = 5 * 1024 * 1024;
const MAX_FORM_BODY = 16 * 1024;
const MAX_RECORDS_PER_REQUEST = 5000;
const MAX_LOCK_ENTRIES = 10000;
// Remote control: the PC counts as online while heartbeats are fresher than this.
const ONLINE_MS = 60e3;
const COMMAND_RATE_WINDOW_MS = 10 * 60e3;
const COMMAND_RATE_MAX = 10;
const COMMAND_RESULT_RE = /^\/api\/sync\/commands\/([0-9a-f]{32})\/result$/;

const STATIC_ASSETS = {
  "/theme.css": ["theme.css", "text/css; charset=utf-8"],
  "/shell.js": ["shell.js", "text/javascript; charset=utf-8"],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sha256(s) {
  return crypto.createHash("sha256").update(String(s)).digest();
}

// Constant-time string comparison (hashing first equalises lengths).
export function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

// Validates and normalises options; throws with a readable message when the config is unsafe.
export function resolveOptions(opts) {
  const adminUsername = String(opts.adminUsername || "admin");
  const adminPassword = opts.adminPassword == null ? "" : String(opts.adminPassword);
  const syncToken = opts.syncToken == null ? "" : String(opts.syncToken);
  if (adminPassword.length < 10) throw new Error("ADMIN_PASSWORD is required and must be at least 10 characters.");
  if (syncToken.length < 24) throw new Error("SYNC_TOKEN is required and must be at least 24 characters.");
  return {
    adminUsername,
    adminPassword,
    syncToken,
    dataDir: path.resolve(opts.dataDir || "./data"),
    trustProxy: Boolean(opts.trustProxy),
    now: opts.now || Date.now,
    log: opts.log || ((msg) => console.log(`[cloud] ${msg}`)),
  };
}

export function createCloudServer(rawOpts) {
  const opts = resolveOptions(rawOpts);
  const { log, now } = opts;
  fs.mkdirSync(opts.dataDir, { recursive: true });

  // ---------- Data ----------
  const store = createRecordStore(path.join(opts.dataDir, "usage.jsonl"), { retentionDays: RETENTION_DAYS });
  store.load();
  let seen = new Set(store.all().map(recordKey));
  const credFile = path.join(opts.dataDir, "credentials.json");
  let credentials = null;
  try {
    credentials = JSON.parse(fs.readFileSync(credFile, "utf8"));
  } catch {
    // no snapshot yet
  }
  const sync = { lastSyncAt: null, lastRecordsAt: null, heartbeat: null };
  const commands = createCommandQueue({ file: path.join(opts.dataDir, "commands.jsonl"), now });
  // Random id of this data set; changes when the data dir is wiped so the pusher resends everything.
  const metaFile = path.join(opts.dataDir, "meta.json");
  let epoch = "";
  try {
    epoch = String(JSON.parse(fs.readFileSync(metaFile, "utf8")).epoch || "");
  } catch {
    // first start on this disk
  }
  if (!epoch) {
    epoch = crypto.randomBytes(12).toString("hex");
    fs.writeFileSync(metaFile, JSON.stringify({ epoch, createdAt: now() }));
  }

  function prune() {
    if (store.prune() > 0) seen = new Set(store.all().map(recordKey));
  }

  function lastState() {
    const all = store.all();
    const lastTs = all.length ? all[all.length - 1].ts : 0;
    const lastIds = [];
    for (let i = all.length - 1; i >= 0 && all[i].ts === lastTs; i--) lastIds.push(all[i].id);
    return { epoch, count: all.length, lastTs, lastIds };
  }

  function ingestRecords(list) {
    const t = now();
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    const batch = [];
    for (const raw of list) {
      const r = sanitizeRecord(raw, { now: t, retentionDays: RETENTION_DAYS });
      if (!r) {
        rejected++;
        continue;
      }
      const k = recordKey(r);
      if (seen.has(k)) {
        duplicates++;
        continue;
      }
      seen.add(k);
      batch.push(r);
      accepted++;
    }
    store.append(batch);
    return { accepted, duplicates, rejected };
  }

  // ---------- Auth ----------
  const salt = crypto.randomBytes(16);
  const adminHash = scrypt(opts.adminPassword, salt, 64);
  const sessions = new Map();
  const failures = new Map(); // ip -> { count, lockedUntil, last }

  function clientIp(req) {
    if (opts.trustProxy) {
      const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      if (xff) return xff.slice(0, 64);
    }
    return req.socket.remoteAddress || "unknown";
  }

  function isHttps(req) {
    if (req.socket.encrypted) return true;
    return opts.trustProxy && String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  }

  function parseCookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0) {
        try {
          out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
        } catch {
          // ignore malformed cookie
        }
      }
    }
    return out;
  }

  function getSession(req) {
    const id = parseCookies(req)[SESSION_COOKIE];
    if (!id) return null;
    const s = sessions.get(id);
    if (!s) return null;
    if (s.expiresAt <= now()) {
      sessions.delete(id);
      return null;
    }
    return { id, ...s };
  }

  function sessionCookie(req, value, maxAgeSec) {
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps(req) ? "; Secure" : ""}`;
  }

  function lockInfo(ip) {
    const f = failures.get(ip);
    if (f && f.lockedUntil > now()) return f.lockedUntil - now();
    return 0;
  }

  function noteFailure(ip) {
    const t = now();
    let f = failures.get(ip);
    // Start a fresh window after an expired lock or 15 quiet minutes.
    if (!f || (f.lockedUntil && f.lockedUntil <= t) || t - f.last > LOCK_MS) f = { count: 0, lockedUntil: 0, last: t };
    f.count++;
    f.last = t;
    if (f.count >= LOCK_MAX_FAILS) f.lockedUntil = t + LOCK_MS;
    if (!failures.has(ip) && failures.size >= MAX_LOCK_ENTRIES) sweep();
    failures.set(ip, f);
  }

  function sweep() {
    const t = now();
    for (const [id, s] of sessions) if (s.expiresAt <= t) sessions.delete(id);
    for (const [ip, f] of failures) if (f.lockedUntil <= t && t - f.last > LOCK_MS) failures.delete(ip);
  }

  async function checkPassword(password) {
    const hash = await scrypt(typeof password === "string" ? password : "", salt, 64);
    return crypto.timingSafeEqual(hash, await adminHash);
  }

  async function checkCredentials(username, password) {
    const hash = await scrypt(String(password), salt, 64);
    const passOk = crypto.timingSafeEqual(hash, await adminHash);
    const userOk = safeEqual(username, opts.adminUsername);
    return passOk && userOk;
  }

  // CSRF guard for browser POSTs: Sec-Fetch-Site first (sent even with Referrer-Policy:
  // no-referrer, which makes form posts carry "Origin: null"), then Origin.
  function isSameOrigin(req) {
    const sfs = req.headers["sec-fetch-site"];
    if (sfs) return sfs === "same-origin" || sfs === "none";
    const origin = req.headers.origin;
    if (origin) {
      const expected = `${isHttps(req) ? "https" : "http"}://${req.headers.host}`;
      return origin === expected;
    }
    return true; // non-browser client (no Origin, no Fetch Metadata)
  }

  function hasSyncToken(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""));
    return Boolean(m) && safeEqual(m[1].trim(), opts.syncToken);
  }

  // ---------- HTTP helpers ----------
  function securityHeaders(req, res, nonce) {
    const scriptSrc = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; ` +
        `connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    );
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    if (isHttps(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  function sendJson(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  }

  function redirect(res, location, extra = {}) {
    res.writeHead(303, { Location: location, "Cache-Control": "no-store", ...extra });
    res.end();
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers["content-length"]);
      if (declared > limit) {
        req.resume(); // drain so the client can read the 413
        return reject(new HttpError(413, "Payload too large"));
      }
      const chunks = [];
      let size = 0;
      let failed = false;
      req.on("data", (c) => {
        if (failed) return;
        size += c.length;
        if (size > limit) {
          failed = true;
          chunks.length = 0;
          reject(new HttpError(413, "Payload too large"));
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => !failed && resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", (err) => !failed && reject(err));
    });
  }

  async function readJson(req) {
    const text = await readBody(req, MAX_SYNC_BODY);
    try {
      return JSON.parse(text || "{}");
    } catch {
      throw new HttpError(400, "Invalid JSON");
    }
  }

  const landingTemplate = fs.readFileSync(path.join(here, "landing.html"), "utf8");
  const loginTemplate = fs.readFileSync(path.join(here, "login.html"), "utf8");
  const usageTemplate = fs.readFileSync(path.join(SHARED_DIR, "usage.html"), "utf8");

  function sendLandingPage(req, res) {
    const nonce = crypto.randomBytes(16).toString("base64");
    securityHeaders(req, res, nonce);
    const html = landingTemplate.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
  }

  function sendLogin(req, res, status, message = "") {
    securityHeaders(req, res);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    // Messages are fixed server-side strings; escape anyway.
    const safe = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    res.end(loginTemplate.replace("<!--MSG-->", safe));
  }

  function sendUsagePage(req, res) {
    const nonce = crypto.randomBytes(16).toString("base64");
    securityHeaders(req, res, nonce);
    const html = usageTemplate
      .replace('<body data-page="usage">', '<body data-page="usage" data-mode="cloud">')
      .replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
  }

  function cloudStatus() {
    return {
      ...sync,
      credentialsReceivedAt: credentials ? credentials.receivedAt : null,
      ...lastState(),
      lastIds: undefined,
    };
  }

  // ---------- Routes ----------
  async function handleSync(req, res, pathname) {
    if (!hasSyncToken(req)) {
      req.resume();
      return sendJson(res, 401, { ok: false, error: "unauthorized" });
    }
    if (req.method === "GET" && pathname === "/api/sync/state") {
      return sendJson(res, 200, lastState());
    }
    if (req.method === "GET" && pathname === "/api/sync/commands") {
      return sendJson(res, 200, { commands: commands.deliver() });
    }
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });

    if (pathname === "/api/sync/records") {
      const body = await readJson(req);
      if (!body || !Array.isArray(body.records)) throw new HttpError(400, "records must be an array");
      if (body.records.length > MAX_RECORDS_PER_REQUEST) throw new HttpError(413, `at most ${MAX_RECORDS_PER_REQUEST} records per request`);
      const result = ingestRecords(body.records);
      sync.lastSyncAt = now();
      if (result.accepted) sync.lastRecordsAt = sync.lastSyncAt;
      if (result.accepted || result.rejected) log(`ingest: +${result.accepted} dup=${result.duplicates} rejected=${result.rejected}`);
      return sendJson(res, 200, { ok: true, ...result, ...lastState(), lastIds: undefined });
    }
    if (pathname === "/api/sync/credentials") {
      const files = sanitizeCredentials(await readJson(req));
      if (!files) throw new HttpError(400, "files must be an array (max 1000)");
      credentials = { files, receivedAt: now() };
      fs.writeFileSync(credFile, JSON.stringify(credentials));
      sync.lastSyncAt = credentials.receivedAt;
      return sendJson(res, 200, { ok: true, files: files.length });
    }
    const m = COMMAND_RESULT_RE.exec(pathname);
    if (m) {
      const body = await readJson(req);
      const b = body && typeof body === "object" ? body : {};
      const ok = commands.complete(m[1], { status: b.status, message: b.message, proxyRunning: b.proxyRunning });
      if (ok) log(`command ${m[1].slice(0, 8)} result: ${String(b.status).slice(0, 16)}`);
      return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { ok: false, error: "unknown command" });
    }
    if (pathname === "/api/sync/heartbeat") {
      sync.heartbeat = { ...sanitizeHeartbeat(await readJson(req)), receivedAt: now() };
      sync.lastSyncAt = sync.heartbeat.receivedAt;
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { ok: false, error: "not found" });
  }

  async function handleLogin(req, res) {
    if (!isSameOrigin(req)) {
      req.resume();
      return sendLogin(req, res, 403, "Yêu cầu không hợp lệ (khác nguồn gốc).");
    }
    const ip = clientIp(req);
    const params = new URLSearchParams(await readBody(req, MAX_FORM_BODY));
    const locked = lockInfo(ip);
    if (locked) {
      return sendLogin(req, res, 429, `Đăng nhập sai quá nhiều lần. Hãy thử lại sau ${Math.ceil(locked / 60e3)} phút.`);
    }
    // Count the attempt before the async password check: otherwise many parallel requests all
    // pass the lock check above and get evaluated. A successful login clears the counter again.
    noteFailure(ip);
    const ok = await checkCredentials(params.get("username") || "", params.get("password") || "");
    if (!ok) {
      const left = lockInfo(ip);
      log(`login failed from ${ip}${left ? " (locked)" : ""}`);
      return left
        ? sendLogin(req, res, 429, `Đăng nhập sai quá nhiều lần. Hãy thử lại sau ${Math.ceil(left / 60e3)} phút.`)
        : sendLogin(req, res, 401, "Sai tên đăng nhập hoặc mật khẩu.");
    }
    failures.delete(ip);
    const id = crypto.randomBytes(32).toString("base64url");
    sessions.set(id, { createdAt: now(), expiresAt: now() + SESSION_TTL_MS });
    log(`login ok from ${ip}`);
    securityHeaders(req, res);
    return redirect(res, "/usage", { "Set-Cookie": sessionCookie(req, id, SESSION_TTL_MS / 1000) });
  }

  function remoteState() {
    const hb = sync.heartbeat;
    const ageMs = hb ? now() - hb.receivedAt : null;
    return {
      heartbeat: hb,
      heartbeatAgeMs: ageMs,
      online: Boolean(hb) && ageMs <= ONLINE_MS,
      remoteControlEnabled: Boolean(hb && hb.remoteControlEnabled),
      proxyRunning: Boolean(hb && hb.proxyRunning),
    };
  }

  // POST /api/cloud/commands: queue start/stop/restart after re-checking the admin password.
  // Every outcome is written to the audit log; the password itself never is.
  async function handleCommand(req, res) {
    const ip = clientIp(req);
    const reject = (action, httpStatus, code, message) => {
      commands.record({ action, ip, status: "rejected", result: message });
      log(`command rejected (${code}) from ${ip}`);
      return sendJson(res, httpStatus, { ok: false, code, message });
    };
    const json = String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json");
    if (!isSameOrigin(req) || !json) {
      req.resume();
      return reject("", 403, "cross_site", "Yêu cầu khác nguồn gốc bị từ chối.");
    }
    let body;
    try {
      body = JSON.parse(await readBody(req, MAX_FORM_BODY));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      return reject("", 400, "bad_request", "Dữ liệu gửi lên không hợp lệ.");
    }
    const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const action = typeof b.action === "string" ? b.action.slice(0, 32) : "";
    const locked = lockInfo(ip);
    if (locked) return reject(action, 429, "locked", `Nhập sai mật khẩu quá nhiều lần. Thử lại sau ${Math.ceil(locked / 60e3)} phút.`);
    // Shares the login lockout counter; counted before the async check (see handleLogin).
    noteFailure(ip);
    if (!(await checkPassword(b.password))) {
      const left = lockInfo(ip);
      return left
        ? reject(action, 429, "locked", `Nhập sai mật khẩu quá nhiều lần. Thử lại sau ${Math.ceil(left / 60e3)} phút.`)
        : reject(action, 401, "wrong_password", "Sai mật khẩu.");
    }
    failures.delete(ip);
    if (!ACTIONS.includes(action)) return reject(action, 400, "invalid_action", "Lệnh không hợp lệ (chỉ cho phép bật, tắt, khởi động lại).");
    const st = remoteState();
    if (!st.remoteControlEnabled) return reject(action, 409, "disabled", "Máy local chưa bật điều khiển từ xa.");
    if (!st.online) return reject(action, 409, "offline", "Máy local đang offline (không có heartbeat trong 60 giây).");
    if (commands.hasActive()) return reject(action, 409, "busy", "Đang có một lệnh khác chờ thực hiện.");
    if (commands.acceptedSince(COMMAND_RATE_WINDOW_MS) >= COMMAND_RATE_MAX) {
      return reject(action, 429, "rate_limited", "Quá nhiều lệnh trong 10 phút. Hãy thử lại sau.");
    }
    const entry = commands.record({ action, ip, status: "pending", result: "Đang chờ máy local nhận lệnh.", accepted: true });
    log(`command ${action} queued from ${ip}`);
    return sendJson(res, 202, { ok: true, command: entry });
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end("ok");
    }
    if (p.startsWith("/api/sync/")) return handleSync(req, res, p);

    if (req.method === "GET" && p === "/black-hole.webm") {
      const videoPath = path.join(here, "black-hole.webm");
      if (!fs.existsSync(videoPath)) return sendJson(res, 404, { ok: false, error: "not found" });
      const data = fs.readFileSync(videoPath);
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (m) {
          const start = m[1] ? Number(m[1]) : 0;
          const end = m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
          if (start <= end && start < data.length) {
            res.writeHead(206, {
              "Content-Type": "video/webm",
              "Content-Range": `bytes ${start}-${end}/${data.length}`,
              "Accept-Ranges": "bytes",
              "Content-Length": end - start + 1,
              "Cache-Control": "public, max-age=86400",
            });
            return res.end(data.subarray(start, end + 1));
          }
        }
      }
      res.writeHead(200, {
        "Content-Type": "video/webm",
        "Accept-Ranges": "bytes",
        "Content-Length": data.length,
        "Cache-Control": "public, max-age=86400",
      });
      return res.end(data);
    }

    if (req.method === "GET" && STATIC_ASSETS[p]) {
      const [file, type] = STATIC_ASSETS[p];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(path.join(SHARED_DIR, file)));
    }

    if (p === "/login") {
      if (req.method === "POST") return handleLogin(req, res);
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      if (getSession(req)) return redirect(res, "/usage");
      return sendLogin(req, res, 200);
    }

    if (p === "/logout") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      req.resume();
      if (!isSameOrigin(req)) return sendJson(res, 403, { ok: false, error: "cross-origin request rejected" });
      const s = getSession(req);
      if (s) sessions.delete(s.id);
      return redirect(res, "/login", { "Set-Cookie": sessionCookie(req, "", 0) });
    }

    const session = getSession(req);
    const isApi = p.startsWith("/api/");
    if (!session) {
      req.resume();
      if (isApi) return sendJson(res, 401, { ok: false, error: "login required" });
      if (req.method === "GET" && p === "/") return sendLandingPage(req, res);
      if (req.method === "GET" && p === "/usage") return redirect(res, "/login");
      return sendJson(res, 404, { ok: false, error: "not found" });
    }

    if (p === "/api/cloud/commands" && req.method === "POST") return handleCommand(req, res);
    if (req.method !== "GET") return sendJson(res, 404, { ok: false, error: "not found" });
    if (p === "/api/cloud/commands") return sendJson(res, 200, { ...remoteState(), commands: commands.recent(50) });
    if (p === "/") return redirect(res, "/usage");
    if (p === "/usage") return sendUsagePage(req, res);
    if (p === "/api/usage/summary") {
      const s = summarizeRecords(store.all(), url.searchParams.get("range") || "24h", now(), { provider: url.searchParams.get("provider") || "" });
      const st = cloudStatus();
      s.collector = {
        cloud: true,
        storedRecords: st.count,
        lastSyncAt: st.lastSyncAt,
        lastRecordsAt: st.lastRecordsAt,
        heartbeat: st.heartbeat,
        lastOkAt: st.lastSyncAt,
        lastError: st.heartbeat && st.heartbeat.lastError ? st.heartbeat.lastError : "",
      };
      return sendJson(res, 200, s);
    }
    if (p === "/api/usage/credentials") {
      if (!credentials) return sendJson(res, 200, { ok: false, error: "Máy local chưa gửi danh sách tài khoản.", files: [] });
      return sendJson(res, 200, { ok: true, files: credentials.files, receivedAt: credentials.receivedAt });
    }
    if (p === "/api/usage/export.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="cliproxy-usage-${new Date(now()).toISOString().slice(0, 10)}.csv"`,
      });
      return res.end(recordsToCsv(store.all()));
    }
    if (p === "/api/cloud/status") return sendJson(res, 200, cloudStatus());
    return sendJson(res, 404, { ok: false, error: "not found" });
  }

  const server = http.createServer(async (req, res) => {
    try {
      securityHeaders(req, res);
      await route(req, res);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) log(`error: ${err.message}`);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: status === 500 ? "internal error" : err.message });
      else res.end();
    }
  });

  let timer = null;

  return {
    server,
    // Resolves with the bound port.
    listen(port = 0, host = "0.0.0.0") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          timer = setInterval(() => {
            prune();
            sweep();
          }, 3600e3);
          timer.unref();
          resolve(server.address().port);
        });
      });
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  let app;
  try {
    app = createCloudServer({
      adminUsername: process.env.ADMIN_USERNAME,
      adminPassword: process.env.ADMIN_PASSWORD,
      syncToken: process.env.SYNC_TOKEN,
      dataDir: process.env.DATA_DIR || "./data",
      trustProxy: process.env.TRUST_PROXY === "1",
    });
  } catch (err) {
    console.error(`Refusing to start: ${err.message}`);
    process.exit(1);
  }
  const port = Number(process.env.PORT || 10000);
  app
    .listen(port, process.env.HOST || "0.0.0.0")
    .then((p) => console.log(`[cloud] CLIProxy usage cloud dashboard listening on port ${p}`))
    .catch((err) => {
      console.error(`Cannot listen on port ${port}: ${err.message}`);
      process.exit(1);
    });
  const shutdown = () => app.close().then(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
