// Pushes local usage records, credential snapshots and heartbeats to the read-only cloud
// dashboard (gui/cloud/server.mjs). Settings live in <dataDir>/cloud-sync.json.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { recordKey } from "./usage-store.mjs";

const SYNC_INTERVAL_MS = 10e3;
const CRED_INTERVAL_MS = 30e3;
const MAX_BACKOFF_MS = 5 * 60e3;
const BATCH_SIZE = 2000;
const REQUEST_TIMEOUT_MS = 30e3;
const RETENTION_MS = 90 * 24 * 3600e3;
// A count-mismatch full resend is attempted at most this often.
const FULL_RESYNC_MIN_GAP_MS = 10 * 60e3;
// Remote control: only these actions are ever executed; older commands are ignored.
export const REMOTE_ACTIONS = ["start", "stop", "restart"];
export const COMMAND_MAX_AGE_MS = 2 * 60e3;
const MAX_EXECUTED_IDS = 200;
// Account linking: the cloud the "Đăng nhập để đồng bộ" button points to when no URL is saved.
export const DEFAULT_CLOUD_URL = "https://token-usage-monitor.onrender.com";
const LINK_TTL_MS = 10 * 60e3;

export function maskToken(t) {
  const s = String(t || "");
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return s.slice(0, 4) + "••••" + s.slice(-4);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Returns { ok, url } with the trailing slash removed, or { ok: false, error }.
export function validateCloudUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, error: "Chưa nhập URL cloud." };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "URL không hợp lệ." };
  }
  if (u.username || u.password) return { ok: false, error: "URL không được chứa tài khoản/mật khẩu." };
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname))) {
    return { ok: false, error: "URL phải dùng https:// (chỉ localhost/127.0.0.1 được dùng http://)." };
  }
  return { ok: true, url: (u.origin + u.pathname).replace(/\/+$/, "") };
}

// proxyControl: { start, stop, restart, isRunning } callbacks used for remote commands. The
// start/stop/restart callbacks resolve to { ok, message }. Without them remote control is off.
export function createCloudSync({ dataDir, usageStore, getHeartbeat, proxyControl, log, env = process.env, intervalMs = SYNC_INTERVAL_MS, credIntervalMs = CRED_INTERVAL_MS }) {
  const file = path.join(dataDir, "cloud-sync.json");
  const commandsFile = path.join(dataDir, "cloud-commands.json");
  let settings = { enabled: false, url: "", token: "", allowRemoteControl: false, account: "", deviceName: "" };
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    settings = {
      enabled: saved.enabled === true,
      url: String(saved.url || ""),
      token: String(saved.token || ""),
      allowRemoteControl: saved.allowRemoteControl === true,
      // Set when the token came from signing in to a cloud account (see beginLink).
      account: String(saved.account || ""),
      deviceName: String(saved.deviceName || ""),
    };
  } catch {
    // no settings yet
  }
  // Ids of remote commands already handled (with their result), oldest first. Persisted so a
  // command is never executed twice, even across restarts.
  let executed = [];
  try {
    const saved = JSON.parse(fs.readFileSync(commandsFile, "utf8"));
    if (Array.isArray(saved.executed)) executed = saved.executed.filter((e) => e && typeof e.id === "string").slice(-MAX_EXECUTED_IDS);
  } catch {
    // nothing executed yet
  }
  const envUrl = env.CLIPROXY_CLOUD_URL || "";
  const envToken = env.CLIPROXY_CLOUD_TOKEN || "";
  const defaultUrl = env.CLIPROXY_DEFAULT_CLOUD_URL || DEFAULT_CLOUD_URL;
  // One sign-in at a time: { state, verifier, url, expiresAt }.
  let pendingLink = null;

  const state = {
    lastSyncAt: null,
    lastAttemptAt: null,
    lastError: "",
    pushedCount: 0,
    cloudCount: null,
    failures: 0,
    lastCommand: null,
  };
  // Keys of records the cloud is known to hold; reset on cloud mismatch.
  let pushed = new Set();
  let primed = false;
  let lastEpoch = null;
  let lastFullAt = 0;
  let lastCredAt = 0;
  let timer = null;
  let running = false;
  let stopped = true;

  // Effective settings: environment variables override the saved file.
  function effective() {
    const url = envUrl || settings.url;
    const token = envToken || settings.token;
    const enabled = envUrl && envToken ? true : settings.enabled;
    return { enabled: Boolean(enabled && url && token), url, token };
  }

  function status() {
    const e = effective();
    return {
      enabled: e.enabled,
      url: e.url,
      token: maskToken(e.token),
      hasToken: Boolean(e.token),
      source: envUrl || envToken ? "env" : "file",
      lastSyncAt: state.lastSyncAt,
      lastAttemptAt: state.lastAttemptAt,
      lastError: state.lastError,
      pushedCount: state.pushedCount,
      cloudCount: state.cloudCount,
      allowRemoteControl: settings.allowRemoteControl,
      lastCommand: state.lastCommand,
      account: envUrl || envToken ? "" : settings.account,
      deviceName: settings.deviceName,
      defaultUrl,
    };
  }

  const remoteControlOn = () => settings.allowRemoteControl === true && Boolean(proxyControl);

  async function request(base, token, method, pathname, body, retried = false) {
    let res;
    try {
      res = await fetch(base + pathname, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: "error",
      });
    } catch (err) {
      // A pooled keep-alive socket may have been closed by a restarted server: retry once. Every
      // sync call is idempotent (records are deduped, snapshots overwrite, results are final).
      if (!retried && err.name !== "TimeoutError") return request(base, token, method, pathname, body, true);
      const cause = err.cause && err.cause.code ? ` (${err.cause.code})` : "";
      throw new Error(`Không kết nối được cloud: ${err.name === "TimeoutError" ? "hết thời gian chờ" : err.message}${cause}`);
    }
    const text = await res.text();
    if (res.status === 401) {
      throw new Error(
        settings.account && !envToken
          ? "Cloud từ chối token của máy này (HTTP 401): máy đã bị huỷ liên kết hoặc tài khoản đã bị xoá. Hãy bấm “Đăng nhập để đồng bộ” lại."
          : "Cloud từ chối token đồng bộ (HTTP 401). Kiểm tra lại SYNC_TOKEN."
      );
    }
    if (!res.ok) throw new Error(`Cloud trả về HTTP ${res.status}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Cloud trả về dữ liệu không phải JSON (sai URL?).");
    }
  }

  async function pushRecords(e) {
    const st = await request(e.url, e.token, "GET", "/api/sync/state");
    const all = usageStore.allRecords();
    const now = Date.now();
    const cutoff = now - RETENTION_MS;
    const localNewest = all.length ? all[all.length - 1].ts : 0;
    const cloudCount = Number(st.count) || 0;
    const cloudLastTs = Number(st.lastTs) || 0;
    state.cloudCount = cloudCount;

    // A new epoch means the cloud lost its data (e.g. ephemeral disk after a restart).
    const epoch = typeof st.epoch === "string" ? st.epoch : null;
    const epochChanged = lastEpoch !== null && epoch !== lastEpoch;
    lastEpoch = epoch;
    // The cloud should hold at least every local record up to its newest timestamp.
    let expected = 0;
    for (const r of all) if (r.ts >= cutoff && r.ts <= cloudLastTs) expected++;
    const mismatch = cloudCount === 0 || cloudLastTs > localNewest || expected > cloudCount;
    // Heuristic mismatches are retried at most every 10 minutes so records the cloud rejects
    // cannot cause a resend loop.
    const full = all.length > 0 && (epochChanged || (mismatch && (!primed || now - lastFullAt > FULL_RESYNC_MIN_GAP_MS)));
    if (full) {
      pushed = new Set();
      primed = true;
      lastFullAt = now;
      log?.(`Đồng bộ cloud: gửi lại toàn bộ (cloud có ${cloudCount} bản ghi).`);
    } else if (!primed) {
      // First run against a populated cloud: assume everything up to its watermark is there.
      const lastIds = new Set(Array.isArray(st.lastIds) ? st.lastIds : []);
      for (const r of all) {
        if (r.ts < cloudLastTs || (r.ts === cloudLastTs && lastIds.has(r.id))) pushed.add(recordKey(r));
      }
      primed = true;
    }

    const pending = all.filter((r) => r.ts >= cutoff && !pushed.has(recordKey(r)));
    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
      const batch = pending.slice(i, i + BATCH_SIZE);
      const res = await request(e.url, e.token, "POST", "/api/sync/records", { records: batch });
      for (const r of batch) pushed.add(recordKey(r));
      state.pushedCount += Number(res.accepted) || 0;
      state.cloudCount = Number(res.count) || state.cloudCount;
    }
  }

  async function pushCredentials(e) {
    const creds = await usageStore.credentials();
    if (!creds.ok) return;
    await request(e.url, e.token, "POST", "/api/sync/credentials", { files: creds.files });
    lastCredAt = Date.now();
  }

  async function pushHeartbeat(e) {
    const hb = getHeartbeat ? getHeartbeat() : {};
    await request(e.url, e.token, "POST", "/api/sync/heartbeat", {
      proxyRunning: Boolean(hb.proxyRunning),
      collectorOk: Boolean(hb.collectorOk),
      lastError: String(hb.lastError || "").slice(0, 300),
      remoteControlEnabled: remoteControlOn(),
    });
  }

  function saveExecuted() {
    executed = executed.slice(-MAX_EXECUTED_IDS);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(commandsFile, JSON.stringify({ executed }));
  }

  // Decides and (for allowlisted, fresh commands) executes one remote command.
  async function runCommand(cmd) {
    const age = Number.isFinite(cmd.ageMs) ? cmd.ageMs : Date.now() - Number(cmd.createdAt);
    if (!REMOTE_ACTIONS.includes(cmd.action)) {
      return { status: "rejected", message: "Lệnh không được phép (chỉ cho phép start/stop/restart)." };
    }
    // A negative age (cloud clock tricks or a future createdAt) is as untrustworthy as a stale one.
    if (!Number.isFinite(age) || age < 0 || age > COMMAND_MAX_AGE_MS) {
      return { status: "expired", message: "Lệnh quá 2 phút, đã bỏ qua." };
    }
    try {
      const r = (await proxyControl[cmd.action]()) || {};
      return { status: r.ok === false ? "failed" : "done", message: String(r.message || (r.ok === false ? "Thất bại." : "Đã thực hiện.")) };
    } catch (err) {
      return { status: "failed", message: String(err.message || err) };
    }
  }

  // Fetches queued commands from the cloud and runs each id at most once. Only called when the
  // user opted in to remote control.
  async function processCommands(e) {
    const res = await request(e.url, e.token, "GET", "/api/sync/commands");
    const list = Array.isArray(res.commands) ? res.commands.slice(0, 20) : [];
    for (const raw of list) {
      if (!raw || typeof raw.id !== "string" || !/^[0-9a-f]{32}$/.test(raw.id)) continue;
      let entry = executed.find((x) => x.id === raw.id);
      if (!entry) {
        // Remember the id before executing so a crash mid-way can never cause a second run.
        // typeof check: String() on a crafted object can throw and abort the whole batch.
        entry = { id: raw.id, action: typeof raw.action === "string" ? raw.action.slice(0, 32) : "", status: "running", message: "" };
        executed.push(entry);
        saveExecuted();
        const result = await runCommand(raw);
        Object.assign(entry, result, { at: Date.now() });
        saveExecuted();
        log?.(`Lệnh từ xa "${entry.action}": ${entry.status} — ${entry.message}`);
        state.lastCommand = { action: entry.action, status: entry.status, message: entry.message, at: entry.at };
      } else if (entry.status === "running") {
        // Interrupted earlier: report it as failed instead of running it again.
        Object.assign(entry, { status: "failed", message: "Bị gián đoạn trước khi có kết quả; không chạy lại." });
        saveExecuted();
      }
      await request(e.url, e.token, "POST", `/api/sync/commands/${raw.id}/result`, {
        status: entry.status,
        message: entry.message,
        proxyRunning: Boolean(proxyControl && proxyControl.isRunning && proxyControl.isRunning()),
      });
    }
  }

  // One full sync pass. Resolves to true on success; never throws.
  async function syncOnce() {
    const e = effective();
    if (!e.enabled) return false;
    const check = validateCloudUrl(e.url);
    if (!check.ok) {
      state.lastError = check.error;
      return false;
    }
    e.url = check.url;
    if (running) return false;
    running = true;
    state.lastAttemptAt = Date.now();
    try {
      // Commands first (latency-sensitive), then the heartbeat so the cloud sees the new state.
      let commandError = null;
      if (remoteControlOn()) {
        try {
          await processCommands(e);
        } catch (err) {
          commandError = err;
        }
      }
      await pushHeartbeat(e);
      await pushRecords(e);
      if (Date.now() - lastCredAt >= credIntervalMs) await pushCredentials(e);
      if (commandError) throw commandError;
      state.lastSyncAt = Date.now();
      state.lastError = "";
      state.failures = 0;
      return true;
    } catch (err) {
      state.failures++;
      state.lastError = err.message;
      return false;
    } finally {
      running = false;
    }
  }

  function schedule(delay) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      await syncOnce();
      const backoff = state.failures ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** state.failures) : intervalMs;
      schedule(backoff);
    }, delay);
    timer.unref?.();
  }

  function start() {
    stopped = false;
    schedule(1000);
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = null;
  }

  // Saves settings from the browser. An empty token keeps the saved one (the browser only sees it masked).
  function writeSettings() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2), { mode: 0o600 });
  }

  // Forgets what the cloud is known to hold, so the next pass re-reads its state.
  function resetSyncState(changedTarget) {
    pushed = new Set();
    primed = false;
    lastEpoch = null;
    lastCredAt = 0;
    state.failures = 0;
    if (changedTarget) state.pushedCount = 0;
    state.lastError = "";
  }

  function saveSettings(body) {
    const enabled = body.enabled === true;
    const allowRemoteControl = body.allowRemoteControl === true;
    const url = String(body.url || "").trim();
    const token = String(body.token || "").trim() || settings.token;
    const previousUrl = settings.url;
    if (url || enabled) {
      const check = validateCloudUrl(url);
      if (!check.ok) return { ok: false, message: check.error };
      settings.url = check.url;
    } else {
      settings.url = "";
    }
    if (enabled && !token) return { ok: false, message: "Chưa nhập token đồng bộ (SYNC_TOKEN)." };
    if (token.length > 512) return { ok: false, message: "Token quá dài." };
    const changedTarget = settings.token !== token;
    // A pasted token is not tied to the signed-in account any more.
    const keepAccount = !changedTarget && settings.url === previousUrl;
    settings = {
      enabled,
      url: settings.url,
      token,
      allowRemoteControl,
      account: keepAccount ? settings.account : "",
      deviceName: keepAccount ? settings.deviceName : "",
    };
    writeSettings();
    // A new target or token means the cloud state must be re-read from scratch.
    resetSyncState(changedTarget);
    log?.(`Đã lưu cấu hình đồng bộ cloud (${enabled ? "bật" : "tắt"}, điều khiển từ xa ${allowRemoteControl ? "bật" : "tắt"}).`);
    if (!stopped) schedule(0);
    return { ok: true, status: status() };
  }

  // Checks URL + token without pushing anything.
  async function test(body = {}) {
    const e = effective();
    const check = validateCloudUrl(String(body.url || "").trim() || e.url);
    if (!check.ok) return { ok: false, message: check.error };
    const token = String(body.token || "").trim() || e.token;
    if (!token) return { ok: false, message: "Chưa có token đồng bộ." };
    try {
      const st = await request(check.url, token, "GET", "/api/sync/state");
      return {
        ok: true,
        message: `Kết nối thành công. Cloud đang có ${Number(st.count) || 0} bản ghi.`,
        count: Number(st.count) || 0,
        lastTs: Number(st.lastTs) || 0,
      };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  const b64url = (buf) => Buffer.from(buf).toString("base64url");

  // Starts "sign in to sync": returns the cloud URL the browser must open. The cloud asks the
  // user to log in and approve, then redirects to <callbackBase>/cloud-link/callback with a
  // one-time code that completeLink() exchanges (with the PKCE verifier) for a device token.
  function beginLink({ url, callbackBase, deviceName } = {}) {
    if (envUrl || envToken) {
      return { ok: false, message: "Đồng bộ đang được cấu hình bằng biến môi trường CLIPROXY_CLOUD_URL / CLIPROXY_CLOUD_TOKEN." };
    }
    const check = validateCloudUrl(String(url || "").trim() || settings.url || defaultUrl);
    if (!check.ok) return { ok: false, message: check.error };
    const verifier = b64url(crypto.randomBytes(32));
    pendingLink = { state: b64url(crypto.randomBytes(24)), verifier, url: check.url, expiresAt: Date.now() + LINK_TTL_MS };
    const name = String(deviceName || os.hostname() || "Máy tính").slice(0, 64);
    const q = new URLSearchParams({
      callback: `${callbackBase}/cloud-link/callback`,
      state: pendingLink.state,
      challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
      name,
    });
    return { ok: true, authorizeUrl: `${check.url}/link?${q}` };
  }

  // Handles the browser coming back from the cloud. Never throws.
  async function completeLink({ state: st, code, error } = {}) {
    const p = pendingLink;
    if (!p || p.expiresAt < Date.now() || typeof st !== "string" || st !== p.state) {
      return { ok: false, message: "Yêu cầu liên kết không hợp lệ hoặc đã hết hạn. Hãy bấm lại “Đăng nhập để đồng bộ” trong ứng dụng." };
    }
    pendingLink = null;
    if (error) return { ok: false, message: "Bạn đã từ chối liên kết máy này với tài khoản cloud." };
    if (typeof code !== "string" || !code) return { ok: false, message: "Thiếu mã liên kết từ cloud." };
    let res;
    let data = {};
    try {
      res = await fetch(p.url + "/api/link/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier: p.verifier }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: "error",
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      return { ok: false, message: `Không kết nối được cloud: ${err.message}` };
    }
    if (!res.ok || typeof data.token !== "string" || !data.token) {
      return { ok: false, message: data.message || `Cloud trả về HTTP ${res.status}.` };
    }
    settings = {
      enabled: true,
      url: p.url,
      token: data.token.slice(0, 512),
      allowRemoteControl: settings.allowRemoteControl,
      account: String(data.account || "").slice(0, 200),
      deviceName: String(data.deviceName || "").slice(0, 64),
    };
    writeSettings();
    resetSyncState(true);
    log?.(`Đã liên kết với tài khoản cloud ${settings.account} (${p.url}).`);
    if (!stopped) schedule(0);
    return { ok: true, account: settings.account, url: p.url };
  }

  // Forgets the device token (the device stays listed on the cloud until removed there).
  function unlink() {
    settings = { ...settings, enabled: false, token: "", account: "", deviceName: "" };
    writeSettings();
    resetSyncState(true);
    log?.("Đã đăng xuất khỏi tài khoản cloud trên máy này.");
    return { ok: true, status: status() };
  }

  return { start, stop, status, saveSettings, test, syncOnce, beginLink, completeLink, unlink };
}
