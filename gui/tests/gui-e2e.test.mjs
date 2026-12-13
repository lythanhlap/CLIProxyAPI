// End-to-end: real local GUI server (gui/server.mjs) pushing to a real cloud server.
// The real proxy is never started: the temp CLIPROXY_ROOT has an empty management secret and
// proxy port 8396 (nothing listens there). Only the remote-control test places a harmless stub
// cli-proxy-api.exe (sleeps until killed) into that temp root.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { registerProviderTests } from "./providers-e2e.mjs";
import { registerOnboardingTests } from "./onboarding-e2e.mjs";
import { ADMIN_PASSWORD, buildStubProxy, SYNC_TOKEN, makeRecords, tempDir, writeJsonl, startCloud, login, waitFor, syncHeaders } from "./helpers.mjs";

const GUI_PORT = 8391;
const root = tempDir("gui-root");
const usageDir = path.join(root, "usage-data");
const seeded = makeRecords(2500, { days: 25 });
writeJsonl(path.join(usageDir, "usage.jsonl"), seeded);
const authDir = path.join(root, "auths");
const clientHome = path.join(root, "home");
fs.mkdirSync(authDir, { recursive: true });
fs.mkdirSync(clientHome, { recursive: true });
// Points at a port nothing listens on, with no usable management key, and a temp auth-dir.
fs.writeFileSync(path.join(root, "config.yaml"), 'server:\n  host: "127.0.0.1"\n  port: 8396\nmanagement:\n  secret-key: ""\noauth:\n  auth-dir: "' + authDir.replace(/\\/g, "/") + '"\n');

Object.assign(process.env, { CLIPROXY_ROOT: root, CLIPROXY_USAGE_DIR: usageDir, CLIPROXY_GUI_PORT: String(GUI_PORT), CLIPROXY_GUI_HOST: "127.0.0.1", CLIPROXY_CLIENT_HOME: clientHome, CLIPROXY_SKIP_SETX: "1" });
for (const k of ["CLIPROXY_MANAGEMENT_KEY", "MANAGEMENT_PASSWORD", "CLIPROXY_GUI_TOKEN", "CLIPROXY_CLOUD_URL", "CLIPROXY_CLOUD_TOKEN"]) delete process.env[k];

const gui = await import("../server.mjs");
const local = `http://127.0.0.1:${GUI_PORT}`;
let cloud;

test.before(async () => {
  await gui.startGuiServer();
  cloud = await startCloud(tempDir("gui-cloud"));
});
test.after(async () => {
  gui.stopGuiServer();
  await cloud.app.close();
});

const postJson = (p, body, headers = {}) =>
  fetch(local + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("local GUI pushes its history to the cloud and both summaries agree", async () => {
  const initial = await (await fetch(local + "/api/cloud-sync")).json();
  assert.equal(initial.enabled, false);
  assert.equal(initial.hasToken, false);

  // Cross-site style requests cannot reconfigure the sync target.
  assert.equal((await fetch(local + "/api/cloud-sync", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" })).status, 403);
  assert.equal((await postJson("/api/cloud-sync", { enabled: true, url: cloud.base, token: SYNC_TOKEN }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await postJson("/api/cloud-sync", { enabled: true, url: "http://evil.example", token: SYNC_TOKEN })).status, 400);

  const bad = await (await postJson("/api/cloud-sync/test", { url: cloud.base, token: "z".repeat(30) })).json();
  assert.equal(bad.ok, false);
  const good = await (await postJson("/api/cloud-sync/test", { url: cloud.base, token: SYNC_TOKEN })).json();
  assert.equal(good.ok, true, good.message);

  const saved = await (await postJson("/api/cloud-sync", { enabled: true, url: cloud.base, token: SYNC_TOKEN })).json();
  assert.equal(saved.ok, true, saved.message);
  assert.equal(saved.status.enabled, true);

  await waitFor(async () => (await (await fetch(cloud.base + "/api/sync/state", { headers: syncHeaders() })).json()).count === seeded.length);
  const st = await waitFor(async () => {
    const s = await (await fetch(local + "/api/cloud-sync")).json();
    return s.lastSyncAt ? s : null;
  });
  assert.equal(st.pushedCount, seeded.length);
  assert.equal(st.token.includes(SYNC_TOKEN), false);
  assert.equal(st.lastError, "");
  const file = JSON.parse(fs.readFileSync(path.join(usageDir, "cloud-sync.json"), "utf8"));
  assert.equal(file.token, SYNC_TOKEN);

  const { cookie } = await login(cloud.base);
  const status = await (await fetch(cloud.base + "/api/cloud/status", { headers: { cookie } })).json();
  assert.equal(status.heartbeat.proxyRunning, false);
  assert.equal(status.heartbeat.collectorOk, false);
  assert.match(status.heartbeat.lastError, /management key/);

  for (const range of ["24h", "7d", "30d", "90d"]) {
    const [mine, remote] = await Promise.all([
      fetch(`${local}/api/usage/summary?range=${range}`).then((r) => r.json()),
      fetch(`${cloud.base}/api/usage/summary?range=${range}`, { headers: { cookie } }).then((r) => r.json()),
    ]);
    for (const k of ["requests", "success", "failed", "in", "out", "cached", "reasoning", "total"]) {
      assert.equal(remote.totals[k], mine.totals[k], `${range} ${k}`);
    }
  }

  // The local dashboard keeps its normal (non-cloud) mode and control features.
  const html = await (await fetch(local + "/usage")).text();
  assert.equal(html.includes('data-mode="cloud"'), false);
  const index = await (await fetch(local + "/")).text();
  assert.match(index, /Đồng bộ lên cloud/);
});

// Regression (verifier): a DNS-rebinding page (attacker domain resolved to 127.0.0.1) sends a
// matching Origin/Host pair, which passed the same-origin check and could redirect the sync
// target (and the saved token) to the attacker. Malformed bodies also produced HTTP 500.
test("cloud-sync settings reject rebinding Hosts and malformed bodies", async () => {
  const raw = (method, p, headers, body) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: GUI_PORT, method, path: p, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  const evil = { Host: `attacker.example:${GUI_PORT}`, Origin: `http://attacker.example:${GUI_PORT}`, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const before = await (await fetch(local + "/api/cloud-sync")).json();
  const save = await raw("POST", "/api/cloud-sync", evil, JSON.stringify({ enabled: true, url: "https://attacker.example" }));
  assert.equal(save.status, 403);
  assert.equal((await raw("POST", "/api/cloud-sync/test", evil, JSON.stringify({ url: "https://attacker.example" }))).status, 403);
  assert.equal((await raw("GET", "/api/cloud-sync", { Host: `attacker.example:${GUI_PORT}` })).status, 403);
  const after = await (await fetch(local + "/api/cloud-sync")).json();
  assert.equal(after.url, before.url, "sync target unchanged");
  // Loopback Host names still work (localhost, 127.0.0.1, [::1]).
  assert.equal((await raw("GET", "/api/cloud-sync", { Host: `localhost:${GUI_PORT}` })).status, 200);
  assert.equal((await raw("GET", "/api/cloud-sync", { Host: `[::1]:${GUI_PORT}` })).status, 200);

  for (const body of ["null", "[1]", "{bad json", '"text"']) {
    for (const p of ["/api/cloud-sync", "/api/cloud-sync/test"]) {
      const r = await fetch(local + p, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      assert.equal(r.status, 400, `${p} ${body}`);
      assert.equal((await r.json()).ok, false);
    }
  }
});

// Regression: the rest of the local API (proxy control, config, accounts, status) had no
// rebinding or cross-site protection; a hostile page could post forms to /api/config/save.
test("local control API rejects rebinding Hosts and cross-site posts", async () => {
  const raw = (method, p, headers, body) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: GUI_PORT, method, path: p, headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end(body);
    });
  const host = `127.0.0.1:${GUI_PORT}`;
  // Rebound Host: even reads like /api/status (which carries secrets) are refused.
  assert.equal(await raw("GET", "/api/status", { Host: `attacker.example:${GUI_PORT}` }), 403);
  assert.equal(await raw("GET", "/api/usage/summary", { Host: `attacker.example:${GUI_PORT}` }), 403);
  // Plain HTML form post (no JSON content type) and cross-site posts are refused.
  for (const p of ["/api/config/save", "/api/proxy/stop", "/api/accounts/delete", "/api/usage/clear", "/api/logs/clear", "/api/test-request", "/api/onboarding"]) {
    assert.equal(await raw("POST", p, { Host: host, "Content-Type": "application/x-www-form-urlencoded" }, "a=1"), 403, `${p} form`);
    assert.equal(
      await raw("POST", p, { Host: host, "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }, "{}"),
      403,
      `${p} cross-site`
    );
  }
  // The real page (same-origin JSON) still works.
  assert.equal(await raw("POST", "/api/logs/clear", { Host: host, "Content-Type": "application/json", Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin" }, "{}"), 200);
  assert.equal(await raw("GET", "/api/status", { Host: host }), 200);
});

registerProviderTests({ local, root, clientHome, authDir: authDir.replace(/\\/g, "/") });
registerOnboardingTests({ local, root, guiPort: GUI_PORT });

test("remote control: cloud queues start/stop, the local GUI runs them on a stub proxy, audit shows results", async (t) => {
  const stub = await buildStubProxy(root);
  if (!stub) return t.skip("no C# compiler available to build the stub proxy");
  const status = async () => (await (await fetch(local + "/api/status")).json()).proxy;
  assert.equal((await status()).running, false);

  // Opt in locally (sync settings from the first test are kept; blank token keeps the saved one).
  const saved = await (await postJson("/api/cloud-sync", { enabled: true, url: cloud.base, token: "", allowRemoteControl: true })).json();
  assert.equal(saved.ok, true, saved.message);
  assert.equal(saved.status.allowRemoteControl, true);

  const { cookie } = await login(cloud.base);
  const audit = async () => (await fetch(cloud.base + "/api/cloud/commands", { headers: { cookie } })).json();
  await waitFor(async () => (await audit()).remoteControlEnabled);

  const run = async (action) => {
    const r = await fetch(cloud.base + "/api/cloud/commands", {
      method: "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ action, password: ADMIN_PASSWORD }),
    });
    const body = await r.json();
    assert.equal(r.status, 202, body.message);
    // Re-saving settings triggers an immediate sync cycle instead of waiting up to 10 s.
    await postJson("/api/cloud-sync", { enabled: true, url: cloud.base, token: "", allowRemoteControl: true });
    return waitFor(async () => {
      const e = (await audit()).commands.find((c) => c.id === body.command.id);
      return e && e.status !== "pending" && e.status !== "sent" ? e : null;
    }, { timeout: 25000, interval: 200 });
  };

  const started = await run("start");
  assert.equal(started.status, "done", started.result);
  assert.equal(started.proxyRunning, true);
  const st = await status();
  assert.equal(st.running, true);
  const logs = (await (await fetch(local + "/api/status")).json()).logs.map((l) => l.text).join("\n");
  assert.match(logs, /Lệnh từ xa: bật proxy/);
  await waitFor(async () => (await audit()).proxyRunning, { timeout: 25000 });

  const stopped = await run("stop");
  assert.equal(stopped.status, "done", stopped.result);
  assert.equal(stopped.proxyRunning, false);
  assert.equal((await status()).running, false);

  // Turning remote control off locally makes the cloud refuse new commands.
  await postJson("/api/cloud-sync", { enabled: true, url: cloud.base, token: "", allowRemoteControl: false });
  await waitFor(async () => !(await audit()).remoteControlEnabled);
  const refused = await fetch(cloud.base + "/api/cloud/commands", {
    method: "POST",
    headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start", password: ADMIN_PASSWORD }),
  });
  assert.equal(refused.status, 409);
  assert.equal((await status()).running, false);
});
