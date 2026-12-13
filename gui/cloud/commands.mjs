// Remote-control command queue and audit log for the cloud dashboard. The cloud never connects
// to the PC: the local pusher polls queued commands and posts results back. Every request
// (including rejected ones) is appended to DATA_DIR/commands.jsonl as a full entry snapshot;
// the newest snapshot of an id wins when the file is loaded.
import fs from "node:fs";
import crypto from "node:crypto";
import { cleanString } from "./sanitize.mjs";

export const ACTIONS = ["start", "stop", "restart"];
export const COMMAND_TTL_MS = 2 * 60e3;
export const STATUSES = ["pending", "sent", "done", "failed", "expired", "rejected"];
const FINAL = new Set(["done", "failed", "expired", "rejected"]);
const ACTIVE = new Set(["pending", "sent"]);

export function createCommandQueue({ file, now = Date.now, keep = 200 }) {
  const entries = new Map();

  // Drops the oldest entries beyond `keep`, but never a pending/sent command: otherwise a burst of
  // rejected requests could evict it and defeat the one-active-command rule.
  function trim() {
    for (const [id, e] of entries) {
      if (entries.size <= keep) break;
      if (!ACTIVE.has(e.status)) entries.delete(id);
    }
  }

  // Load: fold snapshots by id, then compact the file when it grew large.
  let lines = 0;
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      lines++;
      try {
        const e = JSON.parse(line);
        if (e && typeof e.id === "string") {
          if (entries.has(e.id)) entries.set(e.id, { ...entries.get(e.id), ...e });
          else entries.set(e.id, e);
        }
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // no audit log yet
  }
  trim();
  if (lines > keep * 5) fs.writeFileSync(file, [...entries.values()].map((e) => JSON.stringify(e)).join("\n") + "\n");

  function write(entry) {
    entry.updatedAt = now();
    fs.appendFileSync(file, JSON.stringify(entry) + "\n");
  }

  // Commands the PC did not finish within the TTL can never run any more: mark them expired.
  function expireStale() {
    const t = now();
    for (const e of entries.values()) {
      if (ACTIVE.has(e.status) && t - e.ts > COMMAND_TTL_MS) {
        e.result = e.status === "sent" ? "Máy local đã nhận nhưng không báo kết quả trong 2 phút." : "Máy local không nhận lệnh trong 2 phút.";
        e.status = "expired";
        write(e);
      }
    }
  }

  // Appends an audit entry; accepted entries start as "pending" commands.
  function record({ action, ip, status, result, accepted = false }) {
    const entry = {
      id: crypto.randomBytes(16).toString("hex"),
      ts: now(),
      action: cleanString(action, 32),
      ip: cleanString(ip, 64),
      status,
      result: cleanString(result, 300),
      accepted,
      proxyRunning: null,
    };
    entries.set(entry.id, entry);
    write(entry);
    trim();
    return { ...entry };
  }

  function hasActive() {
    expireStale();
    for (const e of entries.values()) if (ACTIVE.has(e.status)) return true;
    return false;
  }

  function acceptedSince(ms) {
    const from = now() - ms;
    let n = 0;
    for (const e of entries.values()) if (e.accepted && e.ts >= from) n++;
    return n;
  }

  // Hands pending (and already sent but unfinished) commands to the PC; marks them "sent".
  function deliver() {
    expireStale();
    const t = now();
    const out = [];
    for (const e of entries.values()) {
      if (!ACTIVE.has(e.status)) continue;
      if (e.status === "pending") {
        e.status = "sent";
        e.result = "Máy local đã nhận lệnh.";
        write(e);
      }
      out.push({ id: e.id, action: e.action, createdAt: e.ts, ageMs: t - e.ts });
    }
    return out;
  }

  // Stores the PC's result. Returns false when the id is unknown; final entries never change.
  function complete(id, { status, message, proxyRunning }) {
    const e = entries.get(id);
    if (!e || !e.accepted) return false;
    if (FINAL.has(e.status)) return true;
    e.status = FINAL.has(status) ? status : "failed";
    e.result = cleanString(message, 300) || e.status;
    e.proxyRunning = typeof proxyRunning === "boolean" ? proxyRunning : null;
    write(e);
    return true;
  }

  function recent(n = 50) {
    expireStale();
    return [...entries.values()].slice(-n).reverse().map((e) => ({ ...e }));
  }

  return { record, hasActive, acceptedSince, deliver, complete, recent, expireStale };
}
