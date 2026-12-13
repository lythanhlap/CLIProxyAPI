// Remote control: cloud command API (session + password + CSRF + lockout + queue rules) and the
// local executor in cloud-sync.mjs (opt-in, allowlist, expiry, run-once). Proxy actions are
// fake callbacks here; gui-e2e.test.mjs covers the real GUI with a stub executable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createCloudSync } from "../cloud-sync.mjs";
import { ADMIN_PASSWORD, SYNC_TOKEN, tempDir, startCloud, login, syncHeaders } from "./helpers.mjs";

const ip = (n) => ({ "X-Forwarded-For": `198.51.100.${n}` });

function fakeControl() {
  const calls = [];
  let running = false;
  const act = (name, ok = true) => async () => {
    calls.push(name);
    if (name !== "stop") running = true;
    else running = false;
    return { ok, message: `fake ${name}` };
  };
  return { calls, control: { start: act("start"), stop: act("stop"), restart: act("restart"), isRunning: () => running } };
}

async function cloudWithClock() {
  let offset = 0;
  const clock = () => Date.now() + offset;
  clock.advance = (ms) => (offset += ms);
  const dataDir = tempDir("rc-cloud");
  const cloud = await startCloud(dataDir, { trustProxy: true, now: () => clock() });
  return { ...cloud, clock, dataDir };
}

const heartbeat = (base, extra = {}) =>
  fetch(base + "/api/sync/heartbeat", { method: "POST", headers: syncHeaders(), body: JSON.stringify({ proxyRunning: false, collectorOk: true, remoteControlEnabled: true, ...extra }) });

function command(base, cookie, body, headers = {}) {
  return fetch(base + "/api/cloud/commands", {
    method: "POST",
    headers: { cookie, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

const auditList = async (base, cookie) => (await (await fetch(base + "/api/cloud/commands", { headers: { cookie } })).json());

test("cloud command API: auth, CSRF, password, allowlist, state checks and audit", async (t) => {
  const c = await cloudWithClock();
  t.after(() => c.app.close());
  const { cookie } = await login(c.base, { headers: ip(1) });

  // No session.
  assert.equal((await command(c.base, "", { action: "start", password: ADMIN_PASSWORD })).status, 401);
  assert.equal((await fetch(c.base + "/api/cloud/commands")).status, 401);
  // Cross-site / non-JSON.
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, { ...ip(1), "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, { ...ip(1), Origin: "https://evil.example" })).status, 403);
  const plain = await fetch(c.base + "/api/cloud/commands", { method: "POST", headers: { cookie, "Content-Type": "text/plain", ...ip(1) }, body: "{}" });
  assert.equal(plain.status, 403);
  // Wrong password.
  const wrong = await command(c.base, cookie, { action: "start", password: "not-the-password" }, ip(1));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.code, "wrong_password");
  // Correct password but the PC has not opted in / is offline.
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(1))).body.code, "disabled");
  await heartbeat(c.base, { remoteControlEnabled: false });
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(1))).body.code, "disabled");
  await heartbeat(c.base);
  // Allowlist.
  const bad = await command(c.base, cookie, { action: "exec", password: ADMIN_PASSWORD }, ip(1));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_action");
  // Accepted, then one pending at a time.
  const ok = await command(c.base, cookie, { action: "restart", password: ADMIN_PASSWORD }, ip(1));
  assert.equal(ok.status, 202);
  assert.match(ok.body.command.id, /^[0-9a-f]{32}$/);
  assert.equal(ok.body.command.status, "pending");
  const busy = await command(c.base, cookie, { action: "stop", password: ADMIN_PASSWORD }, ip(1));
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, "busy");

  // Sync side: bad token is refused, good token delivers and accepts a result.
  assert.equal((await fetch(c.base + "/api/sync/commands", { headers: syncHeaders("x".repeat(40)) })).status, 401);
  const delivered = await (await fetch(c.base + "/api/sync/commands", { headers: syncHeaders() })).json();
  assert.deepEqual(delivered.commands.map((x) => x.action), ["restart"]);
  const rid = delivered.commands[0].id;
  assert.equal((await fetch(`${c.base}/api/sync/commands/${rid}/result`, { method: "POST", headers: syncHeaders("y".repeat(40)), body: "{}" })).status, 401);
  assert.equal((await fetch(`${c.base}/api/sync/commands/${"0".repeat(32)}/result`, { method: "POST", headers: syncHeaders(), body: '{"status":"done"}' })).status, 404);
  const res = await fetch(`${c.base}/api/sync/commands/${rid}/result`, { method: "POST", headers: syncHeaders(), body: JSON.stringify({ status: "done", message: "ok <b>", proxyRunning: true }) });
  assert.equal(res.status, 200);
  // Final results never change.
  await fetch(`${c.base}/api/sync/commands/${rid}/result`, { method: "POST", headers: syncHeaders(), body: JSON.stringify({ status: "failed", message: "later" }) });

  const audit = await auditList(c.base, cookie);
  assert.equal(audit.online, true);
  assert.equal(audit.remoteControlEnabled, true);
  const done = audit.commands.find((x) => x.id === rid);
  assert.equal(done.status, "done");
  assert.equal(done.result, "ok <b>");
  assert.equal(done.ip, "198.51.100.1");
  const statuses = audit.commands.map((x) => x.status);
  assert.ok(statuses.filter((s) => s === "rejected").length >= 7, "rejected requests are audited");
  const file = fs.readFileSync(path.join(c.dataDir, "commands.jsonl"), "utf8");
  assert.equal(file.includes(ADMIN_PASSWORD), false, "password never written");
  assert.equal(file.includes("not-the-password"), false);

  // Offline: no heartbeat for more than 60 s.
  c.clock.advance(61e3);
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(1))).body.code, "offline");
});

test("wrong command passwords share the login lockout counter", async (t) => {
  const c = await cloudWithClock();
  t.after(() => c.app.close());
  await heartbeat(c.base);
  const { cookie } = await login(c.base, { headers: ip(2) });
  for (let i = 0; i < 2; i++) await login(c.base, { password: "bad-password-x", headers: ip(3) });
  for (let i = 0; i < 2; i++) {
    const r = await command(c.base, cookie, { action: "start", password: "bad" }, ip(3));
    assert.equal(r.status, 401);
  }
  // 5th failure in total (3 + 2) locks the IP, both for commands and for login.
  const fifth = await command(c.base, cookie, { action: "start", password: "bad" }, ip(3));
  assert.equal(fifth.status, 429);
  const correctWhileLocked = await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(3));
  assert.equal(correctWhileLocked.status, 429);
  assert.equal((await login(c.base, { headers: ip(3) })).res.status, 429);
  // Parallel wrong passwords cannot exceed the limit either.
  const burst = await Promise.all(Array.from({ length: 12 }, () => command(c.base, cookie, { action: "start", password: "nope" }, ip(4))));
  assert.ok(burst.filter((r) => r.status === 401).length <= 5);
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(4))).status, 429);
});

test("cloud expires undelivered commands and rate-limits to 10 per 10 minutes", async (t) => {
  const c = await cloudWithClock();
  t.after(() => c.app.close());
  const { cookie } = await login(c.base, { headers: ip(5) });
  await heartbeat(c.base);
  const first = await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(5));
  assert.equal(first.status, 202);
  c.clock.advance(2 * 60e3 + 1000);
  await heartbeat(c.base);
  const delivered = await (await fetch(c.base + "/api/sync/commands", { headers: syncHeaders() })).json();
  assert.equal(delivered.commands.length, 0, "expired commands are not delivered");
  assert.equal((await auditList(c.base, cookie)).commands.find((x) => x.id === first.body.command.id).status, "expired");

  for (let i = 1; i < 10; i++) {
    const r = await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(5));
    assert.equal(r.status, 202, `command ${i}`);
    await fetch(`${c.base}/api/sync/commands/${r.body.command.id}/result`, { method: "POST", headers: syncHeaders(), body: '{"status":"done","message":"ok"}' });
  }
  const limited = await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(5));
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
  c.clock.advance(10 * 60e3 + 1000);
  await heartbeat(c.base);
  assert.equal((await command(c.base, cookie, { action: "start", password: ADMIN_PASSWORD }, ip(5))).status, 202);
});

// Minimal scripted cloud: serves a fixed command list and records what the pusher sends.
async function fakeCloud(commands) {
  const seen = { paths: [], results: [], heartbeats: [] };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.paths.push(`${req.method} ${req.url}`);
      const send = (o) => res.end(JSON.stringify(o));
      if (req.url === "/api/sync/state") return send({ epoch: "e", count: 0, lastTs: 0, lastIds: [] });
      if (req.url === "/api/sync/commands") return send({ commands });
      const m = /^\/api\/sync\/commands\/([0-9a-f]+)\/result$/.exec(req.url);
      if (m) {
        seen.results.push({ id: m[1], ...JSON.parse(body) });
        return send({ ok: true });
      }
      if (req.url === "/api/sync/heartbeat") seen.heartbeats.push(JSON.parse(body));
      return send({ ok: true });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

const hex = () => crypto.randomBytes(16).toString("hex");

test("local executor: opt-in, allowlist, expiry and run-once (persisted)", async (t) => {
  const ids = { evil: hex(), old: hex(), stop: hex(), start: hex() };
  const cmds = [
    { id: ids.evil, action: "exec", createdAt: Date.now(), ageMs: 0 },
    { id: ids.old, action: "start", createdAt: Date.now() - 3 * 60e3, ageMs: 3 * 60e3 },
    { id: ids.stop, action: "stop", createdAt: Date.now(), ageMs: 1000 },
    { id: ids.start, action: "start", createdAt: Date.now(), ageMs: 500 },
    { id: "not-an-id", action: "start", ageMs: 0 },
  ];
  const cloud = await fakeCloud(cmds);
  t.after(() => cloud.close());
  const dataDir = tempDir("rc-local");
  const fake = fakeControl();
  const make = () => createCloudSync({ dataDir, usageStore: { allRecords: () => [], credentials: async () => ({ ok: false }) }, proxyControl: fake.control, env: {} });

  // Remote control disabled (default): commands are never fetched or executed.
  const sync = make();
  sync.saveSettings({ enabled: true, url: cloud.base, token: SYNC_TOKEN });
  assert.equal(sync.status().allowRemoteControl, false);
  assert.equal(await sync.syncOnce(), true, sync.status().lastError);
  assert.equal(cloud.seen.paths.some((p) => p.includes("/api/sync/commands")), false);
  assert.deepEqual(fake.calls, []);
  assert.equal(cloud.seen.heartbeats.at(-1).remoteControlEnabled, false);

  // Opt in.
  sync.saveSettings({ enabled: true, url: cloud.base, token: "", allowRemoteControl: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, "cloud-sync.json"), "utf8")).allowRemoteControl, true);
  assert.equal(await sync.syncOnce(), true, sync.status().lastError);
  assert.deepEqual(fake.calls, ["stop", "start"], "only fresh allowlisted commands run, in order");
  const byId = Object.fromEntries(cloud.seen.results.map((r) => [r.id, r]));
  assert.equal(byId[ids.evil].status, "rejected");
  assert.equal(byId[ids.old].status, "expired");
  assert.equal(byId[ids.stop].status, "done");
  assert.equal(byId[ids.start].status, "done");
  assert.equal(byId[ids.start].proxyRunning, true);
  assert.equal(Object.keys(byId).length, 4, "malformed ids are ignored");
  assert.equal(cloud.seen.heartbeats.at(-1).remoteControlEnabled, true);
  assert.equal(sync.status().lastCommand.action, "start");

  // Same commands delivered again: results are re-reported, nothing runs twice.
  cloud.seen.results.length = 0;
  assert.equal(await sync.syncOnce(), true);
  assert.deepEqual(fake.calls, ["stop", "start"]);
  assert.equal(cloud.seen.results.length, 4);

  // A restarted GUI (new instance, same data dir) still remembers executed ids.
  const again = make();
  assert.equal(again.status().allowRemoteControl, true);
  assert.equal(await again.syncOnce(), true);
  assert.deepEqual(fake.calls, ["stop", "start"]);
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, "cloud-commands.json"), "utf8"));
  assert.equal(persisted.executed.length, 4);

  // Without proxy callbacks remote control stays off even if the setting is on.
  const noCtl = createCloudSync({ dataDir, usageStore: { allRecords: () => [], credentials: async () => ({ ok: false }) }, env: {} });
  cloud.seen.paths.length = 0;
  await noCtl.syncOnce();
  assert.equal(cloud.seen.paths.some((p) => p.includes("/api/sync/commands")), false);
});

test("executed-id memory is capped at 200 entries", async (t) => {
  const cmds = Array.from({ length: 20 }, () => ({ id: hex(), action: "exec", ageMs: 0 }));
  const cloud = await fakeCloud(cmds);
  t.after(() => cloud.close());
  const dataDir = tempDir("rc-cap");
  const old = Array.from({ length: 195 }, () => ({ id: hex(), action: "start", status: "done", message: "" }));
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "cloud-commands.json"), JSON.stringify({ executed: old }));
  const fake = fakeControl();
  const sync = createCloudSync({ dataDir, usageStore: { allRecords: () => [], credentials: async () => ({ ok: false }) }, proxyControl: fake.control, env: { CLIPROXY_CLOUD_URL: cloud.base, CLIPROXY_CLOUD_TOKEN: SYNC_TOKEN } });
  sync.saveSettings({ enabled: true, url: cloud.base, token: SYNC_TOKEN, allowRemoteControl: true });
  assert.equal(await sync.syncOnce(), true, sync.status().lastError);
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, "cloud-commands.json"), "utf8"));
  assert.equal(persisted.executed.length, 200);
  assert.equal(persisted.executed.at(-1).id, cmds[19].id);
  assert.deepEqual(fake.calls, []);
});

// Regression (verifier): a negative ageMs (or a future createdAt) passed the 2-minute check, and
// a non-string action such as {"toString":"start"} made String() throw, aborting the whole batch.
test("local executor rejects negative ages and survives crafted action objects", async (t) => {
  const ids = { neg: hex(), future: hex(), obj: hex(), ok: hex() };
  const cloud = await fakeCloud([
    { id: ids.obj, action: { toString: "start" }, ageMs: 0 },
    { id: ids.neg, action: "start", ageMs: -5e9 },
    { id: ids.future, action: "start", createdAt: Date.now() + 1e9 },
    { id: ids.ok, action: "stop", ageMs: 0 },
  ]);
  t.after(() => cloud.close());
  const fake = fakeControl();
  const sync = createCloudSync({ dataDir: tempDir("rc-neg"), usageStore: { allRecords: () => [], credentials: async () => ({ ok: false }) }, proxyControl: fake.control, env: {} });
  sync.saveSettings({ enabled: true, url: cloud.base, token: SYNC_TOKEN, allowRemoteControl: true });
  assert.equal(await sync.syncOnce(), true, sync.status().lastError);
  assert.deepEqual(fake.calls, ["stop"]);
  const byId = Object.fromEntries(cloud.seen.results.map((r) => [r.id, r]));
  assert.equal(byId[ids.obj].status, "rejected");
  assert.equal(byId[ids.neg].status, "expired");
  assert.equal(byId[ids.future].status, "expired");
  assert.equal(byId[ids.ok].status, "done");
});

// Regression (verifier): trimming the 200-entry audit window could evict a pending command after
// a burst of rejected requests, so a second command could be queued while the first was active.
test("audit trimming never evicts an active command", async () => {
  const { createCommandQueue } = await import("../cloud/commands.mjs");
  const file = path.join(tempDir("rc-trim"), "commands.jsonl");
  const q = createCommandQueue({ file, keep: 5 });
  const pending = q.record({ action: "start", ip: "x", status: "pending", result: "", accepted: true });
  for (let i = 0; i < 20; i++) q.record({ action: "", ip: "x", status: "rejected", result: "locked" });
  assert.equal(q.hasActive(), true);
  assert.equal(q.deliver().some((c) => c.id === pending.id), true);
  assert.equal(q.complete(pending.id, { status: "done", message: "ok" }), true);
  assert.ok(q.recent(50).length <= 6);
});
