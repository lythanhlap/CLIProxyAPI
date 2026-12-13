// Shared helpers for the GUI/cloud tests (not a test file itself).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const ADMIN_PASSWORD = "correct-horse-battery";
export const SYNC_TOKEN = "sync-token-" + "x".repeat(32);

export function tempDir(name) {
  const base = process.env.CLIPROXY_TEST_TMP || path.join(os.tmpdir(), "cliproxy-gui-tests");
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, name + "-"));
}

const MODELS = ["gpt-5-codex", "gpt-5", "gpt-5-mini"];

// Synthetic compact usage records spread over the last `days` days, sorted by ts.
export function makeRecords(n, { now = Date.now(), days = 20, prefix = "req" } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const inTok = 100 + ((i * 37) % 900);
    const outTok = 20 + ((i * 13) % 300);
    const failed = i % 11 === 0;
    out.push({
      ts: now - Math.floor(((n - i) / n) * days * 24 * 3600e3) - 1000,
      id: `${prefix}-${i}-${crypto.randomBytes(3).toString("hex")}`,
      model: MODELS[i % 3],
      upstreamModel: MODELS[i % 3],
      provider: "codex",
      authIndex: `auth-${i % 4}`,
      authId: `codex-${i % 4}.json`,
      authType: "oauth",
      key: "sk-c…ocal",
      endpoint: i % 2 ? "/v1/responses" : "/v1/chat/completions",
      in: inTok,
      out: outTok,
      reasoning: i % 5,
      cached: Math.floor(inTok / 3),
      total: inTok + outTok,
      latency: 300 + (i % 50) * 10,
      ttft: 120 + (i % 7),
      failed,
      status: failed ? 429 : 200,
      error: failed ? "rate limited" : "",
      stream: i % 2 === 0,
      effort: "medium",
      tier: "",
      session: "",
      ua: "codex-cli",
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

export function writeJsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

export async function startCloud(dataDir, extra = {}, port = 0) {
  const { createCloudServer } = await import("../cloud/server.mjs");
  const app = createCloudServer({
    adminUsername: "admin",
    adminPassword: ADMIN_PASSWORD,
    syncToken: SYNC_TOKEN,
    dataDir,
    log: () => {},
    ...extra,
  });
  const bound = await app.listen(port, "127.0.0.1");
  return { app, port: bound, base: `http://127.0.0.1:${bound}` };
}

export async function login(base, { username = "admin", password = ADMIN_PASSWORD, headers = {} } = {}) {
  const res = await fetch(base + "/login", {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ username, password }).toString(),
  });
  const setCookie = res.headers.get("set-cookie") || "";
  const m = /cp_sid=([^;]*)/.exec(setCookie);
  await res.text();
  return { res, setCookie, cookie: m && m[1] ? `cp_sid=${m[1]}` : "" };
}

export function syncHeaders(token = SYNC_TOKEN) {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

export async function waitFor(fn, { timeout = 15000, interval = 100 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, interval));
  }
}

// Builds a harmless stand-in for cli-proxy-api.exe that just sleeps until it is killed, so the
// GUI's real start/stop code can run without ever spawning the real proxy. Returns null when no
// C# compiler is available (the caller skips its test).
export async function buildStubProxy(dir) {
  const { execFileSync } = await import("node:child_process");
  const windir = process.env.WINDIR || "C:\\Windows";
  const csc = ["Framework64", "Framework"].map((f) => path.join(windir, "Microsoft.NET", f, "v4.0.30319", "csc.exe")).find((p) => fs.existsSync(p));
  if (process.platform !== "win32" || !csc) return null;
  const src = path.join(dir, "StubProxy.cs");
  fs.writeFileSync(src, "class StubProxy { static void Main() { System.Threading.Thread.Sleep(System.Threading.Timeout.Infinite); } }\n");
  const out = path.join(dir, "cli-proxy-api.exe");
  execFileSync(csc, ["/nologo", "/target:exe", `/out:${out}`, src], { stdio: "ignore", windowsHide: true });
  return out;
}
