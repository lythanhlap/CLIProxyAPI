// Unit tests for the provider helpers and the YAML-preserving config editor.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as Y from "../yaml-lite.mjs";
import * as P from "../providers.mjs";
import { tempDir } from "./helpers.mjs";

const EXAMPLE = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../../config.example.yaml");

test("login args: every OAuth provider maps to its CLI flag", () => {
  for (const p of P.OAUTH_PROVIDERS) {
    const args = P.buildLoginArgs({ provider: p.id, mode: "browser", configPath: "C:/x/config.yaml" });
    assert.deepEqual(args.slice(0, 3), ["--config", "C:/x/config.yaml", p.flag]);
    // Device-only providers never open a browser from the CLI.
    assert.equal(args.includes("--no-browser"), Boolean(p.device));
  }
  assert.deepEqual(P.buildLoginArgs({ provider: "codex", mode: "nobrowser" }), ["--codex-login", "--no-browser"]);
  assert.deepEqual(P.buildLoginArgs({ provider: "codex", mode: "device" }), ["--codex-device-login", "--no-browser"]);
  // Providers without a device flag fall back to the link flow.
  assert.deepEqual(P.buildLoginArgs({ provider: "antigravity", mode: "device" }), ["--antigravity-login", "--no-browser"]);
  assert.deepEqual(P.buildLoginArgs({ provider: "claude", mode: "nobrowser", loginProxy: "socks5://127.0.0.1:1080" }), [
    "--claude-login",
    "--no-browser",
    "--login-proxy",
    "socks5://127.0.0.1:1080",
  ]);
  assert.throws(() => P.buildLoginArgs({ provider: "nope" }), /không hỗ trợ/);
  assert.throws(() => P.buildLoginArgs({ provider: "codex", loginProxy: "javascript:alert(1)" }), /Proxy URL/);
  assert.deepEqual(P.buildVertexImportArgs({ file: "k.json", prefix: "vx" }), ["--vertex-import", "k.json", "--vertex-import-prefix", "vx"]);
  assert.throws(() => P.buildVertexImportArgs({ file: "k.json", prefix: "a b" }), /Prefix/);
});

test("login output parsing finds the URL and device code", () => {
  const out = "\x1b[32mVisit https://auth.example.com/authorize?x=1&y=2 to log in\x1b[0m\nEnter code ABCD-EFGH";
  assert.deepEqual(P.parseLoginOutput(out), { url: "https://auth.example.com/authorize?x=1&y=2", code: "ABCD-EFGH" });
  assert.deepEqual(P.parseLoginOutput("nothing"), { url: "", code: "" });
});

test("maskKey never reveals the middle of a secret", () => {
  assert.equal(P.maskKey(""), "");
  assert.equal(P.maskKey("short"), "•••••");
  const m = P.maskKey("sk-or-v1-0123456789abcdef");
  assert.equal(m, "sk-o…cdef");
  assert.ok(!m.includes("0123456789"));
});

test("yaml-lite parses config.example.yaml and round-trips through stringify", () => {
  const text = fs.readFileSync(EXAMPLE, "utf8");
  const cfg = Y.parse(text);
  assert.equal(cfg["config-version"], 8);
  assert.equal(typeof cfg.server.port, "number");
  assert.deepEqual(Y.parse(Y.stringify(cfg)), cfg);
});

test("yaml-lite parses flow collections, quoting and block scalars", () => {
  const cfg = Y.parse(
    [
      "a: [1, 'two', \"th\\\"ree\", {k: v}]",
      "b: {x: true, y: null}",
      "c: |",
      "  line1",
      "  line2",
      "d: 'it''s' # comment",
      "e:",
      "  - name: n1",
      "    keys:",
      "      - api-key: \"k#1\"",
      "  - plain",
      "f: -5",
      "\"quoted key\": 0x10",
    ].join("\n")
  );
  assert.deepEqual(cfg, {
    a: [1, "two", 'th"ree', { k: "v" }],
    b: { x: true, y: null },
    c: "line1\nline2\n",
    d: "it's",
    e: [{ name: "n1", keys: [{ "api-key": "k#1" }] }, "plain"],
    f: -5,
    "quoted key": 16,
  });
  assert.throws(() => Y.parse("a: 1\na: 2"), /bị lặp/);
  assert.throws(() => Y.parse("a: &x 1\nb: *x"), /anchor/);
  assert.throws(() => Y.parse("a:\n  b: 1\n c: 2"), /Thụt lề/);
  assert.throws(() => Y.parse("a: 1\n---\nb: 2"), /nhiều document/);
});

test("setIn/deleteIn edit one path and keep comments and other sections byte-for-byte", () => {
  const text = [
    "# top comment",
    "server:",
    "  host: \"127.0.0.1\"",
    "  port: 8317 # keep me",
    "",
    "# provider keys",
    "api-keys:",
    "  gemini:",
    "    - name: g1",
    "      keys:",
    "        - api-key: \"AIza-secret\"",
    "oauth:",
    "  auth-dir: \"~/.cli-proxy-api\"",
    "",
  ].join("\r\n");
  let out = Y.setIn(text, ["server", "port"], 8390);
  assert.ok(out.includes("  port: 8390 # keep me"));
  assert.ok(out.includes("\r\n"), "CRLF preserved");
  out = Y.setIn(out, ["oauth", "excluded-models", "codex"], ["gpt-5-mini", "*-preview"]);
  out = Y.setIn(out, ["requests", "proxy-url"], "socks5://127.0.0.1:1080");
  out = Y.setIn(out, ["api-keys", "claude"], [{ name: "c1", keys: [{ "api-key": "sk-ant" }] }]);
  const cfg = Y.parse(out);
  assert.equal(cfg.server.port, 8390);
  assert.deepEqual(cfg["api-keys"].gemini, [{ name: "g1", keys: [{ "api-key": "AIza-secret" }] }]);
  assert.deepEqual(cfg["api-keys"].claude, [{ name: "c1", keys: [{ "api-key": "sk-ant" }] }]);
  assert.deepEqual(cfg.oauth["excluded-models"].codex, ["gpt-5-mini", "*-preview"]);
  assert.equal(cfg.requests["proxy-url"], "socks5://127.0.0.1:1080");
  for (const line of ["# top comment", "# provider keys", '  host: "127.0.0.1"', '  auth-dir: "~/.cli-proxy-api"']) {
    assert.ok(out.includes(line), line);
  }
  const removed = Y.deleteIn(out, ["api-keys", "gemini"]);
  assert.equal(Y.parse(removed)["api-keys"].gemini, undefined);
  assert.deepEqual(Y.parse(removed)["api-keys"].claude, cfg["api-keys"].claude);
  assert.equal(Y.deleteIn(out, ["nope", "x"]), out);
  // Inline values are expanded when a child is set.
  assert.deepEqual(Y.parse(Y.setIn("a: {}\nb: 1\n", ["a", "c"], 2)), { a: { c: 2 }, b: 1 });
  assert.deepEqual(Y.parse(Y.setIn("", ["x", "y"], [1])), { x: { y: [1] } });
});

test("applyBasicConfig updates card-3 keys only and never wipes provider sections", () => {
  const text = fs.readFileSync(EXAMPLE, "utf8") + '\napi-keys:\n  openai-compatibility:\n    - name: openrouter\n      base-url: "https://openrouter.ai/api/v1"\n      keys:\n        - api-key: "sk-or-1"\n';
  const before = Y.parse(text);
  const out = P.applyBasicConfig(text, { port: 8392, strategy: "fill-first", requestRetry: 5, apiKey: "sk-client", sessionAffinity: true }, () => "r");
  const after = Y.parse(out);
  assert.equal(after.server.port, 8392);
  assert.equal(after.routing.strategy, "fill-first");
  assert.equal(after.routing["session-affinity"], true);
  assert.equal(after.routing.retry["request-retry"], 5);
  assert.equal(after.access["api-keys"][0], "sk-client");
  assert.deepEqual(after["api-keys"], before["api-keys"]);
  assert.deepEqual(after.oauth, before.oauth);
  assert.deepEqual(after.plugins, before.plugins);
  assert.equal(after.management["secret-key"], before.management["secret-key"] || "r");
  assert.equal(after.observability.usage["usage-statistics-enabled"], true);
  // Comments of the example survive.
  assert.ok(out.includes("# Authentication directory (supports ~ for home directory)"));
  // A fresh config gets random credentials.
  const fresh = Y.parse(P.applyBasicConfig("", {}, (n) => "z".repeat(n)));
  assert.equal(fresh["config-version"], 8);
  assert.match(fresh.access["api-keys"][0], /^sk-cliproxy-z+$/);
  assert.match(fresh.management["secret-key"], /^z+$/);
});

test("api-key groups: build, validate and mask", () => {
  const g = P.buildApiKeyGroup("openai-compatibility", {
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeys: "sk-or-aaaaaaaaaaaa\nsk-or-bbbbbbbbbbbb",
    models: "moonshotai/kimi-k2=kimi-k2\nqwen/qwen3",
    excludedModels: "*-preview",
    prefix: "or",
  });
  assert.deepEqual(g, {
    name: "openrouter",
    prefix: "or",
    "base-url": "https://openrouter.ai/api/v1",
    models: [{ name: "moonshotai/kimi-k2", alias: "kimi-k2" }, { name: "qwen/qwen3" }],
    "excluded-models": ["*-preview"],
    keys: [{ "api-key": "sk-or-aaaaaaaaaaaa" }, { "api-key": "sk-or-bbbbbbbbbbbb" }],
  });
  assert.throws(() => P.buildApiKeyGroup("openai-compatibility", { name: "x", apiKey: "k" }), /base-url/);
  assert.throws(() => P.buildApiKeyGroup("gemini", { name: "x" }), /API key/);
  assert.throws(() => P.buildApiKeyGroup("nope", { name: "x", apiKey: "k" }), /không hợp lệ/);
  assert.throws(() => P.buildApiKeyGroup("gemini", { name: "x", apiKey: "a b" }), /API key/);
  const view = P.apiKeyProvidersView({ "api-keys": { gemini: [{ name: "g", keys: [{ "api-key": "AIzaSyVERYSECRET123" }] }], "openai-compatibility": [g] } });
  assert.equal(view.length, 2);
  assert.deepEqual(view[0].keys, ["AIza…T123"]);
  assert.ok(!JSON.stringify(view).includes("sk-or-aaaaaaaaaaaa"));
  assert.equal(view[1].label, "OpenAI-compatible");
});

test("structured settings: view and validated changes", () => {
  const cfg = Y.parse("requests:\n  proxy-url: socks5://h:1\nobservability:\n  logs:\n    debug: true\noauth:\n  model-alias:\n    codex:\n      - name: gpt-5\n        alias: g5\n  excluded-models:\n    claude: [\"x-*\"]\n");
  const v = P.settingsView(cfg);
  assert.equal(v.proxyUrl, "socks5://h:1");
  assert.equal(v.debug, true);
  assert.equal(v.loggingToFile, false);
  assert.deepEqual(v.modelAlias.codex, [{ name: "gpt-5", alias: "g5" }]);
  assert.deepEqual(v.excludedModels.claude, ["x-*"]);
  assert.deepEqual(P.settingChange("debug", 1), [["observability", "logs", "debug"], true]);
  assert.deepEqual(P.settingChange("proxyUrl", ""), [["requests", "proxy-url"], undefined]);
  assert.deepEqual(P.settingChange("modelAlias.codex", "gpt-5=g5\n gpt-5-mini = mini"), [["oauth", "model-alias", "codex"], [{ name: "gpt-5", alias: "g5" }, { name: "gpt-5-mini", alias: "mini" }]]);
  assert.deepEqual(P.settingChange("excludedModels.antigravity", "a\nb"), [["oauth", "excluded-models", "antigravity"], ["a", "b"]]);
  assert.throws(() => P.settingChange("modelAlias.codex", "noalias"), /model=alias/);
  assert.throws(() => P.settingChange("server.port", 1), /không hỗ trợ/);
  assert.throws(() => P.settingChange("maxRetryCredentials", -1), /số nguyên/);
});

test("vertex upload: base64 decode, size limit and validation without echoing the key", () => {
  const sa = { type: "service_account", project_id: "p1", private_key: "-----BEGIN PRIVATE KEY-----\nSECRET\n", client_email: "a@p1.iam.gserviceaccount.com" };
  const b64 = Buffer.from(JSON.stringify(sa)).toString("base64");
  assert.deepEqual(P.validateVertexKey(P.decodeUpload(b64)), { projectId: "p1", clientEmail: "a@p1.iam.gserviceaccount.com" });
  assert.throws(() => P.decodeUpload(Buffer.alloc(70 * 1024, 65).toString("base64")), /quá lớn/);
  assert.throws(() => P.decodeUpload("!!!"), /base64/);
  assert.throws(() => P.validateVertexKey({ type: "authorized_user" }), /service_account/);
  try {
    P.validateVertexKey({ ...sa, client_email: "" });
    assert.fail("should throw");
  } catch (err) {
    assert.ok(!err.message.includes("SECRET"));
  }
});

test("client setup writes Claude Code and Gemini CLI configs with backups", () => {
  const home = tempDir("client-home");
  assert.equal(P.claudeCodeStatus(home, 8390).configured, false);
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ model: "opus", env: { FOO: "1" } }));
  const r = P.configureClaudeCode(home, 8390, "sk-client");
  assert.ok(r.backup && fs.existsSync(r.backup));
  const j = JSON.parse(fs.readFileSync(r.file, "utf8"));
  assert.deepEqual(j, { model: "opus", env: { FOO: "1", ANTHROPIC_BASE_URL: "http://127.0.0.1:8390", ANTHROPIC_AUTH_TOKEN: "sk-client" } });
  assert.equal(P.claudeCodeStatus(home, 8390).configured, true);
  assert.equal(P.claudeCodeStatus(home, 8317).configured, false);

  const g1 = P.configureGeminiCli(home, 8390, "sk-client");
  assert.equal(g1.backup, "");
  fs.appendFileSync(g1.file, "OTHER=1\n");
  const g2 = P.configureGeminiCli(home, 8391, "sk-2");
  assert.ok(fs.existsSync(g2.backup));
  assert.equal(fs.readFileSync(g2.file, "utf8"), "GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8391\nGEMINI_API_KEY=sk-2\nOTHER=1\n");
  assert.equal(P.geminiCliStatus(home, 8391).configured, true);

  // Codex: configured only when the provider is selected at the top level and points at the port.
  fs.mkdirSync(path.join(home, ".codex"));
  const codexToml = path.join(home, ".codex", "config.toml");
  fs.writeFileSync(codexToml, 'model_provider = "cliproxy"\nmodel = "gpt-5"\n\n[model_providers.cliproxy]\nbase_url = "http://127.0.0.1:8327/v1"\n');
  assert.equal(P.codexCliStatus(home, 8327).configuredForProxy, true);
  assert.equal(P.codexCliStatus(home, 8317).configuredForProxy, false);
  assert.equal(P.codexCliStatus(home, 8327).model, "gpt-5");
  // Provider block alone does not make `codex` use it.
  fs.writeFileSync(codexToml, '[model_providers.cliproxy]\nbase_url = "http://127.0.0.1:8327/v1"\n');
  assert.equal(P.codexCliStatus(home, 8327).configuredForProxy, false);

  // Legacy `profile = "cliproxy"` files (rejected by current Codex CLI) are reported and migrated.
  const legacy = 'profile = "cliproxy"\napproval_policy = "on-request"\n\n[model_providers.cliproxy]\nname = "CLI Proxy"\nbase_url = "http://127.0.0.1:8327/v1"\nenv_key = "CLIPROXY_API_KEY"\nwire_api = "responses"\n\n[profiles.cliproxy]\nmodel_provider = "cliproxy"\nmodel = "gpt-6-astra"\n\n[tui]\nscreen_reader_detection_done = true\n';
  fs.writeFileSync(codexToml, legacy);
  const st = P.codexCliStatus(home, 8327);
  assert.equal(st.legacy, true);
  assert.equal(st.configuredForProxy, false);
  const migrated = P.buildCodexConfig(legacy, 8317, "gpt-5-codex");
  assert.equal(migrated, 'model_provider = "cliproxy"\nmodel = "gpt-5-codex"\napproval_policy = "on-request"\n\n[tui]\nscreen_reader_detection_done = true\n\n[model_providers.cliproxy]\nname = "CLI Proxy"\nbase_url = "http://127.0.0.1:8317/v1"\nenv_key = "CLIPROXY_API_KEY"\nwire_api = "responses"\n');
  assert.equal(P.buildCodexConfig(migrated, 8317, "gpt-5-codex"), migrated, "idempotent");
  assert.equal(P.buildCodexConfig("", 8390, "gpt-5").split("\n")[0], 'model_provider = "cliproxy"');
  fs.writeFileSync(codexToml, migrated);
  assert.equal(P.codexCliStatus(home, 8317).configuredForProxy, true);
  assert.equal(P.codexCliStatus(home, 8317).legacy, false);

  // Codex follows the proxy: stopped -> its own login (lines commented out), started -> CLIProxy.
  assert.equal(P.setCodexProxyActive(home, false), true);
  const off = fs.readFileSync(codexToml, "utf8");
  assert.match(off, /^# \[cliproxy-off\] model_provider = "cliproxy"\n# \[cliproxy-off\] model = "gpt-5-codex"\n/);
  assert.match(off, /\[tui\]\nscreen_reader_detection_done = true/);
  assert.equal(P.setCodexProxyActive(home, false), false, "already off");
  let cs = P.codexCliStatus(home, 8317);
  assert.deepEqual([cs.configuredForProxy, cs.paused, cs.model], [true, true, "gpt-5-codex"]);
  assert.equal(P.setCodexProxyActive(home, true), true);
  assert.equal(fs.readFileSync(codexToml, "utf8"), migrated, "restored byte for byte");
  cs = P.codexCliStatus(home, 8317);
  assert.deepEqual([cs.configuredForProxy, cs.paused], [true, false]);
  // Reconfiguring while paused does not duplicate the selection.
  P.setCodexProxyActive(home, false);
  assert.equal(P.buildCodexConfig(fs.readFileSync(codexToml, "utf8"), 8317, "gpt-5-codex"), migrated);
  // CRLF files keep their line endings; files that never used CLIProxy are left alone.
  const crlf = P.toggleCodexProxy(migrated.replace(/\n/g, "\r\n"), false);
  assert.ok(crlf.startsWith('# [cliproxy-off] model_provider = "cliproxy"\r\n'));
  assert.ok(!/[^\r]\n/.test(crlf), "CRLF kept");
  // macOS / Linux have no setx: the client key goes into the provider block instead.
  const mac = P.buildCodexConfig("", 8317, "gpt-5-codex", 'sk-local"\nx');
  assert.match(mac, /\nexperimental_bearer_token = "sk-localx"\n/);
  assert.ok(!mac.includes("env_key"));
  assert.equal(P.toggleCodexProxy(P.toggleCodexProxy(mac, false), true), mac);
  const plain = 'model = "gpt-5"\n\n[tui]\nx = 1\n';
  assert.equal(P.toggleCodexProxy(plain, false), plain);
  // A user-picked provider (not CLIProxy) is never commented out.
  const other = 'model_provider = "openai"\nmodel = "gpt-5"\n\n[model_providers.cliproxy]\nbase_url = "http://127.0.0.1:8317/v1"\n';
  assert.equal(P.toggleCodexProxy(other, false), other);

  // Malformed Claude settings are never overwritten.
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{oops");
  assert.throws(() => P.configureClaudeCode(home, 8390, "k"), /JSON/);
  assert.equal(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"), "{oops");
});

test("backups keep the newest ten copies", () => {
  const dir = tempDir("backups");
  const f = path.join(dir, "config.yaml");
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(f, `v: ${i}\n`);
    fs.writeFileSync(`${f}.bak-2026-01-01T00-00-${String(i).padStart(2, "0")}-000Z`, "old");
  }
  P.backupFile(f);
  const list = P.listBackups(f);
  assert.equal(list.length, 10);
  assert.ok(list[0].name > list[9].name);
});

test("validateConfigText rejects broken configs", () => {
  assert.ok(P.validateConfigText("server:\n  port: 8390\n"));
  assert.throws(() => P.validateConfigText("- a\n- b\n"), /mapping/);
  assert.throws(() => P.validateConfigText("server:\n  port: 99999\n"), /server.port/);
  assert.throws(() => P.validateConfigText("api-keys:\n  gemini: abc\n"), /danh sách/);
  assert.throws(() => P.validateConfigText("a: [1, 2\n"), /không hợp lệ/);
});
