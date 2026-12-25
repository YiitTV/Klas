import { botStore } from "./runner.mjs";
import { backupStore } from "./backup-store.mjs";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash } from "node:crypto";
import { change, emptyPlan } from "./plan.mjs";

export const lifetime = 8 * 3600;
export const secret = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
export function accounts(
  file,
  capacity,
  now = Date.now,
  modelEnv = process.env,
) {
  const db = new DatabaseSync(file);
  const columns = db.prepare("PRAGMA table_info(users)").all();
  if (
    columns.length &&
    columns.map((column) => column.name).join(",") !==
      "slot,github_id,login,active"
  ) {
    db.close();
    throw Error(
      "Eski Klas hesap veritabanı bulundu. Dosya değiştirilmedi. GitHub girişi için yeni bir veri klasörü kullanın.",
    );
  }
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users (
      slot INTEGER PRIMARY KEY CHECK(slot >= 0),
      github_id INTEGER CHECK(github_id > 0),
      login TEXT NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (-1,0,1)),
      CHECK(slot=0 OR github_id IS NOT NULL)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS member_identity ON users(github_id) WHERE slot>0;
    CREATE TABLE IF NOT EXISTS emergency (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL, expires INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, slot INTEGER NOT NULL REFERENCES users(slot), expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS team_plan (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS project_repos (
      project_id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL UNIQUE,
      full_name TEXT NOT NULL, default_branch TEXT NOT NULL, connected_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS project_work (
      project_id INTEGER NOT NULL REFERENCES project_repos(project_id) ON DELETE CASCADE,
      slot INTEGER NOT NULL REFERENCES users(slot), ready INTEGER NOT NULL DEFAULT 0, saved_at INTEGER, error TEXT, skipped TEXT,
      updated_at INTEGER, pull INTEGER, feedback TEXT,
      PRIMARY KEY(project_id,slot)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS project_merges (
      project_id INTEGER PRIMARY KEY REFERENCES project_repos(project_id) ON DELETE CASCADE,
      merged_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS project_log (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, at INTEGER NOT NULL,
      slot INTEGER NOT NULL, login TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, sha TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS project_log_lookup ON project_log(project_id,at,id);
    CREATE TABLE IF NOT EXISTS model_usage (
      slot INTEGER NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(slot,day)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      ref TEXT PRIMARY KEY, session TEXT UNIQUE REFERENCES sessions(id) ON DELETE CASCADE, label TEXT NOT NULL
    ) STRICT;
  `);
  const plan = () =>
    JSON.parse(
      db.prepare("SELECT data FROM team_plan WHERE id=1").get()?.data ?? "null",
    ) ?? emptyPlan();
  const bySlot = db.prepare("SELECT * FROM users WHERE slot=?");
  const log = (project, slot, kind, detail = {}, sha = null, login) => {
    db.prepare(
      "INSERT INTO project_log(project_id,at,slot,login,kind,detail,sha) VALUES(?,?,?,?,?,?,?)",
    ).run(
      project,
      now(),
      slot,
      login ||
        bySlot.get(slot)?.login ||
        (slot === 0 ? "Yönetici" : "Üye " + slot),
      kind,
      JSON.stringify(detail),
      sha,
    );
  };
  const list = db.prepare(
    "SELECT slot,github_id,login AS name,active=1 AS active,active AS status FROM users WHERE slot>0 ORDER BY slot",
  );
  return {
    bots: botStore(db, plan, now, modelEnv),
    backups: backupStore(db),
    healthy() {
      return (
        db
          .prepare(
            "SELECT count(*) AS count FROM sqlite_schema WHERE name IN ('users','sessions')",
          )
          .get().count === 2
      );
    },
    linkedRepos() {
      return db
        .prepare("SELECT * FROM project_repos ORDER BY project_id")
        .all();
    },
    logProject: log,
    projectLog(
      project,
      { from, to, slot = null },
      pageIndex = 0,
      ascending = false,
    ) {
      const order = ascending ? "ASC" : "DESC";
      return db
        .prepare(
          `SELECT id,at,slot,login,kind,detail,sha FROM project_log
        WHERE project_id=? AND at>=? AND at<? AND (? IS NULL OR slot=?)
        ORDER BY at ${order},id ${order} LIMIT 50 OFFSET ?`,
        )
        .all(project, from, to, slot, slot, 50 * pageIndex)
        .map((row) => ({ ...row, detail: JSON.parse(row.detail) }));
    },
    projectLogPeople(project) {
      return db
        .prepare(
          `SELECT slot,login FROM project_log WHERE project_id=?
        AND id IN (SELECT max(id) FROM project_log WHERE project_id=? GROUP BY slot)
        ORDER BY slot`,
        )
        .all(project, project);
    },
    projectLogCount(project, { from, to, slot = null }) {
      return db
        .prepare(
          "SELECT count(*) AS total FROM project_log WHERE project_id=? AND at>=? AND at<? AND (? IS NULL OR slot=?)",
        )
        .get(project, from, to, slot, slot).total;
    },
    projectRepo(project) {
      return db
        .prepare("SELECT * FROM project_repos WHERE project_id=?")
        .get(project);
    },
    connectRepo(project, repo) {
      return Boolean(
        db
          .prepare("INSERT OR IGNORE INTO project_repos VALUES(?,?,?,?,?)")
          .run(
            project,
            repo.repo_id,
            repo.full_name,
            repo.default_branch,
            now(),
          ).changes,
      );
    },
    detachRepo(project) {
      db.prepare("DELETE FROM project_repos WHERE project_id=?").run(project);
    },
    opened(project, slot) {
      db.prepare(
        "UPDATE project_work SET ready=1,error=NULL WHERE project_id=? AND slot=?",
      ).run(project, slot);
    },
    trackWorkspace(project, slot) {
      db.prepare(
        "INSERT OR IGNORE INTO project_work(project_id,slot) VALUES(?,?)",
      ).run(project, slot);
    },
    projectWork(project, slot) {
      return db
        .prepare("SELECT * FROM project_work WHERE project_id=? AND slot=?")
        .get(project, slot);
    },
    projectReviews(project) {
      return db
        .prepare(
          "SELECT slot,pull,feedback FROM project_work WHERE project_id=? AND pull IS NOT NULL",
        )
        .all(project);
    },
    autoSaveTargets() {
      return db
        .prepare(
          "SELECT project_id,slot FROM project_work JOIN users USING(slot) WHERE users.active=1 AND ready=1",
        )
        .all();
    },
    workspaceIdentity(slot) {
      return db
        .prepare(
          "SELECT github_id,login FROM users WHERE slot=? AND active=1 AND slot>0",
        )
        .get(slot);
    },
    saveResult(project, slot, result) {
      db.prepare(
        `UPDATE project_work SET saved_at=coalesce(?,saved_at),error=?,skipped=coalesce(?,skipped)
        WHERE project_id=? AND slot=?`,
      ).run(
        result.ok ? now() : null,
        result.error || null,
        result.skipped ? JSON.stringify(result.skipped) : null,
        project,
        slot,
      );
    },
    workspaceUpdated(project, slot) {
      db.prepare(
        "UPDATE project_work SET updated_at=? WHERE project_id=? AND slot=?",
      ).run(now(), project, slot);
    },
    mergeTime(project) {
      return (
        db
          .prepare("SELECT merged_at FROM project_merges WHERE project_id=?")
          .get(project)?.merged_at ?? 0
      );
    },
    propose(project, slot, pull) {
      db.prepare(
        "UPDATE project_work SET pull=?,feedback=NULL WHERE project_id=? AND slot=?",
      ).run(pull, project, slot);
    },
    returnReview(project, slot, note) {
      return Boolean(
        db
          .prepare(
            "UPDATE project_work SET feedback=? WHERE project_id=? AND slot=? AND pull IS NOT NULL",
          )
          .run(note, project, slot).changes,
      );
    },
    merged(project, slot) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT OR REPLACE INTO project_merges VALUES(?,?)").run(
          project,
          now(),
        );
        db.prepare(
          "UPDATE project_work SET pull=NULL,feedback=NULL WHERE project_id=? AND slot=?",
        ).run(project, slot);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    modelAllowed(slot) {
      return slot > 0 && bySlot.get(slot)?.active === 1;
    },
    reserveModelRequest(slot, day, limit) {
      return Boolean(
        db
          .prepare(
            `
        INSERT INTO model_usage(slot,day,requests) VALUES(?,?,1)
        ON CONFLICT(slot,day) DO UPDATE SET requests=requests+1 WHERE requests<?
      `,
          )
          .run(slot, day, limit).changes,
      );
    },
    recordModelTokens(slot, day, prompt, completion) {
      db.prepare(
        `
        UPDATE model_usage SET prompt_tokens=prompt_tokens+?, completion_tokens=completion_tokens+?
        WHERE slot=? AND day=?
      `,
      ).run(prompt, completion, slot, day);
    },
    modelUsage(slot, from, to) {
      return db
        .prepare(
          `
        SELECT coalesce(sum(requests),0) AS requests, coalesce(sum(prompt_tokens),0) AS prompt,
          coalesce(sum(completion_tokens),0) AS completion
        FROM model_usage WHERE slot=? AND day>=? AND day<?
      `,
        )
        .get(slot, from, to);
    },
    plan,
    update(slot, form, login) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const data = plan();
        const task =
          form.op === "status"
            ? data.tasks.find(
                (item) =>
                  item.id === Number(form.task) &&
                  item.project === Number(form.project),
              )
            : null;
        const previous = task?.stage;
        const project = change(data, slot, list.all(), form, now());
        db.prepare("INSERT OR REPLACE INTO team_plan VALUES(1,?)").run(
          JSON.stringify(data),
        );
        if (task && task.stage !== previous)
          log(
            project,
            slot,
            "task",
            { title: task.title, from: previous, to: task.stage },
            null,
            login,
          );
        db.exec("COMMIT");
        return project;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    devices(slot, id) {
      return db
        .prepare(
          "SELECT ref,label,expires,session=? AS current FROM devices JOIN sessions ON sessions.id=devices.session WHERE slot=? AND expires>? ORDER BY expires DESC",
        )
        .all(digest(id), slot, now());
    },
    revoke(slot, ref, id) {
      return db
        .prepare(
          "DELETE FROM sessions WHERE slot=? AND id<>? AND id=(SELECT session FROM devices WHERE ref=?)",
        )
        .run(slot, digest(id), ref).changes;
    },
    close: () => db.close(),
    list: () => list.all(),
    member(githubId) {
      return db
        .prepare(
          "SELECT slot,github_id,login,active FROM users WHERE slot>0 AND github_id=?",
        )
        .get(githubId);
    },
    invite({ id, login }) {
      if (this.member(id)) return { error: "duplicate" };
      const occupied = new Set(list.all().map((member) => member.slot));
      for (let slot = 1; slot <= capacity; slot++) {
        if (occupied.has(slot)) continue;
        db.prepare("INSERT INTO users VALUES(?,?,?,0)").run(slot, id, login);
        return { slot };
      }
      return { error: "full" };
    },
    updateMember(slot, op) {
      if (!Number.isInteger(slot) || slot < 1) return false;
      if (op === "remove")
        return !!db
          .prepare("DELETE FROM users WHERE slot=? AND active=0")
          .run(slot).changes;
      if (op === "close" || op === "open") {
        const active = op === "open" ? 1 : -1;
        const result = db
          .prepare("UPDATE users SET active=? WHERE slot=? AND active=?")
          .run(active, slot, -active);
        if (active === -1 && result.changes)
          db.prepare("DELETE FROM sessions WHERE slot=?").run(slot);
        return !!result.changes;
      }
      return false;
    },
    identify({ id, login }, adminId) {
      const member = this.member(id);
      if (id !== adminId && (!member || member.active === -1)) return null;
      db.prepare("UPDATE users SET login=? WHERE github_id=?").run(login, id);
      if (id === adminId) {
        db.prepare(
          "DELETE FROM sessions WHERE slot=0 AND EXISTS(SELECT 1 FROM users WHERE slot=0 AND github_id IS NOT ?)",
        ).run(id);
        db.prepare(
          "INSERT INTO users VALUES(0,?,?,1) ON CONFLICT(slot) DO UPDATE SET github_id=excluded.github_id, login=excluded.login",
        ).run(id, login);
        return 0;
      }
      return member.slot;
    },
    issueEmergency() {
      const code = secret();
      db.prepare("INSERT OR REPLACE INTO emergency VALUES(1,?,?)").run(
        digest(code),
        now() + 900000,
      );
      return code;
    },
    emergency(code, agent) {
      if (
        !code ||
        !db
          .prepare("DELETE FROM emergency WHERE hash=? AND expires>?")
          .run(digest(code), now()).changes
      )
        return null;
      db.prepare("INSERT OR IGNORE INTO users VALUES(0,NULL,?,1)").run(
        "Yönetici",
      );
      return this.open(0, agent);
    },
    open(slot, agent = "", githubId) {
      const row = bySlot.get(slot);
      if (!row || row.active === -1 || (slot > 0 && row.github_id !== githubId))
        return null;
      if (!row.active)
        db.prepare("UPDATE users SET active=1 WHERE slot=?").run(slot);
      const id = secret();
      db.prepare("DELETE FROM sessions WHERE expires<=?").run(now());
      db.prepare("INSERT INTO sessions VALUES (?,?,?)").run(
        digest(id),
        slot,
        now() + lifetime * 1000,
      );
      const platform =
        /Android|iPhone|iPad|Windows|Macintosh|Linux/i.exec(agent)?.[0] ??
        "Cihaz";
      const browser = /Edg\//.test(agent)
        ? "Edge"
        : (/Firefox|Chrome|Safari/i.exec(agent)?.[0] ?? "Tarayıcı");
      db.prepare("INSERT INTO devices VALUES (?,?,?)").run(
        secret(),
        digest(id),
        platform + " · " + browser,
      );
      return id;
    },
    session(slot, id) {
      if (!id) return null;
      return db
        .prepare(
          "SELECT users.login AS name, users.github_id FROM sessions JOIN users USING(slot) WHERE slot=? AND id=? AND expires>? AND users.active=1",
        )
        .get(slot, digest(id), now());
    },
    logout(id) {
      db.prepare("DELETE FROM sessions WHERE id=?").run(digest(id || ""));
    },
  };
}
