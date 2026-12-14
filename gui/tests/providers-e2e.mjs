// Multi-provider end-to-end tests for the local GUI, registered by gui-e2e.test.mjs (which owns
// the single server.mjs instance). Everything runs against temp dirs: a temp CLIPROXY_ROOT, a
// temp auth-dir and a temp client home. The "proxy" is either absent or a fake management API
// on port 8396; the real cli-proxy-api.exe is never started here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import * as Y from "../yaml-lite.mjs";
import { buildStubProxy, waitFor } from "./helpers.mjs";

const MGMT_PORT = 8396;
const MGMT_KEY = "plain-mgmt-key-for-tests";

// Minimal stand-in for the proxy's /v8/management API that records every call.
function startFakeManagement() {
  const calls = [];
  let statusPolls = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      calls.push({ method: req.method, path: url.pathname, query: url.search, auth: req.headers.authorization, type: req.headers["content-type"] || "", body });
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.headers.authorization !== `Bearer ${MGMT_KEY}`) return send(401, { error: "unauthorized" });
      const p = url.pathname.replace("/v8/management", "");
      if (req.method === "GET" && p === "/credentials") {
        return send(200, {
          files: [
            { name: "antigravity-a@x.com.json", provider: "antigravity", email: "a@x.com", auth_index: "1", status: "active", success: 5, failed: 1 },
            { name: "claude-b@x.com.json", provider: "claude", email: "b@x.com", auth_index: "2", unavailable: true, status_message: "cooling down", quota: { exceeded: true, reason: "quota" }, quota_plugin_id: "qp" },
            { name: "codex-c@x.com.json", provider: "codex", email: "c@x.com", auth_index: "3", disabled: true, account_type: "plus" },
          ],
        });
      }
      if (req.method === "PATCH" && p === "/credentials/status") return send(200, { status: "ok" });
      if (req.method === "DELETE" && p === "/credentials") return send(200, { status: "ok" });
      if (req.method === "POST" && p === "/credentials/verify") return send(200, { status: "ok", verified: true });
      if (req.method === "POST" && p === "/credentials/refresh") return send(200, { ok: true });
      if (req.method === "GET" && p === "/credentials/models") return send(200, { models: [{ id: "gemini-3-pro" }, { id: "claude-sonnet-5" }] });
      if (req.method === "POST" && p === "/oauth/auth-url") return send(200, { status: "ok", url: "https://accounts.example.test/o/oauth2/auth?state=s1", state: "s1" });
      if (req.method === "GET" && p === "/oauth/status") return send(200, { status: ++statusPolls >= 2 ? "ok" : "wait" });
      if (req.method === "DELETE" && p === "/oauth/session") return send(200, { status: "ok" });
      if (req.method === "POST" && p === "/oauth/import") return send(200, { status: "ok" });
      if (p.startsWith("/config")) return send(200, { status: "ok" });
      if (req.method === "GET" && p === "/routing/model-definitions/codex") return send(200, { channel: "codex", models: [{ id: "gpt-5" }] });
      if (req.method === "POST" && p === "/routing/cooldown/reset") return send(200, { status: "ok" });
      if (req.method === "GET" && p === "/plugins/qp/quota") return send(200, { remaining: 42 });
      return send(404, { error: "not_found" });
    });
  });
  return new Promise((resolve) => server.listen(MGMT_PORT, "127.0.0.1", () => resolve({ server, calls })));
}

const require_home = () => os.homedir();

export function registerProviderTests({ local, root, clientHome, authDir }) {
  const postJson = (p, body) => fetch(local + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const getJson = (p) => fetch(local + p).then((r) => r.json());
  const configPath = path.join(root, "config.yaml");
  const readCfg = () => Y.parse(fs.readFileSync(configPath, "utf8"));

  test("providers endpoint lists every OAuth and API-key provider", async () => {
    const p = await getJson("/api/providers");
    const ids = p.oauth.map((x) => x.id);
    for (const id of ["codex", "claude", "antigravity", "google-ultra", "xai", "copilot", "kimi", "kimi-ai", "devin", "meta"]) assert.ok(ids.includes(id), id);
    assert.equal(p.oauth.find((x) => x.id === "copilot").device, true);
    assert.equal(p.oauth.find((x) => x.id === "codex").hasDevice, true);
    assert.deepEqual(p.apiKeyTypes.map((x) => x.id), ["gemini", "claude", "codex", "vertex", "xai", "meta", "interactions", "openai-compatibility"]);
    assert.ok(p.channels.includes("antigravity"));
  });

  test("accounts (proxy stopped): all providers from the auth dir, enable/disable and delete via files", async () => {
    fs.writeFileSync(path.join(authDir, "antigravity-a@x.com.json"), JSON.stringify({ type: "antigravity", email: "a@x.com", access_token: "SECRET-AT" }));
    fs.writeFileSync(path.join(authDir, "claude-b@x.com.json"), JSON.stringify({ type: "claude", email: "b@x.com", refresh_token: "SECRET-RT" }));
    fs.writeFileSync(path.join(authDir, "codex-c@x.com.json"), JSON.stringify({ type: "codex", email: "c@x.com", plan_type: "plus" }));
    const r = await getJson("/api/accounts");
    assert.equal(r.live, false);
    assert.deepEqual(r.accounts.map((a) => a.label), ["Antigravity", "ChatGPT / Codex", "Claude"]);
    assert.equal(r.accounts.find((a) => a.provider === "codex").plan, "plus");
    assert.ok(!JSON.stringify(r).includes("SECRET"), "tokens never leave the server");

    assert.equal((await postJson("/api/accounts/status", { name: "claude-b@x.com.json", disabled: true })).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(authDir, "claude-b@x.com.json"), "utf8")).disabled, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(authDir, "claude-b@x.com.json"), "utf8")).refresh_token, "SECRET-RT");
    assert.equal((await postJson("/api/accounts/status", { name: "claude-b@x.com.json", disabled: false })).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(authDir, "claude-b@x.com.json"), "utf8")).disabled, undefined);

    // Path traversal and actions that need the proxy are refused.
    assert.equal((await postJson("/api/accounts/delete", { name: "../config.yaml" })).status, 400);
    assert.equal((await postJson("/api/accounts/status", { name: "..\\x.json", disabled: true })).status, 400);
    const verify = await postJson("/api/accounts/action", { action: "verify", name: "claude-b@x.com.json" });
    assert.equal(verify.status, 400);
    assert.match(verify.message, /Proxy chưa chạy/);

    assert.equal((await postJson("/api/accounts/delete", { name: "codex-c@x.com.json" })).ok, true);
    assert.equal(fs.existsSync(path.join(authDir, "codex-c@x.com.json")), false);
  });

  test("API-key providers: add, toggle and remove edit config.yaml in place and mask keys", async () => {
    const before = fs.readFileSync(configPath, "utf8");
    const add = await postJson("/api/apikeys/add", {
      type: "openai-compatibility",
      name: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKeys: "sk-or-v1-SECRETSECRET1234",
      models: "moonshotai/kimi-k2=kimi-k2",
    });
    assert.equal(add.ok, true, add.message);
    assert.equal((await postJson("/api/apikeys/add", { type: "gemini", name: "g1", apiKeys: "AIzaSyGEMINISECRET99" })).ok, true);
    const dup = await postJson("/api/apikeys/add", { type: "gemini", name: "g1", apiKeys: "AIzaSyOTHER" });
    assert.equal(dup.status, 400);
    const bad = await postJson("/api/apikeys/add", { type: "openai-compatibility", name: "x", apiKeys: "k" });
    assert.equal(bad.status, 400);

    let cfg = readCfg();
    assert.equal(cfg["api-keys"]["openai-compatibility"][0].keys[0]["api-key"], "sk-or-v1-SECRETSECRET1234");
    assert.equal(cfg.server.port, 8396, "other sections untouched");
    const list = await getJson("/api/apikeys");
    assert.equal(list.providers.length, 2);
    assert.ok(!JSON.stringify(list).includes("SECRETSECRET"), "keys are masked in the API");
    assert.equal(list.providers.find((p) => p.type === "gemini").keys[0], "AIza…ET99");

    const or = list.providers.find((p) => p.type === "openai-compatibility");
    assert.equal((await postJson("/api/apikeys/toggle", { type: or.type, index: or.index, name: or.name, disabled: true })).ok, true);
    assert.equal(readCfg()["api-keys"]["openai-compatibility"][0].disabled, true);
    // Only openai-compatibility supports "disabled" upstream.
    assert.equal((await postJson("/api/apikeys/toggle", { type: "gemini", index: 0, name: "g1", disabled: true })).status, 400);
    // Stale index/name pairs are rejected instead of removing the wrong group.
    assert.equal((await postJson("/api/apikeys/remove", { type: "gemini", index: 0, name: "other" })).status, 400);
    assert.equal((await postJson("/api/apikeys/remove", { type: "gemini", index: 0, name: "g1" })).ok, true);
    cfg = readCfg();
    assert.equal(cfg["api-keys"].gemini, undefined);
    assert.equal(cfg["api-keys"]["openai-compatibility"].length, 1);

    // Card 3 save keeps the provider section (regression: it used to rewrite the whole file).
    const saved = await postJson("/api/config/save", { port: 8396, strategy: "fill-first", requestRetry: 2, apiKey: "sk-client-test", managementSecret: "", sessionAffinity: false, authDir });
    assert.equal(saved.ok, true, saved.message);
    cfg = readCfg();
    assert.equal(cfg.routing.strategy, "fill-first");
    assert.equal(cfg["api-keys"]["openai-compatibility"][0].name, "openrouter");
    assert.equal(cfg.oauth["auth-dir"], authDir);
    assert.ok(fs.readdirSync(root).some((f) => f.startsWith("config.yaml.bak-")), "backup written");
    assert.notEqual(fs.readFileSync(configPath, "utf8"), before);
  });

  test("structured settings, alias/excluded models and the --local-model GUI flag", async () => {
    for (const [id, value] of [
      ["proxyUrl", "socks5://127.0.0.1:1080"],
      ["debug", true],
      ["requestLog", true],
      ["maxRetryCredentials", 2],
      ["modelAlias.antigravity", "gemini-pro-agent=gemini-3.1-pro"],
      ["excludedModels.codex", "gpt-5-mini\n*-preview"],
      ["localModel", true],
    ]) {
      const r = await postJson("/api/settings", { id, value });
      assert.equal(r.ok, true, `${id}: ${r.message}`);
    }
    assert.equal((await postJson("/api/settings", { id: "proxyUrl", value: "ftp://x" })).status, 400);
    assert.equal((await postJson("/api/settings", { id: "server.port", value: 1 })).status, 400);
    const cfg = readCfg();
    assert.equal(cfg.requests["proxy-url"], "socks5://127.0.0.1:1080");
    assert.equal(cfg.observability.logs.debug, true);
    assert.equal(cfg.observability.logs["request-log"], true);
    assert.equal(cfg.routing.retry["max-retry-credentials"], 2);
    assert.deepEqual(cfg.oauth["model-alias"].antigravity, [{ name: "gemini-pro-agent", alias: "gemini-3.1-pro" }]);
    assert.deepEqual(cfg.oauth["excluded-models"].codex, ["gpt-5-mini", "*-preview"]);
    const s = await getJson("/api/settings");
    assert.equal(s.settings.debug, true);
    assert.equal(s.gui.localModel, true);
    assert.equal((await postJson("/api/settings", { id: "proxyUrl", value: "" })).ok, true);
    assert.equal(readCfg().requests, undefined, "empty parent section is pruned");
    assert.equal((await postJson("/api/settings", { id: "localModel", value: false })).ok, true);
  });

  test("raw YAML editor validates, backs up and restores", async () => {
    const raw = await getJson("/api/config/raw");
    assert.ok(raw.text.includes("openrouter"));
    const bad = await postJson("/api/config/validate", { text: "server:\n  port: [1\n" });
    assert.equal(bad.ok, false);
    const rejected = await postJson("/api/config/raw", { text: "server:\n  port: 70000\n" });
    assert.equal(rejected.status, 400);
    assert.equal(fs.readFileSync(configPath, "utf8"), raw.text, "invalid YAML is never written");
    assert.equal((await postJson("/api/config/validate", { text: raw.text })).ok, true);
    const next = raw.text + "\n# edited in raw editor\n";
    assert.equal((await postJson("/api/config/raw", { text: next })).ok, true);
    assert.equal(fs.readFileSync(configPath, "utf8"), next);
    const after = await getJson("/api/config/raw");
    assert.ok(after.backups.length >= 1);
    assert.equal((await postJson("/api/config/restore", { name: "../../evil" })).status, 400);
    const restored = await postJson("/api/config/restore", { name: after.backups[0].name });
    assert.equal(restored.ok, true, restored.message);
    assert.equal(fs.readFileSync(configPath, "utf8"), raw.text);
  });

  test("client setup: Codex CLI uses the configured port, Claude Code and Gemini CLI write to the temp home", async () => {
    let st = (await getJson("/api/status")).clients;
    assert.equal(st.codex.configuredForProxy, false);
    assert.ok(st.claude.file.endsWith(path.join(".claude", "settings.json")));
    assert.ok(!JSON.stringify(st).includes(require_home()), "home folder is masked");
    for (const client of ["codex", "claude", "gemini"]) {
      const r = await postJson("/api/clients/configure", { client, model: "gpt-5" });
      assert.equal(r.ok, true, `${client}: ${r.message}`);
    }
    st = (await getJson("/api/status")).clients;
    assert.equal(st.codex.configuredForProxy, true);
    // The proxy is not running here, so Codex stays on its own login until the GUI starts it.
    assert.equal(st.codex.paused, true);
    assert.match(fs.readFileSync(path.join(clientHome, ".codex", "config.toml"), "utf8"), /^# \[cliproxy-off\] model_provider = "cliproxy"/);
    assert.equal(st.claude.configured, true);
    assert.equal(st.gemini.configured, true);
    assert.match(fs.readFileSync(path.join(clientHome, ".codex", "config.toml"), "utf8"), /127\.0\.0\.1:8396\/v1/);
    const claude = JSON.parse(fs.readFileSync(path.join(clientHome, ".claude", "settings.json"), "utf8"));
    assert.equal(claude.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:8396");
    assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, "sk-client-test");
    assert.equal((await postJson("/api/clients/configure", { client: "nope" })).status, 400);
    // The client key is masked in the activity log.
    const logs = (await getJson("/api/status")).logs.map((l) => l.text).join("\n");
    assert.ok(!logs.includes("sk-client-test"));
  });

  test("login and Vertex import without a proxy or exe fail cleanly", async () => {
    const r = await postJson("/api/login/start", { provider: "antigravity", mode: "nobrowser" });
    assert.equal(r.ok, false);
    assert.match(r.message, /Không tìm thấy/);
    assert.equal((await postJson("/api/login/start", { provider: "nope" })).ok, false);
    const sa = { type: "service_account", project_id: "p1", private_key: "-----BEGIN PRIVATE KEY-----\nVERYSECRET\n", client_email: "sa@p1.iam.gserviceaccount.com" };
    const v = await postJson("/api/vertex/import", { contentBase64: Buffer.from(JSON.stringify(sa)).toString("base64") });
    assert.equal(v.status, 400);
    assert.match(v.message, /Không tìm thấy/);
    const big = await postJson("/api/vertex/import", { contentBase64: Buffer.alloc(80 * 1024, 65).toString("base64") });
    assert.equal(big.status, 400);
  });

  test("with a running proxy the GUI uses the v8 management API (fake proxy on 8396)", async (t) => {
    const original = fs.readFileSync(configPath, "utf8");
    fs.writeFileSync(configPath, Y.setIn(original, ["management", "secret-key"], MGMT_KEY));
    const fake = await startFakeManagement();
    t.after(async () => {
      await new Promise((r) => fake.server.close(r));
      fs.writeFileSync(configPath, original);
    });
    const { calls } = fake;
    const last = (method, p) => [...calls].reverse().find((c) => c.method === method && c.path === "/v8/management" + p);

    const acc = await getJson("/api/accounts");
    assert.equal(acc.live, true);
    const claude = acc.accounts.find((a) => a.provider === "claude");
    assert.equal(claude.quotaExceeded, true);
    assert.equal(claude.quotaPluginId, "qp");
    assert.equal(acc.accounts.find((a) => a.provider === "codex").disabled, true);

    assert.equal((await postJson("/api/accounts/status", { name: "codex-c@x.com.json", disabled: false })).ok, true);
    assert.deepEqual(JSON.parse(last("PATCH", "/credentials/status").body), { name: "codex-c@x.com.json", disabled: false });
    assert.equal((await postJson("/api/accounts/delete", { name: "claude-b@x.com.json" })).ok, true);
    assert.equal(last("DELETE", "/credentials").query, "?name=claude-b%40x.com.json");
    const verify = await postJson("/api/accounts/action", { action: "verify", name: "antigravity-a@x.com.json" });
    assert.equal(verify.result.verified, true);
    const models = await postJson("/api/accounts/action", { action: "models", name: "antigravity-a@x.com.json" });
    assert.deepEqual(models.models, ["gemini-3-pro", "claude-sonnet-5"]);
    assert.equal((await postJson("/api/accounts/action", { action: "refresh", name: "antigravity-a@x.com.json" })).ok, true);

    // Config writes go through PUT /config/<path> with a JSON body.
    assert.equal((await postJson("/api/apikeys/add", { type: "claude", name: "c1", apiKeys: "sk-ant-SECRET" })).ok, true);
    const put = last("PUT", "/config/api-keys/claude");
    assert.ok(put.type.startsWith("application/json"));
    assert.deepEqual(JSON.parse(put.body), [{ name: "c1", keys: [{ "api-key": "sk-ant-SECRET" }] }]);
    const setting = await postJson("/api/settings", { id: "debug", value: false });
    assert.equal(setting.via, "api");
    assert.equal(last("PUT", "/config/observability/logs/debug").body, "false");
    assert.equal((await postJson("/api/settings", { id: "proxyUrl", value: "" })).via, "api");
    assert.ok(last("DELETE", "/config/requests/proxy-url"));
    const rawSave = await postJson("/api/config/raw", { text: fs.readFileSync(configPath, "utf8") });
    assert.equal(rawSave.via, "api");
    assert.ok(last("PUT", "/config.yaml").type.startsWith("application/yaml"));

    // OAuth login: auth-url with is_webui, then status polling until "ok".
    const login = await postJson("/api/login/start", { provider: "antigravity", mode: "nobrowser", loginProxy: "socks5://127.0.0.1:1080" });
    assert.equal(login.ok, true, login.message);
    assert.equal(login.via, "api");
    assert.deepEqual(JSON.parse(last("POST", "/oauth/auth-url").body), { provider: "antigravity", is_webui: true, proxy_url: "socks5://127.0.0.1:1080" });
    const done = await waitFor(async () => {
      const l = (await getJson("/api/status")).login;
      return l.result ? l : null;
    }, { timeout: 10000 });
    assert.equal(done.result, "ok");
    assert.equal(done.running, false);
    assert.equal(last("GET", "/oauth/status").query, "?state=s1");

    // Cancel of a pending API login deletes the proxy-side session.
    assert.equal((await postJson("/api/login/start", { provider: "claude", mode: "browser" })).openBrowser, true);
    assert.equal((await postJson("/api/login/cancel", {})).ok, true);
    assert.equal(last("DELETE", "/oauth/session").query, "?state=s1");

    // Vertex import is sent as multipart; the key never appears in the GUI log.
    const sa = { type: "service_account", project_id: "p1", private_key: "-----BEGIN PRIVATE KEY-----\nVERYSECRET\n", client_email: "sa@p1.iam.gserviceaccount.com" };
    const v = await postJson("/api/vertex/import", { contentBase64: Buffer.from(JSON.stringify(sa)).toString("base64"), location: "europe-west4" });
    assert.equal(v.ok, true, v.message);
    const imp = last("POST", "/oauth/import");
    assert.equal(imp.query, "?provider=vertex");
    assert.match(imp.type, /^multipart\/form-data/);
    assert.ok(imp.body.includes("europe-west4"));
    const logs = (await getJson("/api/status")).logs.map((l) => l.text).join("\n");
    assert.ok(!logs.includes("VERYSECRET"));

    // Tools.
    const defs = await getJson("/api/tools/model-defs?channel=codex");
    assert.deepEqual(defs.data.models, [{ id: "gpt-5" }]);
    assert.equal((await getJson("/api/tools/model-defs?channel=../x")).ok, false);
    assert.equal((await postJson("/api/tools/cooldown-reset", {})).ok, true);
    assert.equal((await getJson("/api/tools/plugin-quota?id=qp&auth_index=2")).data.remaining, 42);
    assert.equal(last("GET", "/plugins/qp/quota").query, "?auth_index=2");
    assert.equal((await getJson("/api/tools/nope")).ok, false);
    assert.ok(calls.every((c) => c.auth === `Bearer ${MGMT_KEY}`));
  });

  test("CLI login fallback spawns the exe with the provider flag and cancel kills it (stub exe)", async (t) => {
    const stub = await buildStubProxy(root);
    if (!stub) return t.skip("no C# compiler available to build the stub proxy");
    const r = await postJson("/api/login/start", { provider: "copilot", mode: "browser" });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.via, "cli");
    const l = (await getJson("/api/status")).login;
    assert.equal(l.running, true);
    assert.equal(l.mode, "device", "Copilot is device-code only");
    assert.equal((await postJson("/api/login/start", { provider: "codex" })).ok, false, "one login at a time");
    assert.equal((await postJson("/api/login/cancel", {})).ok, true);
    assert.equal((await getJson("/api/status")).login.running, false);
    // The killed stub releases its file lock; remove it so later tests start from a clean root.
    await waitFor(() => {
      try {
        fs.unlinkSync(stub);
        return true;
      } catch {
        return false;
      }
    }, { timeout: 10000 });
  });
}
