// Multi-user cloud: sign-up/login, per-account data isolation, device linking (loopback +
// PKCE), device revocation, account deletion, Google sign-in (against a fake provider), per-device
// remote control and the local "Đăng nhập để đồng bộ" flow. The isolation suite runs against the
// file driver and, when @electric-sql/pglite is installed, against the Postgres driver.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { createCloudSync } from "../cloud-sync.mjs";
import { createPgDriver } from "../cloud/db.mjs";
import { recordKey } from "../usage-store.mjs";
import { makeRecords, tempDir, startCloud, login, ADMIN_PASSWORD } from "./helpers.mjs";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
let ipSeq = 0;
const freshIp = () => ({ "X-Forwarded-For": `192.0.2.${(++ipSeq % 250) + 1}` });

function form(base, path, fields, { cookie = "", headers = {} } = {}) {
  return fetch(base + path, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}), ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

const cookieOf = (res) => {
  const m = /cp_sid=([^;]+)/.exec(res.headers.get("set-cookie") || "");
  return m ? `cp_sid=${m[1]}` : "";
};

async function signup(base, email, password = "password-123", extra = {}) {
  const res = await form(base, "/signup", { email, password, password2: password, name: "", ...extra }, { headers: freshIp() });
  await res.text();
  return { res, cookie: cookieOf(res) };
}

// Runs the whole cloud side of the device link flow; returns the device token.
async function linkDevice(base, cookie, name = "PC-test") {
  const verifier = b64url(crypto.randomBytes(32));
  const state = b64url(crypto.randomBytes(16));
  const fields = {
    callback: "http://127.0.0.1:8318/cloud-link/callback",
    state,
    challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
    name,
  };
  const page = await fetch(base + "/link?" + new URLSearchParams(fields), { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /form-action 'self' http:\/\/127\.0\.0\.1:\*/);
  await page.text();
  const allow = await form(base, "/link", { ...fields, decision: "allow" }, { cookie });
  assert.equal(allow.status, 303);
  const back = new URL(allow.headers.get("location"));
  assert.equal(back.origin + back.pathname, fields.callback);
  assert.equal(back.searchParams.get("state"), state);
  const code = back.searchParams.get("code");
  const ex = await fetch(base + "/api/link/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }) });
  const body = await ex.json();
  assert.equal(ex.status, 200, JSON.stringify(body));
  assert.match(body.token, /^cpd_/);
  return body;
}

const bearer = (token) => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
const push = (base, token, records) => fetch(base + "/api/sync/records", { method: "POST", headers: bearer(token), body: JSON.stringify({ records }) });
const summary = async (base, cookie) => (await fetch(base + "/api/usage/summary?range=30d", { headers: { cookie } })).json();

function isolationSuite(label, makeExtra) {
  test(`${label}: accounts only see their own devices and data`, async (t) => {
    const extra = await makeExtra();
    const cloud = await startCloud(tempDir("acct"), { trustProxy: true, ...extra });
    t.after(() => cloud.app.close());
    const a = await signup(cloud.base, "alice@example.com");
    const b = await signup(cloud.base, "Bob@Example.com");
    assert.equal(a.res.status, 303);
    assert.equal(a.res.headers.get("location"), "/usage");
    assert.ok(a.cookie && b.cookie);

    const devA = await linkDevice(cloud.base, a.cookie, "Alice-PC");
    const devB = await linkDevice(cloud.base, b.cookie, "Bob-PC");
    const recsA = makeRecords(12, { prefix: "a" });
    const recsB = makeRecords(5, { prefix: "b" });
    assert.equal((await (await push(cloud.base, devA.token, recsA)).json()).accepted, 12);
    assert.equal((await (await push(cloud.base, devB.token, recsB)).json()).accepted, 5);
    await fetch(cloud.base + "/api/sync/credentials", { method: "POST", headers: bearer(devA.token), body: JSON.stringify({ files: [{ authIndex: "x", email: "alice-codex@example.com", provider: "codex" }] }) });

    assert.equal((await summary(cloud.base, a.cookie)).collector.storedRecords, 12);
    assert.equal((await summary(cloud.base, b.cookie)).collector.storedRecords, 5);
    const admin = await login(cloud.base, { headers: freshIp() });
    assert.equal((await summary(cloud.base, admin.cookie)).collector.storedRecords, 0, "admin does not see user data");
    const credsB = await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie: b.cookie } })).json();
    assert.equal(credsB.ok, false, "Bob does not see Alice's accounts");
    const credsA = await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie: a.cookie } })).json();
    assert.equal(credsA.files[0].email, "alice-codex@example.com");
    const csvB = await (await fetch(cloud.base + "/api/usage/export.csv", { headers: { cookie: b.cookie } })).text();
    assert.equal(csvB.includes("a-0-"), false);

    // Per-device sync state.
    const st = await (await fetch(cloud.base + "/api/sync/state", { headers: bearer(devA.token) })).json();
    assert.equal(st.count, 12);
    assert.equal(st.lastTs, recsA[11].ts);

    // Login by email (case-insensitive) works; the account page lists the device.
    const relog = await form(cloud.base, "/login", { username: "BOB@example.com", password: "password-123" }, { headers: freshIp() });
    assert.equal(relog.status, 303);
    const acct = await (await fetch(cloud.base + "/account", { headers: { cookie: b.cookie } })).text();
    assert.match(acct, /Bob-PC/);
    assert.equal(acct.includes("Alice-PC"), false);
  });
}

isolationSuite("file storage", async () => ({}));

let PGlite = null;
try {
  ({ PGlite } = await import("@electric-sql/pglite"));
} catch {
  PGlite = null;
}
const pgOpts = PGlite ? {} : { skip: "@electric-sql/pglite not installed (cd gui/tests && npm install)" };

async function pgDriver() {
  const pg = new PGlite();
  const query = (sql, params) => pg.query(sql, params);
  return createPgDriver({ query, recordKey, retentionDays: 90, close: () => pg.close() });
}

if (PGlite) isolationSuite("postgres storage (PGlite)", async () => ({ db: await pgDriver() }));

test("postgres storage keeps users, sessions, devices and records across restarts", pgOpts, async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const make = () => createPgDriver({ query: (sql, params) => pg.query(sql, params), recordKey, retentionDays: 90 });
  const first = await startCloud(tempDir("pg1"), { db: await make() });
  const a = await signup(first.base, "carol@example.com");
  const dev = await linkDevice(first.base, a.cookie);
  await push(first.base, dev.token, makeRecords(7, { prefix: "c" }));
  const hb = await fetch(first.base + "/api/sync/heartbeat", { method: "POST", headers: bearer(dev.token), body: JSON.stringify({ proxyRunning: true, collectorOk: true }) });
  assert.equal(hb.status, 200);
  await first.app.close();

  const second = await startCloud(tempDir("pg2"), { db: await make() });
  t.after(() => second.app.close());
  assert.equal((await summary(second.base, a.cookie)).collector.storedRecords, 7, "session and records persisted");
  const st = await (await fetch(second.base + "/api/sync/state", { headers: bearer(dev.token) })).json();
  assert.equal(st.count, 7, "device token persisted");
  // Duplicates are ignored after a restart too.
  assert.equal((await (await push(second.base, dev.token, makeRecords(1, { prefix: "c" }))).json()).accepted, 1);
});

test("sign-up validation, duplicates, rate limit and disabled sign-up", async (t) => {
  const cloud = await startCloud(tempDir("signup"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const page = await fetch(cloud.base + "/signup");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Tạo tài khoản/);
  const ipH = { "X-Forwarded-For": "198.18.0.9" };
  const post = (fields, headers = ipH) => form(cloud.base, "/signup", fields, { headers });
  assert.equal((await post({ email: "not-an-email", password: "password-1", password2: "password-1" })).status, 400);
  assert.equal((await post({ email: "d@example.com", password: "short", password2: "short" })).status, 400);
  assert.equal((await post({ email: "d@example.com", password: "password-1", password2: "password-2" })).status, 400);
  assert.equal((await post({ email: "d@example.com", password: "password-1", password2: "password-1" }, { ...ipH, "Sec-Fetch-Site": "cross-site" })).status, 403);
  const ok = await post({ email: "d@example.com", password: "password-1", password2: "password-1", next: "//evil.example" });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/usage", "open redirects are ignored");
  assert.equal((await post({ email: "D@example.com", password: "password-1", password2: "password-1" })).status, 409);
  for (let i = 0; i < 4; i++) await post({ email: `n${i}@example.com`, password: "password-1", password2: "password-1" });
  assert.equal((await post({ email: "late@example.com", password: "password-1", password2: "password-1" })).status, 429);
  // Wrong password: generic message.
  const bad = await form(cloud.base, "/login", { username: "d@example.com", password: "nope-nope-nope" }, { headers: freshIp() });
  assert.equal(bad.status, 401);
  assert.match(await bad.text(), /Sai email hoặc mật khẩu/);

  const closed = await startCloud(tempDir("signup-off"), { allowSignup: false });
  t.after(() => closed.app.close());
  assert.equal((await fetch(closed.base + "/signup")).status, 403);
  assert.equal((await form(closed.base, "/signup", { email: "e@example.com", password: "password-1", password2: "password-1" })).status, 403);
});

test("options: admin is optional, but a weak config is refused", async () => {
  const { createCloudServer } = await import("../cloud/server.mjs");
  const dataDir = tempDir("opts");
  assert.doesNotThrow(() => createCloudServer({ dataDir, log: () => {} }));
  assert.throws(() => createCloudServer({ dataDir, allowSignup: false }), /Nothing to log in with/);
  assert.throws(() => createCloudServer({ dataDir, syncToken: "x".repeat(30) }), /ADMIN_PASSWORD/);
  assert.throws(() => createCloudServer({ dataDir, adminPassword: "short" }), /ADMIN_PASSWORD/);
});

test("device link: login redirect, deny, bad params, CSRF and one-time PKCE codes", async (t) => {
  const cloud = await startCloud(tempDir("link"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const { cookie } = await signup(cloud.base, "erin@example.com");
  const verifier = b64url(crypto.randomBytes(32));
  const fields = {
    callback: "http://127.0.0.1:8318/cloud-link/callback",
    state: b64url(crypto.randomBytes(16)),
    challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
    name: "Erin <PC>",
  };
  const qs = "?" + new URLSearchParams(fields);

  // Not logged in: go through login and come back.
  const anon = await fetch(cloud.base + "/link" + qs, { redirect: "manual" });
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get("location"), "/login?next=" + encodeURIComponent("/link" + qs));
  const back = await form(cloud.base, "/login", { username: "erin@example.com", password: "password-123", next: "/link" + qs }, { headers: freshIp() });
  assert.equal(back.headers.get("location"), "/link" + qs);
  const page = await (await fetch(cloud.base + "/link" + qs, { headers: { cookie } })).text();
  assert.match(page, /Erin &#60;PC&#62;/, "device name is escaped");

  // Bad callbacks / params are refused.
  for (const bad of ["https://evil.example/cloud-link/callback", "http://127.0.0.1:8318/other", "http://evil.example:8318/cloud-link/callback", "http://127.0.0.1:8318/cloud-link/callback?x=1"]) {
    assert.equal((await fetch(cloud.base + "/link?" + new URLSearchParams({ ...fields, callback: bad }), { headers: { cookie } })).status, 400, bad);
  }
  assert.equal((await fetch(cloud.base + "/link?" + new URLSearchParams({ ...fields, challenge: "short" }), { headers: { cookie } })).status, 400);

  // Cross-site approval is refused.
  assert.equal((await form(cloud.base, "/link", { ...fields, decision: "allow" }, { cookie, headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  // Deny goes back with an error and no code.
  const deny = await form(cloud.base, "/link", { ...fields, decision: "deny" }, { cookie });
  const denyUrl = new URL(deny.headers.get("location"));
  assert.equal(denyUrl.searchParams.get("error"), "access_denied");
  assert.equal(denyUrl.searchParams.get("code"), null);

  // A wrong verifier burns the code.
  const allow = await form(cloud.base, "/link", { ...fields, decision: "allow" }, { cookie });
  const code = new URL(allow.headers.get("location")).searchParams.get("code");
  const exchange = (body) => fetch(cloud.base + "/api/link/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await exchange({ code, verifier: b64url(crypto.randomBytes(32)) })).status, 400);
  assert.equal((await exchange({ code, verifier })).status, 400, "code is single-use");
  assert.equal((await exchange({ code: "nope", verifier })).status, 400);
});

test("revoking a device and deleting an account cut off sync immediately", async (t) => {
  const cloud = await startCloud(tempDir("revoke"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const { cookie } = await signup(cloud.base, "frank@example.com");
  const d1 = await linkDevice(cloud.base, cookie, "One");
  const d2 = await linkDevice(cloud.base, cookie, "Two");
  assert.equal((await push(cloud.base, d1.token, makeRecords(3, { prefix: "f" }))).status, 200);
  // Revoke d1 (also clears the token cache).
  const del = await form(cloud.base, `/account/devices/${d1.deviceId}/delete`, {}, { cookie });
  assert.equal(del.headers.get("location"), "/account?m=device_removed");
  assert.equal((await push(cloud.base, d1.token, [])).status, 401);
  assert.equal((await push(cloud.base, d2.token, [])).status, 200);
  // Another account cannot revoke Frank's device.
  const other = await signup(cloud.base, "grace@example.com");
  const foreign = await form(cloud.base, `/account/devices/${d2.deviceId}/delete`, {}, { cookie: other.cookie });
  assert.equal(foreign.headers.get("location"), "/account?m=device_missing");
  assert.equal((await push(cloud.base, d2.token, [])).status, 200);

  // Delete the account: needs the exact email, then everything is gone.
  assert.equal((await form(cloud.base, "/account/delete", { confirm: "wrong@example.com" }, { cookie })).headers.get("location"), "/account?m=confirm_mismatch");
  assert.equal((await form(cloud.base, "/account/delete", { confirm: "frank@example.com", password: "wrong-password" }, { cookie, headers: freshIp() })).headers.get("location"), "/account?m=wrong_password");
  const gone = await form(cloud.base, "/account/delete", { confirm: "frank@example.com", password: "password-123" }, { cookie, headers: freshIp() });
  assert.equal(gone.status, 200);
  assert.equal((await push(cloud.base, d2.token, [])).status, 401);
  assert.equal((await fetch(cloud.base + "/api/usage/summary", { headers: { cookie } })).status, 401, "sessions removed");
  assert.equal((await form(cloud.base, "/login", { username: "frank@example.com", password: "password-123" }, { headers: freshIp() })).status, 401);
  // The admin account cannot be deleted from the page.
  const admin = await login(cloud.base, { headers: freshIp() });
  assert.equal((await form(cloud.base, "/account/delete", { confirm: "" }, { cookie: admin.cookie })).headers.get("location"), "/account?m=admin_delete");
});

// Minimal stand-in for Google's token and userinfo endpoints.
async function fakeGoogle(profile) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ url: req.url, body, auth: req.headers.authorization || "" });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/token") {
      const p = new URLSearchParams(body);
      if (p.get("code") !== "good-code" || !p.get("code_verifier")) {
        res.statusCode = 400;
        return res.end('{"error":"invalid_grant"}');
      }
      return res.end(JSON.stringify({ access_token: "at-123", token_type: "Bearer" }));
    }
    if (req.url === "/userinfo") {
      if (req.headers.authorization !== "Bearer at-123") {
        res.statusCode = 401;
        return res.end("{}");
      }
      return res.end(JSON.stringify(profile.current));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, seen, google: { clientId: "cid", clientSecret: "csecret", authUrl: base + "/auth", tokenUrl: base + "/token", userinfoUrl: base + "/userinfo" } };
}

async function googleLogin(base, { next = "", code = "good-code", tamperState = false } = {}) {
  const start = await fetch(base + "/auth/google" + (next ? `?next=${encodeURIComponent(next)}` : ""), { redirect: "manual" });
  assert.equal(start.status, 303);
  const to = new URL(start.headers.get("location"));
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.equal(to.searchParams.get("redirect_uri"), base + "/auth/google/callback");
  const gcookie = /cp_g=([^;]+)/.exec(start.headers.get("set-cookie"))[1];
  const state = tamperState ? "x" + to.searchParams.get("state") : to.searchParams.get("state");
  const cb = await fetch(`${base}/auth/google/callback?state=${encodeURIComponent(state)}&code=${code}`, { redirect: "manual", headers: { cookie: `cp_g=${gcookie}` } });
  return { res: cb, cookie: cookieOf(cb) };
}

test("Google sign-in: PKCE + state, account creation, linking and takeover protection", async (t) => {
  const profile = { current: { sub: "g-1", email: "Heidi@Example.com", email_verified: true, name: "Heidi" } };
  const g = await fakeGoogle(profile);
  t.after(() => g.server.close());
  let offset = 0;
  const clock = () => Date.now() + offset;
  const cloud = await startCloud(tempDir("google"), { trustProxy: true, google: g.google, now: clock });
  t.after(() => cloud.app.close());

  const loginPage = await (await fetch(cloud.base + "/login")).text();
  assert.match(loginPage, /Đăng nhập bằng Google/);

  // Tampered state and a bad code are refused.
  assert.equal((await googleLogin(cloud.base, { tamperState: true })).res.status, 400);
  assert.equal((await googleLogin(cloud.base, { code: "bad" })).res.status, 502);

  const first = await googleLogin(cloud.base, { next: "/account" });
  assert.equal(first.res.status, 303);
  assert.equal(first.res.headers.get("location"), "/account");
  assert.ok(first.cookie);
  const tokenCall = g.seen.find((s) => s.url === "/token" && s.body.includes("good-code"));
  assert.match(tokenCall.body, /client_secret=csecret/);
  const me = await (await fetch(cloud.base + "/api/cloud/me", { headers: { cookie: first.cookie } })).json();
  assert.equal(me.email, "heidi@example.com");
  assert.equal(me.confirmWith, "recent_login");
  // Password login is impossible for a Google-only account; sign-up with the email says so.
  const dup = await form(cloud.base, "/signup", { email: "heidi@example.com", password: "password-1", password2: "password-1" }, { headers: freshIp() });
  assert.equal(dup.status, 409);
  assert.match(await dup.text(), /Google/);

  // Someone pre-registered Ivan's email with a password and linked a device.
  const squatter = await signup(cloud.base, "ivan@example.com", "squatter-pass");
  const squatDev = await linkDevice(cloud.base, squatter.cookie);
  profile.current = { sub: "g-2", email: "ivan@example.com", email_verified: true };
  const ivan = await googleLogin(cloud.base);
  assert.equal(ivan.res.status, 303);
  assert.equal((await form(cloud.base, "/login", { username: "ivan@example.com", password: "squatter-pass" }, { headers: freshIp() })).status, 401, "squatter password removed");
  assert.equal((await fetch(cloud.base + "/api/usage/summary", { headers: { cookie: squatter.cookie } })).status, 401, "squatter session removed");
  assert.equal((await push(cloud.base, squatDev.token, [])).status, 401, "squatter device removed");

  // Unverified Google emails are refused.
  profile.current = { sub: "g-3", email: "judy@example.com", email_verified: false };
  assert.equal((await googleLogin(cloud.base)).res.status, 400);

  // Remote commands: Google-only accounts confirm with a recent sign-in.
  const dev = await linkDevice(cloud.base, first.cookie, "Heidi-PC");
  await fetch(cloud.base + "/api/sync/heartbeat", { method: "POST", headers: bearer(dev.token), body: JSON.stringify({ proxyRunning: true, collectorOk: true, remoteControlEnabled: true }) });
  const cmd = (body) =>
    fetch(cloud.base + "/api/cloud/commands", { method: "POST", headers: { cookie: first.cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const ok = await cmd({ action: "restart" });
  assert.equal(ok.status, 202);
  assert.equal(ok.body.command.deviceName, "Heidi-PC");
  const delivered = await (await fetch(cloud.base + "/api/sync/commands", { headers: bearer(dev.token) })).json();
  assert.equal(delivered.commands.length, 1);
  await fetch(`${cloud.base}/api/sync/commands/${delivered.commands[0].id}/result`, { method: "POST", headers: bearer(dev.token), body: '{"status":"done"}' });
  offset += 16 * 60e3;
  await fetch(cloud.base + "/api/sync/heartbeat", { method: "POST", headers: bearer(dev.token), body: JSON.stringify({ proxyRunning: true, collectorOk: true, remoteControlEnabled: true }) });
  const stale = await cmd({ action: "stop" });
  assert.equal(stale.status, 403);
  assert.equal(stale.body.code, "reauth_required");
});

test("remote commands go only to the selected device of the account", async (t) => {
  const cloud = await startCloud(tempDir("rc-multi"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const a = await signup(cloud.base, "kim@example.com");
  const other = await signup(cloud.base, "lee@example.com");
  const d1 = await linkDevice(cloud.base, a.cookie, "Desk");
  const d2 = await linkDevice(cloud.base, a.cookie, "Laptop");
  const dx = await linkDevice(cloud.base, other.cookie, "Other");
  for (const d of [d1, d2, dx]) {
    await fetch(cloud.base + "/api/sync/heartbeat", { method: "POST", headers: bearer(d.token), body: JSON.stringify({ proxyRunning: true, collectorOk: true, remoteControlEnabled: true }) });
  }
  const state = await (await fetch(cloud.base + "/api/cloud/commands", { headers: { cookie: a.cookie } })).json();
  assert.deepEqual(state.devices.map((d) => d.name).sort(), ["Desk", "Laptop"]);
  const res = await fetch(cloud.base + "/api/cloud/commands", {
    method: "POST",
    headers: { cookie: a.cookie, "Content-Type": "application/json", ...freshIp() },
    body: JSON.stringify({ action: "stop", password: "password-123", deviceId: d1.deviceId }),
  });
  assert.equal(res.status, 202);
  const get = async (d) => (await (await fetch(cloud.base + "/api/sync/commands", { headers: bearer(d.token) })).json()).commands;
  assert.equal((await get(d2)).length, 0);
  assert.equal((await get(dx)).length, 0);
  const mine = await get(d1);
  assert.equal(mine.length, 1);
  // Another device cannot report the result.
  assert.equal((await fetch(`${cloud.base}/api/sync/commands/${mine[0].id}/result`, { method: "POST", headers: bearer(d2.token), body: '{"status":"done"}' })).status, 404);
  assert.equal((await fetch(`${cloud.base}/api/sync/commands/${mine[0].id}/result`, { method: "POST", headers: bearer(d1.token), body: '{"status":"done"}' })).status, 200);
});

test("local app: sign in to sync links the device and pushes into the account", async (t) => {
  const cloud = await startCloud(tempDir("local-link"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const { cookie } = await signup(cloud.base, "mia@example.com");
  const recs = makeRecords(9, { prefix: "m" });
  const dataDir = tempDir("local-link-gui");
  const sync = createCloudSync({ dataDir, usageStore: { allRecords: () => recs, credentials: async () => ({ ok: false }) }, env: { CLIPROXY_DEFAULT_CLOUD_URL: cloud.base } });
  assert.equal(sync.status().defaultUrl, cloud.base);

  // Unknown state is refused.
  assert.equal((await sync.completeLink({ state: "nope", code: "x" })).ok, false);
  const begin = sync.beginLink({ callbackBase: "http://127.0.0.1:8318", deviceName: "Mia-PC" });
  assert.equal(begin.ok, true);
  const authorize = new URL(begin.authorizeUrl);
  assert.equal(authorize.origin, cloud.base);
  assert.equal(authorize.searchParams.get("callback"), "http://127.0.0.1:8318/cloud-link/callback");
  // The browser (here: fetch with the user's session) approves on the cloud.
  await (await fetch(begin.authorizeUrl, { headers: { cookie } })).text();
  const fields = Object.fromEntries(authorize.searchParams);
  const allow = await form(cloud.base, "/link", { ...fields, decision: "allow" }, { cookie });
  const back = new URL(allow.headers.get("location"));
  const done = await sync.completeLink({ state: back.searchParams.get("state"), code: back.searchParams.get("code") });
  assert.equal(done.ok, true, done.message);
  assert.equal(done.account, "mia@example.com");
  const st = sync.status();
  assert.equal(st.enabled, true);
  assert.equal(st.account, "mia@example.com");
  assert.equal(st.deviceName, "Mia-PC");
  // Replaying the callback does nothing.
  assert.equal((await sync.completeLink({ state: back.searchParams.get("state"), code: back.searchParams.get("code") })).ok, false);

  assert.equal(await sync.syncOnce(), true, sync.status().lastError);
  assert.equal((await summary(cloud.base, cookie)).collector.storedRecords, 9);

  // Pasting a token by hand drops the account label; unlink clears the token.
  sync.unlink();
  assert.equal(sync.status().hasToken, false);
  assert.equal(sync.status().account, "");
});

test("local app: denied or tampered callbacks never save a token", async (t) => {
  const sync = createCloudSync({ dataDir: tempDir("local-deny"), usageStore: { allRecords: () => [], credentials: async () => ({ ok: false }) }, env: {} });
  const begin = sync.beginLink({ url: "http://127.0.0.1:9", callbackBase: "http://127.0.0.1:8318" });
  const state = new URL(begin.authorizeUrl).searchParams.get("state");
  assert.equal((await sync.completeLink({ state, error: "access_denied" })).ok, false);
  assert.equal(sync.status().hasToken, false);
  assert.equal(sync.beginLink({ url: "http://evil.example", callbackBase: "http://127.0.0.1:8318" }).ok, false, "plain http only for localhost");
  const envSync = createCloudSync({ dataDir: tempDir("local-env"), usageStore: { allRecords: () => [] }, env: { CLIPROXY_CLOUD_URL: "https://x.example", CLIPROXY_CLOUD_TOKEN: "t".repeat(30) } });
  assert.equal(envSync.beginLink({ callbackBase: "http://127.0.0.1:8318" }).ok, false);
  void ADMIN_PASSWORD;
});

test("user-controlled names are escaped and never expand replacement patterns", async (t) => {
  const cloud = await startCloud(tempDir("names"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const { cookie } = await signup(cloud.base, "nina@example.com", "password-123", { name: `$' <b>"x"` });
  const html = await (await fetch(cloud.base + "/usage", { headers: { cookie } })).text();
  assert.match(html, /data-user="\$&#39; &#60;b&#62;&#34;x&#34; \(nina@example.com\)"/);
  assert.equal((html.match(/<\/html>/g) || []).length, 1, "page not duplicated");
});

test("regressions: next sanitising, cross-device dedupe state, unknown command target, unlink cleanup, link-code caps", async (t) => {
  const { safeNext } = await import("../cloud/server.mjs");
  for (const bad of ["/\t/evil.example/x", "/\n/evil.example", "/\\evil.example", "//evil.example", "https://evil.example", "/ok\u0000"]) {
    assert.equal(safeNext(bad), "", JSON.stringify(bad));
  }
  assert.equal(safeNext("/link?callback=x&state=y"), "/link?callback=x&state=y");

  const cloud = await startCloud(tempDir("regress"), { trustProxy: true });
  t.after(() => cloud.app.close());
  const redirectAttempt = await fetch(cloud.base + "/login?next=%2F%09%2Fevil.example%2Fx", { redirect: "manual" });
  assert.equal(redirectAttempt.status, 200, "unauthenticated: login page, no redirect");

  const { cookie } = await signup(cloud.base, "olga@example.com");
  const d1 = await linkDevice(cloud.base, cookie, "Old");
  const recs = makeRecords(20, { prefix: "o" });
  await push(cloud.base, d1.token, recs);
  // The same PC re-linked (new token) resends the same records: they count for it.
  const d2 = await linkDevice(cloud.base, cookie, "New");
  const again = await (await push(cloud.base, d2.token, recs)).json();
  assert.equal(again.duplicates, 20);
  const st = await (await fetch(cloud.base + "/api/sync/state", { headers: bearer(d2.token) })).json();
  assert.equal(st.count, 20);
  assert.equal(st.lastTs, recs[19].ts);
  assert.deepEqual(st.lastIds, [recs[19].id]);

  // Commands for an unknown device are refused instead of going to another PC.
  await fetch(cloud.base + "/api/sync/heartbeat", { method: "POST", headers: bearer(d2.token), body: JSON.stringify({ proxyRunning: true, collectorOk: true, remoteControlEnabled: true }) });
  const cmd = await fetch(cloud.base + "/api/cloud/commands", { method: "POST", headers: { cookie, "Content-Type": "application/json", ...freshIp() }, body: JSON.stringify({ action: "stop", password: "password-123", deviceId: "deadbeefdeadbeef" }) });
  assert.equal(cmd.status, 409);
  assert.equal((await cmd.json()).code, "device_unknown");

  // Unlinking drops the device's account list.
  await fetch(cloud.base + "/api/sync/credentials", { method: "POST", headers: bearer(d1.token), body: JSON.stringify({ files: [{ authIndex: "1", email: "old-pc@example.com", provider: "codex" }] }) });
  assert.equal((await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie } })).json()).files.length, 1);
  await form(cloud.base, `/account/devices/${d1.deviceId}/delete`, {}, { cookie });
  assert.equal((await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie } })).json()).ok, false);

  // Only a few pending link codes per account: older ones stop working.
  const verifier = b64url(crypto.randomBytes(32));
  const fields = { callback: "http://127.0.0.1:8318/cloud-link/callback", state: b64url(crypto.randomBytes(16)), challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), name: "x" };
  const codes = [];
  for (let i = 0; i < 4; i++) {
    const r = await form(cloud.base, "/link", { ...fields, decision: "allow" }, { cookie });
    codes.push(new URL(r.headers.get("location")).searchParams.get("code"));
  }
  const exchange = (code) => fetch(cloud.base + "/api/link/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }) });
  assert.equal((await exchange(codes[0])).status, 400, "oldest code evicted");
  assert.equal((await exchange(codes[3])).status, 200);
});

test("Google reset also voids the squatter's pending link codes and cloud data", async (t) => {
  const profile = { current: { sub: "g-9", email: "pat@example.com", email_verified: true } };
  const g = await fakeGoogle(profile);
  t.after(() => g.server.close());
  const cloud = await startCloud(tempDir("google-reset"), { trustProxy: true, google: g.google });
  t.after(() => cloud.app.close());
  const squatter = await signup(cloud.base, "pat@example.com", "squatter-pass");
  const dev = await linkDevice(cloud.base, squatter.cookie);
  await push(cloud.base, dev.token, makeRecords(5, { prefix: "s" }));
  await fetch(cloud.base + "/api/sync/credentials", { method: "POST", headers: bearer(dev.token), body: JSON.stringify({ files: [{ authIndex: "1", email: "fake@example.com" }] }) });
  const verifier = b64url(crypto.randomBytes(32));
  const fields = { callback: "http://127.0.0.1:8318/cloud-link/callback", state: b64url(crypto.randomBytes(16)), challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), name: "x" };
  const allow = await form(cloud.base, "/link", { ...fields, decision: "allow" }, { cookie: squatter.cookie });
  const code = new URL(allow.headers.get("location")).searchParams.get("code");

  const owner = await googleLogin(cloud.base);
  assert.equal(owner.res.status, 303);
  const ex = await fetch(cloud.base + "/api/link/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }) });
  assert.equal(ex.status, 400, "pending code voided");
  assert.equal((await summary(cloud.base, owner.cookie)).collector.storedRecords, 0, "squatter records wiped");
  assert.equal((await (await fetch(cloud.base + "/api/usage/credentials", { headers: { cookie: owner.cookie } })).json()).ok, false);
});
