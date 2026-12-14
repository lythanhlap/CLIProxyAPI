// Onboarding end-to-end tests, registered by gui-e2e.test.mjs (which owns the single server.mjs
// instance). The "proxy" is a fake OpenAI-style server on port 8396; nothing real is started.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const PROXY_PORT = 8396;
const CLIENT_KEY = "sk-onboarding-client-SECRET";

// Fake proxy: /v1/models and /v1/chat/completions guarded by the client key. When `fail` is set the
// chat endpoint answers 502 with an error message that echoes the key (to check scrubbing).
function startFakeProxy(opts = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ method: req.method, path: req.url, auth: req.headers.authorization, body });
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.headers.authorization !== `Bearer ${CLIENT_KEY}`) return send(401, { error: { message: "bad key" } });
      if (req.method === "GET" && req.url === "/v1/models") return send(200, { data: (opts.models || ["gpt-5-mini", "claude-sonnet-5"]).map((id) => ({ id })) });
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        if (opts.fail) return send(502, { error: { message: `upstream rejected key ${CLIENT_KEY}` } });
        const m = JSON.parse(body).model;
        return send(200, { model: m, choices: [{ message: { role: "assistant", content: "OK" } }], usage: { prompt_tokens: 14, completion_tokens: 2, total_tokens: 16 } });
      }
      return send(404, { error: "not_found" });
    });
  });
  return new Promise((resolve) => server.listen(PROXY_PORT, "127.0.0.1", () => resolve({ server, calls })));
}

export function registerOnboardingTests({ local, root, guiPort }) {
  const host = `127.0.0.1:${guiPort}`;
  const postJson = (p, body) =>
    fetch(local + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const getJson = (p) => fetch(local + p).then((r) => r.json());
  const raw = (method, p, headers, body) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: guiPort, method, path: p, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  const configPath = path.join(root, "config.yaml");
  const settingsPath = path.join(root, "usage-data", "gui-settings.json");

  test("onboarding state: live checks, masked paths, dismissed flag persisted server-side", async () => {
    const st = await getJson("/api/onboarding");
    // The proxy binary is cli-proxy-api.exe on Windows and cli-proxy-api on macOS / Linux.
    const exeName = process.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api";
    assert.equal(st.exe.found, false, `temp root has no ${exeName}`);
    assert.equal(st.exe.file, exeName);
    assert.equal(st.config.exists, true);
    assert.equal(st.config.parses, true);
    assert.equal(st.proxy.running, false);
    assert.equal(st.proxy.port, 8396);
    assert.equal(st.endpoint, "http://127.0.0.1:8396/v1");
    assert.equal(typeof st.accounts.count, "number");
    assert.ok(!JSON.stringify(st).includes(os.homedir()), "home folder (Windows user name) is masked");

    const before = st.dismissed;
    const d = await postJson("/api/onboarding", { dismissed: true });
    assert.equal(d.ok, true);
    assert.equal(d.dismissed, true);
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, "utf8")).onboardingDismissed, true);
    assert.equal((await getJson("/api/onboarding")).dismissed, true);
    // Unknown keys are not written to the settings file.
    await postJson("/api/onboarding", { dismissed: before, evil: "x" });
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, "utf8")).evil, undefined);
    assert.equal((await getJson("/api/onboarding")).dismissed, false);

    // Same guards as every other control endpoint.
    assert.equal((await raw("GET", "/api/onboarding", { Host: `attacker.example:${guiPort}` })).status, 403);
    assert.equal((await raw("POST", "/api/onboarding", { Host: host, "Content-Type": "text/plain" }, '{"dismissed":true}')).status, 403);
    assert.equal(
      (await raw("POST", "/api/onboarding", { Host: host, "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }, '{"dismissed":true}')).status,
      403
    );
  });

  test("test request: guarded, uses the first model, reports tokens and never leaks the client key", async (t) => {
    const original = fs.readFileSync(configPath, "utf8");
    t.after(() => fs.writeFileSync(configPath, original));
    const saved = await postJson("/api/config/save", { port: PROXY_PORT, strategy: "round-robin", requestRetry: 1, apiKey: CLIENT_KEY, managementSecret: "", sessionAffinity: false });
    assert.equal(saved.ok, true, saved.message);

    // Guards: rebinding Host, form posts and cross-site posts are refused before anything is sent.
    assert.equal((await raw("POST", "/api/test-request", { Host: `attacker.example:${guiPort}`, "Content-Type": "application/json" }, "{}")).status, 403);
    assert.equal((await raw("POST", "/api/test-request", { Host: host, "Content-Type": "application/x-www-form-urlencoded" }, "a=1")).status, 403);
    assert.equal(
      (await raw("POST", "/api/test-request", { Host: host, "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }, "{}")).status,
      403
    );
    assert.equal((await raw("GET", "/api/test-request", { Host: host })).status, 404, "GET is not a test request");

    // Proxy offline: clear error, no key.
    const off = await postJson("/api/test-request", {});
    assert.equal(off.ok, false);
    assert.equal(off.status, 400);
    assert.match(off.message, /Proxy chưa chạy/);
    assert.ok(!JSON.stringify(off).includes(CLIENT_KEY));

    // Proxy online.
    const fake = await startFakeProxy();
    try {
      const r = await postJson("/api/test-request", {});
      assert.equal(r.ok, true, r.message);
      assert.equal(r.model, "gpt-5-mini", "first listed model");
      assert.deepEqual(r.usage, { in: 14, out: 2, total: 16 });
      assert.equal(r.reply, "OK");
      assert.equal(typeof r.latencyMs, "number");
      assert.ok(!JSON.stringify(r).includes(CLIENT_KEY));
      const chat = fake.calls.find((c) => c.path === "/v1/chat/completions");
      assert.equal(chat.auth, `Bearer ${CLIENT_KEY}`, "the client key is only sent to the local proxy");
      const sent = JSON.parse(chat.body);
      assert.equal(sent.stream, false);
      assert.ok(sent.max_tokens <= 16, "minimal request");
      assert.equal(sent.messages.length, 1);
      // A listed model can be requested explicitly; unknown ones fall back to the first.
      assert.equal((await postJson("/api/test-request", { model: "claude-sonnet-5" })).model, "claude-sonnet-5");
      assert.equal((await postJson("/api/test-request", { model: "not-listed" })).model, "gpt-5-mini");

      const st = await getJson("/api/onboarding");
      assert.equal(st.testRequest.done, true);
      assert.ok(!JSON.stringify(st).includes(CLIENT_KEY), "onboarding state only has the masked key");
      assert.ok(st.apiKeyMasked && st.apiKeyMasked !== CLIENT_KEY);
    } finally {
      await new Promise((r) => fake.server.close(r));
    }

    // Upstream error that echoes the key: the message is scrubbed.
    const failing = await startFakeProxy({ fail: true });
    try {
      const r = await postJson("/api/test-request", {});
      assert.equal(r.ok, false);
      assert.match(r.message, /502/);
      assert.ok(!r.message.includes(CLIENT_KEY), "key scrubbed from upstream error");
    } finally {
      await new Promise((r) => failing.server.close(r));
    }

    // No models yet (no accounts): explains what to do.
    const empty = await startFakeProxy({ models: [] });
    try {
      const r = await postJson("/api/test-request", {});
      assert.equal(r.ok, false);
      assert.match(r.message, /chưa có model/);
    } finally {
      await new Promise((r) => empty.server.close(r));
    }

    const logs = (await getJson("/api/status")).logs.map((l) => l.text).join("\n");
    assert.ok(!logs.includes(CLIENT_KEY), "key never written to the GUI log");
  });
}
