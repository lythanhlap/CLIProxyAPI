// Storage drivers for the multi-user cloud dashboard. Both drivers expose the same async API:
//
//   users:    getUser(id), getUserByEmail(email), getUserByGoogleSub(sub), createUser(u),
//             updateUser(id, patch), deleteUser(id), countUsers()
//   sessions: createSession(s), getSession(idHash), deleteSession(idHash),
//             deleteUserSessions(userId), sweepSessions(now)
//   devices:  createDevice(d), getDeviceByTokenHash(hash), listDevices(userId),
//             deleteDevice(userId, id), touchDevice(id, at)
//   tenants:  openTenant(userId) -> { records, kvGet, kvSet, commandOptions }
//
// The file driver keeps everything under DATA_DIR (local runs, tests, single-disk deploys); the
// Postgres driver is used when DATABASE_URL is set (durable storage on free hosting).
import fs from "node:fs";
import path from "node:path";

const RETENTION_MS = (days) => days * 24 * 3600e3;

function sortByTs(list) {
  list.sort((a, b) => a.ts - b.ts);
  return list;
}

// ---------------------------------------------------------------------------------------------
// File driver
// ---------------------------------------------------------------------------------------------

export function createFileDriver({ dataDir, createRecordStore, retentionDays, adminUserId = "admin" }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const accountsFile = path.join(dataDir, "accounts.json");
  const sessionsFile = path.join(dataDir, "sessions.json");

  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fallback;
    }
  };
  const writeJson = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };

  const accounts = readJson(accountsFile, {});
  const users = new Map((Array.isArray(accounts.users) ? accounts.users : []).map((u) => [u.id, u]));
  const devices = new Map((Array.isArray(accounts.devices) ? accounts.devices : []).map((d) => [d.id, d]));
  const sessions = new Map(Object.entries(readJson(sessionsFile, {}) || {}));

  const saveAccounts = () => writeJson(accountsFile, { users: [...users.values()], devices: [...devices.values()] });
  const saveSessions = () => writeJson(sessionsFile, Object.fromEntries(sessions));

  // The built-in admin keeps the historical layout (files directly in DATA_DIR).
  const tenantDir = (userId) => (userId === adminUserId ? dataDir : path.join(dataDir, "users", userId));
  const copy = (v) => (v ? { ...v } : null);

  return {
    kind: "file",
    async getUser(id) {
      return copy(users.get(id));
    },
    async getUserByEmail(email) {
      for (const u of users.values()) if (u.email === email) return copy(u);
      return null;
    },
    async getUserByGoogleSub(sub) {
      for (const u of users.values()) if (u.googleSub && u.googleSub === sub) return copy(u);
      return null;
    },
    async countUsers() {
      return users.size;
    },
    async createUser(u) {
      for (const x of users.values()) {
        if (x.email === u.email) throw Object.assign(new Error("email exists"), { code: "duplicate" });
      }
      users.set(u.id, { ...u });
      saveAccounts();
      return { ...u };
    },
    async updateUser(id, patch) {
      const u = users.get(id);
      if (!u) return null;
      Object.assign(u, patch);
      saveAccounts();
      return { ...u };
    },
    async deleteUser(id) {
      users.delete(id);
      for (const [k, d] of devices) if (d.userId === id) devices.delete(k);
      saveAccounts();
      for (const [k, s] of sessions) if (s.userId === id) sessions.delete(k);
      saveSessions();
      if (id !== adminUserId) fs.rmSync(tenantDir(id), { recursive: true, force: true });
    },

    // Removes an account's cloud data (records, snapshots, commands) but keeps the account.
    async clearTenant(userId) {
      if (userId !== adminUserId) fs.rmSync(tenantDir(userId), { recursive: true, force: true });
    },

    async createSession(s) {
      sessions.set(s.idHash, { userId: s.userId, createdAt: s.createdAt, expiresAt: s.expiresAt, authAt: s.authAt });
      saveSessions();
    },
    async getSession(idHash) {
      const s = sessions.get(idHash);
      return s ? { idHash, ...s } : null;
    },
    async deleteSession(idHash) {
      if (sessions.delete(idHash)) saveSessions();
    },
    async deleteUserSessions(userId) {
      let changed = false;
      for (const [k, s] of sessions) if (s.userId === userId) changed = sessions.delete(k) || changed;
      if (changed) saveSessions();
    },
    async sweepSessions(now) {
      let changed = false;
      for (const [k, s] of sessions) if (s.expiresAt <= now) changed = sessions.delete(k) || changed;
      if (changed) saveSessions();
    },

    async createDevice(d) {
      devices.set(d.id, { ...d });
      saveAccounts();
      return { ...d };
    },
    async getDeviceByTokenHash(hash) {
      for (const d of devices.values()) if (d.tokenHash === hash) return { ...d };
      return null;
    },
    async listDevices(userId) {
      return [...devices.values()].filter((d) => d.userId === userId).map((d) => ({ ...d }));
    },
    async deleteDevice(userId, id) {
      const d = devices.get(id);
      if (!d || d.userId !== userId) return false;
      devices.delete(id);
      saveAccounts();
      return true;
    },
    async touchDevice(id, at) {
      // Kept in memory only: rewriting accounts.json on every sync call is not worth it.
      const d = devices.get(id);
      if (d) d.lastSeenAt = at;
    },

    async openTenant(userId) {
      const dir = tenantDir(userId);
      fs.mkdirSync(dir, { recursive: true });
      const store = createRecordStore(path.join(dir, "usage.jsonl"), { retentionDays });
      store.load();
      return {
        records: {
          all: () => store.all(),
          append: async (batch) => store.append(batch),
          prune: async () => store.prune(),
        },
        kvGet: (key) => readJson(path.join(dir, `${key}.json`), null),
        kvSet: async (key, value) => writeJson(path.join(dir, `${key}.json`), value),
        commandOptions: { file: path.join(dir, "commands.jsonl") },
      };
    },
    async close() {},
  };
}

// ---------------------------------------------------------------------------------------------
// Postgres driver. `query(sql, params)` resolves to { rows } (node-postgres Pool or PGlite).
// ---------------------------------------------------------------------------------------------

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cp_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  pw_hash TEXT,
  pw_salt TEXT,
  google_sub TEXT UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS cp_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  auth_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS cp_sessions_user ON cp_sessions (user_id);
CREATE TABLE IF NOT EXISTS cp_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT
);
CREATE INDEX IF NOT EXISTS cp_devices_user ON cp_devices (user_id);
CREATE TABLE IF NOT EXISTS cp_records (
  user_id TEXT NOT NULL,
  k TEXT NOT NULL,
  ts BIGINT NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (user_id, k)
);
CREATE INDEX IF NOT EXISTS cp_records_ts ON cp_records (user_id, ts);
CREATE TABLE IF NOT EXISTS cp_kv (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB,
  PRIMARY KEY (user_id, key)
);
`;

function userFromRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    email: r.email,
    name: r.name || "",
    pwHash: r.pw_hash || null,
    pwSalt: r.pw_salt || null,
    googleSub: r.google_sub || null,
    emailVerified: Boolean(r.email_verified),
    createdAt: Number(r.created_at),
  };
}

function deviceFromRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name || "",
    tokenHash: r.token_hash,
    createdAt: Number(r.created_at),
    lastSeenAt: r.last_seen_at == null ? null : Number(r.last_seen_at),
  };
}

const USER_COLUMNS = { email: "email", name: "name", pwHash: "pw_hash", pwSalt: "pw_salt", googleSub: "google_sub", emailVerified: "email_verified" };

export async function createPgDriver({ query, recordKey, retentionDays, now = Date.now, close = async () => {} }) {
  for (const stmt of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) await query(stmt);
  const one = async (sql, params) => (await query(sql, params)).rows[0] || null;

  return {
    kind: "postgres",
    async getUser(id) {
      return userFromRow(await one("SELECT * FROM cp_users WHERE id = $1", [id]));
    },
    async getUserByEmail(email) {
      return userFromRow(await one("SELECT * FROM cp_users WHERE email = $1", [email]));
    },
    async getUserByGoogleSub(sub) {
      return userFromRow(await one("SELECT * FROM cp_users WHERE google_sub = $1", [sub]));
    },
    async countUsers() {
      return Number((await one("SELECT COUNT(*)::int AS n FROM cp_users")).n);
    },
    async createUser(u) {
      try {
        await query(
          "INSERT INTO cp_users (id, email, name, pw_hash, pw_salt, google_sub, email_verified, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [u.id, u.email, u.name || "", u.pwHash || null, u.pwSalt || null, u.googleSub || null, Boolean(u.emailVerified), u.createdAt]
        );
      } catch (err) {
        if (String(err.code) === "23505") throw Object.assign(new Error("email exists"), { code: "duplicate" });
        throw err;
      }
      return { ...u };
    },
    async updateUser(id, patch) {
      const sets = [];
      const params = [id];
      for (const [k, col] of Object.entries(USER_COLUMNS)) {
        if (k in patch) {
          params.push(patch[k]);
          sets.push(`${col} = $${params.length}`);
        }
      }
      if (sets.length) await query(`UPDATE cp_users SET ${sets.join(", ")} WHERE id = $1`, params);
      return this.getUser(id);
    },
    async deleteUser(id) {
      for (const table of ["cp_sessions", "cp_devices", "cp_records", "cp_kv"]) {
        await query(`DELETE FROM ${table} WHERE user_id = $1`, [id]);
      }
      await query("DELETE FROM cp_users WHERE id = $1", [id]);
    },

    async clearTenant(userId) {
      await query("DELETE FROM cp_records WHERE user_id = $1", [userId]);
      await query("DELETE FROM cp_kv WHERE user_id = $1", [userId]);
    },

    async createSession(s) {
      await query("INSERT INTO cp_sessions (id_hash, user_id, created_at, expires_at, auth_at) VALUES ($1,$2,$3,$4,$5)", [
        s.idHash,
        s.userId,
        s.createdAt,
        s.expiresAt,
        s.authAt,
      ]);
    },
    async getSession(idHash) {
      const r = await one("SELECT * FROM cp_sessions WHERE id_hash = $1", [idHash]);
      if (!r) return null;
      return { idHash, userId: r.user_id, createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), authAt: Number(r.auth_at) };
    },
    async deleteSession(idHash) {
      await query("DELETE FROM cp_sessions WHERE id_hash = $1", [idHash]);
    },
    async deleteUserSessions(userId) {
      await query("DELETE FROM cp_sessions WHERE user_id = $1", [userId]);
    },
    async sweepSessions(t) {
      await query("DELETE FROM cp_sessions WHERE expires_at <= $1", [t]);
    },

    async createDevice(d) {
      await query("INSERT INTO cp_devices (id, user_id, name, token_hash, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6)", [
        d.id,
        d.userId,
        d.name || "",
        d.tokenHash,
        d.createdAt,
        d.lastSeenAt ?? null,
      ]);
      return { ...d };
    },
    async getDeviceByTokenHash(hash) {
      return deviceFromRow(await one("SELECT * FROM cp_devices WHERE token_hash = $1", [hash]));
    },
    async listDevices(userId) {
      return (await query("SELECT * FROM cp_devices WHERE user_id = $1 ORDER BY created_at", [userId])).rows.map(deviceFromRow);
    },
    async deleteDevice(userId, id) {
      const r = await query("DELETE FROM cp_devices WHERE user_id = $1 AND id = $2 RETURNING id", [userId, id]);
      return r.rows.length > 0;
    },
    async touchDevice(id, at) {
      await query("UPDATE cp_devices SET last_seen_at = $2 WHERE id = $1", [id, at]);
    },

    async openTenant(userId) {
      const cutoff = () => now() - RETENTION_MS(retentionDays);
      await query("DELETE FROM cp_records WHERE user_id = $1 AND ts < $2", [userId, cutoff()]);
      let list = sortByTs((await query("SELECT data FROM cp_records WHERE user_id = $1", [userId])).rows.map((r) => r.data));
      const kv = new Map((await query("SELECT key, value FROM cp_kv WHERE user_id = $1", [userId])).rows.map((r) => [r.key, r.value]));
      return {
        records: {
          all: () => list,
          async append(batch) {
            if (!batch.length) return;
            // Chunked multi-row insert; duplicates (same key) are ignored.
            for (let i = 0; i < batch.length; i += 500) {
              const part = batch.slice(i, i + 500);
              const params = [];
              const values = part.map((r) => {
                params.push(userId, recordKey(r), r.ts, JSON.stringify(r));
                const n = params.length;
                return `($${n - 3}, $${n - 2}, $${n - 1}, $${n}::jsonb)`;
              });
              await query(`INSERT INTO cp_records (user_id, k, ts, data) VALUES ${values.join(", ")} ON CONFLICT DO NOTHING`, params);
            }
            list.push(...batch);
            sortByTs(list);
          },
          async prune() {
            const min = cutoff();
            const before = list.length;
            list = list.filter((r) => r.ts >= min);
            if (list.length !== before) await query("DELETE FROM cp_records WHERE user_id = $1 AND ts < $2", [userId, min]);
            return before - list.length;
          },
        },
        kvGet: (key) => (kv.has(key) ? kv.get(key) : null),
        async kvSet(key, value) {
          kv.set(key, value);
          await query(
            "INSERT INTO cp_kv (user_id, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value",
            [userId, key, JSON.stringify(value)]
          );
        },
        commandOptions: { initial: Array.isArray(kv.get("commands")) ? kv.get("commands") : [], persistKey: "commands" },
      };
    },
    close,
  };
}

// Connects to DATABASE_URL with node-postgres (only loaded when needed).
export async function connectPostgres({ url, recordKey, retentionDays, log }) {
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    throw new Error("DATABASE_URL is set but the 'pg' package is not installed (run npm install).");
  }
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  pool.on("error", (err) => log?.(`postgres pool error: ${err.message}`));
  return createPgDriver({ query: (sql, params) => pool.query(sql, params), recordKey, retentionDays, close: () => pool.end() });
}
