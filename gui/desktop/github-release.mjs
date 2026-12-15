// CI helper for macOS builds on hosts without the gh CLI (Codemagic). Talks to the GitHub REST API.
//
//   node github-release.mjs download-proxy <asset suffix> <out dir>
//     Downloads the latest router-for-me/CLIProxyAPI release asset ending with <asset suffix>
//     (e.g. _darwin_aarch64.tar.gz) into <out dir>.
//   node github-release.mjs upload <owner/repo> <tag> <file>...
//     Attaches files to the release <tag>, replacing assets with the same name. Needs GITHUB_TOKEN.
import fs from "node:fs";
import path from "node:path";

const token = process.env.GITHUB_TOKEN || "";
const api = async (url, init = {}) => {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "cliproxy-usage-ci", ...(init.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) throw new Error(`${init.method || "GET"} ${url.replace(/\?.*$/, "")}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
};

async function downloadProxy(suffix, outDir) {
  const rel = await (await api("https://api.github.com/repos/router-for-me/CLIProxyAPI/releases/latest")).json();
  const asset = (rel.assets || []).find((a) => String(a.name).endsWith(suffix));
  if (!asset) throw new Error(`release ${rel.tag_name} has no asset ending with ${suffix}`);
  fs.mkdirSync(outDir, { recursive: true });
  const res = await api(asset.browser_download_url);
  const file = path.join(outDir, asset.name);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  console.log(`downloaded ${asset.name} from ${rel.tag_name} (${fs.statSync(file).size} bytes)`);
}

async function upload(repo, tag, files) {
  if (!token) throw new Error("GITHUB_TOKEN is not set");
  const rel = await (await api(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`)).json();
  for (const file of files) {
    const name = path.basename(file);
    const old = (rel.assets || []).find((a) => a.name === name);
    if (old) await api(`https://api.github.com/repos/${repo}/releases/assets/${old.id}`, { method: "DELETE" });
    const data = fs.readFileSync(file);
    await api(`https://uploads.github.com/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(data.length) },
      body: data,
    });
    console.log(`uploaded ${name} to ${repo} ${tag}`);
  }
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "download-proxy" && args.length === 2) await downloadProxy(args[0], args[1]);
  else if (cmd === "upload" && args.length >= 3) await upload(args[0], args[1], args.slice(2));
  else {
    console.error("usage: github-release.mjs download-proxy <suffix> <dir> | upload <owner/repo> <tag> <file>...");
    process.exit(2);
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
