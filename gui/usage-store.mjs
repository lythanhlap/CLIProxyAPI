// Usage collector: drains the proxy's in-memory usage queue, persists compact
// records to a JSONL file and serves aggregated statistics to the dashboards.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const RETENTION_DAYS = 90;
const POLL_INTERVAL_MS = 3000;
const BATCH = 1000;

function mgmtRequest(cfg, pathname) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: cfg.port,
        path: pathname,
        method: "GET",
        headers: { Authorization: `Bearer ${cfg.managementKey}` },
        timeout: 5000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            return resolve({ ok: false, status: res.statusCode, error: body.slice(0, 300) });
          }
          try {
            resolve({ ok: true, data: JSON.parse(body) });
          } catch (e) {
            resolve({ ok: false, error: e.message });
          }
        });
      }
    );
    req.on("error", (err) => resolve({ ok: false, error: err.message }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "timeout" });
    });
    req.end();
  });
}

function maskKey(key) {
  const k = String(key || "");
  if (!k) return "";
  if (k.length <= 8) return k.slice(0, 2) + "…";
  return k.slice(0, 4) + "…" + k.slice(-4);
}

// Convert a raw queue record into the compact persisted form.
function compact(r) {
  const t = r.tokens || {};
  const ts = Date.parse(r.timestamp) || Date.now();
  return {
    ts,
    id: r.execution_id || r.request_id || "",
    model: r.alias || r.model || "unknown",
    upstreamModel: r.model || "",
    provider: r.provider || "unknown",
    authIndex: r.auth_index || "",
    authId: r.auth_id || "",
    authType: r.auth_type || "",
    key: maskKey(r.api_key),
    endpoint: r.endpoint || "",
    in: Number(t.input_tokens) || 0,
    out: Number(t.output_tokens) || 0,
    reasoning: Number(t.reasoning_tokens) || 0,
    cached: Number(t.cached_tokens || t.cache_read_tokens) || 0,
    total: Number(t.total_tokens) || (Number(t.input_tokens) || 0) + (Number(t.output_tokens) || 0),
    latency: Number(r.latency_ms) || 0,
    ttft: Number(r.ttft_ms) || 0,
    failed: Boolean(r.failed),
    status: (r.fail && r.fail.status_code) || (r.failed ? 0 : 200),
    error: r.failed && r.fail ? String(r.fail.body || r.fail.code || "").slice(0, 300) : "",
    stream: Boolean(r.stream),
    effort: r.reasoning_effort || "",
    tier: r.effective_service_tier || r.service_tier || "",
    session: r.session_id || "",
    ua: String(r.user_agent || "").slice(0, 120),
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

export const RETENTION_DAYS_DEFAULT = RETENTION_DAYS;

export const RANGES = {
  "1h": { ms: 3600e3, bucket: 60e3 },
  "24h": { ms: 24 * 3600e3, bucket: 3600e3 },
  "7d": { ms: 7 * 24 * 3600e3, bucket: 6 * 3600e3 },
  "30d": { ms: 30 * 24 * 3600e3, bucket: 24 * 3600e3 },
  "90d": { ms: 90 * 24 * 3600e3, bucket: 24 * 3600e3 },
};

// Stable identity of a record, used to dedupe records pushed to the cloud dashboard.
export function recordKey(r) {
  return r.id ? `${r.id}|${r.ts}` : `~${r.ts}|${r.model}|${r.authIndex}|${r.in}|${r.out}|${r.total}|${r.latency}`;
}

// Aggregates records (sorted by ts ascending) for the dashboard. Pure: it never touches disk.
// opts.provider limits every aggregate to one provider; "providers" always lists all of them.
export function summarizeRecords(records, rangeKey, now = Date.now(), opts = {}) {
  // Own keys only: "__proto__", "constructor", ... must fall back to 24h like any unknown range.
  if (!Object.hasOwn(RANGES, rangeKey)) rangeKey = "24h";
  const range = RANGES[rangeKey];
  const from = now - range.ms;
  const inRange = records.filter((r) => r.ts >= from);
  const providerOf = (r) => r.provider || "unknown";
  const providerFilter = typeof opts.provider === "string" ? opts.provider.slice(0, 64) : "";
  const providers = [...new Set(inRange.map(providerOf))].sort();
  const rows = providerFilter ? inRange.filter((r) => providerOf(r) === providerFilter) : inRange;

  const totals = { requests: 0, success: 0, failed: 0, in: 0, out: 0, reasoning: 0, cached: 0, total: 0 };
  const latencies = [];
  const ttfts = [];
  const group = () => new Map();
  const byModel = group();
  const byAccount = group();
  const byKey = group();
  const byEndpoint = group();
  const byProvider = group();
  const errors = new Map();

  const firstBucket = Math.floor(from / range.bucket) * range.bucket;
  const nBuckets = Math.ceil((now - firstBucket) / range.bucket);
  const series = Array.from({ length: nBuckets }, (_, i) => ({
    t: firstBucket + i * range.bucket,
    requests: 0,
    failed: 0,
    in: 0,
    out: 0,
    total: 0,
  }));

  const add = (map, key, r, extra) => {
    let g = map.get(key);
    if (!g) {
      g = { key, requests: 0, failed: 0, in: 0, out: 0, reasoning: 0, cached: 0, total: 0, latencySum: 0, last: 0, ...extra };
      map.set(key, g);
    }
    g.requests++;
    if (r.failed) g.failed++;
    g.in += r.in;
    g.out += r.out;
    g.reasoning += r.reasoning;
    g.cached += r.cached;
    g.total += r.total;
    g.latencySum += r.latency;
    g.last = Math.max(g.last, r.ts);
  };

  for (const r of rows) {
    totals.requests++;
    if (r.failed) totals.failed++;
    else totals.success++;
    totals.in += r.in;
    totals.out += r.out;
    totals.reasoning += r.reasoning;
    totals.cached += r.cached;
    totals.total += r.total;
    if (r.latency > 0) latencies.push(r.latency);
    if (r.ttft > 0) ttfts.push(r.ttft);

    const b = series[Math.floor((r.ts - firstBucket) / range.bucket)];
    if (b) {
      b.requests++;
      if (r.failed) b.failed++;
      b.in += r.in;
      b.out += r.out;
      b.total += r.total;
    }

    add(byModel, r.model, r, { provider: r.provider });
    add(byAccount, r.authIndex || r.authId || "unknown", r, { authId: r.authId, provider: r.provider });
    add(byKey, r.key || "(không có key)", r);
    add(byEndpoint, r.endpoint || "unknown", r);
    add(byProvider, providerOf(r), r);
    if (r.failed) {
      const k = `${r.status} ${String(r.error || "").slice(0, 80)}`;
      errors.set(k, (errors.get(k) || 0) + 1);
    }
  }

  latencies.sort((a, b) => a - b);
  ttfts.sort((a, b) => a - b);
  const finish = (map) =>
    [...map.values()]
      .map((g) => ({ ...g, avgLatency: g.requests ? Math.round(g.latencySum / g.requests) : 0 }))
      .sort((a, b) => b.total - a.total || b.requests - a.requests);

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  let todayTokens = 0;
  let todayRequests = 0;
  for (let i = records.length - 1; i >= 0 && records[i].ts >= todayStart.getTime(); i--) {
    if (records[i].ts > now) continue;
    todayTokens += records[i].total;
    todayRequests++;
  }

  return {
    range: rangeKey,
    bucketMs: range.bucket,
    generatedAt: now,
    today: { tokens: todayTokens, requests: todayRequests },
    totals: {
      ...totals,
      successRate: totals.requests ? totals.success / totals.requests : 0,
      latencyP50: percentile(latencies, 50),
      latencyP95: percentile(latencies, 95),
      ttftP50: percentile(ttfts, 50),
      rpm: rows.filter((r) => r.ts >= now - 60e3).length,
    },
    series,
    byModel: finish(byModel),
    byAccount: finish(byAccount),
    byKey: finish(byKey),
    byEndpoint: finish(byEndpoint),
    byProvider: finish(byProvider),
    providers,
    provider: providerFilter,
    topErrors: [...errors.entries()].map(([k, n]) => ({ error: k, count: n })).sort((a, b) => b.count - a.count).slice(0, 10),
    recent: rows.slice(-100).reverse(),
  };
}

const CSV_COLS = ["ts", "model", "provider", "authIndex", "key", "endpoint", "in", "out", "reasoning", "cached", "total", "latency", "ttft", "failed", "status", "stream", "effort", "tier"];

export function recordsToCsv(records) {
  const esc = (v) => {
    let s = String(v ?? "");
    // Neutralise spreadsheet formulas in text cells (CSV injection).
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [CSV_COLS.join(",")];
  for (const r of records) {
    lines.push(CSV_COLS.map((c) => (c === "ts" ? new Date(r.ts).toISOString() : esc(r[c]))).join(","));
  }
  return lines.join("\n");
}

// JSONL-backed record list with retention, shared by the local collector and the cloud dashboard.
export function createRecordStore(file, { retentionDays = RETENTION_DAYS } = {}) {
  let records = [];
  const cutoff = () => Date.now() - retentionDays * 24 * 3600e3;
  const writeAll = () =>
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""));

  function load() {
    records = [];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) return;
    const min = cutoff();
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.ts >= min) records.push(rec);
      } catch {
        // skip malformed line
      }
    }
    records.sort((a, b) => a.ts - b.ts);
    // Rewrite the file when old records were pruned.
    if (records.length < lines.filter((l) => l.trim()).length) writeAll();
  }

  function append(batch) {
    if (!batch.length) return;
    records.push(...batch);
    records.sort((a, b) => a.ts - b.ts);
    fs.appendFileSync(file, batch.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }

  // Drops records older than the retention window; returns the number removed.
  function prune() {
    const min = cutoff();
    const before = records.length;
    records = records.filter((r) => r.ts >= min);
    if (records.length !== before) writeAll();
    return before - records.length;
  }

  function clear() {
    records = [];
    fs.writeFileSync(file, "");
  }

  return {
    file,
    load,
    append,
    prune,
    clear,
    all: () => records,
    count: () => records.length,
    recordsSince: (ts) => records.filter((r) => r.ts >= ts),
    summary: (rangeKey) => summarizeRecords(records, rangeKey),
    exportCsv: () => recordsToCsv(records),
  };
}

export function createUsageStore({ dataDir, getConfig, log }) {
  const store = createRecordStore(path.join(dataDir, "usage.jsonl"));
  let timer = null;
  let polling = false;
  const state = { lastPollAt: null, lastOkAt: null, lastError: "", collected: 0 };
  // The proxy bans an IP for 30 minutes after 5 bad management keys, so a key that was
  // rejected once is never retried automatically.
  let rejectedKey = null;

  function authGuard(cfg) {
    if (!cfg.managementKey) {
      return "Chưa có management key: hãy khởi động proxy từ GUI hoặc đặt biến CLIPROXY_MANAGEMENT_KEY.";
    }
    if (cfg.managementKey === rejectedKey) {
      return "HTTP 401: management key bị proxy từ chối (đã dừng thử lại để tránh bị khoá IP).";
    }
    return "";
  }

  function noteAuthFailure(cfg, res) {
    if (res.status === 401 || res.status === 403) rejectedKey = cfg.managementKey;
  }

  function append(batch) {
    if (!batch.length) return;
    store.append(batch);
    state.collected += batch.length;
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const cfg = getConfig();
      state.lastPollAt = Date.now();
      const guard = authGuard(cfg);
      if (guard) {
        state.lastError = guard;
        return;
      }
      for (let i = 0; i < 20; i++) {
        const res = await mgmtRequest(cfg, `/v8/management/observability/usage/queue?count=${BATCH}`);
        if (!res.ok) {
          noteAuthFailure(cfg, res);
          state.lastError = res.status ? `HTTP ${res.status}: ${res.error}` : res.error;
          return;
        }
        state.lastOkAt = Date.now();
        state.lastError = "";
        const items = Array.isArray(res.data) ? res.data : [];
        const batch = items
          .filter((it) => it && typeof it === "object" && (it.tokens || it.model))
          .map(compact);
        append(batch);
        if (items.length < BATCH) return;
      }
    } catch (err) {
      state.lastError = err.message;
    } finally {
      polling = false;
    }
  }

  function start() {
    store.load();
    log?.(`Đã nạp ${store.count()} bản ghi usage từ ${store.file}`);
    poll();
    timer = setInterval(poll, POLL_INTERVAL_MS);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function summary(rangeKey, provider = "") {
    return {
      ...summarizeRecords(store.all(), rangeKey, Date.now(), { provider }),
      collector: { ...state, storedRecords: store.count(), file: store.file },
    };
  }

  async function credentials() {
    const cfg = getConfig();
    const guard = authGuard(cfg);
    if (guard) return { ok: false, error: guard, files: [] };
    const res = await mgmtRequest(cfg, "/v8/management/credentials");
    noteAuthFailure(cfg, res);
    if (!res.ok) return { ok: false, error: res.status ? `HTTP ${res.status}` : res.error, files: [] };
    const files = (res.data.files || []).map((f) => ({
      authIndex: f.auth_index || "",
      id: f.id || "",
      name: f.name || "",
      provider: f.provider || "",
      email: f.email || f.label || f.account || "",
      // Subscription plan (e.g. plus, pro, team), used by the "Theo gói" card.
      plan: f.account_type || f.plan_type || "",
      status: f.status || "",
      statusMessage: f.status_message || "",
      disabled: Boolean(f.disabled),
      unavailable: Boolean(f.unavailable),
      quotaBlocked: Boolean(f.quota_blocked),
      success: Number(f.success) || 0,
      failed: Number(f.failed) || 0,
      quotaSignals: (f.quota && f.quota.signals) || {},
      quotaObservedAt: (f.quota && f.quota.observed_at) || null,
      nextRetryAfter: f.next_retry_after || null,
    }));
    return { ok: true, files };
  }

  return {
    start,
    stop,
    poll,
    summary,
    credentials,
    clear: () => store.clear(),
    exportCsv: () => store.exportCsv(),
    // Read-only accessors used by the cloud pusher.
    allRecords: () => store.all(),
    recordsSince: (ts) => store.recordsSince(ts),
    status: () => ({ ...state, storedRecords: store.count() }),
  };
}
