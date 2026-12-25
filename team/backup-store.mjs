export function backupStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drive_auth (
      id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL, sealed TEXT NOT NULL,
      reconnect INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS backup_jobs (
      key TEXT PRIMARY KEY, project INTEGER NOT NULL, slot INTEGER NOT NULL, repo INTEGER NOT NULL,
      sha TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, attempt INTEGER NOT NULL,
      next INTEGER NOT NULL, revision TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS backup_entries (
      kind TEXT NOT NULL, project INTEGER NOT NULL, slot INTEGER NOT NULL, key TEXT NOT NULL,
      value TEXT NOT NULL, PRIMARY KEY(kind,project,slot,key)
    ) STRICT;
  `);
  return {
    auth: () =>
      db
        .prepare(
          "SELECT generation,sealed,reconnect FROM drive_auth WHERE id=1",
        )
        .get(),
    connect(generation, sealed) {
      db.prepare("INSERT OR REPLACE INTO drive_auth VALUES(1,?,?,0)").run(
        generation,
        sealed,
      );
    },
    rotate(generation, sealed) {
      db.prepare("UPDATE drive_auth SET sealed=? WHERE generation=?").run(
        sealed,
        generation,
      );
    },
    disconnect(generation) {
      db.prepare("DELETE FROM drive_auth WHERE generation=?").run(generation);
    },
    reconnect(generation) {
      db.prepare("UPDATE drive_auth SET reconnect=1 WHERE generation=?").run(
        generation,
      );
    },
    enqueue(row) {
      db.prepare(
        `
        INSERT INTO backup_jobs VALUES(?,?,?,?,?,?,?,0,?,?)
        ON CONFLICT(key) DO UPDATE SET repo=excluded.repo,sha=excluded.sha,created=excluded.created,
          next=max(backup_jobs.next,excluded.next),revision=excluded.revision
        WHERE backup_jobs.repo<>excluded.repo OR backup_jobs.sha<>excluded.sha
      `,
      ).run(
        row.key,
        row.project,
        row.slot,
        row.repo,
        row.sha,
        row.kind,
        row.created,
        row.created,
        row.revision,
      );
    },
    next(time) {
      return db
        .prepare(
          "SELECT * FROM backup_jobs WHERE next<=? ORDER BY next,created,key LIMIT 1",
        )
        .get(time);
    },
    pending() {
      return db.prepare("SELECT count(*) AS count FROM backup_jobs").get()
        .count;
    },
    hasJob(key) {
      return Boolean(
        db.prepare("SELECT 1 FROM backup_jobs WHERE key=?").get(key),
      );
    },
    done(job) {
      db.prepare("DELETE FROM backup_jobs WHERE key=? AND revision=?").run(
        job.key,
        job.revision,
      );
    },
    retry(job, time) {
      db.prepare(
        "UPDATE backup_jobs SET attempt=attempt+1,next=? WHERE key=? AND revision=?",
      ).run(time, job.key, job.revision);
    },
    get(kind, project, slot, key = "") {
      const row = db
        .prepare(
          "SELECT value FROM backup_entries WHERE kind=? AND project=? AND slot=? AND key=?",
        )
        .get(kind, project, slot, key);
      return row && JSON.parse(row.value);
    },
    put(kind, project, slot, key, value) {
      db.prepare("INSERT OR REPLACE INTO backup_entries VALUES(?,?,?,?,?)").run(
        kind,
        project,
        slot,
        key,
        JSON.stringify(value),
      );
    },
    remove(kind, project, slot, key) {
      db.prepare(
        "DELETE FROM backup_entries WHERE kind=? AND project=? AND slot=? AND key=?",
      ).run(kind, project, slot, key);
    },
    entries(kind, project, slot) {
      return db
        .prepare(
          `SELECT project,slot,key,value FROM backup_entries WHERE kind=?
        AND (? IS NULL OR project=?) AND (? IS NULL OR slot=?)`,
        )
        .all(kind, project, project, slot, slot)
        .map(({ value, ...row }) => ({ ...row, ...JSON.parse(value) }));
    },
  };
}
