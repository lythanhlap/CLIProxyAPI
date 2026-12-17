// Assembles a self-contained deployable folder (gui/cloud/dist-bundle/) containing the cloud
// server plus copies of the shared GUI files, with package.json and render.yaml at its root.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const shared = path.resolve(here, "..");
const out = path.join(here, "dist-bundle");

const files = [
  [here, "server.mjs"],
  [here, "sanitize.mjs"],
  [here, "commands.mjs"],
  [here, "db.mjs"],
  [here, "pages.mjs"],
  [here, "landing.html"],
  [here, "black-hole.webm"],

  [here, "login.html"],
  [here, "package.json"],
  [here, "package-lock.json"],
  [here, "render.yaml"],
  [here, "DEPLOY.md"],
  [here, "README.md"],
  [shared, "usage-store.mjs"],
  [shared, "usage.html"],
  [shared, "theme.css"],
  [shared, "shell.js"],
  [shared, "tour.js"],
  [shared, "quota.js"],
  [shared, "install-guide.mp4"],
  [shared, "install-guide-poster.jpg"],
  [shared, "install-guide-mac.mp4"],
  [shared, "install-guide-mac-poster.jpg"],
  [shared, "usage-guide.mp4"],
  [shared, "usage-guide-poster.jpg"],
];

// Keep a .git folder if the user already turned the bundle into a repository.
fs.mkdirSync(out, { recursive: true });
for (const entry of fs.readdirSync(out)) {
  if (entry !== ".git") fs.rmSync(path.join(out, entry), { recursive: true, force: true });
}
for (const [dir, name] of files) fs.copyFileSync(path.join(dir, name), path.join(out, name));
fs.writeFileSync(path.join(out, ".gitignore"), "data/\nnode_modules/\n.env\n");

console.log(`Bundle written to ${out}`);
for (const [, name] of files) console.log("  " + name);
