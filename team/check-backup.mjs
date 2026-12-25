import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accounts } from "./accounts.mjs";
import { backupService, trimArchives } from "./backup.mjs";
import { driveClient, driveScope } from "./google-drive.mjs";
import { githubApp } from "./github-app.mjs";
import { localDriveRedirect } from "./local.mjs";

const first = "a".repeat(40),
  second = "b".repeat(40),
  blobA = "c".repeat(40),
  blobB = "d".repeat(40);
const clock = Date.UTC(2026, 11, 25);
const callback = "http://localhost:8080/hesap/drive/donus";
const env = {
  KLAS_GOOGLE_CLIENT_ID: "fake-client",
  KLAS_GOOGLE_CLIENT_SECRET: "fake-secret",
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "klas-backup-test-"));
  const file = join(dir, "klas.sqlite");
  let now = clock;
  let db = accounts(file, 1, () => now, {});
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const reopen = () => {
    db.close();
    db = accounts(file, 1, () => now, {});
    return db;
  };
  return {
    db,
    dir,
    file,
    reopen,
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}
const webStream = (text) => new Response(text).body;

test("Drive resumable upload updates the original ID and streams the measured bytes", async (t) => {
  const { db, dir, now } = fixture(t);
  const path = join(dir, "sample");
  writeFileSync(path, "zip data");
  const calls = [];
  const drive = driveClient({
    env,
    dir,
    store: db.backups,
    now,
    request: async (url, options) => {
      const target = new URL(url);
      if (target.hostname === "oauth2.googleapis.com")
        return Response.json({
          scope: driveScope,
          refresh_token: "refresh",
          access_token: "access",
          expires_in: 3600,
        });
      calls.push([target.pathname, options.method]);
      assert.equal(options.headers.Authorization, "Bearer access");
      if (options.method === "PATCH")
        return new Response(null, {
          headers: {
            Location:
              "https://www.googleapis.com/upload/drive/v3/files?upload_id=mock",
          },
        });
      const digest = createHash("md5");
      let size = 0;
      for await (const chunk of options.body) {
        digest.update(chunk);
        size += chunk.length;
      }
      assert.equal(options.headers["Content-Length"], String(size));
      return Response.json({
        id: "existing-file",
        size: String(size),
        md5Checksum: digest.digest("hex"),
      });
    },
  });
  await drive.connect("code", "verifier", callback);
  const upload = await drive
    .session(db.backups.auth().generation)
    .upload(
      "parent",
      "backup.zip",
      "marker",
      { path, size: 8 },
      "existing-file",
    );
  assert.deepEqual(calls, [
    ["/upload/drive/v3/files/existing-file", "PATCH"],
    ["/upload/drive/v3/files", "PUT"],
  ]);
  assert.equal(upload.id, "existing-file");
  assert.equal(
    upload.md5Checksum,
    createHash("md5").update("zip data").digest("hex"),
  );
});

test("Drive OAuth requests only drive.file, encrypts credentials and reports quota and invalid_grant safely", async (t) => {
  const { db, dir, file, now, advance } = fixture(t);
  let scope = "other",
    expired = false,
    fault = "storageQuotaExceeded",
    revoked = false;
  const drive = driveClient({
    env,
    dir,
    store: db.backups,
    now,
    request: async (url, options) => {
      if (String(url).endsWith("/revoke")) {
        assert.equal(options.body.get("token"), "private-refresh-mock");
        revoked = true;
        return new Response(null, { status: 200 });
      }
      if (String(url).endsWith("/token")) {
        if (expired)
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (options.body.get("grant_type") === "authorization_code") {
          assert.equal(options.body.get("code_verifier"), "verifier");
          assert.equal(options.body.get("redirect_uri"), callback);
        }
        return Response.json({
          scope,
          refresh_token: "private-refresh-mock",
          access_token: "private-access-mock",
          expires_in: 3600,
        });
      }
      assert.equal(options.headers.Authorization, "Bearer private-access-mock");
      return Response.json(
        {
          error: {
            message: "private-refresh-mock",
            errors: [{ reason: fault }],
          },
        },
        { status: 403 },
      );
    },
  });
  const url = new URL(drive.authorize("nonce", "challenge", callback));
  assert.equal(url.searchParams.get("scope"), driveScope);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  await assert.rejects(
    drive.connect("code", "verifier", callback),
    /drive.file/,
  );
  assert.equal(db.backups.auth(), undefined);
  scope = driveScope;
  await drive.connect("code", "verifier", callback);
  const row = db.backups.auth();
  assert.ok(readdirSync(dir).includes("drive.key"));
  assert.equal(readFileSync(join(dir, "drive.key")).length, 32);
  assert.doesNotMatch(
    JSON.stringify(row) + readFileSync(file).toString(),
    /private-refresh-mock|private-access-mock|fake-secret/,
  );
  await assert.rejects(drive.session(row.generation).metadata("file"), {
    message: "Google Drive dolu",
    code: "storage",
  });
  fault = "userRateLimitExceeded";
  await assert.rejects(drive.session(row.generation).metadata("file"), {
    code: "rate",
  });
  advance(3600001);
  expired = true;
  await assert.rejects(drive.session(row.generation).metadata("file"), {
    code: "reconnect",
  });
  assert.equal(db.backups.auth().reconnect, 1);
  await drive.disconnect();
  assert.ok(revoked);
  assert.equal(db.backups.auth(), undefined);
});

test("backup resumes the latest queued SHA, updates a Drive file in place and trashes deleted paths", async (t) => {
  const { db, reopen, now, advance } = fixture(t);
  const project = db.update(0, {
    op: "new",
    name: "Demo / Proje",
    goal: "Yedek",
  });
  db.connectRepo(project, {
    repo_id: 99,
    full_name: "org/private",
    default_branch: "main",
  });
  db.backups.connect("generation", "sealed");
  let stage = 0,
    invalid = true,
    downloads = [],
    uploaded = [],
    trashed = [];
  const contents = new Map(),
    objects = new Map(),
    folders = new Map();
  const app = {
    tree: async (_repo, sha) => {
      assert.equal(sha, second);
      const file = (path, id) => ({
        type: "blob",
        mode: "100644",
        path,
        sha: id,
      });
      return stage === 0
        ? [
            file("same.txt", blobA),
            file("changed.txt", blobA),
            file("deleted.txt", blobB),
          ]
        : [
            file("same.txt", blobA),
            file("changed.txt", blobB),
            { type: "blob", mode: "120000", path: "link", sha: blobA },
          ];
    },
    backupContent: async (_repo, sha, archive) => {
      if (!archive) downloads.push(sha);
      return webStream(archive ? "archive" : "blob " + sha);
    },
  };
  const drive = {
    configured: true,
    session: () => ({
      metadata: async (file) => objects.get(file) || null,
      folder: async (parent, name, marker) => {
        if (!folders.has(marker)) {
          const id = "folder" + folders.size;
          const row = {
            id,
            parents: [parent],
            name,
            mimeType: "application/vnd.google-apps.folder",
          };
          folders.set(marker, row);
          objects.set(id, row);
        }
        return folders.get(marker);
      },
      upload: async (parent, name, _marker, data, id) => {
        const file = id || "file" + objects.size;
        const row = {
          id: file,
          parents: [parent],
          name,
          size: String(data.size),
          md5Checksum: invalid ? "bad-md5" : data.md5,
        };
        invalid = false;
        uploaded.push({ name, id: file, parent });
        objects.set(file, row);
        contents.set(file, readFileSync(data.path, "utf8"));
        return row;
      },
      trash: async (file) => {
        trashed.push(file);
        objects.delete(file);
      },
      download: async (file) =>
        contents.has(file) ? webStream(contents.get(file)) : null,
    }),
  };
  const initial = backupService({ db, app, drive, now });
  initial.enqueue(project, 0, first);
  initial.enqueue(project, 0, second);
  assert.equal(db.backups.pending(), 1);
  await initial.close();
  const restarted = reopen();
  const worker = backupService({ db: restarted, app, drive, now });
  t.after(() => worker.close());
  await worker.runOnce();
  assert.equal(restarted.backups.pending(), 1);
  assert.match(worker.panel(), /MD5/);
  advance(60001);
  await worker.runOnce();
  assert.equal(restarted.backups.pending(), 0);
  const prior = restarted.backups.get("file", project, 0, "changed.txt");
  const old = restarted.backups.get("file", project, 0, "deleted.txt");
  stage = 1;
  downloads = [];
  uploaded = [];
  worker.enqueue(project, 0, second);
  await worker.runOnce();
  assert.deepEqual(downloads, [blobB]);
  assert.deepEqual(
    uploaded.map((item) => item.id),
    [prior.id],
  );
  assert.deepEqual(trashed, [old.id]);
  assert.match(worker.panel(), /Atlanan bağ veya alt modül · 1/);
  objects.get(prior.id).md5Checksum = "changed-in-drive";
  worker.requestVerification();
  await worker.runOnce();
  assert.match(worker.panel(), /Eksik veya değişmiş dosya · 1/);
  assert.equal(restarted.backups.pending(), 1);
  await worker.runOnce();
  assert.match(objects.get(prior.id).md5Checksum, /^[a-f\d]{32}$/);
});

test("GitHub backup rejects truncated trees and non-codeload redirects and strips codeload auth", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let redirect = "https://elsewhere.invalid/zip";
  const urls = [];
  const app = githubApp(
    { KLAS_GITHUB_APP_ID: "12", KLAS_GITHUB_PRIVATE_KEY_FILE: "fake.pem" },
    async (url, options) => {
      const address = String(url);
      urls.push({ address, options });
      if (address.endsWith("/installation")) return Response.json({ id: 2 });
      if (address.endsWith("/access_tokens"))
        return Response.json({
          token: "install-secret",
          expires_at: new Date(clock + 3600000).toISOString(),
        });
      if (address.includes("/git/commits/"))
        return Response.json({ tree: { sha: blobA } });
      if (address.includes("/git/trees/"))
        return Response.json({ truncated: true, tree: [] });
      if (address.includes("/zipball/"))
        return new Response(null, {
          status: 302,
          headers: { Location: redirect },
        });
      return new Response("archive");
    },
    () => clock,
    () => privateKey,
  );
  const repo = { repo_id: 99, full_name: "org/private" };
  await assert.rejects(app.tree(repo, first), /tam alınamadı/);
  await assert.rejects(app.backupContent(repo, first, true), /güvenli biçimde/);
  assert.ok(!urls.some((call) => call.address.includes("elsewhere")));
  redirect = "https://codeload.github.com/org/private/zip/mock";
  const body = await app.backupContent(repo, first, true);
  assert.equal(await new Response(body).text(), "archive");
  assert.equal(urls.at(-1).options.headers, undefined);
  assert.equal(urls.at(-1).options.redirect, "error");
});

test("retention keeps recent, newest daily and weekly archives plus protected ZIPs", () => {
  const day = 86400000;
  const entry = (key, age, protectedZip = false) => ({
    key,
    at: clock - age,
    protected: protectedZip,
  });
  const removed = trimArchives(
    [
      entry("today", day),
      entry("today2", day + 1000),
      entry("daily-new", 8 * day),
      entry("daily-old", 8 * day + 1000),
      entry("protected", 8 * day + 2000, true),
      entry("weekly-new", 99 * day),
      entry("weekly-old", 99 * day + 1000),
    ],
    clock,
  );
  assert.deepEqual(
    removed.map((item) => item.key),
    ["daily-old", "weekly-old"],
  );
});

test("localhost callback relays only a well-formed Drive return to the admin host", () => {
  assert.equal(localDriveRedirect("GET", "/hesap", "localhost:8080"), null);
  assert.equal(
    localDriveRedirect("POST", "/hesap/drive/donus?code=x", "localhost:8080"),
    null,
  );
  const state = "a".repeat(43);
  const target = new URL(
    localDriveRedirect(
      "GET",
      "/hesap/drive/donus?state=" +
        state +
        "&code=a%26b&redirect=https://elsewhere.invalid",
      "localhost:8080",
    ),
  );
  assert.equal(target.origin, "http://admin.localhost:8080");
  assert.equal(target.pathname, "/hesap/drive/donus");
  assert.deepEqual(
    [...target.searchParams],
    [
      ["state", state],
      ["code", "a&b"],
    ],
  );
});
