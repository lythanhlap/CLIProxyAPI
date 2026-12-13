import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeRecord, sanitizeCredentials, sanitizeHeartbeat, cleanString } from "../cloud/sanitize.mjs";
import { makeRecords } from "./helpers.mjs";

test("sanitizeRecord keeps valid records intact", () => {
  const [r] = makeRecords(1);
  assert.deepEqual(sanitizeRecord(r), r);
});

test("sanitizeRecord rejects bad timestamps and non-objects", () => {
  const now = Date.now();
  for (const bad of [null, 5, "x", [], { ts: "123" }, { ts: NaN }, { ts: Infinity }, { ts: now - 91 * 864e5 }, { ts: now + 2 * 864e5 }]) {
    assert.equal(sanitizeRecord(bad, { now }), null, JSON.stringify(bad));
  }
});

test("sanitizeRecord coerces types, clamps numbers and truncates strings", () => {
  const r = sanitizeRecord({
    ts: Date.now(),
    id: "a".repeat(500),
    model: { evil: true },
    provider: "p\u0000\u001b[31m",
    in: -5,
    out: "12",
    total: 1e20,
    latency: Infinity,
    ttft: true,
    failed: "yes",
    stream: 1,
    status: 99999,
    error: "e".repeat(1000),
    extra: "dropped",
    __proto__: { polluted: 1 },
  });
  assert.equal(r.id.length, 200);
  assert.equal(r.model, "unknown");
  assert.equal(r.provider, "p[31m");
  assert.equal(r.in, 0);
  assert.equal(r.out, 12);
  assert.equal(r.total, 1e12);
  assert.equal(r.latency, 0);
  assert.equal(r.ttft, 0);
  assert.equal(r.failed, false);
  assert.equal(r.stream, false);
  assert.equal(r.status, 0);
  assert.equal(r.error.length, 300);
  assert.equal("extra" in r, false);
  assert.equal(r.polluted, undefined);
});

test("sanitizeCredentials whitelists fields and bounds signals", () => {
  const signals = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
  signals.obj = { nested: 1 };
  const files = sanitizeCredentials({
    files: [
      { authIndex: "1", email: "a@b.c", disabled: true, success: "3", quotaSignals: signals, quotaObservedAt: "2026-01-01", access_token: "SECRET" },
      "garbage",
    ],
  });
  assert.equal(files.length, 1);
  const f = files[0];
  assert.equal(f.email, "a@b.c");
  assert.equal(f.disabled, true);
  assert.equal(f.success, 3);
  assert.equal(f.observedAt, "2026-01-01");
  assert.equal(Object.keys(f.quotaSignals).length, 50);
  assert.equal(JSON.stringify(f).includes("SECRET"), false);
  assert.equal(sanitizeCredentials({ files: "x" }), null);
  assert.equal(sanitizeCredentials({ files: new Array(1001).fill({}) }), null);
});

test("sanitizeHeartbeat and cleanString", () => {
  assert.deepEqual(sanitizeHeartbeat({ proxyRunning: true, collectorOk: "1", lastError: 5, remoteControlEnabled: "yes" }), { proxyRunning: true, collectorOk: false, lastError: "", remoteControlEnabled: false });
  assert.equal(sanitizeHeartbeat({ remoteControlEnabled: true }).remoteControlEnabled, true);
  assert.deepEqual(sanitizeHeartbeat(null), { proxyRunning: false, collectorOk: false, lastError: "", remoteControlEnabled: false });
  assert.equal(cleanString("abc", 2), "ab");
  assert.equal(cleanString(42, 10), "");
});
