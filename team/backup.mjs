import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DriveError } from "./google-drive.mjs";
import { gitSha, ProjectError } from "./github-app.mjs";
import { esc } from "./pages.mjs";
import { week } from "./plan.mjs";

const hour = 3600000,
  day = 24 * hour;
const limit = 500 * 1024 * 1024;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const date = (time) => new Date(time + 3 * hour).toISOString();
const retries = [1, 5, 15, 60];
const cleanName = (name) =>
  String(name)
    .replace(/[\/\\\x00-\x1f\x7f]/g, "_")
    .trim()
    .slice(0, 180) || "Proje";
const readableTime = (time) =>
  time
    ? new Intl.DateTimeFormat("tr-TR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "Europe/Istanbul",
      }).format(time)
    : "Henüz yok";
const describe = (error) =>
  error instanceof DriveError || error instanceof ProjectError
    ? error.message
    : "Yedekleme tamamlanamadı.";
const checkedId = (file) => {
  if (typeof file?.id !== "string" || !/^[\w-]+$/.test(file.id))
    throw new DriveError("Drive dosya kimliği okunamadı.");
  return file.id;
};
const checksum = (remote, local) => {
  checkedId(remote);
  if (Number(remote.size) !== local.size || remote.md5Checksum !== local.md5)
    throw new DriveError("Drive dosyası MD5 doğrulamasından geçmedi.");
};

async function measure(body, path) {
  if (!body) throw new DriveError("Yedek dosyası bulunamadı.");
  let size = 0;
  const digest = createHash("md5");
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > limit)
        return callback(
          new DriveError("Yedek dosyası 500 MB sınırını aşıyor."),
        );
      digest.update(chunk);
      callback(null, path ? chunk : undefined);
    },
  });
  const input = Readable.fromWeb(body);
  if (path)
    await pipeline(
      input,
      meter,
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
  else await pipeline(input, meter);
  return { path, size, md5: digest.digest("hex") };
}

async function temporary(body, fn) {
  const dir = await mkdtemp(join(tmpdir(), "klas-backup-"));
  const path = join(dir, "content");
  try {
    return await fn(await measure(body, path));
  } finally {
    try {
      await unlink(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await rmdir(dir);
  }
}

export function trimArchives(rows, now) {
  const kept = new Set();
  const drop = [];
  for (const row of [...rows].sort(
    (a, b) => b.at - a.at || b.key.localeCompare(a.key),
  )) {
    const age = now - row.at;
    if (age < 7 * day) continue;
    const bucket =
      age < 90 * day
        ? "day-" + date(row.at).slice(0, 10)
        : "week-" + week(row.at).from;
    if (kept.has(bucket) && !row.protected) drop.push(row);
    else kept.add(bucket);
  }
  return drop;
}

export function backupService({ db, app, drive, now = Date.now }) {
  const store = db.backups;
  let running,
    timer,
    stopped = false;
  const status = () => store.get("status", 0, 0) || {};
  const saveStatus = (data) =>
    store.put("status", 0, 0, "", { ...status(), ...data });
  const syncKey = (project, slot) => "sync:" + project + ":" + slot;
  function queue(project, slot, sha, kind = "sync", suffix = "") {
    const repo = db.projectRepo(project);
    if (!repo || !gitSha(sha)) return;
    const key =
      kind === "sync"
        ? syncKey(project, slot)
        : kind + ":" + project + ":" + slot + ":" + sha + suffix;
    store.enqueue({
      key,
      project,
      slot,
      repo: repo.repo_id,
      sha,
      kind,
      created: now(),
      revision: randomUUID(),
    });
  }
  function enqueue(project, slot, sha, event) {
    queue(project, slot, sha);
    if (["accepted", "restored"].includes(event))
      queue(project, slot, sha, "protected");
  }

  function context(row) {
    if (stopped) throw new DriveError("Yedek servisi kapanıyor.");
    if (store.auth()?.generation !== row.generation)
      throw new DriveError("Drive bağlantısı değişti.");
    return drive.session(row.generation);
  }
  async function folder(session, row, project, slot, key, parent, name) {
    const saved = store.get("folder", project, slot, key);
    if (saved?.generation === row.generation && saved.parent === parent) {
      const metadata = await session.metadata(saved.id);
      if (
        metadata &&
        !metadata.trashed &&
        metadata.mimeType === "application/vnd.google-apps.folder" &&
        (parent === "root" || metadata.parents?.includes(parent))
      )
        return saved.id;
    }
    const fresh = await session.folder(
      parent,
      cleanName(name),
      hash("folder:" + project + ":" + slot + ":" + key),
    );
    const id = checkedId(fresh);
    store.put("folder", project, slot, key, {
      id,
      parent,
      generation: row.generation,
    });
    return id;
  }
  function branchName(slot) {
    return slot
      ? db.list().find((member) => member.slot === slot)?.name || "Üye " + slot
      : "Ana proje";
  }
  async function folders(session, row, job) {
    const project = db.plan().projects.find((item) => item.id === job.project);
    if (!project) throw new DriveError("Yedeklenecek proje bulunamadı.");
    const root = await folder(session, row, 0, 0, "root", "root", "Klas Yedek");
    return folder(session, row, job.project, 0, "project", root, project.name);
  }
  async function current(session, row, job, repo, projectFolder) {
    const tree = await app.tree(repo, job.sha);
    const root = await folder(
      session,
      row,
      job.project,
      0,
      "current",
      projectFolder,
      "Güncel",
    );
    const branch = await folder(
      session,
      row,
      job.project,
      job.slot,
      "branch",
      root,
      branchName(job.slot),
    );
    const files = store.entries("file", job.project, job.slot);
    const previous = new Map(files.map((file) => [file.key, file]));
    const present = new Set();
    const dirs = new Map([["", branch]]);
    let skipped = 0;
    for (const entry of tree) {
      context(row);
      if (entry.type === "tree") continue;
      if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
        skipped++;
        continue;
      }
      if (
        !gitSha(entry.sha) ||
        typeof entry.path !== "string" ||
        entry.path
          .split("/")
          .some((part) => !part || part === "." || part === "..")
      )
        throw new DriveError("GitHub dosya yolu okunamadı.");
      if (present.has(entry.path))
        throw new DriveError("GitHub dosya ağacında çakışma var.");
      present.add(entry.path);
      const parts = entry.path.split("/");
      const name = parts.pop();
      let key = "",
        parent = branch;
      for (const part of parts) {
        key = key ? key + "/" + part : part;
        if (!dirs.has(key))
          dirs.set(
            key,
            await folder(
              session,
              row,
              job.project,
              job.slot,
              "dir:" + key,
              parent,
              part,
            ),
          );
        parent = dirs.get(key);
      }
      const old = previous.get(entry.path);
      const same = old?.generation === row.generation && old.parent === parent;
      if (same && !old.dirty && old.sha === entry.sha) continue;
      let id;
      if (same) {
        const metadata = await session.metadata(old.id);
        if (metadata && !metadata.trashed && metadata.parents?.includes(parent))
          id = old.id;
      }
      await temporary(
        await app.backupContent(repo, entry.sha),
        async (data) => {
          const uploaded = await session.upload(
            parent,
            name,
            hash("file:" + job.project + ":" + job.slot + ":" + entry.path),
            data,
            id,
          );
          checksum(uploaded, data);
          store.put("file", job.project, job.slot, entry.path, {
            id: uploaded.id,
            parent,
            sha: entry.sha,
            md5: data.md5,
            size: data.size,
            generation: row.generation,
          });
        },
      );
    }
    for (const file of files)
      if (!present.has(file.key)) {
        if (file.generation === row.generation) await session.trash(file.id);
        store.remove("file", job.project, job.slot, file.key);
      }
    return skipped;
  }

  async function archive(
    session,
    row,
    job,
    repo,
    projectFolder,
    protectedZip = false,
  ) {
    const archives = store.entries("archive", job.project, job.slot);
    const key = (protectedZip ? "protected:" : "regular:") + job.sha;
    const old = archives.find((item) => item.key === key);
    const parent = await folder(
      session,
      row,
      job.project,
      0,
      "history",
      projectFolder,
      "Geçmiş",
    );
    for (const previous of archives) {
      if (
        previous.generation !== row.generation ||
        previous.parent === parent ||
        previous.repo !== job.repo ||
        previous.key === key
      )
        continue;
      store.put("archive", job.project, job.slot, previous.key, {
        ...previous,
        dirty: true,
      });
      queue(
        job.project,
        job.slot,
        previous.sha,
        previous.protected ? "protected" : "archive",
      );
    }
    if (
      old?.generation === row.generation &&
      old.parent === parent &&
      !old.dirty
    )
      return;
    if (
      !protectedZip &&
      !old?.dirty &&
      archives.some(
        (item) =>
          item.generation === row.generation &&
          item.parent === parent &&
          now() - item.at < hour,
      )
    )
      return;
    const at = old?.at ?? job.created;
    const name =
      date(at).slice(0, 19).replace("T", " ").replaceAll(":", "-") +
      " - " +
      cleanName(branchName(job.slot)) +
      " - " +
      job.sha.slice(0, 8) +
      ".zip";
    let id;
    if (old?.generation === row.generation && old.parent === parent) {
      const file = await session.metadata(old.id);
      if (file && !file.trashed && file.parents?.includes(parent)) id = old.id;
    }
    await temporary(
      await app.backupContent(repo, job.sha, true),
      async (data) => {
        const uploaded = await session.upload(
          parent,
          name,
          hash("archive:" + job.project + ":" + job.slot + ":" + key),
          data,
          id,
        );
        checksum(uploaded, data);
        store.put("archive", job.project, job.slot, key, {
          name,
          parent,
          id: uploaded.id,
          size: data.size,
          md5: data.md5,
          generation: row.generation,
          sha: job.sha,
          repo: job.repo,
          at,
          protected: protectedZip,
        });
      },
    );
  }

  async function retain(session, row, project, slot) {
    for (const extra of trimArchives(
      store
        .entries("archive", project, slot)
        .filter((file) => file.generation === row.generation),
      now(),
    )) {
      await session.trash(extra.id);
      store.remove("archive", project, slot, extra.key);
    }
  }

  async function sync(job, row) {
    const repo = db.projectRepo(job.project);
    if (!repo || repo.repo_id !== job.repo) return;
    const session = context(row);
    const parent = await folders(session, row, job);
    if (job.kind === "sync") {
      const skipped = await current(session, row, job, repo, parent);
      await archive(session, row, job, repo, parent);
      context(row);
      store.put("branch", job.project, job.slot, "", {
        sha: job.sha,
        repo: job.repo,
        at: now(),
        skipped,
        generation: row.generation,
      });
      store.put("project", job.project, 0, "", { at: now() });
    } else {
      await archive(session, row, job, repo, parent, job.kind === "protected");
    }
    await retain(session, row, job.project, job.slot);
    saveStatus({ at: now() });
  }

  async function verify(row) {
    const session = context(row);
    const archiveFile = store
      .entries("archive", null, null)
      .filter((file) => file.generation === row.generation)
      .sort((a, b) => b.at - a.at)[0];
    const names = [];
    if (archiveFile) {
      const body = await session.download(archiveFile.id);
      const result = body ? await measure(body) : null;
      if (
        !result ||
        result.md5 !== archiveFile.md5 ||
        result.size !== archiveFile.size
      ) {
        names.push(archiveFile.name);
        store.put(
          "archive",
          archiveFile.project,
          archiveFile.slot,
          archiveFile.key,
          { ...archiveFile, dirty: true },
        );
        if (db.projectRepo(archiveFile.project)?.repo_id === archiveFile.repo)
          queue(
            archiveFile.project,
            archiveFile.slot,
            archiveFile.sha,
            archiveFile.protected ? "protected" : "archive",
          );
      }
    }
    for (const file of store
      .entries("file", null, null)
      .filter((file) => file.generation === row.generation)) {
      context(row);
      const metadata = await session.metadata(file.id);
      if (
        metadata &&
        !metadata.trashed &&
        metadata.parents?.includes(file.parent) &&
        metadata.md5Checksum === file.md5 &&
        Number(metadata.size) === file.size
      )
        continue;
      names.push(file.key);
      store.put("file", file.project, file.slot, file.key, {
        ...file,
        dirty: true,
      });
      const branch = store.get("branch", file.project, file.slot);
      if (
        branch &&
        !store.hasJob(syncKey(file.project, file.slot)) &&
        db.projectRepo(file.project)?.repo_id === branch.repo
      )
        queue(file.project, file.slot, branch.sha);
    }
    saveStatus({
      verified: {
        at: now(),
        count: names.length,
        names: names.slice(0, 100),
        archive: Boolean(archiveFile),
      },
    });
  }

  async function step() {
    const row = store.auth();
    if (!row || row.reconnect || !drive.configured) return;
    const job = store.next(now());
    if (!job) return;
    try {
      if (job.kind === "verify") await verify(row);
      else if (job.kind === "scan") await enqueueAll();
      else await sync(job, row);
      store.done(job);
      store.remove("failure", job.project, job.slot, job.key);
    } catch (error) {
      if (stopped) return;
      const previous = store.get("failure", job.project, job.slot, job.key);
      store.put("failure", job.project, job.slot, job.key, {
        error: describe(error),
        failedSince: previous?.failedSince ?? now(),
        at: now(),
      });
      const delay =
        error?.code === "storage"
          ? 60
          : retries[Math.min(job.attempt, retries.length - 1)];
      store.retry(job, now() + delay * 60000);
    }
  }
  async function enqueueAll() {
    for (const repo of db.linkedRepos()) {
      if (stopped) return;
      enqueue(repo.project_id, 0, await app.defaultTip(repo));
      for (const member of db.list().filter((item) => item.active)) {
        if (stopped) return;
        const sha = await app.tip(repo, member.slot);
        if (sha) enqueue(repo.project_id, member.slot, sha);
      }
    }
  }
  function runOnce() {
    if (!running && !stopped)
      running = step().finally(() => {
        running = undefined;
      });
    return running;
  }
  return {
    enqueue,
    enqueueAll,
    runOnce,
    requestAll() {
      store.enqueue({
        key: "scan",
        project: 0,
        slot: 0,
        repo: 0,
        sha: randomUUID(),
        kind: "scan",
        created: now(),
        revision: randomUUID(),
      });
    },
    requestVerification() {
      store.enqueue({
        key: "verify",
        project: 0,
        slot: 0,
        repo: 0,
        sha: randomUUID(),
        kind: "verify",
        created: now(),
        revision: randomUUID(),
      });
    },
    schedule() {
      timer ??= setInterval(() => {
        void runOnce()?.catch(() => {});
      }, 5000).unref();
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      drive.cancel?.(store.auth()?.generation);
      await running?.catch(() => {});
    },
    projectTime(project) {
      return store.get("project", project, 0)?.at ?? null;
    },
    panel() {
      const row = store.auth(),
        current = status(),
        root = store.get("folder", 0, 0, "root");
      const failures = store
        .entries("failure", null, null)
        .sort((a, b) => b.at - a.at);
      const latest = failures[0];
      const skipped = store
        .entries("branch", null, null)
        .filter((item) => item.generation === row?.generation)
        .reduce((total, item) => total + item.skipped, 0);
      const verification = current.verified;
      return (
        "<section><h2>Google Drive yedeği</h2><p>" +
        (row?.reconnect
          ? "Drive bağlantısı yenilenmeli"
          : row
            ? "Bağlı"
            : "Bağlı değil") +
        "</p><p>Son başarılı yedek · " +
        esc(readableTime(current.at)) +
        " · Bekleyen iş · " +
        store.pending() +
        " · Atlanan bağ veya alt modül · " +
        skipped +
        "</p>" +
        (latest
          ? '<p role="alert">' +
            (failures.some((item) => now() - item.failedSince >= day)
              ? "En az bir yedek işi 24 saattir başarısız. "
              : "") +
            esc(latest.error) +
            "</p>"
          : "") +
        (row && root?.generation === row.generation
          ? '<p><a href="https://drive.google.com/drive/folders/' +
            encodeURIComponent(root.id) +
            '">Drive yedek klasörü</a></p>'
          : "") +
        (verification
          ? "<p>Son doğrulama · " +
            esc(readableTime(verification.at)) +
            " · Eksik veya değişmiş dosya · " +
            verification.count +
            (verification.archive ? "" : " · Doğrulanacak geçmiş ZIP’i yok.") +
            "</p>" +
            (verification.names.length
              ? "<ul>" +
                verification.names
                  .map((name) => "<li>" + esc(name) + "</li>")
                  .join("") +
                "</ul>"
              : "")
          : "") +
        (drive.configured
          ? '<p><a href="/hesap/drive/bagla">Drive bağlantısı kur</a></p>'
          : "<p>Google Drive yapılandırılmamış.</p>") +
        (row
          ? '<form method="post" action="/hesap/drive"><button name="op" value="now">Şimdi yedekle</button> <button name="op" value="verify">Yedeği doğrula</button> <button name="op" value="disconnect">Bağlantıyı kes</button></form>'
          : "") +
        "</section>"
      );
    },
  };
}
