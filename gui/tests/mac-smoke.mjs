// Smoke test of the GUI server with a real proxy binary, used by the gui-macos workflow (and runnable
// on Windows). It is not picked up by `node --test`.
//
//   node gui/tests/mac-smoke.mjs <folder with the proxy binary> [gui port] [proxy port]
//
// Checks: the GUI serves its pages, makes a browser-downloaded binary runnable (exec bit, macOS
// quarantine flag), starts the proxy, the proxy answers /v1/models with the generated client key,
// Codex CLI setup follows the proxy, and the proxy stops again.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [, , rootArg, guiPortArg = "8318", proxyPortArg = "8317"] = process.argv;
if (!rootArg) {
  console.error("usage: node gui/tests/mac-smoke.mjs <proxy folder> [gui port] [proxy port]");
  process.exit(2);
}
const root = path.resolve(rootArg);
const guiPort = Number(guiPortArg);
const proxyPort = Number(proxyPortArg);
const exe = path.join(root, process.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api");
const here = path.dirname(fileURLToPath(import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "cpu-smoke-home-"));
const usageDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpu-smoke-usage-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${guiPort}`;
let failed = false;
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed = true;
};
const post = async (p, body = {}) => (await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
const status = async () => (await fetch(base + "/api/status")).json();
const quarantined = () => {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("xattr", ["-p", "com.apple.quarantine", exe], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

check(fs.existsSync(exe), "proxy binary present", exe);
if (process.platform === "darwin") console.log(`info: quarantine before start = ${quarantined()}`);

const server = spawn(process.execPath, [path.join(here, "..", "server.mjs")], {
  env: { ...process.env, CLIPROXY_ROOT: root, CLIPROXY_GUI_PORT: String(guiPort), CLIPROXY_CLIENT_HOME: home, CLIPROXY_USAGE_DIR: usageDir, CLIPROXY_SKIP_SETX: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

try {
  let st = null;
  for (let i = 0; i < 60 && !st; i++) {
    try {
      st = await status();
    } catch {
      await sleep(500);
    }
  }
  check(Boolean(st), "GUI server answers /api/status");
  if (!st) throw new Error("GUI server did not start:\n" + serverLog);
  for (const p of ["/", "/usage", "/theme.css", "/quota.js", "/usage-guide-poster.jpg"]) {
    const r = await fetch(base + p);
    check(r.ok, `GET ${p}`, String(r.status));
    await r.arrayBuffer();
  }

  // The GUI created config.yaml on start; move the proxy to the requested port.
  const configPath = path.join(root, "config.yaml");
  let cfg = fs.readFileSync(configPath, "utf8");
  cfg = cfg.replace(/^(\s*port:\s*)\d+/m, `$1${proxyPort}`);
  fs.writeFileSync(configPath, cfg);
  const apiKey = (/api-keys:\s*\n\s*-\s*"?([^"\n]+)"?/.exec(cfg) || [])[1];
  check(Boolean(apiKey), "config.yaml has a generated client API key");

  const started = await post("/api/proxy/start");
  check(started.ok === true, "POST /api/proxy/start", started.message || "");
  let running = false;
  for (let i = 0; i < 40 && !running; i++) {
    await sleep(500);
    running = (await status()).proxy.running;
  }
  check(running, "proxy is running");
  if (process.platform !== "win32") {
    check((fs.statSync(exe).mode & 0o111) !== 0, "proxy binary is executable");
    if (process.platform === "darwin") check(!quarantined(), "quarantine flag removed");
  }

  let models = null;
  for (let i = 0; i < 40 && !models; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
      if (r.ok) models = await r.json();
      else await sleep(500);
    } catch {
      await sleep(500);
    }
  }
  check(Boolean(models && Array.isArray(models.data)), "proxy answers /v1/models with the client key");

  const conf = await post("/api/clients/configure", { client: "codex", model: "gpt-5-codex" });
  check(conf.ok === true, "configure Codex CLI", conf.message || "");
  const toml = path.join(home, ".codex", "config.toml");
  let text = fs.readFileSync(toml, "utf8");
  check(/^model_provider = "cliproxy"/m.test(text), "Codex points at CLIProxy while the proxy runs");
  check(text.includes(`127.0.0.1:${proxyPort}/v1`), "Codex base_url uses the proxy port");
  if (process.platform !== "win32") check(text.includes(`experimental_bearer_token = "${apiKey}"`), "Codex gets the client key without setx");

  const stopped = await post("/api/proxy/stop");
  check(stopped.ok === true, "POST /api/proxy/stop");
  await sleep(1000);
  text = fs.readFileSync(toml, "utf8");
  check(/^# \[cliproxy-off\] model_provider = "cliproxy"/m.test(text), "Codex falls back to its own login when the proxy stops");
  check((await status()).proxy.running === false, "proxy stopped");
} catch (err) {
  check(false, "smoke test", err.message);
} finally {
  server.kill();
  await sleep(500);
}
if (failed) {
  console.log("--- GUI server log ---\n" + serverLog.slice(-4000));
  process.exit(1);
}
console.log("smoke test passed");
