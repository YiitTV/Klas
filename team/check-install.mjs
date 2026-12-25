import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deployment } from "./setup.mjs";
import {
  githubId,
  installDeployment,
  priorInstall,
  summary,
  validateInstall,
} from "./kur.mjs";
import { snapshot } from "./veri-yedek.mjs";
import { modelGateway } from "./llm.mjs";

test("wizard preserves existing keys and volume bindings, adds only new members and hides secrets", () => {
  const previous = deployment("klas.example.org", 2, {}).compose;
  previous.name = "existing-klas";
  previous.volumes.existing = { external: true };
  previous.services.accounts.volumes[0] = "existing:/data";
  const old = priorInstall(previous);
  const settings = {
    KLAS_GITHUB_CLIENT_ID: "example-client",
    KLAS_GITHUB_APP_ID: "42",
    KLAS_ADMIN_GITHUB_ID: "123",
    KLAS_GOOGLE_CLIENT_ID: "example-google",
    KLAS_GITHUB_CLIENT_SECRET: "must-never-appear",
  };
  const secretPaths = {
    githubSecret: "/private/github",
    appKey: "/private/app",
    modelKey: "/private/model",
    googleSecret: "/private/google",
  };
  const input = {
    domain: old.domain,
    count: 3,
    limits: { memoryMiB: 4096, cpus: 3, pids: 400 },
    previous,
    settings,
    secretPaths,
  };
  const result = installDeployment(input);
  const updated = priorInstall(result.compose);
  assert.deepEqual(updated.keys.slice(0, 2), old.keys);
  assert.notEqual(updated.keys[2], old.keys[0]);
  assert.equal(result.compose.name, "existing-klas");
  assert.ok(
    result.compose.services.accounts.volumes.includes("existing:/data"),
  );
  assert.equal(result.compose.volumes.existing.external, true);
  assert.equal(result.compose.services.agent3.mem_limit, "4096m");
  assert.equal(result.compose.services.agent3.cpus, 3);
  assert.equal(result.compose.services.agent3.pids_limit, 400);
  assert.equal(
    result.compose.services.agent3.environment.KLAS_GITHUB_CLIENT_SECRET,
    undefined,
  );
  assert.equal(result.compose.services.agent3.secrets, undefined);
  assert.equal(
    result.compose.services.accounts.environment.KLAS_GITHUB_CLIENT_SECRET_FILE,
    "/run/secrets/klas_github_login",
  );
  assert.equal(
    result.compose.services.accounts.environment.KLAS_BOT_KEY_FILE,
    "/run/secrets/klas_model_key",
  );
  assert.ok(!JSON.stringify(result).includes("must-never-appear"));
  const displayed = summary({ ...input, google: true });
  assert.match(displayed, /admin.klas.example.org/);
  for (const value of [
    ...old.keys,
    ...Object.values(secretPaths),
    settings.KLAS_GITHUB_CLIENT_SECRET,
  ])
    assert.ok(!displayed.includes(value));
  assert.throws(() => installDeployment({ ...input, count: 1 }), /azaltılamaz/);
  assert.throws(
    () => validateInstall("http://invalid.example.org", 1),
    /alan adı/,
  );
  assert.throws(() => validateInstall("klas.example.org", 6), /1 ile 5/);
  assert.equal(
    priorInstall(
      installDeployment({ ...input, previous: result.compose }).compose,
    ).keys[2],
    updated.keys[2],
  );
});

test("wizard resolves only a verified GitHub user ID", async () => {
  const id = await githubId("example-user", async (url, options) => {
    assert.equal(url, "https://api.github.com/users/example-user");
    assert.equal(options.redirect, "error");
    return Response.json({ type: "User", id: 23, login: "example-user" });
  });
  assert.equal(id, "23");
  await assert.rejects(
    githubId("../x", () => assert.fail()),
    /geçersiz/,
  );
  await assert.rejects(
    githubId("bot", async () => Response.json({ type: "Bot", id: 12 })),
    /alınamadı/,
  );
});

test("Compose defaults limit agents and health is served internally without service details", async (t) => {
  const { compose, caddy } = deployment("klas.example.org", 2, {});
  const { agent1, agent2, accounts } = compose.services;
  assert.equal(agent1.mem_limit, "2048m");
  assert.equal(agent1.cpus, 2);
  assert.equal(agent1.pids_limit, 512);
  assert.equal(agent1.restart, "unless-stopped");
  assert.deepEqual(agent1.logging, {
    driver: "json-file",
    options: { "max-size": "10m", "max-file": "3" },
  });
  assert.match(agent1.healthcheck.test.at(-1), /server_info/);
  assert.match(accounts.healthcheck.test.at(-1), /8090\/saglik/);
  assert.ok(
    !agent1.networks.some((network) => agent2.networks.includes(network)),
  );
  assert.equal(accounts.ports, undefined);
  assert.match(caddy, /respond \/saglik 404/);
  let ready = true;
  const server = modelGateway({ db: {}, keys: [], health: async () => ready });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port + "/saglik";
  const healthy = await fetch(url);
  assert.equal(healthy.status, 200);
  assert.equal(await healthy.text(), "Hazır\n");
  ready = false;
  const failed = await fetch(url);
  assert.equal(failed.status, 503);
  assert.equal(await failed.text(), "Hazır değil\n");
});

test("SQLite backup captures committed WAL data and keeps exactly 14 completed snapshots", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "klas-data-backup-"));
  const data = join(dir, "data"),
    copies = join(dir, "copies");
  mkdirSync(data);
  const source = join(data, "klas.sqlite");
  const db = new DatabaseSync(source);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE sample(value INTEGER) STRICT;",
  );
  const insert = db.prepare("INSERT INTO sample VALUES(?)");
  const time = Date.UTC(2026, 11, 25);
  let last;
  for (let i = 0; i < 16; i++) {
    insert.run(i);
    last = await snapshot(source, copies, () => time + i * 1000);
  }
  const restored = new DatabaseSync(last, { readOnly: true });
  try {
    assert.equal(
      restored.prepare("SELECT count(*) AS count FROM sample").get().count,
      16,
    );
  } finally {
    restored.close();
  }
  assert.equal(
    readdirSync(copies).filter((name) => name.endsWith(".sqlite")).length,
    14,
  );
  if (process.platform !== "win32")
    assert.equal(statSync(last).mode & 0o777, 0o600);
  await assert.rejects(snapshot(source, data), /dışında/);
  writeFileSync(join(copies, "drive.key"), "fixture");
  await assert.rejects(snapshot(source, copies), /aynı yerde/);
});
