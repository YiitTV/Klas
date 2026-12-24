import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

export const lifetime = 8 * 3600;
const secret = () => randomBytes(32).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const derive = (password, salt) =>
  promisify(scrypt)(password, salt, 64, {
    N: 131072,
    r: 8,
    p: 1,
    maxmem: 192 * 1024 ** 2,
  });

export function accounts(file, capacity, now = Date.now) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users (
      slot INTEGER PRIMARY KEY CHECK(slot >= 0),
      name TEXT NOT NULL UNIQUE, salt TEXT, password BLOB,
      invite TEXT, deadline INTEGER,
      CHECK ((slot=0) = (name='admin'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, slot INTEGER NOT NULL REFERENCES users(slot), expires INTEGER NOT NULL
    ) STRICT;
  `);
  const bySlot = db.prepare("SELECT * FROM users WHERE slot=?");
  const list = db.prepare(
    "SELECT slot,name,password IS NOT NULL AS active FROM users WHERE slot>0 ORDER BY slot",
  );
  const token = (slot, name) => {
    const code = secret();
    db.prepare(
      "INSERT INTO users(slot,name,invite,deadline) VALUES(?,?,?,?)",
    ).run(slot, name, digest(code), now() + 86400000);
    return code;
  };
  // One privileged identity, fixed to slot zero. Never recycle an activated
  // workspace for a different user, even if an invitation expires.
  const attempts = new Map();
  let hashing = false;
  return {
    bootstrap() {
      const owner = bySlot.get(0);
      if (!owner) return token(0, "admin");
      if (owner.password) return null;
      const code = secret();
      const result = db
        .prepare(
          "UPDATE users SET invite=?,deadline=? WHERE slot=0 AND password IS NULL",
        )
        .run(digest(code), now() + 86400000);
      return result.changes ? code : null;
    },
    close: () => db.close(),
    list: () => list.all(),
    invite(name) {
      if (!/^[a-z][a-z0-9_-]{2,31}$/.test(name) || name === "admin")
        return null;
      const existing = db
        .prepare("SELECT slot,password FROM users WHERE name=?")
        .get(name);
      if (existing) {
        if (existing.password) return null;
        const code = secret();
        db.prepare(
          "UPDATE users SET invite=?,deadline=? WHERE slot=? AND password IS NULL",
        ).run(digest(code), now() + 86400000, existing.slot);
        return { slot: existing.slot, code };
      }
      const slot = list.all().length + 1;
      if (slot > capacity) return null;
      return { slot, code: token(slot, name) };
    },
    async authenticate(slot, name, password, code) {
      const row = bySlot.get(slot);
      if (
        !row ||
        hashing ||
        typeof password !== "string" ||
        password.length < 12 ||
        password.length > 256
      )
        return null;
      let rate = attempts.get(slot);
      if (!rate || rate.until <= now()) {
        rate = { until: now() + 60000, count: 0 };
        attempts.set(slot, rate);
      }
      if (++rate.count > 8 || row.name !== name) return null;
      if (
        !row.password &&
        (!code || row.deadline <= now() || digest(code) !== row.invite)
      )
        return null;
      hashing = true;
      try {
        const salt = row.salt ?? secret();
        const hash = await derive(password, salt);
        if (row.password) {
          if (code || !timingSafeEqual(hash, row.password)) return null;
        } else {
          const result = db
            .prepare(
              "UPDATE users SET password=?,salt=?,invite=NULL,deadline=NULL WHERE slot=? AND invite=? AND deadline>?",
            )
            .run(hash, salt, slot, row.invite, now());
          if (!result.changes) return null;
        }
        attempts.delete(slot);
        const id = secret();
        db.prepare("DELETE FROM sessions WHERE expires<=?").run(now());
        db.prepare("INSERT INTO sessions VALUES (?,?,?)").run(
          digest(id),
          slot,
          now() + lifetime * 1000,
        );
        return id;
      } finally {
        hashing = false;
      }
    },
    session(slot, id) {
      if (!id) return null;
      return db
        .prepare(
          "SELECT users.name FROM sessions JOIN users USING(slot) WHERE slot=? AND id=? AND expires>?",
        )
        .get(slot, digest(id), now());
    },
    logout(id) {
      db.prepare("DELETE FROM sessions WHERE id=?").run(digest(id));
    },
  };
}
