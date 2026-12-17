// Cloud dashboard for CLIProxyAPI usage. Each local GUI ("device") pushes usage records,
// credential snapshots and heartbeats here with a Bearer token; browsers log in to view the data
// of their own account only.
//
// Accounts: optional built-in admin (ADMIN_USERNAME / ADMIN_PASSWORD, with the legacy shared
// SYNC_TOKEN), plus self-service accounts (email + password sign-up and/or Google sign-in).
// Devices are linked from the local app through /link (loopback redirect + PKCE), which issues
// a per-device sync token. Storage: files under DATA_DIR, or Postgres when DATABASE_URL is set.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sanitizeRecord, sanitizeCredentials, sanitizeHeartbeat, cleanString } from "./sanitize.mjs";
import { createCommandQueue, ACTIONS } from "./commands.mjs";
import { createFileDriver, connectPostgres } from "./db.mjs";
import { esc, loginCard, signupCard, linkCard, messageCard, accountCard } from "./pages.mjs";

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
const GOOGLE_COOKIE = "cp_g";
const LOCK_MAX_FAILS = 5;
const LOCK_MS = 15 * 60e3;
const MAX_SYNC_BODY = 5 * 1024 * 1024;
const MAX_FORM_BODY = 16 * 1024;
const MAX_RECORDS_PER_REQUEST = 5000;
const MAX_LOCK_ENTRIES = 10000;
// Remote control: a PC counts as online while heartbeats are fresher than this.
const ONLINE_MS = 60e3;
const COMMAND_RATE_WINDOW_MS = 10 * 60e3;
const COMMAND_RATE_MAX = 10;
const COMMAND_RESULT_RE = /^\/api\/sync\/commands\/([0-9a-f]{32})\/result$/;
const DEVICE_DELETE_RE = /^\/account\/devices\/([0-9a-f]{16})\/delete$/;
// Users without a password (Google only) confirm remote commands with a recent sign-in.
const REAUTH_MS = 15 * 60e3;
const SIGNUP_WINDOW_MS = 3600e3;
const SIGNUP_MAX_PER_IP = 5;
const LINK_CODE_TTL_MS = 5 * 60e3;
const MAX_LINK_CODES = 1000;
const MAX_LINK_CODES_PER_USER = 3;
const MAX_DEVICES_PER_USER = 20;
const DEFAULT_MAX_RECORDS_PER_ACCOUNT = 200000;
const TENANT_IDLE_MS = 2 * 3600e3;
const TOKEN_CACHE_MS = 60e3;
const LEGACY_DEVICE = "legacy";
const ADMIN_ID = "admin";
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const GOOGLE_DEFAULTS = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
};

const STATIC_ASSETS = {
  "/theme.css": ["theme.css", "text/css; charset=utf-8"],
  "/shell.js": ["shell.js", "text/javascript; charset=utf-8"],
  "/tour.js": ["tour.js", "text/javascript; charset=utf-8"],
  "/quota.js": ["quota.js", "text/javascript; charset=utf-8"],
};
// Files next to server.mjs served with byte-range support (video seeking).
const MEDIA_ASSETS = {
  "/black-hole.webm": ["black-hole.webm", "video/webm"],
  // Shared with the desktop GUI (gui/), so these live in SHARED_DIR.
  "/install-guide.mp4": ["install-guide.mp4", "video/mp4", SHARED_DIR],
  "/install-guide-poster.jpg": ["install-guide-poster.jpg", "image/jpeg", SHARED_DIR],
  "/install-guide-mac.mp4": ["install-guide-mac.mp4", "video/mp4", SHARED_DIR],
  "/install-guide-mac-poster.jpg": ["install-guide-mac-poster.jpg", "image/jpeg", SHARED_DIR],
  "/usage-guide.mp4": ["usage-guide.mp4", "video/mp4", SHARED_DIR],
  "/usage-guide-poster.jpg": ["usage-guide-poster.jpg", "image/jpeg", SHARED_DIR],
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

const sha256Hex = (s) => sha256(s).toString("hex");
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const randomId = (bytes) => crypto.randomBytes(bytes).toString("hex");

// Constant-time string comparison (hashing first equalises lengths).
export function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

// Only same-site relative paths are accepted as post-login destinations.
export function safeNext(v) {
  const s = typeof v === "string" ? v : "";
  // Browsers drop tabs/newlines and treat "\\" as "/" in URLs: "/\t/evil" would leave the site.
  if (!s.startsWith("/") || s.length > 2048 || /[\x00-\x20\x7f\\]/.test(s)) return "";
  try {
    if (new URL(s, "http://x.invalid").origin !== "http://x.invalid") return "";
  } catch {
    return "";
  }
  return s;
}

// Validates the parameters the local app sends to /link. Returns null when anything is off.
export function parseLinkParams(get) {
  const callback = String(get("callback") || "");
  const state = String(get("state") || "");
  const challenge = String(get("challenge") || "");
  const name = cleanString(String(get("name") || ""), 64).trim();
  let u;
  try {
    u = new URL(callback);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !LOOPBACK_HOSTS.has(u.hostname) || u.username || u.password) return null;
  if (u.pathname !== "/cloud-link/callback" || u.search || u.hash) return null;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  return { callback: u.origin + u.pathname, state, challenge, name };
}

// Validates and normalises options; throws with a readable message when the config is unsafe.
// Desktop app downloads: /download/setup and /download/portable redirect to the newest "gui-v*" release asset.
const DEFAULT_DOWNLOAD_REPO = "lythanhlap/CLIProxyAPI";
const DOWNLOAD_CACHE_MS = 10 * 60 * 1000;
// macOS builds (beta) are uploaded by the gui-macos workflow a few minutes after the release; until
// then /download/mac-* falls back to the release page.
const DOWNLOAD_KINDS = {
  setup: /-setup\.exe$/i,
  portable: /-portable\.exe$/i,
  "mac-arm64": /-mac-arm64\.dmg$/i,
  "mac-x64": /-mac-x64\.dmg$/i,
};

// The GitHub API often rate-limits shared hosting IPs (60 calls/hour without a token), so when it fails
// the newest tag is read from the web redirect of /releases/latest and asset URLs follow the build's
// file names (CLIProxyUsage-<version>-setup.exe / -portable.exe). Sizes are unknown in that case.
// The macOS .dmg files are uploaded later by CI, so they are listed only when their URL exists.
async function fetchGithubReleases(repo) {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "cliproxy-cloud" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    if (pickDesktopRelease(list)) return list;
    throw new Error("no gui release in the API answer");
  } catch (err) {
    const res = await fetch(`https://github.com/${repo}/releases/latest`, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": "cliproxy-cloud" },
      signal: AbortSignal.timeout(8000),
    });
    const m = /\/releases\/tag\/(gui-v([0-9][\w.-]*))$/.exec(res.headers.get("location") || "");
    if (!m) throw new Error(`GitHub releases: API ${err.message}; latest is not a gui release`);
    const base = `https://github.com/${repo}/releases/download/${m[1]}/CLIProxyUsage-${m[2]}`;
    const macAssets = [];
    for (const arch of ["arm64", "x64"]) {
      const url = `${base}-mac-${arch}.dmg`;
      try {
        const head = await fetch(url, { method: "HEAD", redirect: "manual", headers: { "User-Agent": "cliproxy-cloud" }, signal: AbortSignal.timeout(8000) });
        if (head.status >= 300 && head.status < 400) macAssets.push({ name: `CLIProxyUsage-${m[2]}-mac-${arch}.dmg`, browser_download_url: url });
      } catch {
        // Unknown: leave the macOS build out rather than link to a missing file.
      }
    }
    return [
      {
        tag_name: m[1],
        html_url: `https://github.com/${repo}/releases/tag/${m[1]}`,
        assets: [
          { name: `CLIProxyUsage-${m[2]}-setup.exe`, browser_download_url: `${base}-setup.exe` },
          { name: `CLIProxyUsage-${m[2]}-portable.exe`, browser_download_url: `${base}-portable.exe` },
          ...macAssets,
        ],
      },
    ];
  }
}

// Picks the newest published desktop release and the URLs of its installers.
export { fetchGithubReleases };

export function pickDesktopRelease(releases) {
  const rel = (Array.isArray(releases) ? releases : []).find(
    (r) => r && !r.draft && !r.prerelease && typeof r.tag_name === "string" && r.tag_name.startsWith("gui-v")
  );
  if (!rel) return null;
  const assets = {};
  for (const [kind, re] of Object.entries(DOWNLOAD_KINDS)) {
    const a = (rel.assets || []).find((x) => x && re.test(String(x.name)) && /^https:\/\/github\.com\//.test(String(x.browser_download_url)));
    if (a) assets[kind] = { url: a.browser_download_url, name: a.name, size: Number(a.size) || 0 };
  }
  return { version: rel.tag_name.slice("gui-v".length), page: /^https:\/\/github\.com\//.test(String(rel.html_url)) ? rel.html_url : "", assets };
}

export function resolveOptions(opts) {
  const adminUsername = String(opts.adminUsername || "admin");
  const adminPassword = opts.adminPassword == null ? "" : String(opts.adminPassword);
  const syncToken = opts.syncToken == null ? "" : String(opts.syncToken);
  if (adminPassword && adminPassword.length < 10) throw new Error("ADMIN_PASSWORD must be at least 10 characters.");
  if (syncToken && !adminPassword) throw new Error("SYNC_TOKEN needs ADMIN_PASSWORD (at least 10 characters) for the admin account.");
  if (syncToken && syncToken.length < 24) throw new Error("SYNC_TOKEN must be at least 24 characters.");
  const g = opts.google || {};
  const google = g.clientId && g.clientSecret ? { ...GOOGLE_DEFAULTS, ...g } : null;
  const allowSignup = opts.allowSignup !== false;
  if (!adminPassword && !allowSignup && !google) {
    throw new Error("Nothing to log in with: set ADMIN_PASSWORD (at least 10 characters), enable sign-up or configure Google.");
  }
  let publicUrl = "";
  if (opts.publicUrl) {
    try {
      publicUrl = new URL(String(opts.publicUrl)).origin;
    } catch {
      throw new Error("PUBLIC_URL is not a valid URL.");
    }
  }
  return {
    adminUsername,
    adminPassword,
    syncToken,
    hasAdmin: Boolean(adminPassword),
    allowSignup,
    maxUsers: Number(opts.maxUsers) > 0 ? Number(opts.maxUsers) : 1000,
    maxRecords: Number(opts.maxRecords) > 0 ? Number(opts.maxRecords) : DEFAULT_MAX_RECORDS_PER_ACCOUNT,
    google,
    publicUrl,
    db: opts.db || null,
    dataDir: path.resolve(opts.dataDir || "./data"),
    trustProxy: Boolean(opts.trustProxy),
    now: opts.now || Date.now,
    log: opts.log || ((msg) => console.log(`[cloud] ${msg}`)),
    downloadRepo: /^[\w.-]+\/[\w.-]+$/.test(String(opts.downloadRepo || "")) ? String(opts.downloadRepo) : DEFAULT_DOWNLOAD_REPO,
    fetchReleases: opts.fetchReleases || null,
  };
}

export function createCloudServer(rawOpts) {
  const opts = resolveOptions(rawOpts);
  const { log, now } = opts;
  fs.mkdirSync(opts.dataDir, { recursive: true });

  const dbReady = Promise.resolve(
    opts.db || createFileDriver({ dataDir: opts.dataDir, createRecordStore, retentionDays: RETENTION_DAYS, adminUserId: ADMIN_ID })
  );
  // Keep an early failure from becoming an unhandled rejection; requests report it.
  dbReady.catch((err) => log(`storage error: ${err.message}`));

  // ---------- Password hashing ----------
  const hashPassword = async (password, saltHex) => (await scrypt(String(password), Buffer.from(saltHex, "hex"), 64)).toString("hex");
  const dummySalt = randomId(16);
  const adminSalt = randomId(16);
  const adminHash = opts.hasAdmin ? hashPassword(opts.adminPassword, adminSalt) : null;
  adminHash?.catch(() => {});

  async function verifyUserPassword(user, password) {
    const pw = typeof password === "string" ? password : "";
    if (user && user.isAdmin) {
      const h = await hashPassword(pw, adminSalt);
      return crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(await adminHash, "hex"));
    }
    if (!user || !user.pwHash || !user.pwSalt) {
      await hashPassword(pw, dummySalt); // same cost whether or not the account exists
      return false;
    }
    const h = await hashPassword(pw, user.pwSalt);
    return crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(user.pwHash, "hex"));
  }

  // ---------- Users ----------
  const adminUser = () => ({ id: ADMIN_ID, isAdmin: true, email: "", name: opts.adminUsername, label: opts.adminUsername, hasPassword: true });

  function decorate(u) {
    if (!u) return null;
    return { ...u, isAdmin: false, label: u.name ? `${u.name} (${u.email})` : u.email, hasPassword: Boolean(u.pwHash) };
  }

  async function loadUser(id) {
    if (id === ADMIN_ID) return opts.hasAdmin ? adminUser() : null;
    return decorate(await (await dbReady).getUser(id));
  }

  // ---------- Tenants (per-account data) ----------
  const tenants = new Map(); // userId -> Promise<tenant>

  // devStats: per-device count/lastTs of the records the device is known to hold, including
  // records another device of the account sent first (t.devExtra, in memory only: after a restart
  // such a device resends once and its duplicates are counted again).
  function computeDevStats(t) {
    t.devStats = new Map();
    const extras = [...t.devExtra.entries()];
    const present = new Set();
    for (const r of t.records.all()) {
      bumpDevStats(t, r, r.dev || LEGACY_DEVICE);
      if (!extras.length) continue;
      const k = recordKey(r);
      present.add(k);
      for (const [dev, set] of extras) if (set.has(k)) bumpDevStats(t, r, dev);
    }
    for (const [, set] of extras) for (const k of set) if (!present.has(k)) set.delete(k);
  }

  function bumpDevStats(t, r, dev) {
    const s = t.devStats.get(dev) || { count: 0, lastTs: 0 };
    s.count++;
    if (r.ts > s.lastTs) s.lastTs = r.ts;
    t.devStats.set(dev, s);
  }

  async function buildTenant(userId) {
    const db = await dbReady;
    const raw = await db.openTenant(userId);
    const t = { userId, records: raw.records, kvGet: raw.kvGet, kvSet: raw.kvSet, heartbeats: new Map(), sync: { lastSyncAt: null, lastRecordsAt: null }, lastAccess: now() };
    t.seen = new Map(t.records.all().map((r) => [recordKey(r), r.dev || LEGACY_DEVICE]));
    t.devExtra = new Map();
    computeDevStats(t);
    // Random id of this data set; changes when the data is wiped so the pusher resends everything.
    const meta = raw.kvGet("meta");
    t.epoch = meta && typeof meta.epoch === "string" && meta.epoch ? meta.epoch : "";
    if (!t.epoch) {
      t.epoch = randomId(12);
      await raw.kvSet("meta", { epoch: t.epoch, createdAt: now() });
    }
    // Credential snapshots per device; the pre-multi-device format is one snapshot.
    const saved = raw.kvGet("credentials");
    t.credentials = {};
    if (saved && saved.devices && typeof saved.devices === "object") t.credentials = saved.devices;
    else if (saved && Array.isArray(saved.files)) t.credentials[LEGACY_DEVICE] = saved;
    const co = raw.commandOptions;
    t.commands = co.file
      ? createCommandQueue({ file: co.file, now })
      : createCommandQueue({
          initial: co.initial,
          now,
          persist: (entries) => {
            t.persistChain = (t.persistChain || Promise.resolve())
              .then(() => raw.kvSet(co.persistKey, entries))
              .catch((err) => log(`command persist failed: ${err.message}`));
          },
        });
    return t;
  }

  async function tenant(userId) {
    let p = tenants.get(userId);
    if (!p) {
      p = buildTenant(userId);
      tenants.set(userId, p);
      p.catch(() => tenants.delete(userId));
    }
    const t = await p;
    t.lastAccess = now();
    return t;
  }

  function lastState(t, deviceId) {
    const s = t.devStats.get(deviceId) || { count: 0, lastTs: 0 };
    const all = t.records.all();
    const lastIds = [];
    if (s.count) {
      for (let i = all.length - 1; i >= 0 && all[i].ts >= s.lastTs; i--) {
        if (all[i].ts !== s.lastTs) continue;
        const mine = (all[i].dev || LEGACY_DEVICE) === deviceId || Boolean(t.devExtra.get(deviceId)?.has(recordKey(all[i])));
        if (mine) lastIds.push(all[i].id);
      }
    }
    return { epoch: t.epoch, count: s.count, lastTs: s.lastTs, lastIds };
  }

  async function ingestRecords(t, deviceId, list) {
    const ts = now();
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    const batch = [];
    for (const raw of list) {
      const r = sanitizeRecord(raw, { now: ts, retentionDays: RETENTION_DAYS });
      if (!r) {
        rejected++;
        continue;
      }
      if (deviceId !== LEGACY_DEVICE) r.dev = deviceId;
      const k = recordKey(r);
      const owner = t.seen.get(k);
      if (owner !== undefined) {
        duplicates++;
        if (owner !== deviceId) {
          let set = t.devExtra.get(deviceId);
          if (!set) t.devExtra.set(deviceId, (set = new Set()));
          if (!set.has(k)) {
            set.add(k);
            bumpDevStats(t, r, deviceId);
          }
        }
        continue;
      }
      if (t.seen.size >= opts.maxRecords) {
        rejected++;
        continue;
      }
      t.seen.set(k, deviceId);
      batch.push(r);
      accepted++;
    }
    await t.records.append(batch);
    for (const r of batch) bumpDevStats(t, r, deviceId);
    return { accepted, duplicates, rejected };
  }

  function mostRecentHeartbeat(t) {
    let best = null;
    for (const [id, hb] of t.heartbeats) if (!best || hb.receivedAt > best.hb.receivedAt) best = { id, hb };
    return best;
  }

  function mergedCredentials(t) {
    const entries = Object.values(t.credentials);
    if (!entries.length) return null;
    return {
      files: entries.flatMap((e) => (Array.isArray(e.files) ? e.files : [])),
      receivedAt: Math.max(...entries.map((e) => Number(e.receivedAt) || 0)),
    };
  }

  function cloudStatus(t) {
    const best = mostRecentHeartbeat(t);
    const creds = mergedCredentials(t);
    return {
      ...t.sync,
      heartbeat: best ? best.hb : null,
      credentialsReceivedAt: creds ? creds.receivedAt : null,
      epoch: t.epoch,
      count: t.records.all().length,
      lastTs: t.records.all().length ? t.records.all()[t.records.all().length - 1].ts : 0,
    };
  }

  // ---------- Request helpers ----------
  const failures = new Map(); // ip -> { count, lockedUntil, last }
  const signups = new Map(); // ip -> [timestamps]
  const linkCodes = new Map(); // code -> { userId, challenge, name, expiresAt }
  const tokenCache = new Map(); // token hash -> { auth, at }
  let revocations = 0; // bumped on every revocation; in-flight lookups then skip the cache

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

  function origin(req) {
    return opts.publicUrl || `${isHttps(req) ? "https" : "http"}://${req.headers.host}`;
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

  // Returns { id, userId, authAt, user } or null.
  async function getSession(req) {
    const id = parseCookies(req)[SESSION_COOKIE];
    if (!id || id.length > 128) return null;
    const db = await dbReady;
    const s = await db.getSession(sha256Hex(id));
    if (!s) return null;
    if (s.expiresAt <= now()) {
      await db.deleteSession(s.idHash);
      return null;
    }
    const user = await loadUser(s.userId);
    if (!user) return null;
    return { ...s, user };
  }

  function sessionCookie(req, value, maxAgeSec) {
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps(req) ? "; Secure" : ""}`;
  }

  async function startSession(req, res, userId, next) {
    const id = crypto.randomBytes(32).toString("base64url");
    const t = now();
    await (await dbReady).createSession({ idHash: sha256Hex(id), userId, createdAt: t, expiresAt: t + SESSION_TTL_MS, authAt: t });
    securityHeaders(req, res);
    return redirect(res, safeNext(next) || "/usage", { "Set-Cookie": sessionCookie(req, id, SESSION_TTL_MS / 1000) });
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
    if (!failures.has(ip) && failures.size >= MAX_LOCK_ENTRIES) failures.delete(failures.keys().next().value);
    failures.set(ip, f);
  }

  function sweep() {
    const t = now();
    for (const [ip, f] of failures) if (f.lockedUntil <= t && t - f.last > LOCK_MS) failures.delete(ip);
    for (const [ip, list] of signups) {
      const fresh = list.filter((x) => t - x < SIGNUP_WINDOW_MS);
      if (fresh.length) signups.set(ip, fresh);
      else signups.delete(ip);
    }
    for (const [code, c] of linkCodes) if (c.expiresAt <= t) linkCodes.delete(code);
    for (const [h, c] of tokenCache) if (t - c.at > TOKEN_CACHE_MS) tokenCache.delete(h);
  }

  // CSRF guard for browser POSTs: Sec-Fetch-Site first (sent even with Referrer-Policy:
  // no-referrer, which makes form posts carry "Origin: null"), then Origin.
  function isSameOrigin(req) {
    const sfs = req.headers["sec-fetch-site"];
    if (sfs) return sfs === "same-origin" || sfs === "none";
    const o = req.headers.origin;
    if (o) {
      const expected = `${isHttps(req) ? "https" : "http"}://${req.headers.host}`;
      return o === expected;
    }
    return true; // non-browser client (no Origin, no Fetch Metadata)
  }

  // Resolves the Bearer token of a sync request to { userId, deviceId, deviceName } or null.
  async function syncAuth(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""));
    if (!m) return null;
    const token = m[1].trim();
    if (opts.syncToken && safeEqual(token, opts.syncToken)) return { userId: ADMIN_ID, deviceId: LEGACY_DEVICE, deviceName: "Máy chính (SYNC_TOKEN)" };
    if (!token.startsWith("cpd_") || token.length > 128) return null;
    const h = sha256Hex(token);
    const t = now();
    const cached = tokenCache.get(h);
    if (cached && t - cached.at < TOKEN_CACHE_MS) return cached.auth;
    const db = await dbReady;
    const gen = revocations;
    const d = await db.getDeviceByTokenHash(h);
    const auth = d ? { userId: d.userId, deviceId: d.id, deviceName: d.name } : null;
    if (auth) {
      if (gen === revocations) tokenCache.set(h, { auth, at: t });
      await db.touchDevice(d.id, t);
    }
    return auth;
  }

  function forgetDeviceTokens(predicate) {
    revocations++;
    for (const [h, c] of tokenCache) if (c.auth && predicate(c.auth)) tokenCache.delete(h);
  }

  // ---------- HTTP helpers ----------
  function securityHeaders(req, res, nonce, formAction = "'self'") {
    const scriptSrc = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; ` +
        `connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action ${formAction}; frame-ancestors 'none'`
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

  async function readJson(req, limit = MAX_SYNC_BODY) {
    const text = await readBody(req, limit);
    try {
      return JSON.parse(text || "{}");
    } catch {
      throw new HttpError(400, "Invalid JSON");
    }
  }

  const readForm = async (req) => new URLSearchParams(await readBody(req, MAX_FORM_BODY));

  const landingTemplate = fs.readFileSync(path.join(here, "landing.html"), "utf8");
  const shellTemplate = fs.readFileSync(path.join(here, "login.html"), "utf8");
  const usageTemplate = fs.readFileSync(path.join(SHARED_DIR, "usage.html"), "utf8");

  function sendLandingPage(req, res) {
    const nonce = crypto.randomBytes(16).toString("base64");
    securityHeaders(req, res, nonce);
    const html = landingTemplate.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
  }

  function sendPage(req, res, status, page, formAction) {
    securityHeaders(req, res, null, formAction);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(shellTemplate.replace("<!--TITLE-->", () => esc(page.title)).replace("<!--CARD-->", () => page.card));
  }

  const loginOptions = (next) => ({ next, google: Boolean(opts.google), signup: opts.allowSignup, adminOnly: !opts.allowSignup && !opts.google });
  const sendLogin = (req, res, status, message = "", next = "") => sendPage(req, res, status, loginCard({ ...loginOptions(next), message }));

  function sendUsagePage(req, res, user) {
    const nonce = crypto.randomBytes(16).toString("base64");
    securityHeaders(req, res, nonce);
    const html = usageTemplate
      // Function replacement: "$" sequences in a user's name must not be expanded.
      .replace('<body data-page="usage">', () => `<body data-page="usage" data-mode="cloud" data-user="${esc(user.label)}">`)
      .replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
  }

  // ---------- Sync API (local GUI -> cloud) ----------
  async function handleSync(req, res, pathname) {
    const auth = await syncAuth(req);
    if (!auth) {
      req.resume();
      return sendJson(res, 401, { ok: false, error: "unauthorized" });
    }
    const t = await tenant(auth.userId);
    const dev = auth.deviceId;
    if (req.method === "GET" && pathname === "/api/sync/state") {
      return sendJson(res, 200, lastState(t, dev));
    }
    if (req.method === "GET" && pathname === "/api/sync/commands") {
      return sendJson(res, 200, { commands: t.commands.deliver(dev) });
    }
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });

    if (pathname === "/api/sync/records") {
      const body = await readJson(req);
      if (!body || !Array.isArray(body.records)) throw new HttpError(400, "records must be an array");
      if (body.records.length > MAX_RECORDS_PER_REQUEST) throw new HttpError(413, `at most ${MAX_RECORDS_PER_REQUEST} records per request`);
      const result = await ingestRecords(t, dev, body.records);
      t.sync.lastSyncAt = now();
      if (result.accepted) t.sync.lastRecordsAt = t.sync.lastSyncAt;
      if (result.accepted || result.rejected) log(`ingest ${auth.userId.slice(0, 8)}: +${result.accepted} dup=${result.duplicates} rejected=${result.rejected}`);
      const st = lastState(t, dev);
      return sendJson(res, 200, { ok: true, ...result, ...st, lastIds: undefined });
    }
    if (pathname === "/api/sync/credentials") {
      const files = sanitizeCredentials(await readJson(req));
      if (!files) throw new HttpError(400, "files must be an array (max 1000)");
      t.credentials[dev] = { files, receivedAt: now(), deviceName: auth.deviceName };
      await t.kvSet("credentials", { devices: t.credentials });
      t.sync.lastSyncAt = t.credentials[dev].receivedAt;
      return sendJson(res, 200, { ok: true, files: files.length });
    }
    const m = COMMAND_RESULT_RE.exec(pathname);
    if (m) {
      const body = await readJson(req);
      const b = body && typeof body === "object" ? body : {};
      const ok = t.commands.complete(m[1], { status: b.status, message: b.message, proxyRunning: b.proxyRunning }, dev);
      if (ok) log(`command ${m[1].slice(0, 8)} result: ${String(b.status).slice(0, 16)}`);
      return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { ok: false, error: "unknown command" });
    }
    if (pathname === "/api/sync/heartbeat") {
      const hb = { ...sanitizeHeartbeat(await readJson(req)), receivedAt: now(), deviceName: auth.deviceName };
      t.heartbeats.set(dev, hb);
      t.sync.lastSyncAt = hb.receivedAt;
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { ok: false, error: "not found" });
  }

  // ---------- Login / sign-up ----------
  async function handleLogin(req, res) {
    if (!isSameOrigin(req)) {
      req.resume();
      return sendLogin(req, res, 403, "Yêu cầu không hợp lệ (khác nguồn gốc).");
    }
    const ip = clientIp(req);
    const params = await readForm(req);
    const next = safeNext(params.get("next"));
    const locked = lockInfo(ip);
    if (locked) {
      return sendLogin(req, res, 429, `Đăng nhập sai quá nhiều lần. Hãy thử lại sau ${Math.ceil(locked / 60e3)} phút.`, next);
    }
    // Count the attempt before the async password check: otherwise many parallel requests all
    // pass the lock check above and get evaluated. A successful login clears the counter again.
    noteFailure(ip);
    const ident = String(params.get("username") || "").trim();
    const password = params.get("password") || "";
    let user = null;
    if (opts.hasAdmin && !ident.includes("@")) {
      const candidate = adminUser();
      const passOk = await verifyUserPassword(candidate, password);
      if (passOk && safeEqual(ident, opts.adminUsername)) user = candidate;
    } else {
      const found = ident.includes("@") ? decorate(await (await dbReady).getUserByEmail(ident.toLowerCase())) : null;
      if (await verifyUserPassword(found, password)) user = found;
    }
    if (!user) {
      const left = lockInfo(ip);
      log(`login failed from ${ip}${left ? " (locked)" : ""}`);
      return left
        ? sendLogin(req, res, 429, `Đăng nhập sai quá nhiều lần. Hãy thử lại sau ${Math.ceil(left / 60e3)} phút.`, next)
        : sendLogin(req, res, 401, opts.allowSignup || opts.google ? "Sai email hoặc mật khẩu." : "Sai tên đăng nhập hoặc mật khẩu.", next);
    }
    failures.delete(ip);
    log(`login ok from ${ip}`);
    return startSession(req, res, user.id, next);
  }

  async function handleSignup(req, res) {
    const ip = clientIp(req);
    const page = (status, message, form = {}) =>
      sendPage(req, res, status, signupCard({ message, google: Boolean(opts.google), ...form }));
    if (!isSameOrigin(req)) {
      req.resume();
      return page(403, "Yêu cầu không hợp lệ (khác nguồn gốc).");
    }
    const params = await readForm(req);
    const next = safeNext(params.get("next"));
    const email = String(params.get("email") || "").trim().toLowerCase();
    const name = cleanString(String(params.get("name") || ""), 64).trim();
    const password = params.get("password") || "";
    const form = { next, email: email.slice(0, 254), name };
    const t = now();
    const recent = (signups.get(ip) || []).filter((x) => t - x < SIGNUP_WINDOW_MS);
    if (recent.length >= SIGNUP_MAX_PER_IP) return page(429, "Bạn đã tạo quá nhiều tài khoản trong 1 giờ. Hãy thử lại sau.", form);
    if (!EMAIL_RE.test(email) || email.length > 254) return page(400, "Email không hợp lệ.", form);
    if (password.length < 8 || password.length > 256) return page(400, "Mật khẩu cần từ 8 đến 256 ký tự.", form);
    if (password !== (params.get("password2") || "")) return page(400, "Hai mật khẩu không khớp.", form);
    const db = await dbReady;
    const existing = await db.getUserByEmail(email);
    if (existing) {
      return page(409, existing.pwHash ? "Email này đã được đăng ký. Hãy đăng nhập." : "Email này đã đăng ký bằng Google. Hãy bấm “Đăng nhập bằng Google”.", form);
    }
    if ((await db.countUsers()) >= opts.maxUsers) return page(503, "Hệ thống đã đủ số tài khoản cho phép. Hãy liên hệ quản trị viên.", form);
    const pwSalt = randomId(16);
    const user = { id: randomId(12), email, name, pwSalt, pwHash: await hashPassword(password, pwSalt), googleSub: null, emailVerified: false, createdAt: t };
    try {
      await db.createUser(user);
    } catch (err) {
      if (err.code === "duplicate") return page(409, "Email này đã được đăng ký. Hãy đăng nhập.", form);
      throw err;
    }
    recent.push(t);
    signups.set(ip, recent);
    log(`signup ${user.id.slice(0, 8)} from ${ip}`);
    return startSession(req, res, user.id, next);
  }

  // ---------- Google sign-in (authorization code + PKCE) ----------
  function googleRedirectUri(req) {
    return `${origin(req)}/auth/google/callback`;
  }

  function startGoogle(req, res, url) {
    const state = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(32));
    const next = safeNext(url.searchParams.get("next"));
    const params = new URLSearchParams({
      client_id: opts.google.clientId,
      redirect_uri: googleRedirectUri(req),
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: b64url(sha256(verifier)),
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    const cookie = `${GOOGLE_COOKIE}=${state}.${verifier}.${b64url(next)}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${isHttps(req) ? "; Secure" : ""}`;
    return redirect(res, `${opts.google.authUrl}?${params}`, { "Set-Cookie": cookie });
  }

  async function googleProfile(req, code, verifier) {
    const tokenRes = await fetch(opts.google.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: opts.google.clientId,
        client_secret: opts.google.clientSecret,
        redirect_uri: googleRedirectUri(req),
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(15e3),
    });
    const tok = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || typeof tok.access_token !== "string") throw new Error(`token exchange failed (HTTP ${tokenRes.status})`);
    const infoRes = await fetch(opts.google.userinfoUrl, {
      headers: { Authorization: `Bearer ${tok.access_token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15e3),
    });
    const info = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok) throw new Error(`userinfo failed (HTTP ${infoRes.status})`);
    return info;
  }

  async function finishGoogle(req, res, url) {
    const clear = `${GOOGLE_COOKIE}=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(req) ? "; Secure" : ""}`;
    res.setHeader("Set-Cookie", clear);
    const [state, verifier, nextEnc] = String(parseCookies(req)[GOOGLE_COOKIE] || "").split(".");
    let next = "";
    try {
      next = safeNext(Buffer.from(nextEnc || "", "base64url").toString("utf8"));
    } catch {
      next = "";
    }
    const fail = (status, message) => sendLogin(req, res, status, message, next);
    if (!state || !verifier || !safeEqual(state, String(url.searchParams.get("state") || ""))) {
      return fail(400, "Phiên đăng nhập Google đã hết hạn hoặc không hợp lệ. Hãy thử lại.");
    }
    if (url.searchParams.get("error")) return fail(401, "Bạn đã huỷ đăng nhập bằng Google.");
    const code = String(url.searchParams.get("code") || "");
    if (!code) return fail(400, "Thiếu mã xác thực từ Google.");
    let info;
    try {
      info = await googleProfile(req, code, verifier);
    } catch (err) {
      log(`google sign-in failed: ${err.message}`);
      return fail(502, "Không xác thực được với Google. Hãy thử lại.");
    }
    const sub = typeof info.sub === "string" ? info.sub.slice(0, 255) : "";
    const email = typeof info.email === "string" ? info.email.trim().toLowerCase() : "";
    if (!sub || !EMAIL_RE.test(email) || !(info.email_verified === true || info.email_verified === "true")) {
      return fail(400, "Tài khoản Google chưa xác minh email.");
    }
    const db = await dbReady;
    let user = await db.getUserByGoogleSub(sub);
    if (!user) {
      const byEmail = await db.getUserByEmail(email);
      if (byEmail) {
        // Google proves the email. An unverified password account with this email might have
        // been registered by someone else: drop its password, sessions and devices.
        const patch = { googleSub: sub, emailVerified: true };
        if (!byEmail.emailVerified && byEmail.pwHash) {
          patch.pwHash = null;
          patch.pwSalt = null;
          await db.deleteUserSessions(byEmail.id);
          for (const d of await db.listDevices(byEmail.id)) await db.deleteDevice(byEmail.id, d.id);
          forgetDeviceTokens((a) => a.userId === byEmail.id);
          for (const [code, c] of linkCodes) if (c.userId === byEmail.id) linkCodes.delete(code);
          tenants.delete(byEmail.id);
          await db.clearTenant(byEmail.id);
          log(`google: reset unverified password account ${byEmail.id.slice(0, 8)}`);
        }
        user = await db.updateUser(byEmail.id, patch);
      } else {
        if (!opts.allowSignup) return fail(403, "Không có tài khoản nào dùng email Google này.");
        if ((await db.countUsers()) >= opts.maxUsers) return fail(503, "Hệ thống đã đủ số tài khoản cho phép.");
        const name = typeof info.name === "string" ? cleanString(info.name, 64).trim() : "";
        try {
          user = await db.createUser({ id: randomId(12), email, name, pwHash: null, pwSalt: null, googleSub: sub, emailVerified: true, createdAt: now() });
        } catch (err) {
          if (err.code === "duplicate") return fail(409, "Tài khoản đang được tạo, hãy thử đăng nhập lại.");
          throw err;
        }
        log(`signup (google) ${user.id.slice(0, 8)}`);
      }
    }
    const id = crypto.randomBytes(32).toString("base64url");
    const t = now();
    await db.createSession({ idHash: sha256Hex(id), userId: user.id, createdAt: t, expiresAt: t + SESSION_TTL_MS, authAt: t });
    return redirect(res, next || "/usage", { "Set-Cookie": [clear, sessionCookie(req, id, SESSION_TTL_MS / 1000)] });
  }

  // ---------- Device linking (local app -> account) ----------
  const LINK_FORM_ACTION = "'self' http://127.0.0.1:* http://localhost:* http://[::1]:*";

  async function handleLinkPage(req, res, url, session) {
    const p = parseLinkParams((k) => url.searchParams.get(k));
    if (!p) {
      return sendPage(req, res, 400, messageCard({ title: "CLIProxy — Liên kết", heading: "Liên kết không hợp lệ", message: "Đường dẫn liên kết bị thiếu hoặc sai. Hãy bấm lại “Đăng nhập để đồng bộ” trong ứng dụng.", links: [["/", "Về trang chủ"]] }));
    }
    if (!session) return redirect(res, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
    return sendPage(req, res, 200, linkCard({ user: session.user, deviceName: p.name, fields: { callback: p.callback, state: p.state, challenge: p.challenge, name: p.name } }), LINK_FORM_ACTION);
  }

  async function handleLinkPost(req, res, session) {
    if (!isSameOrigin(req)) {
      req.resume();
      return sendJson(res, 403, { ok: false, error: "cross-origin request rejected" });
    }
    const params = await readForm(req);
    const p = parseLinkParams((k) => params.get(k));
    if (!p) return sendPage(req, res, 400, messageCard({ title: "CLIProxy — Liên kết", heading: "Liên kết không hợp lệ", message: "Dữ liệu liên kết không hợp lệ.", links: [["/usage", "Về dashboard"]] }));
    if (!session) return redirect(res, "/login");
    const back = new URL(p.callback);
    back.searchParams.set("state", p.state);
    if (params.get("decision") !== "allow") {
      back.searchParams.set("error", "access_denied");
      return redirect(res, back.href);
    }
    // At most a few pending codes per account; the oldest is replaced.
    const mine = [...linkCodes].filter(([, c]) => c.userId === session.user.id);
    for (const [code] of mine.slice(0, Math.max(0, mine.length - MAX_LINK_CODES_PER_USER + 1))) linkCodes.delete(code);
    if (linkCodes.size >= MAX_LINK_CODES) sweep();
    if (linkCodes.size >= MAX_LINK_CODES) return sendPage(req, res, 503, messageCard({ title: "CLIProxy — Liên kết", heading: "Hệ thống bận", message: "Hãy thử lại sau ít phút.", links: [] }));
    const code = b64url(crypto.randomBytes(32));
    linkCodes.set(code, { userId: session.user.id, challenge: p.challenge, name: p.name, expiresAt: now() + LINK_CODE_TTL_MS });
    back.searchParams.set("code", code);
    log(`link code issued for ${session.user.id.slice(0, 8)}`);
    return redirect(res, back.href);
  }

  // POST /api/link/exchange { code, verifier } from the local GUI -> a new device token.
  async function handleLinkExchange(req, res) {
    const body = await readJson(req, MAX_FORM_BODY);
    const code = typeof body.code === "string" ? body.code : "";
    const verifier = typeof body.verifier === "string" ? body.verifier : "";
    const entry = linkCodes.get(code);
    if (entry) linkCodes.delete(code); // one attempt per code
    if (!entry || entry.expiresAt <= now() || !verifier || !safeEqual(b64url(sha256(verifier)), entry.challenge)) {
      return sendJson(res, 400, { ok: false, error: "invalid_grant", message: "Mã liên kết không hợp lệ hoặc đã hết hạn. Hãy thử lại." });
    }
    const user = await loadUser(entry.userId);
    if (!user) return sendJson(res, 400, { ok: false, error: "invalid_grant", message: "Tài khoản không còn tồn tại." });
    if ((await (await dbReady).listDevices(user.id)).length >= MAX_DEVICES_PER_USER) {
      return sendJson(res, 409, { ok: false, error: "too_many_devices", message: `Tài khoản đã có ${MAX_DEVICES_PER_USER} máy. Hãy huỷ liên kết máy cũ ở trang Tài khoản.` });
    }
    const token = "cpd_" + b64url(crypto.randomBytes(32));
    const device = { id: randomId(8), userId: user.id, name: entry.name || "Máy tính", tokenHash: sha256Hex(token), createdAt: now(), lastSeenAt: null };
    await (await dbReady).createDevice(device);
    log(`device ${device.id} linked to ${user.id.slice(0, 8)}`);
    return sendJson(res, 200, { ok: true, token, deviceId: device.id, deviceName: device.name, account: user.label });
  }

  // ---------- Account page ----------
  const ACCOUNT_MESSAGES = {
    device_removed: ["Đã huỷ liên kết máy. Máy đó sẽ không gửi dữ liệu được nữa.", true],
    device_missing: ["Không tìm thấy máy này.", false],
    confirm_mismatch: ["Email xác nhận không khớp, tài khoản chưa bị xoá.", false],
    admin_delete: ["Không thể xoá tài khoản quản trị dựng sẵn.", false],
    wrong_password: ["Sai mật khẩu, tài khoản chưa bị xoá.", false],
    locked: ["Nhập sai mật khẩu quá nhiều lần. Hãy thử lại sau 15 phút.", false],
    reauth: ["Để xoá tài khoản, hãy đăng nhập lại bằng Google (lần đăng nhập gần nhất đã quá 15 phút).", false],
  };

  async function accountDevices(session) {
    const list = (await (await dbReady).listDevices(session.user.id)).map((d) => ({ ...d, removable: true }));
    if (session.user.isAdmin && opts.syncToken) {
      const t = await tenant(ADMIN_ID);
      const hb = t.heartbeats.get(LEGACY_DEVICE);
      list.unshift({ id: LEGACY_DEVICE, name: "Máy chính (SYNC_TOKEN)", createdAt: null, lastSeenAt: hb ? hb.receivedAt : null, removable: false });
    }
    return list;
  }

  async function sendAccount(req, res, session, code = "") {
    const [message, ok] = ACCOUNT_MESSAGES[code] || ["", false];
    const page = accountCard({ user: session.user, devices: await accountDevices(session), message, ok, canDelete: !session.user.isAdmin });
    return sendPage(req, res, 200, page);
  }

  async function handleAccountPost(req, res, p, session) {
    if (!isSameOrigin(req)) {
      req.resume();
      return sendJson(res, 403, { ok: false, error: "cross-origin request rejected" });
    }
    const db = await dbReady;
    const dm = DEVICE_DELETE_RE.exec(p);
    if (dm) {
      req.resume();
      const ok = await db.deleteDevice(session.user.id, dm[1]);
      if (ok) {
        forgetDeviceTokens((a) => a.deviceId === dm[1]);
        const t = await tenant(session.user.id);
        t.heartbeats.delete(dm[1]);
        t.devExtra.delete(dm[1]);
        if (t.credentials[dm[1]]) {
          delete t.credentials[dm[1]];
          await t.kvSet("credentials", { devices: t.credentials });
        }
        log(`device ${dm[1]} unlinked by ${session.user.id.slice(0, 8)}`);
      }
      return redirect(res, `/account?m=${ok ? "device_removed" : "device_missing"}`);
    }
    if (p === "/account/delete") {
      const params = await readForm(req);
      if (session.user.isAdmin) return redirect(res, "/account?m=admin_delete");
      if (String(params.get("confirm") || "").trim().toLowerCase() !== session.user.email) return redirect(res, "/account?m=confirm_mismatch");
      if (session.user.hasPassword) {
        const ip = clientIp(req);
        if (lockInfo(ip)) return redirect(res, "/account?m=locked");
        noteFailure(ip);
        if (!(await verifyUserPassword(session.user, params.get("password") || ""))) return redirect(res, "/account?m=wrong_password");
        failures.delete(ip);
      } else if (now() - session.authAt > REAUTH_MS) {
        return redirect(res, "/account?m=reauth");
      }
      const id = session.user.id;
      await db.deleteUser(id);
      forgetDeviceTokens((a) => a.userId === id);
      tenants.delete(id);
      log(`account ${id.slice(0, 8)} deleted`);
      securityHeaders(req, res);
      res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
      return sendPage(req, res, 200, messageCard({ title: "CLIProxy — Đã xoá tài khoản", heading: "Đã xoá tài khoản", message: "Tài khoản và toàn bộ dữ liệu trên cloud đã bị xoá.", ok: true, links: [["/", "Về trang chủ"]] }));
    }
    req.resume();
    return sendJson(res, 404, { ok: false, error: "not found" });
  }

  // ---------- Remote control ----------
  function remoteState(t, selectedId = "") {
    const t0 = now();
    const devices = [...t.heartbeats.entries()]
      .map(([id, hb]) => ({
        id,
        name: hb.deviceName || "Máy tính",
        receivedAt: hb.receivedAt,
        online: t0 - hb.receivedAt <= ONLINE_MS,
        remoteControlEnabled: Boolean(hb.remoteControlEnabled),
        proxyRunning: Boolean(hb.proxyRunning),
      }))
      .sort((a, b) => b.receivedAt - a.receivedAt);
    const target = devices.find((d) => d.id === selectedId) || devices[0] || null;
    const hb = target ? t.heartbeats.get(target.id) : null;
    const ageMs = hb ? t0 - hb.receivedAt : null;
    return {
      heartbeat: hb,
      heartbeatAgeMs: ageMs,
      online: Boolean(hb) && ageMs <= ONLINE_MS,
      remoteControlEnabled: Boolean(hb && hb.remoteControlEnabled),
      proxyRunning: Boolean(hb && hb.proxyRunning),
      deviceId: target ? target.id : "",
      devices,
    };
  }

  // POST /api/cloud/commands: queue start/stop/restart for one of the user's PCs after
  // re-checking the password (or a recent sign-in for Google-only accounts). Every outcome is
  // written to the audit log; the password itself never is.
  async function handleCommand(req, res, session) {
    const ip = clientIp(req);
    const t = await tenant(session.user.id);
    const reject = (action, httpStatus, code, message) => {
      t.commands.record({ action, ip, status: "rejected", result: message });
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
    const user = session.user;
    if (user.hasPassword) {
      const locked = lockInfo(ip);
      if (locked) return reject(action, 429, "locked", `Nhập sai mật khẩu quá nhiều lần. Thử lại sau ${Math.ceil(locked / 60e3)} phút.`);
      // Shares the login lockout counter; counted before the async check (see handleLogin).
      noteFailure(ip);
      if (!(await verifyUserPassword(user, b.password))) {
        const left = lockInfo(ip);
        return left
          ? reject(action, 429, "locked", `Nhập sai mật khẩu quá nhiều lần. Thử lại sau ${Math.ceil(left / 60e3)} phút.`)
          : reject(action, 401, "wrong_password", "Sai mật khẩu.");
      }
      failures.delete(ip);
    } else if (now() - session.authAt > REAUTH_MS) {
      return reject(action, 403, "reauth_required", "Để xác nhận, hãy đăng nhập lại bằng Google (lần đăng nhập gần nhất đã quá 15 phút).");
    }
    if (!ACTIONS.includes(action)) return reject(action, 400, "invalid_action", "Lệnh không hợp lệ (chỉ cho phép bật, tắt, khởi động lại).");
    const wanted = typeof b.deviceId === "string" ? b.deviceId : "";
    if (wanted && !t.heartbeats.has(wanted)) return reject(action, 409, "device_unknown", "Máy đã chọn không còn kết nối. Hãy tải lại trang và chọn lại máy.");
    const st = remoteState(t, wanted);
    if (!st.remoteControlEnabled) return reject(action, 409, "disabled", "Máy local chưa bật điều khiển từ xa.");
    if (!st.online) return reject(action, 409, "offline", "Máy local đang offline (không có heartbeat trong 60 giây).");
    if (t.commands.hasActive()) return reject(action, 409, "busy", "Đang có một lệnh khác chờ thực hiện.");
    if (t.commands.acceptedSince(COMMAND_RATE_WINDOW_MS) >= COMMAND_RATE_MAX) {
      return reject(action, 429, "rate_limited", "Quá nhiều lệnh trong 10 phút. Hãy thử lại sau.");
    }
    const entry = t.commands.record({
      action,
      ip,
      status: "pending",
      result: "Đang chờ máy local nhận lệnh.",
      accepted: true,
      deviceId: st.deviceId,
      deviceName: st.heartbeat.deviceName || "",
    });
    log(`command ${action} queued from ${ip}`);
    return sendJson(res, 202, { ok: true, command: entry });
  }

  // ---------- Desktop app downloads ----------
  const releasesPage = `https://github.com/${opts.downloadRepo}/releases/latest`;
  let downloadCache = { at: 0, value: null, pending: null };
  async function desktopRelease() {
    const fresh = downloadCache.value && now() - downloadCache.at < DOWNLOAD_CACHE_MS;
    if (fresh) return downloadCache.value;
    if (!downloadCache.pending) {
      downloadCache.pending = (opts.fetchReleases || fetchGithubReleases)(opts.downloadRepo)
        .then((list) => {
          const value = pickDesktopRelease(list);
          downloadCache = { at: now(), value, pending: null };
          return value;
        })
        .catch((err) => {
          log(`download lookup failed: ${err.message}`);
          // Keep serving the last known release; retry on a later request.
          downloadCache = { ...downloadCache, pending: null };
          return downloadCache.value;
        });
    }
    return downloadCache.pending;
  }

  async function handleDownload(req, res, kind) {
    const rel = await desktopRelease();
    if (kind === "info") {
      return sendJson(res, 200, rel ? { ok: true, version: rel.version, page: rel.page || releasesPage, assets: rel.assets } : { ok: false, page: releasesPage });
    }
    const asset = rel?.assets?.[kind];
    return redirect(res, asset ? asset.url : rel?.page || releasesPage);
  }

  // ---------- Router ----------
  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end("ok");
    }
    if (p.startsWith("/download/") && (p === "/download/info" || Object.hasOwn(DOWNLOAD_KINDS, p.slice("/download/".length)))) {
      if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      return handleDownload(req, res, p.slice("/download/".length));
    }
    if (p.startsWith("/api/sync/")) return handleSync(req, res, p);
    if (p === "/api/link/exchange") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      return handleLinkExchange(req, res);
    }

    if ((req.method === "GET" || req.method === "HEAD") && MEDIA_ASSETS[p]) {
      const [file, type, dir = here] = MEDIA_ASSETS[p];
      const mediaPath = path.join(dir, file);
      if (!fs.existsSync(mediaPath)) return sendJson(res, 404, { ok: false, error: "not found" });
      const data = fs.readFileSync(mediaPath);
      const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=86400" };
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
      if (m && (m[1] || m[2])) {
        // "bytes=-N" asks for the last N bytes.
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

    if (req.method === "GET" && STATIC_ASSETS[p]) {
      const [file, type] = STATIC_ASSETS[p];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(path.join(SHARED_DIR, file)));
    }

    if (p === "/login") {
      if (req.method === "POST") return handleLogin(req, res);
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const next = safeNext(url.searchParams.get("next"));
      if (await getSession(req)) return redirect(res, next || "/usage");
      return sendLogin(req, res, 200, "", next);
    }

    if (p === "/signup") {
      if (!opts.allowSignup) {
        req.resume();
        return sendLogin(req, res, 403, "Đăng ký tài khoản mới đang tắt.");
      }
      if (req.method === "POST") return handleSignup(req, res);
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const next = safeNext(url.searchParams.get("next"));
      if (await getSession(req)) return redirect(res, next || "/usage");
      return sendPage(req, res, 200, signupCard({ next, google: Boolean(opts.google) }));
    }

    if (p === "/auth/google" || p === "/auth/google/callback") {
      if (!opts.google || req.method !== "GET") return sendJson(res, 404, { ok: false, error: "not found" });
      return p === "/auth/google" ? startGoogle(req, res, url) : finishGoogle(req, res, url);
    }

    if (p === "/logout") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      req.resume();
      if (!isSameOrigin(req)) return sendJson(res, 403, { ok: false, error: "cross-origin request rejected" });
      const s = await getSession(req);
      if (s) await (await dbReady).deleteSession(s.idHash);
      return redirect(res, "/login", { "Set-Cookie": sessionCookie(req, "", 0) });
    }

    const session = await getSession(req);

    if (p === "/link") {
      if (req.method === "POST") return handleLinkPost(req, res, session);
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      return handleLinkPage(req, res, url, session);
    }

    const isApi = p.startsWith("/api/");
    if (!session) {
      req.resume();
      if (isApi) return sendJson(res, 401, { ok: false, error: "login required" });
      if (req.method === "GET" && p === "/") return sendLandingPage(req, res);
      if (req.method === "GET" && p === "/usage") return redirect(res, "/login");
      if (req.method === "GET" && p === "/account") return redirect(res, "/login?next=%2Faccount");
      return sendJson(res, 404, { ok: false, error: "not found" });
    }

    if (req.method === "POST" && p.startsWith("/account/")) return handleAccountPost(req, res, p, session);
    if (p === "/api/cloud/commands" && req.method === "POST") return handleCommand(req, res, session);
    if (req.method !== "GET") return sendJson(res, 404, { ok: false, error: "not found" });
    if (p === "/") return redirect(res, "/usage");
    if (p === "/usage") return sendUsagePage(req, res, session.user);
    if (p === "/account") return sendAccount(req, res, session, String(url.searchParams.get("m") || ""));

    const t = await tenant(session.user.id);
    if (p === "/api/cloud/me") {
      return sendJson(res, 200, { label: session.user.label, email: session.user.email, isAdmin: session.user.isAdmin, confirmWith: session.user.hasPassword ? "password" : "recent_login" });
    }
    if (p === "/api/cloud/commands") {
      return sendJson(res, 200, {
        ...remoteState(t, String(url.searchParams.get("device") || "")),
        confirmWith: session.user.hasPassword ? "password" : "recent_login",
        commands: t.commands.recent(50),
      });
    }
    if (p === "/api/usage/summary") {
      const s = summarizeRecords(t.records.all(), url.searchParams.get("range") || "24h", now(), { provider: url.searchParams.get("provider") || "" });
      const st = cloudStatus(t);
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
      const creds = mergedCredentials(t);
      if (!creds) return sendJson(res, 200, { ok: false, error: "Máy local chưa gửi danh sách tài khoản.", files: [] });
      return sendJson(res, 200, { ok: true, files: creds.files, receivedAt: creds.receivedAt });
    }
    if (p === "/api/usage/export.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="cliproxy-usage-${new Date(now()).toISOString().slice(0, 10)}.csv"`,
      });
      return res.end(recordsToCsv(t.records.all()));
    }
    if (p === "/api/cloud/status") return sendJson(res, 200, cloudStatus(t));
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

  async function housekeeping() {
    sweep();
    const t0 = now();
    try {
      await (await dbReady).sweepSessions(t0);
      for (const [id, p] of tenants) {
        const t = await p;
        if ((await t.records.prune()) > 0) {
          t.seen = new Map(t.records.all().map((r) => [recordKey(r), r.dev || LEGACY_DEVICE]));
          computeDevStats(t);
        }
        if (t0 - t.lastAccess > TENANT_IDLE_MS) tenants.delete(id);
      }
    } catch (err) {
      log(`housekeeping failed: ${err.message}`);
    }
  }

  let timer = null;

  return {
    server,
    ready: dbReady,
    // Resolves with the bound port once storage is ready.
    async listen(port = 0, host = "0.0.0.0") {
      await dbReady;
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          timer = setInterval(housekeeping, 3600e3);
          timer.unref();
          resolve(server.address().port);
        });
      });
    },
    async close() {
      if (timer) clearInterval(timer);
      timer = null;
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

// Builds the options from environment variables (also used by the tests).
export function optionsFromEnv(env) {
  return {
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
    syncToken: env.SYNC_TOKEN,
    dataDir: env.DATA_DIR || "./data",
    trustProxy: env.TRUST_PROXY === "1",
    allowSignup: env.ALLOW_SIGNUP !== "0",
    maxUsers: env.MAX_USERS,
    maxRecords: env.MAX_RECORDS_PER_ACCOUNT,
    publicUrl: env.PUBLIC_URL,
    downloadRepo: env.DOWNLOAD_REPO,
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : null,
  };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  let app;
  try {
    const o = optionsFromEnv(process.env);
    if (process.env.DATABASE_URL) {
      o.db = connectPostgres({ url: process.env.DATABASE_URL, recordKey, retentionDays: RETENTION_DAYS, log: (m) => console.log(`[cloud] ${m}`) });
    }
    app = createCloudServer(o);
  } catch (err) {
    console.error(`Refusing to start: ${err.message}`);
    process.exit(1);
  }
  const port = Number(process.env.PORT || 10000);
  app
    .listen(port, process.env.HOST || "0.0.0.0")
    .then((p) => console.log(`[cloud] CLIProxy usage cloud dashboard listening on port ${p} (storage: ${process.env.DATABASE_URL ? "postgres" : "files"})`))
    .catch((err) => {
      console.error(`Cannot start: ${err.message}`);
      process.exit(1);
    });
  const shutdown = () => app.close().then(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
