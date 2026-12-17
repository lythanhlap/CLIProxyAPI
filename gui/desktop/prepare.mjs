// Copies the shared GUI server/pages into ./app and generates the app icon.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..");
const out = path.join(here, "app");
fs.mkdirSync(out, { recursive: true });
for (const f of ["server.mjs", "usage-store.mjs", "cloud-sync.mjs", "providers.mjs", "yaml-lite.mjs", "index.html", "usage.html", "theme.css", "shell.js", "tour.js", "quota.js", "install-guide.mp4", "install-guide-poster.jpg", "install-guide-mac.mp4", "install-guide-mac-poster.jpg", "usage-guide.mp4", "usage-guide-poster.jpg"]) {
  fs.copyFileSync(path.join(src, f), path.join(out, f));
}

// 256x256 PNG: blue rounded square with three white bars.
function makeIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.2;
  const inRounded = (x, y) => {
    const cx = Math.min(Math.max(x, r), size - 1 - r);
    const cy = Math.min(Math.max(y, r), size - 1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const bars = [
    [0.2, 0.55],
    [0.42, 0.35],
    [0.64, 0.2],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (!inRounded(x, y)) continue;
      let c = [51, 140, 237];
      for (const [bx, top] of bars) {
        if (x >= bx * size && x < (bx + 0.16) * size && y >= top * size && y < 0.8 * size) c = [255, 255, 255];
      }
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = 255;
    }
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
fs.writeFileSync(path.join(out, "icon.png"), makeIcon(512));
console.log("Prepared desktop app files in", out);
