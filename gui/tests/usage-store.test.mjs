import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { summarizeRecords, recordsToCsv, createRecordStore, createUsageStore, recordKey } from "../usage-store.mjs";
import { makeRecords, tempDir, writeJsonl } from "./helpers.mjs";

test("summarizeRecords aggregates totals, groups and series", () => {
  const now = Date.UTC(2026, 5, 1, 12);
  const recs = makeRecords(44, { now, days: 0.5 });
  const s = summarizeRecords(recs, "24h", now);
  const sum = (k) => recs.reduce((a, r) => a + r[k], 0);
  assert.equal(s.totals.requests, 44);
  assert.equal(s.totals.failed, recs.filter((r) => r.failed).length);
  assert.equal(s.totals.success + s.totals.failed, 44);
  assert.equal(s.totals.in, sum("in"));
  assert.equal(s.totals.out, sum("out"));
  assert.equal(s.totals.total, sum("total"));
  assert.equal(s.series.reduce((a, b) => a + b.requests, 0), 44);
  assert.equal(s.byModel.reduce((a, g) => a + g.requests, 0), 44);
  assert.equal(s.byAccount.length, 4);
  assert.ok(s.byModel[0].total >= s.byModel[1].total, "sorted by total");
  assert.equal(s.topErrors[0].error, "429 rate limited");
  assert.equal(s.recent.length, 44);
  assert.equal(s.range, "24h");
  assert.ok(s.totals.latencyP95 >= s.totals.latencyP50);
});

test("summarizeRecords filters by range and falls back to 24h", () => {
  const now = Date.now();
  const recs = makeRecords(30, { now, days: 10 });
  const one = summarizeRecords(recs, "1h", now);
  assert.ok(one.totals.requests < 30);
  const all = summarizeRecords(recs, "30d", now);
  assert.equal(all.totals.requests, 30);
  assert.equal(summarizeRecords(recs, "bogus", now).range, "24h");
});

test("recordsToCsv escapes quotes and neutralises formulas", () => {
  const csv = recordsToCsv([{ ts: 0, model: '=HYPERLINK("x")', provider: "a,b", in: 1, out: 2, failed: false }]);
  const lines = csv.split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith("ts,model,provider"));
  assert.ok(lines[1].includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(lines[1].includes('"a,b"'));
});

test("createRecordStore loads, prunes old records and rewrites the file", () => {
  const dir = tempDir("store");
  const file = path.join(dir, "usage.jsonl");
  const fresh = makeRecords(5);
  const old = { ...fresh[0], id: "old", ts: Date.now() - 100 * 24 * 3600e3 };
  writeJsonl(file, [old, ...fresh]);
  fs.appendFileSync(file, "not json\n");
  const store = createRecordStore(file);
  store.load();
  assert.equal(store.count(), 5);
  assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 5);
  assert.equal(store.recordsSince(fresh[3].ts).length, 2);
  store.append(makeRecords(2, { prefix: "new" }));
  assert.equal(store.count(), 7);
  const reloaded = createRecordStore(file);
  reloaded.load();
  assert.equal(reloaded.count(), 7);
  assert.notEqual(recordKey(fresh[0]), recordKey(fresh[1]));
});

test("createUsageStore keeps the local summary shape and exposes record accessors", () => {
  const dir = tempDir("usage");
  const recs = makeRecords(12);
  writeJsonl(path.join(dir, "usage.jsonl"), recs);
  // Empty management key: the collector never touches the network.
  const store = createUsageStore({ dataDir: dir, getConfig: () => ({ port: 1, managementKey: "" }) });
  store.start();
  store.stop();
  const s = store.summary("30d");
  assert.equal(s.totals.requests, 12);
  assert.equal(s.collector.storedRecords, 12);
  assert.ok(s.collector.lastError.includes("management key"));
  assert.ok(s.collector.file.endsWith("usage.jsonl"));
  assert.equal(store.allRecords().length, 12);
  assert.equal(store.recordsSince(recs[10].ts).length, 2);
  assert.equal(store.status().storedRecords, 12);
  assert.ok(store.exportCsv().split("\n").length === 13);
  store.clear();
  assert.equal(store.summary("30d").totals.requests, 0);
});

// Regression (verifier): prototype property names were treated as valid ranges, producing an
// empty summary with no bucketMs and range "__proto__".
test("summarizeRecords treats prototype names as unknown ranges", () => {
  const now = Date.now();
  const recs = makeRecords(30, { now, days: 0.5 });
  const ref = summarizeRecords(recs, "24h", now);
  for (const key of ["__proto__", "constructor", "toString", "hasOwnProperty", undefined, null]) {
    const s = summarizeRecords(recs, key, now);
    assert.equal(s.range, "24h", String(key));
    assert.equal(s.bucketMs, 3600e3, String(key));
    assert.equal(s.totals.requests, ref.totals.requests, String(key));
  }
});

test("summarizeRecords ranks providers and filters every aggregate by provider", () => {
  const now = Date.UTC(2026, 5, 1, 12);
  const recs = makeRecords(30, { now, days: 0.5 }).map((r, i) => ({ ...r, provider: ["codex", "antigravity", "claude"][i % 3] }));
  recs.push({ ...recs[0], id: "no-provider", provider: "" });
  const all = summarizeRecords(recs, "24h", now);
  assert.deepEqual(all.providers, ["antigravity", "claude", "codex", "unknown"]);
  assert.equal(all.byProvider.reduce((a, g) => a + g.requests, 0), all.totals.requests);
  assert.equal(all.provider, "");
  const only = summarizeRecords(recs, "24h", now, { provider: "antigravity" });
  assert.equal(only.totals.requests, 10);
  assert.deepEqual(only.byProvider.map((g) => g.key), ["antigravity"]);
  assert.ok(only.recent.every((r) => r.provider === "antigravity"));
  assert.deepEqual(only.providers, all.providers, "filter options stay complete");
  assert.equal(summarizeRecords(recs, "24h", now, { provider: "nope" }).totals.requests, 0);
});
