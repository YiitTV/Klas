import { backup, DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const pattern = /^klas-\d{8}T\d{9}Z-[a-f0-9]{12}\.sqlite$/;
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return (
    !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
  );
};

export function pruneBackups(dir) {
  const snapshots = readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && pattern.test(item.name))
    .map((item) => item.name)
    .sort()
    .reverse();
  for (const name of snapshots.slice(14)) unlinkSync(join(dir, name));
}

export async function snapshot(source, destination, now = Date.now) {
  const dbPath = realpathSync(source);
  const parent = dirname(dbPath);
  const requested = resolve(destination);
  if (inside(parent, requested))
    throw Error("SQLite yedeği için veri klasörünün dışında bir hedef seçin.");
  mkdirSync(requested, { recursive: true, mode: 0o700 });
  const dir = realpathSync(requested);
  if (inside(parent, dir) || readdirSync(dir).includes("drive.key"))
    throw Error(
      "SQLite yedeğini veritabanı veya Drive anahtarı ile aynı yerde saklamayın.",
    );

  const staging = mkdtempSync(join(dir, ".klas-yedek-"));
  const temp = join(staging, "snapshot.sqlite");
  const stamp = new Date(now()).toISOString().replace(/[^\dTZ]/g, "");
  const out = join(
    dir,
    "klas-" + stamp + "-" + randomBytes(6).toString("hex") + ".sqlite",
  );
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout=5000");
    await backup(db, temp, { rate: 128 });
    const check = new DatabaseSync(temp);
    try {
      check.exec("PRAGMA journal_mode=DELETE");
      const rows = check.prepare("PRAGMA quick_check").all();
      if (rows.length !== 1 || rows[0].quick_check !== "ok")
        throw Error("SQLite yedeği bütünlük denetiminden geçmedi.");
    } finally {
      check.close();
    }
    chmodSync(temp, 0o600);
    renameSync(temp, out);
    pruneBackups(dir);
    return out;
  } finally {
    db?.close();
    for (const entry of readdirSync(staging)) unlinkSync(join(staging, entry));
    rmdirSync(staging);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const destination = process.argv[2];
  if (!destination || process.argv.length !== 3) {
    console.error("Kullanım: node team/veri-yedek.mjs <ayrı-yedek-klasörü>");
    process.exitCode = 1;
  } else {
    try {
      const file = await snapshot(
        join(process.env.KLAS_DATA || "/data", "klas.sqlite"),
        destination,
      );
      console.log("SQLite yedeği hazır · " + file);
    } catch (error) {
      console.error(
        error?.message?.startsWith("SQLite yedeği")
          ? error.message
          : "Yedek alınamadı. Veritabanı yolunu, yazma izinlerini ve boş alanı kontrol edin.",
      );
      process.exitCode = 1;
    }
  }
}
