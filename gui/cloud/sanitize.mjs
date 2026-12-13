// Validation and sanitisation of data pushed by the local GUI to the cloud dashboard.
// Every field is copied explicitly so unknown fields never reach disk.

const DAY_MS = 24 * 3600e3;
// Records more than this far in the future (clock skew) are rejected.
const MAX_FUTURE_MS = DAY_MS;
const MAX_NUMBER = 1e12;

// Strips control characters and truncates. Non-strings become "".
export function cleanString(v, max) {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max);
}

function cleanCount(v) {
  const n = Number(v);
  if (typeof v === "boolean" || !Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n), MAX_NUMBER);
}

const RECORD_STRINGS = {
  id: 200,
  model: 200,
  upstreamModel: 200,
  provider: 64,
  authIndex: 200,
  authId: 300,
  authType: 64,
  key: 64,
  endpoint: 300,
  error: 300,
  effort: 32,
  tier: 32,
  session: 200,
  ua: 120,
};
const RECORD_COUNTS = ["in", "out", "reasoning", "cached", "total", "latency", "ttft"];

// Returns a clean record, or null when the record is unusable (bad timestamp, not an object).
export function sanitizeRecord(r, { now = Date.now(), retentionDays = 90 } = {}) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const ts = Number(r.ts);
  if (typeof r.ts !== "number" || !Number.isFinite(ts)) return null;
  if (ts < now - retentionDays * DAY_MS || ts > now + MAX_FUTURE_MS) return null;
  const out = { ts: Math.round(ts) };
  for (const [k, max] of Object.entries(RECORD_STRINGS)) out[k] = cleanString(r[k], max);
  if (!out.model) out.model = "unknown";
  if (!out.provider) out.provider = "unknown";
  for (const k of RECORD_COUNTS) out[k] = cleanCount(r[k]);
  out.failed = r.failed === true;
  out.stream = r.stream === true;
  const status = Number(r.status);
  out.status = Number.isInteger(status) && status >= 0 && status <= 999 ? status : 0;
  return out;
}

const MAX_SIGNALS = 50;

function cleanSignals(sig) {
  const out = {};
  if (!sig || typeof sig !== "object" || Array.isArray(sig)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(sig)) {
    if (n >= MAX_SIGNALS) break;
    const key = cleanString(k, 64);
    if (!key) continue;
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
    else if (typeof v === "string") out[key] = cleanString(v, 100);
    else continue;
    n++;
  }
  return out;
}

export const MAX_CREDENTIAL_FILES = 1000;

export function sanitizeCredential(f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const observed = f.observedAt ?? f.quotaObservedAt;
  return {
    authIndex: cleanString(f.authIndex, 200),
    id: cleanString(f.id, 300),
    name: cleanString(f.name, 300),
    provider: cleanString(f.provider, 64),
    email: cleanString(f.email, 320),
    plan: cleanString(f.plan, 40),
    status: cleanString(f.status, 64),
    statusMessage: cleanString(f.statusMessage, 300),
    disabled: f.disabled === true,
    unavailable: f.unavailable === true,
    quotaBlocked: f.quotaBlocked === true,
    success: cleanCount(f.success),
    failed: cleanCount(f.failed),
    quotaSignals: cleanSignals(f.quotaSignals),
    nextRetryAfter: typeof f.nextRetryAfter === "string" ? cleanString(f.nextRetryAfter, 64) : null,
    observedAt: typeof observed === "string" ? cleanString(observed, 64) : typeof observed === "number" && Number.isFinite(observed) ? observed : null,
  };
}

// Returns the sanitised file list, or null when the payload shape is invalid.
export function sanitizeCredentials(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.files)) return null;
  if (body.files.length > MAX_CREDENTIAL_FILES) return null;
  return body.files.map(sanitizeCredential).filter(Boolean);
}

export function sanitizeHeartbeat(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  return {
    proxyRunning: b.proxyRunning === true,
    collectorOk: b.collectorOk === true,
    lastError: cleanString(b.lastError, 300),
    remoteControlEnabled: b.remoteControlEnabled === true,
  };
}
