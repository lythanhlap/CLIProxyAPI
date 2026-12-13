// Optional: captures a real login URL from cli-proxy-api.exe. Skipped unless
// CLIPROXY_TEST_REAL_EXE=1. Uses --no-browser, a temp --config (port 8394) and a temp auth-dir,
// and kills the process as soon as the URL is printed. No account is ever logged in.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildLoginArgs, parseLoginOutput } from "../providers.mjs";
import { tempDir } from "./helpers.mjs";

const EXE = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../../cli-proxy-api.exe");
const enabled = process.env.CLIPROXY_TEST_REAL_EXE === "1" && fs.existsSync(EXE);

for (const provider of ["codex", "claude", "antigravity"]) {
  test(`real exe prints a ${provider} login URL with --no-browser (temp config, killed at once)`, { skip: !enabled && "set CLIPROXY_TEST_REAL_EXE=1 to run" }, async () => {
    const dir = tempDir(`real-login-${provider}`);
    const auths = path.join(dir, "auths");
    fs.mkdirSync(auths);
    const cfg = path.join(dir, "config.yaml");
    fs.writeFileSync(cfg, `config-version: 8\nserver:\n  host: "127.0.0.1"\n  port: 8394\nmanagement:\n  secret-key: ""\noauth:\n  auth-dir: "${auths.replace(/\\/g, "/")}"\n`);
    const args = buildLoginArgs({ provider, mode: "nobrowser", configPath: cfg });
    const proc = spawn(EXE, args, { cwd: dir, windowsHide: true });
    let out = "";
    const url = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(""), 20000);
      const onData = (d) => {
        out += d.toString();
        const { url: u } = parseLoginOutput(out);
        if (u) {
          clearTimeout(timer);
          resolve(u);
        }
      };
      proc.stdout.on("data", onData);
      proc.stderr.on("data", onData);
      proc.on("exit", () => {
        clearTimeout(timer);
        resolve(parseLoginOutput(out).url);
      });
    });
    proc.kill();
    await new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
    assert.match(url, /^https:\/\//, out.slice(0, 500));
    assert.equal(fs.readdirSync(auths).length, 0, "nothing was written to the auth dir");
  });
}
