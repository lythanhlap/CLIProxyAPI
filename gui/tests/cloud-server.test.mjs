import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ADMIN_PASSWORD, SYNC_TOKEN, makeRecords, tempDir, startCloud, login, syncHeaders } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let cloud;
let dataDir;
let clock = Date.now();

test.before(async () => {
  dataDir = tempDir("cloud");
  // Controllable clock (lockout expiry test) that otherwise follows real time.
  let offset = 0;
  clock = () => Date.now() + offset;
  clock.advance = (ms) => (offset += ms);
  cloud = await startCloud(dataDir, { trustProxy: true, now: () => clock() });
});
test.after(() => cloud.app.close());

const ip = (n) => ({ "X-Forwarded-For": `203.0.113.${n}, 10.0.0.1` });

test("refuses to start without a strong password or sync token", async () => {
  const { createCloudServer } = await import("../cloud/server.mjs");
  assert.throws(() => createCloudServer({ adminPassword: "", syncToken: SYNC_TOKEN, dataDir }), /ADMIN_PASSWORD/);
  assert.throws(() => createCloudServer({ adminPassword: "short", syncToken: SYNC_TOKEN, dataDir }), /ADMIN_PASSWORD/);
  assert.throws(() => createCloudServer({ adminPassword: ADMIN_PASSWORD, syncToken: "too-short", dataDir }), /SYNC_TOKEN/);
  const r = spawnSync(process.execPath, [path.join(here, "..", "cloud", "server.mjs")], {
    env: { ...process.env, ADMIN_PASSWORD: "", SYNC_TOKEN: SYNC_TOKEN, PORT: "0", DATA_DIR: dataDir },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing to start/);
  assert.equal(r.stderr.includes(SYNC_TOKEN), false, "token must not be logged");
});

test("healthz is public and every response has security headers", async () => {
  const res = await fetch(cloud.base + "/healthz");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ok");
  assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("strict-transport-security"), null);
  const https = await fetch(cloud.base + "/healthz", { headers: { "X-Forwarded-Proto": "https" } });
  assert.match(https.headers.get("strict-transport-security"), /max-age=/);
});

test("unauthenticated browsers see the landing page, /usage redirects, and APIs return 401", async () => {
  const landing = await fetch(cloud.base + "/", { redirect: "manual" });
  assert.equal(landing.status, 200);
  const landingHtml = await landing.text();
  assert.match(landingHtml, /CLIProxy Cloud/);
  assert.match(landingHtml, /href="\/login"/);
  const landingNonce = /'nonce-([^']+)'/.exec(landing.headers.get("content-security-policy"))[1];
  const landingScripts = landingHtml.match(/<script[^>]*>/g) || [];
  assert.ok(landingScripts.length >= 1);
  for (const s of landingScripts) assert.ok(s.includes(`nonce="${landingNonce}"`), s);

  const usageRes = await fetch(cloud.base + "/usage", { redirect: "manual" });
  assert.equal(usageRes.status, 303);
  assert.equal(usageRes.headers.get("location"), "/login");

  for (const p of ["/api/usage/summary", "/api/usage/credentials", "/api/usage/export.csv", "/api/cloud/status"]) {
    const res = await fetch(cloud.base + p);
    assert.equal(res.status, 401, p);
  }
  const page = await fetch(cloud.base + "/login");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Đăng nhập/);
  assert.equal(html.includes("<script"), false);
});

test("login success sets a secure session cookie and serves the cloud dashboard", async () => {
  const { res, setCookie, cookie } = await login(cloud.base, { headers: ip(1) });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/usage");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Max-Age=604800/);
  assert.equal(/Secure/.test(setCookie), false, "no Secure flag over plain http");
  assert.ok(cookie.length > 40);

  const https = await login(cloud.base, { headers: { ...ip(2), "X-Forwarded-Proto": "https" } });
  assert.match(https.setCookie, /; Secure/);

  const page = await fetch(cloud.base + "/usage", { headers: { cookie } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /data-mode="cloud"/);
  const nonce = /'nonce-([^']+)'/.exec(page.headers.get("content-security-policy"))[1];
  const scripts = html.match(/<script[^>]*>/g);
  assert.ok(scripts.length >= 2);
  for (const s of scripts) assert.ok(s.includes(`nonce="${nonce}"`), s);

  const sum = await fetch(cloud.base + "/api/usage/summary?range=7d", { headers: { cookie } });
  assert.equal(sum.status, 200);
  const body = await sum.json();
  assert.equal(body.range, "7d");
  assert.equal(body.collector.cloud, true);

  // Read-only: local mutating endpoints do not exist in the cloud.
  for (const p of ["/api/usage/clear", "/api/usage/poll"]) {
    const r = await fetch(cloud.base + p, { method: "POST", headers: { cookie } });
    assert.equal(r.status, 404, p);
  }
  const loginAgain = await fetch(cloud.base + "/login", { headers: { cookie }, redirect: "manual" });
  assert.equal(loginAgain.status, 303);
});

test("logout requires same-origin and clears the session", async () => {
  const { cookie } = await login(cloud.base, { headers: ip(3) });
  const cross = await fetch(cloud.base + "/logout", { method: "POST", redirect: "manual", headers: { cookie, "Sec-Fetch-Site": "cross-site" } });
  assert.equal(cross.status, 403);
  const badOrigin = await fetch(cloud.base + "/logout", { method: "POST", redirect: "manual", headers: { cookie, Origin: "https://evil.example" } });
  assert.equal(badOrigin.status, 403);
  assert.equal((await fetch(cloud.base + "/api/cloud/status", { headers: { cookie } })).status, 200);
  const ok = await fetch(cloud.base + "/logout", { method: "POST", redirect: "manual", headers: { cookie, "Sec-Fetch-Site": "same-origin" } });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await fetch(cloud.base + "/api/cloud/status", { headers: { cookie } })).status, 401);
  const getLogout = await fetch(cloud.base + "/logout");
  assert.equal(getLogout.status, 405);
});

test("cross-site login posts are rejected", async () => {
  const { res } = await login(cloud.base, { headers: { ...ip(4), "Sec-Fetch-Site": "cross-site" } });
  assert.equal(res.status, 403);
});

test("wrong credentials fail and 5 failures lock the IP for 15 minutes", async () => {
  const bad = await login(cloud.base, { password: "wrong-password!", headers: ip(9) });
  assert.equal(bad.res.status, 401);
  assert.equal(bad.cookie, "");
  const badUser = await login(cloud.base, { username: "root", headers: ip(9) });
  assert.equal(badUser.res.status, 401);
  for (let i = 0; i < 3; i++) await login(cloud.base, { password: "nope-nope-nope", headers: ip(9) });
  const locked = await login(cloud.base, { headers: ip(9) });
  assert.equal(locked.res.status, 429, "correct password is refused while locked");
  assert.equal(locked.cookie, "");
  const other = await login(cloud.base, { headers: ip(10) });
  assert.equal(other.res.status, 303, "other IPs are unaffected");
  clock.advance(15 * 60e3 + 1000);
  const after = await login(cloud.base, { headers: ip(9) });
  assert.equal(after.res.status, 303, "lock expires");
});

test("sync API requires the bearer token", async () => {
  for (const auth of [undefined, "Bearer wrong-token-wrong-token-wrong", `Basic ${SYNC_TOKEN}`, `Bearer ${SYNC_TOKEN}x`]) {
    const res = await fetch(cloud.base + "/api/sync/state", { headers: auth ? { Authorization: auth } : {} });
    assert.equal(res.status, 401, String(auth));
  }
  const post = await fetch(cloud.base + "/api/sync/records", { method: "POST", headers: syncHeaders("nope".repeat(10)), body: '{"records":[]}' });
  assert.equal(post.status, 401);
  const { cookie } = await login(cloud.base, { headers: ip(11) });
  assert.equal((await fetch(cloud.base + "/api/sync/state", { headers: { cookie } })).status, 401, "session cookie is not a sync credential");
});

test("records ingest validates, dedupes, persists and reports state", async () => {
  const recs = makeRecords(30);
  const post = (body) => fetch(cloud.base + "/api/sync/records", { method: "POST", headers: syncHeaders(), body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const first = await post({ records: [...recs, { ts: "bad" }, null] });
  assert.equal(first.status, 200);
  assert.equal(first.body.accepted, 30);
  assert.equal(first.body.rejected, 2);
  const again = await post({ records: recs.slice(0, 10) });
  assert.equal(again.body.accepted, 0);
  assert.equal(again.body.duplicates, 10);

  const st = await (await fetch(cloud.base + "/api/sync/state", { headers: syncHeaders() })).json();
  assert.equal(st.count, 30);
  assert.equal(st.lastTs, recs[29].ts);
  assert.deepEqual(st.lastIds, [recs[29].id]);
  assert.match(st.epoch, /^[0-9a-f]{24}$/);
  const lines = fs.readFileSync(path.join(dataDir, "usage.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 30);

  assert.equal((await post({ records: "x" })).status, 400);
  const bad = await fetch(cloud.base + "/api/sync/records", { method: "POST", headers: syncHeaders(), body: "{not json" });
  assert.equal(bad.status, 400);
  const tooMany = await post({ records: new Array(5001).fill(0) });
  assert.equal(tooMany.status, 413);
});

test("oversized sync bodies get 413", async () => {
  const big = JSON.stringify({ records: [], pad: "x".repeat(5 * 1024 * 1024 + 10) });
  const res = await fetch(cloud.base + "/api/sync/records", { method: "POST", headers: syncHeaders(), body: big });
  assert.equal(res.status, 413);
  // Chunked upload without Content-Length is limited while streaming.
  const status = await new Promise((resolve, reject) => {
    const req = http.request(cloud.base + "/api/sync/records", { method: "POST", headers: { Authorization: `Bearer ${SYNC_TOKEN}`, "Transfer-Encoding": "chunked" } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    });
    req.on("error", reject);
    const chunk = "x".repeat(1024 * 1024);
    for (let i = 0; i < 6; i++) req.write(chunk);
    req.end();
  });
  assert.equal(status, 413);
});

test("credentials and heartbeat snapshots are sanitised and readable after login", async () => {
  const files = [{ authIndex: "auth-1", email: "a@example.com", provider: "codex", success: 5, refresh_token: "SECRET", quotaObservedAt: "2026-01-01T00:00:00Z" }];
  const r = await fetch(cloud.base + "/api/sync/credentials", { method: "POST", headers: syncHeaders(), body: JSON.stringify({ files }) });
  assert.equal(r.status, 200);
  const hb = await fetch(cloud.base + "/api/sync/heartbeat", { method: "POST", headers: syncHeaders(), body: JSON.stringify({ proxyRunning: true, collectorOk: false, lastError: "HTTP 401" }) });
  assert.equal(hb.status, 200);
  const saved = fs.readFileSync(path.join(dataDir, "credentials.json"), "utf8");
  assert.equal(saved.includes("SECRET"), false);

  const { cookie } = await login(cloud.base, { headers: ip(12) });
  const c = await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie } })).json();
  assert.equal(c.ok, true);
  assert.equal(c.files[0].email, "a@example.com");
  assert.equal(c.files[0].observedAt, "2026-01-01T00:00:00Z");
  const st = await (await fetch(cloud.base + "/api/cloud/status", { headers: { cookie } })).json();
  assert.equal(st.heartbeat.proxyRunning, true);
  assert.equal(st.heartbeat.lastError, "HTTP 401");
  assert.ok(st.lastSyncAt > 0);
  const sum = await (await fetch(cloud.base + "/api/usage/summary?range=30d", { headers: { cookie } })).json();
  assert.equal(sum.collector.lastError, "HTTP 401");
  const csv = await fetch(cloud.base + "/api/usage/export.csv", { headers: { cookie } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-disposition"), /attachment/);
  assert.equal((await csv.text()).trim().split("\n").length, 31);
});

test("data survives a restart with the same epoch", async () => {
  const before = await (await fetch(cloud.base + "/api/sync/state", { headers: syncHeaders() })).json();
  const second = await startCloud(dataDir);
  try {
    const after = await (await fetch(second.base + "/api/sync/state", { headers: syncHeaders() })).json();
    assert.equal(after.count, before.count);
    assert.equal(after.epoch, before.epoch);
  } finally {
    await second.app.close();
  }
});

// Regression (verifier): parallel login attempts used to all pass the lock check before the
// async password hash finished, so the 5-attempt limit could be bypassed with concurrency.
test("parallel wrong logins cannot exceed the lockout limit", async () => {
  const logs = [];
  const own = await startCloud(tempDir("cloud-lock"), { trustProxy: true, log: (m) => logs.push(m) });
  try {
    const attempt = (password) => login(own.base, { password, headers: ip(77) }).then((r) => r.res.status);
    const wrong = Array.from({ length: 20 }, (_, i) => attempt(`wrong-password-${i}`));
    const statuses = await Promise.all([...wrong, attempt(ADMIN_PASSWORD)]);
    assert.equal(statuses.includes(303), false, "the correct password must not get through during a burst");
    assert.ok(statuses.filter((s) => s === 401).length <= 4, statuses.join(","));
    assert.ok(logs.filter((m) => m.startsWith("login failed")).length <= 5, "at most 5 passwords evaluated");
    assert.equal(await attempt(ADMIN_PASSWORD), 429, "IP stays locked");
  } finally {
    await own.app.close();
  }
});

