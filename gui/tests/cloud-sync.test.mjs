import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCloudSync, validateCloudUrl, maskToken } from "../cloud-sync.mjs";
import { createRecordStore, summarizeRecords } from "../usage-store.mjs";
import { SYNC_TOKEN, makeRecords, tempDir, startCloud, login, syncHeaders } from "./helpers.mjs";

// Counts requests per path so tests can assert what the pusher actually sent.
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  const u = new URL(url);
  let n = 0;
  if (init.body && u.pathname === "/api/sync/records") {
    try {
      n = JSON.parse(init.body).records.length || 0;
    } catch {
      // other test files may post malformed bodies on purpose
    }
  }
  calls.push({ path: u.pathname, method: init.method || "GET", records: n });
  return realFetch(url, init);
};
const sentRecords = () => calls.reduce((a, c) => a + c.records, 0);

function localSide(records) {
  const dir = tempDir("local");
  const store = createRecordStore(path.join(dir, "usage.jsonl"));
  store.load();
  store.append(records);
  let creds = { ok: true, files: [{ authIndex: "auth-0", email: "one@example.com", provider: "codex", success: 3, failed: 0 }] };
  const usageStore = { allRecords: () => store.all(), credentials: async () => creds };
  const sync = createCloudSync({
    dataDir: dir,
    usageStore,
    getHeartbeat: () => ({ proxyRunning: true, collectorOk: true, lastError: "" }),
    env: {},
  });
  return { dir, store, sync, setCreds: (c) => (creds = c) };
}

const cloudState = async (base) => (await realFetch(base + "/api/sync/state", { headers: syncHeaders() })).json();

test("validateCloudUrl and maskToken", () => {
  assert.equal(validateCloudUrl("https://x.onrender.com/").url, "https://x.onrender.com");
  assert.equal(validateCloudUrl("http://127.0.0.1:8390").ok, true);
  assert.equal(validateCloudUrl("http://localhost:8390").ok, true);
  assert.equal(validateCloudUrl("http://example.com").ok, false);
  assert.equal(validateCloudUrl("ftp://example.com").ok, false);
  assert.equal(validateCloudUrl("https://u:p@example.com").ok, false);
  assert.equal(validateCloudUrl("").ok, false);
  assert.equal(validateCloudUrl("not a url").ok, false);
  assert.equal(maskToken("abcdefghijklmnop"), "abcd••••mnop");
  assert.equal(maskToken("short"), "••••");
  assert.equal(maskToken(""), "");
});

test("settings are validated, persisted and the token is never returned in full", () => {
  const { dir, sync } = localSide([]);
  assert.equal(sync.saveSettings({ enabled: true, url: "http://evil.example", token: SYNC_TOKEN }).ok, false);
  assert.equal(sync.saveSettings({ enabled: true, url: "https://a.example", token: "" }).ok, false);
  const r = sync.saveSettings({ enabled: true, url: "https://a.example/", token: SYNC_TOKEN });
  assert.equal(r.ok, true);
  assert.equal(r.status.url, "https://a.example");
  assert.equal(JSON.stringify(sync.status()).includes(SYNC_TOKEN), false);
  assert.equal(sync.status().token, maskToken(SYNC_TOKEN));
  // Blank token keeps the saved one.
  sync.saveSettings({ enabled: false, url: "https://b.example", token: "" });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "cloud-sync.json"), "utf8"));
  assert.deepEqual(saved, { enabled: false, url: "https://b.example", token: SYNC_TOKEN, allowRemoteControl: false, account: "", deviceName: "" });
  assert.equal(sync.status().enabled, false);

  const envSync = createCloudSync({ dataDir: dir, usageStore: { allRecords: () => [] }, env: { CLIPROXY_CLOUD_URL: "https://env.example", CLIPROXY_CLOUD_TOKEN: "t".repeat(30) } });
  assert.equal(envSync.status().enabled, true);
  assert.equal(envSync.status().source, "env");
  assert.equal(envSync.status().url, "https://env.example");
});

test("end-to-end push: initial sync, dedupe, incremental, out-of-order, reset and summary parity", async (t) => {
  const cloudDir = tempDir("cloud-a");
  let cloud = await startCloud(cloudDir);
  t.after(() => cloud.app.close());
  const local = localSide(makeRecords(4500, { days: 30 }));
  local.sync.saveSettings({ enabled: true, url: cloud.base, token: SYNC_TOKEN });

  // 1. Initial sync sends everything in batches of 2000.
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true, local.sync.status().lastError);
  assert.equal((await cloudState(cloud.base)).count, 4500);
  const batches = calls.filter((c) => c.path === "/api/sync/records");
  assert.deepEqual(batches.map((c) => c.records), [2000, 2000, 500]);
  assert.ok(calls.some((c) => c.path === "/api/sync/credentials"));
  assert.ok(calls.some((c) => c.path === "/api/sync/heartbeat"));
  assert.equal(local.sync.status().pushedCount, 4500);
  assert.equal(local.sync.status().lastError, "");
  assert.ok(local.sync.status().lastSyncAt > 0);

  // 2. Nothing new: no records are resent.
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true);
  assert.equal(sentRecords(), 0);
  assert.equal((await cloudState(cloud.base)).count, 4500);

  // 3. New records plus one that arrives late with an older timestamp.
  const late = makeRecords(1, { days: 2, prefix: "late" });
  local.store.append([...makeRecords(5, { days: 0.01, prefix: "new" }), ...late]);
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true);
  assert.equal(sentRecords(), 6);
  assert.equal((await cloudState(cloud.base)).count, 4506);

  // 4. Summary on the cloud (after login) matches the local summary totals.
  const { cookie } = await login(cloud.base);
  for (const range of ["24h", "7d", "30d", "90d"]) {
    const remote = await (await realFetch(`${cloud.base}/api/usage/summary?range=${range}`, { headers: { cookie } })).json();
    const mine = summarizeRecords(local.store.all(), range, remote.generatedAt);
    for (const k of ["requests", "success", "failed", "in", "out", "reasoning", "cached", "total"]) {
      assert.equal(remote.totals[k], mine.totals[k], `${range} ${k}`);
    }
    assert.equal(remote.byModel.length, mine.byModel.length);
  }
  const creds = await (await realFetch(cloud.base + "/api/usage/credentials", { headers: { cookie } })).json();
  assert.equal(creds.files[0].email, "one@example.com");

  // 5. Cloud reset (ephemeral disk wiped, same URL): everything is resent.
  const port = cloud.port;
  await cloud.app.close();
  fs.rmSync(cloudDir, { recursive: true, force: true });
  cloud = await startCloud(cloudDir, {}, port);
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true, local.sync.status().lastError);
  assert.equal(sentRecords(), 4506);
  assert.equal((await cloudState(cloud.base)).count, 4506);

  // 6. A restarted local GUI (empty in-memory state) resumes from the cloud watermark and only
  //    sends records the cloud does not have yet.
  const st = await cloudState(cloud.base);
  const extra = makeRecords(3, { now: Date.now() + 2000, days: 0.00001, prefix: "x" });
  const fresh = createCloudSync({ dataDir: tempDir("local2"), usageStore: { allRecords: () => [...local.store.all(), ...extra].sort((a, b) => a.ts - b.ts), credentials: async () => ({ ok: false }) }, env: { CLIPROXY_CLOUD_URL: cloud.base, CLIPROXY_CLOUD_TOKEN: SYNC_TOKEN } });
  calls.length = 0;
  assert.equal(await fresh.syncOnce(), true, fresh.status().lastError);
  assert.equal(sentRecords(), 3, "primed from cloud watermark: only unknown records are sent");
  assert.equal((await cloudState(cloud.base)).count, st.count + 3);
});

test("cloud newer than local or holding fewer records triggers a full resend", async (t) => {
  const cloud = await startCloud(tempDir("cloud-b"));
  t.after(() => cloud.app.close());
  const recs = makeRecords(50, { days: 5 });
  // Cloud already has half of the records plus one newer than anything local.
  const future = { ...makeRecords(1, { prefix: "future" })[0], ts: Date.now() + 3600e3 };
  await realFetch(cloud.base + "/api/sync/records", { method: "POST", headers: syncHeaders(), body: JSON.stringify({ records: [...recs.slice(0, 25), future] }) });
  const local = localSide(recs);
  local.sync.saveSettings({ enabled: true, url: cloud.base, token: SYNC_TOKEN });
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true);
  assert.equal(sentRecords(), 50, "full resend");
  assert.equal((await cloudState(cloud.base)).count, 51);
  // Mismatch persists (cloud lastTs > local newest) but resends are rate-limited.
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), true);
  assert.equal(sentRecords(), 0);
});

test("errors are reported and back off; wrong token is rejected", async (t) => {
  const cloud = await startCloud(tempDir("cloud-c"));
  t.after(() => cloud.app.close());
  const local = localSide(makeRecords(3));
  local.sync.saveSettings({ enabled: true, url: cloud.base, token: "wrong-" + "y".repeat(30) });
  assert.equal(await local.sync.syncOnce(), false);
  assert.match(local.sync.status().lastError, /401/);
  const tested = await local.sync.test({});
  assert.equal(tested.ok, false);
  const good = await local.sync.test({ token: SYNC_TOKEN });
  assert.equal(good.ok, true);
  assert.equal(good.count, 0);

  const port = cloud.port;
  await cloud.app.close();
  local.sync.saveSettings({ enabled: true, url: `http://127.0.0.1:${port}`, token: SYNC_TOKEN });
  assert.equal(await local.sync.syncOnce(), false);
  assert.match(local.sync.status().lastError, /Không kết nối được cloud/);
  // Disabled sync does nothing.
  local.sync.saveSettings({ enabled: false, url: "", token: "" });
  calls.length = 0;
  assert.equal(await local.sync.syncOnce(), false);
  assert.equal(calls.length, 0);
});
