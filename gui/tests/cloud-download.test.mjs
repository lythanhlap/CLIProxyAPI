// Desktop app download routes on the cloud server: /download/setup, /download/portable, /download/info.
import test from "node:test";
import assert from "node:assert/strict";
import { pickDesktopRelease } from "../cloud/server.mjs";
import { tempDir, startCloud } from "./helpers.mjs";

const asset = (name, size = 1048576 * 110) => ({ name, size, browser_download_url: `https://github.com/o/r/releases/download/x/${name}` });
const RELEASES = [
  { tag_name: "gui-v9.9.9", draft: true, assets: [asset("CLIProxyUsage-9.9.9-setup.exe")] },
  { tag_name: "gui-v2.0.0-beta", prerelease: true, assets: [asset("CLIProxyUsage-2.0.0-setup.exe")] },
  { tag_name: "v6.0.0", assets: [asset("cli-proxy-api-setup.exe")] },
  {
    tag_name: "gui-v1.2.1",
    html_url: "https://github.com/o/r/releases/tag/gui-v1.2.1",
    assets: [asset("CLIProxyUsage-1.2.1-portable.exe"), asset("CLIProxyUsage-1.2.1-setup.exe"), asset("SHA256SUMS.txt", 195)],
  },
];

test("pickDesktopRelease takes the newest published gui release", () => {
  const rel = pickDesktopRelease(RELEASES);
  assert.equal(rel.version, "1.2.1");
  assert.match(rel.assets.setup.url, /CLIProxyUsage-1\.2\.1-setup\.exe$/);
  assert.match(rel.assets.portable.url, /CLIProxyUsage-1\.2\.1-portable\.exe$/);
  assert.equal(pickDesktopRelease([]), null);
  assert.equal(pickDesktopRelease({ message: "rate limited" }), null);
  // Assets hosted outside github.com are ignored.
  const evil = pickDesktopRelease([{ tag_name: "gui-v1.0.0", assets: [{ name: "a-setup.exe", browser_download_url: "https://evil.example/a-setup.exe" }] }]);
  assert.equal(evil.assets.setup, undefined);
});

test("download routes redirect to the latest assets and cache the lookup", async (t) => {
  let calls = 0;
  let clock = 1_000_000;
  const { app, base } = await startCloud(tempDir("dl"), {
    now: () => clock,
    fetchReleases: async (repo) => {
      calls++;
      assert.equal(repo, "lythanhlap/CLIProxyAPI");
      return RELEASES;
    },
  });
  t.after(() => app.close());

  const setup = await fetch(base + "/download/setup", { redirect: "manual" });
  assert.equal(setup.status, 303);
  assert.match(setup.headers.get("location"), /CLIProxyUsage-1\.2\.1-setup\.exe$/);
  const portable = await fetch(base + "/download/portable", { redirect: "manual" });
  assert.match(portable.headers.get("location"), /CLIProxyUsage-1\.2\.1-portable\.exe$/);
  const info = await (await fetch(base + "/download/info")).json();
  assert.equal(info.ok, true);
  assert.equal(info.version, "1.2.1");
  assert.equal(info.page, "https://github.com/o/r/releases/tag/gui-v1.2.1");
  assert.equal(calls, 1, "lookup is cached");

  clock += 11 * 60 * 1000;
  await fetch(base + "/download/info");
  assert.equal(calls, 2, "cache expires after 10 minutes");

  const post = await fetch(base + "/download/setup", { method: "POST" });
  assert.equal(post.status, 405);
  // No macOS build in this release (yet): the mac links fall back to the release page.
  const mac = await fetch(base + "/download/mac-arm64", { redirect: "manual" });
  assert.equal(mac.headers.get("location"), "https://github.com/o/r/releases/tag/gui-v1.2.1");
  assert.equal((await fetch(base + "/download/other", { redirect: "manual" })).status, 404);
});

test("download routes fall back to the releases page when GitHub fails", async (t) => {
  let fail = true;
  let clock = 1_000_000;
  const { app, base } = await startCloud(tempDir("dl-fail"), {
    now: () => clock,
    fetchReleases: async () => {
      if (fail) throw new Error("network down");
      return RELEASES;
    },
  });
  t.after(() => app.close());

  const res = await fetch(base + "/download/setup", { redirect: "manual" });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "https://github.com/lythanhlap/CLIProxyAPI/releases/latest");
  const info = await (await fetch(base + "/download/info")).json();
  assert.equal(info.ok, false);

  // Recovers on a later request, then keeps the last good answer while GitHub is down again.
  fail = false;
  assert.match((await fetch(base + "/download/setup", { redirect: "manual" })).headers.get("location"), /1\.2\.1-setup\.exe$/);
  fail = true;
  clock += 11 * 60 * 1000;
  assert.match((await fetch(base + "/download/setup", { redirect: "manual" })).headers.get("location"), /1\.2\.1-setup\.exe$/);
});

test("landing page links to the download section", async (t) => {
  const { app, base } = await startCloud(tempDir("dl-landing"), { fetchReleases: async () => RELEASES });
  t.after(() => app.close());
  const html = await (await fetch(base + "/")).text();
  assert.match(html, /id="download"/);
  assert.match(html, /href="\/download\/setup"/);
  assert.match(html, /href="\/download\/portable"/);
  assert.match(html, /href="#download"/);
});

test("install guide video is served with byte ranges and linked from the landing page", async (t) => {
  const { app, base } = await startCloud(tempDir("dl-video"), { fetchReleases: async () => RELEASES });
  t.after(() => app.close());
  const full = await fetch(base + "/install-guide.mp4");
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "video/mp4");
  const size = Number(full.headers.get("content-length"));
  assert.ok(size > 100000);
  await full.arrayBuffer();
  const part = await fetch(base + "/install-guide.mp4", { headers: { Range: "bytes=0-99" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-99/${size}`);
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  const tail = await fetch(base + "/install-guide.mp4", { headers: { Range: "bytes=-10" } });
  assert.equal(tail.headers.get("content-range"), `bytes ${size - 10}-${size - 1}/${size}`);
  await tail.arrayBuffer();
  const bad = await fetch(base + "/install-guide.mp4", { headers: { Range: `bytes=${size}-` } });
  assert.equal(bad.status, 416);
  const poster = await fetch(base + "/install-guide-poster.jpg");
  assert.equal(poster.headers.get("content-type"), "image/jpeg");
  await poster.arrayBuffer();
  const webm = await fetch(base + "/black-hole.webm", { method: "HEAD" });
  assert.equal(webm.status, 200);
  const html = await (await fetch(base + "/")).text();
  assert.match(html, /id="dlVideoBtn"/);
  assert.match(html, /<source src="\/install-guide\.mp4" type="video\/mp4"/);
  // The macOS install video belongs to the macOS tab.
  assert.match(html, /id="dlMacVideoBtn" data-os="mac" hidden[^>]*data-video="\/install-guide-mac\.mp4"/);
  for (const p of ["/install-guide-mac.mp4", "/install-guide-mac-poster.jpg"]) assert.equal((await fetch(base + p, { method: "HEAD" })).status, 200, p);
  // The configure & use video shares the modal.
  assert.match(html, /id="dlUsageVideoBtn"[^>]*data-video="\/usage-guide\.mp4"/);
  for (const [p, type] of [["/usage-guide.mp4", "video/mp4"], ["/usage-guide-poster.jpg", "image/jpeg"]]) {
    const r = await fetch(base + p, { headers: { Range: "bytes=0-9" } });
    assert.equal(r.headers.get("content-type"), type, p);
    assert.ok([200, 206].includes(r.status), p);
    await r.arrayBuffer();
  }
});

test("macOS builds are picked and linked when the release has them", async (t) => {
  const withMac = [{
    tag_name: "gui-v1.3.0",
    html_url: "https://github.com/o/r/releases/tag/gui-v1.3.0",
    assets: [asset("CLIProxyUsage-1.3.0-setup.exe"), asset("CLIProxyUsage-1.3.0-mac-arm64.dmg"), asset("CLIProxyUsage-1.3.0-mac-x64.dmg"), asset("CLIProxyUsage-1.3.0-mac-arm64.dmg.blockmap", 9)],
  }];
  const rel = pickDesktopRelease(withMac);
  assert.match(rel.assets["mac-arm64"].url, /-mac-arm64\.dmg$/);
  assert.match(rel.assets["mac-x64"].url, /-mac-x64\.dmg$/);
  const { app, base } = await startCloud(tempDir("dl-mac"), { fetchReleases: async () => withMac });
  t.after(() => app.close());
  const arm = await fetch(base + "/download/mac-arm64", { redirect: "manual" });
  assert.match(arm.headers.get("location"), /CLIProxyUsage-1\.3\.0-mac-arm64\.dmg$/);
  const intel = await fetch(base + "/download/mac-x64", { redirect: "manual" });
  assert.match(intel.headers.get("location"), /CLIProxyUsage-1\.3\.0-mac-x64\.dmg$/);
  const html = await (await fetch(base + "/")).text();
  // Windows / macOS tabs: Windows is shown first, the macOS pane starts hidden.
  assert.match(html, /data-os-tab="win" aria-selected="true"/);
  assert.match(html, /data-os-tab="mac" aria-selected="false"/);
  assert.match(html, /id="dlPaneMac" role="tabpanel" aria-labelledby="dlTabMac" data-os="mac" hidden/);
  assert.match(html, /href="\/download\/mac-arm64"/);
  assert.match(html, /href="\/download\/mac-x64"/);
});
