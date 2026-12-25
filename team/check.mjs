import { test } from "node:test";
import "./check-backup.mjs";
import "./check-install.mjs";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { modelClient, nvidiaEndpoint, nvidiaModel } from "./model.mjs";
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { agentEnvironment, startLocal } from "./local.mjs";
import { once } from "node:events";
import { accounts, lifetime } from "./accounts.mjs";
import { gateway } from "./server.mjs";
import { deployment } from "./setup.mjs";
import { github } from "./github.mjs";
import { appJwt, githubApp } from "./github-app.mjs";
import { gitGateway, gitPassword, inspectPush } from "./git-gateway.mjs";
import { projectService } from "./projects.mjs";
import { workspaceCommand } from "./workspace.mjs";
import { projectJournal } from "./project-log.mjs";

test("GitHub App signs bounded grants, renews repo-scoped tokens and rejects public repos", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  let now = Date.UTC(2026, 11, 25);
  const [header, payload, signature] = appJwt("42", privateKey, now).split(".");
  assert.ok(
    verify(
      "RSA-SHA256",
      Buffer.from(header + "." + payload),
      publicKey,
      Buffer.from(signature, "base64url"),
    ),
  );
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.iss, "42");
  assert.equal(claims.exp - claims.iat, 540);
  let minted = 0;
  let isPrivate = true;
  const app = githubApp(
    { KLAS_GITHUB_APP_ID: "42", KLAS_GITHUB_PRIVATE_KEY_FILE: "mock.pem" },
    async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      assert.match(
        options.headers["X-GitHub-Api-Version"],
        /^\d{4}-\d{2}-\d{2}$/,
      );
      if (url.endsWith("/installation")) return Response.json({ id: 8 });
      if (url.endsWith("/access_tokens")) {
        assert.deepEqual(JSON.parse(options.body), {
          repository_ids: [99],
          permissions: {
            contents: "write",
            pull_requests: "write",
            metadata: "read",
          },
        });
        return Response.json({
          token: "mock_installation_" + ++minted,
          expires_at: new Date(now + 3600000).toISOString(),
        });
      }
      return Response.json({
        id: 99,
        full_name: "org/private",
        private: isPrivate,
        visibility: isPrivate ? "private" : "public",
        default_branch: "main",
      });
    },
    () => now,
    () => privateKey,
  );
  const repo = { repo_id: 99, full_name: "org/private" };
  assert.equal((await app.verify(repo)).default_branch, "main");
  assert.equal(await app.token(repo), "mock_installation_1");
  now += 55 * 60000;
  assert.equal(await app.token(repo), "mock_installation_2");
  isPrivate = false;
  await assert.rejects(app.verify(repo), /gizli/);
});

const zeroGit = "0".repeat(40),
  nextGit = "a".repeat(40);
function pushPacket(
  ref = "refs/heads/klas/u1",
  to = nextGit,
  capabilities = "report-status",
  end = "0000PACK",
) {
  const contents = Buffer.from(
    zeroGit + " " + to + " " + ref + "\0" + capabilities + "\n",
  );
  return Buffer.concat([
    Buffer.from((contents.length + 4).toString(16).padStart(4, "0")),
    contents,
    Buffer.from(end),
  ]);
}
test("Git receive-pack validates split pkt-lines without changing bytes", async () => {
  async function* bytes(packet) {
    for (const byte of packet) yield Buffer.from([byte]);
  }
  const packet = pushPacket();
  const iterator = bytes(packet);
  const result = await inspectPush(iterator, 1);
  const tail = [];
  for await (const chunk of iterator) tail.push(chunk);
  assert.deepEqual(Buffer.concat([...result.buffered, ...tail]), packet);
  assert.equal(result.old, zeroGit);
  for (const invalid of [
    pushPacket("refs/heads/main"),
    pushPacket("refs/heads/klas/u2"),
    pushPacket(undefined, zeroGit),
    pushPacket(undefined, undefined, "report-status push-options"),
    pushPacket(undefined, undefined, "push-cert=nonce"),
    pushPacket(undefined, undefined, undefined, "0010not-a-flush"),
    Buffer.from("xxxxmalformed"),
  ])
    await assert.rejects(inspectPush(bytes(invalid), 1));
});

test("Git gateway checks credentials before probing and compresses only fetch negotiation", async (t) => {
  let enabled = true;
  const repo = {
    project_id: 1,
    repo_id: 99,
    full_name: "org/private",
    default_branch: "main",
  };
  const secret = "mock_installation_secret";
  const received = [];
  const db = {
    modelAllowed: () => enabled,
    projectRepo: (id) => (id === 1 ? repo : null),
  };
  const app = {
    configured: true,
    token: async () => secret,
    verify: async () => repo,
    tip: async () => null,
  };
  const server = createServer(
    gitGateway({
      db,
      keys: ["agent-key"],
      app,
      request: async (url, options) => {
        const chunks = [];
        if (options.body)
          for await (const chunk of options.body) chunks.push(chunk);
        received.push({
          url,
          body: Buffer.concat(chunks),
          auth: options.headers.Authorization,
          encoding: options.headers["Content-Encoding"],
        });
        return new Response("0000", { headers: { "X-Leak": secret } });
      },
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const basic = (password) =>
    "Basic " + Buffer.from("klas:" + password).toString("base64");
  const call = (
    id = 1,
    {
      auth = basic(gitPassword("agent-key")),
      encoding,
      service = "git-receive-pack",
      body = pushPacket(),
    } = {},
  ) =>
    fetch(
      "http://127.0.0.1:" +
        server.address().port +
        "/git/" +
        id +
        ".git/" +
        service,
      {
        method: "POST",
        body,
        headers: {
          Authorization: auth,
          "Content-Type": "application/x-" + service + "-request",
          ...(encoding ? { "Content-Encoding": encoding } : {}),
        },
      },
    );
  assert.equal((await call(1, { auth: basic("0".repeat(64)) })).status, 401);
  enabled = false;
  assert.equal((await call()).status, 403);
  enabled = true;
  assert.equal((await call(2)).status, 404);
  assert.equal((await call(1, { encoding: "gzip" })).status, 415);
  assert.equal(
    (await call(1, { body: "0000", auth: basic("0".repeat(64)) })).status,
    401,
  );
  const probe = await call(1, { body: "0000" });
  assert.equal(probe.status, 200);
  assert.equal(await probe.text(), "");
  assert.equal(received.length, 0);
  const accepted = await call();
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get("X-Leak"), null);
  assert.equal(await accepted.text(), "0000");
  assert.equal(received.length, 1);
  assert.equal(
    received[0].url,
    "https://github.com/org/private.git/git-receive-pack",
  );
  assert.ok(
    Buffer.from(received[0].auth.split(" ")[1], "base64")
      .toString()
      .endsWith(secret),
  );
  assert.deepEqual(received[0].body, pushPacket());
  const compressed = gzipSync("0000");
  const upload = await call(1, {
    service: "git-upload-pack",
    encoding: "gzip",
    body: compressed,
  });
  assert.equal(upload.status, 200);
  await upload.text();
  assert.equal(received[1].encoding, "gzip");
  assert.deepEqual(received[1].body, compressed);
});

test("workspace commands exclude credential literals and skip secret or oversized files", async (t) => {
  const python = process.platform === "win32" ? "python" : "python3";
  try {
    execFileSync(python, ["--version"]);
  } catch {
    t.skip("Python is required to inspect the workspace helper");
    return;
  }
  let source;
  await workspaceCommand({
    agentUrl: "http://agent1:8000",
    key: "agent-key",
    project: 1,
    slot: 1,
    local: false,
    repo: {
      repo_id: 99,
      default_branch: "main",
      name: "' ; touch INJECTION #",
    },
    user: { github_id: 42, login: "ada" },
    base: "http://accounts:8090",
    op: "save",
    time: Date.now(),
    request: async (url, options) => {
      assert.equal(url.pathname, "/api/bash/execute_bash_command");
      const { command } = JSON.parse(options.body);
      assert.doesNotMatch(
        command,
        /agent-key|mock_installation_secret|INJECTION/,
      );
      source = command.split("\n").slice(1, -1).join("\n");
      return Response.json({ exit_code: 0, stdout: '{"skipped":[]}' });
    },
  });
  const probe =
    source.slice(0, source.lastIndexOf("try:\n    result=run()")) +
    `
with tempfile.TemporaryDirectory() as directory:
    parent = Path(directory)
    big = parent / "big.dat"
    with big.open("wb") as file:
        file.truncate(50 * 1024 * 1024 + 1)
    for name in (".env.local", "nested/private.PEM", "id_rsa", "credentials-prod.json", "token.key", "big.dat"):
        assert hidden(name, parent / name), name
    assert not hidden("README.md", parent / "README.md")
`;
  execFileSync(python, ["-c", probe]);
});

test("real Git restores a previous tree and can restore the saved checkpoint without a network", async (t) => {
  const python = process.platform === "win32" ? "python" : "python3";
  try {
    execFileSync(python, ["--version"]);
  } catch {
    t.skip("Python is required for the workspace integration test");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "klas-restore-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workspace = join(dir, "klas-projeler", "proje-1");
  const remote = join(dir, "git", "1.git");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(dir, "git"));
  const offlineEnv = {
    ...process.env,
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_GLOBAL: join(dir, "no-global-config"),
    GIT_CONFIG_SYSTEM: join(dir, "no-system-config"),
    GIT_CONFIG_COUNT: "0",
  };
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: workspace,
      encoding: "utf8",
      env: offlineEnv,
    }).trim();
  git("init", "-b", "klas/u1");
  git("init", "--bare", remote);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "klas.repoId", "99");
  const write = (file, text) => writeFileSync(join(workspace, file), text);
  write("story.txt", "before");
  write(".env", "fixture old");
  git("add", ".");
  git("commit", "-m", "before");
  const target = git("rev-parse", "HEAD");
  const foreign = git(
    "commit-tree",
    git("rev-parse", "HEAD^{tree}"),
    "-m",
    "unrelated",
  );
  write(".env", "fixture newer tracked");
  git("add", ".env");
  git("commit", "-m", "update fixture secret");
  git("push", remote, "HEAD:refs/heads/klas/u1");
  git("config", "klas.savedHead", git("rev-parse", "HEAD"));
  write("story.txt", "uncommitted");
  write("new.txt", "also uncommitted");
  write(".env", "fixture must stay");
  write("credentials-private.json", "fixture never tracked");
  const run = (op, sha) =>
    workspaceCommand({
      agentUrl: "http://agent1:8000",
      key: "agent-key",
      project: 1,
      slot: 1,
      local: true,
      repo: { repo_id: 99, default_branch: "main" },
      user: { github_id: 42, login: "ada" },
      base: pathToFileURL(dir).href,
      op,
      sha,
      note: "Gerekçe $(false)",
      time: Date.now(),
      request: async (_url, options) => {
        const { command } = JSON.parse(options.body);
        const source = command
          .split("\n")
          .slice(1, -1)
          .join("\n")
          .replaceAll("Path.home()", "Path(" + JSON.stringify(dir) + ")");
        const stdout = execFileSync(python, ["-c", source], {
          encoding: "utf8",
          env: { ...offlineEnv, OH_SESSION_API_KEYS_0: "agent-key" },
        });
        return Response.json({ exit_code: 0, stdout });
      },
    });
  await assert.rejects(run("restore", foreign), /dal geçmişinde/);
  const result = await run("restore", target);
  assert.equal(result.saved, true);
  assert.equal(result.checkpoint.saved, true);
  assert.equal(git("rev-parse", "HEAD^"), result.checkpoint.sha);
  assert.match(
    git("show", "-s", "--format=%B", result.checkpoint.sha),
    /Gerekçe \$\(false\)/,
  );
  assert.equal(git("show", "HEAD:story.txt"), "before");
  assert.equal(
    readFileSync(join(workspace, "new.txt"), "utf8"),
    "also uncommitted",
  );
  assert.equal(
    readFileSync(join(workspace, ".env"), "utf8"),
    "fixture must stay",
  );
  assert.equal(git("show", "HEAD:.env"), "fixture newer tracked");
  assert.equal(
    readFileSync(join(workspace, "credentials-private.json"), "utf8"),
    "fixture never tracked",
  );
  const undo = await run("restore", result.checkpoint.sha);
  assert.equal(undo.saved, true);
  assert.equal(git("show", "HEAD:story.txt"), "uncommitted");
  const history = (await run("history")).history;
  assert.equal(history[0].sha, undo.sha);
  assert.equal(history[0].author, "ada");
  unlinkSync(join(workspace, "credentials-private.json"));
  write(".env", "fixture newer tracked");
  const teammate = join(dir, "teammate");
  git("worktree", "add", "-b", "main", teammate, target);
  writeFileSync(join(teammate, "teammate.txt"), "upstream change");
  git("-C", teammate, "add", "teammate.txt");
  git("-C", teammate, "commit", "-m", "teammate change");
  git("-C", teammate, "push", remote, "HEAD:refs/heads/main");
  const updated = await run("update");
  assert.equal(updated.saved, true);
  assert.equal(
    git("ls-remote", remote, "refs/heads/klas/u1").split("\t")[0],
    updated.sha,
  );
  write("story.txt", "my next change");
  const next = await run("save");
  assert.deepEqual(next.files, ["story.txt"]);
});

test("project journal survives detach and restart and safely paginates and exports real events", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "klas-journal-test-"));
  let db;
  t.after(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const filename = join(dir, "journal.sqlite");
  let now = Date.UTC(2026, 11, 25, 9);
  db = accounts(filename, 1, () => now, {});
  const id = db.update(0, { op: "new", name: "<Proje>", goal: "Günlük" });
  db.connectRepo(id, {
    repo_id: 99,
    full_name: "org/private",
    default_branch: "main",
  });
  for (let index = 0; index < 51; index++) {
    db.logProject(
      id,
      index % 2,
      "saved",
      {
        note:
          index === 0
            ? "[evil](javascript:alert(1))\n<img src=x>"
            : "Kayıt " + index,
        files: ["<script>.txt"],
        count: 1,
      },
      nextGit,
      "<Üye>",
    );
    now += 1000;
  }
  db.detachRepo(id);
  db.close();
  db = accounts(filename, 1, () => now, {});
  const project = db.plan().projects[0];
  assert.equal(db.projectRepo(id), undefined);
  const first = projectJournal(db, project, new URLSearchParams());
  assert.equal((first.match(/<article>/g) || []).length, 50);
  assert.match(first, /sayfa=1/);
  assert.ok(!first.includes("<script>"));
  const second = projectJournal(
    db,
    project,
    new URLSearchParams({
      sayfa: "1",
      basla: "2026-12-25",
      bitis: "2026-12-25",
    }),
  );
  assert.equal((second.match(/<article>/g) || []).length, 1);
  assert.match(second, /&lt;img src=x&gt;/);
  const report = projectJournal(
    db,
    project,
    new URLSearchParams({ uye: "0" }),
    true,
  );
  assert.equal((report.match(/^- /gm) || []).length, 26);
  assert.ok(!/(?<!\\)<img/.test(report) && !report.includes("[evil]("));
  assert.ok(report.includes("\\[evil\\]") && !report.includes("&#"));
  assert.ok(report.indexOf("evil") < report.indexOf("Kayıt 2"));
});

test("only a manager can merge, and the reviewed SHA must still be current", async () => {
  const db = accounts(":memory:", 1, Date.now, {});
  try {
    const project = db.update(0, {
      op: "new",
      name: "Demo",
      goal: "Git projesi",
    });
    db.connectRepo(project, {
      repo_id: 99,
      full_name: "org/private",
      default_branch: "main",
    });
    db.invite({ id: 42, login: "ada" });
    db.open(1, "", 42);
    db.trackWorkspace(project, 1);
    db.opened(project, 1);
    db.propose(project, 1, 11);
    let current = nextGit;
    const merges = [];
    const app = {
      configured: true,
      tip: async () => null,
      propose: async () =>
        assert.fail("A branch without commits cannot open a PR"),
      pull: async () => ({
        number: 11,
        state: "open",
        head: { repo: { id: 99 }, ref: "klas/u1", sha: current },
        base: { repo: { id: 99 }, ref: "main" },
      }),
      files: async () => [{ filename: "<x>", patch: "<script>" }],
      merge: async (_repo, number, sha) => merges.push([number, sha]),
    };
    const service = projectService({
      db,
      app,
      keys: ["agent-key"],
      agentUrl: () => "http://agent1:8000",
      base: "http://accounts:8090",
      request: async () =>
        Response.json({ exit_code: 0, stdout: '{"saved":false}' }),
    });
    await assert.rejects(
      service.action(project, 1, new URLSearchParams({ op: "propose" })),
      /Onaya gönderilecek bir değişiklik yok/,
    );
    const rendered = await service.screen(project, 0, 1);
    assert.match(rendered, /&lt;script&gt;/);
    const approve = new URLSearchParams({
      op: "accept",
      member: "1",
      pull: "11",
      sha: nextGit,
    });
    await assert.rejects(service.action(project, 1, approve), /yönetici/);
    current = "b".repeat(40);
    await assert.rejects(service.action(project, 0, approve), /Dal değişti/);
    assert.deepEqual(merges, []);
    approve.set("sha", current);
    await service.action(project, 0, approve);
    assert.deepEqual(merges, [[11, current]]);
    assert.ok(db.mergeTime(project) > 0);
  } finally {
    db.close();
  }
});
import { modelDay, modelGateway, modelToken } from "./llm.mjs";
import { configureAgentModel } from "./agent-model.mjs";

const modelEnv = {
  KLAS_BOT_URL: "https://example.test/v1/chat/completions",
  KLAS_BOT_MODEL: "example-model",
  KLAS_BOT_KEY: "upstream-secret-example",
  KLAS_MODEL_DAILY_REQUESTS: "5",
};

async function modelFixture(t, request, env = modelEnv) {
  const db = accounts(":memory:", 1, Date.now, {});
  db.invite({ id: 42, login: "ada" });
  const key = "session-key-example";
  const time = Date.UTC(2026, 11, 25, 22);
  const server = modelGateway({
    db,
    keys: [key],
    env,
    request,
    now: () => time,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const drained = server.abortRequests();
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
    await drained;
    db.close();
  });
  const call = (payload, { token = modelToken(key), signal } = {}) =>
    fetch(
      "http://127.0.0.1:" +
        server.address().port +
        "/v1/" +
        (payload ? "chat/completions" : "models"),
      {
        method: payload ? "POST" : "GET",
        body: payload ? JSON.stringify(payload) : undefined,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        signal,
      },
    );
  return { db, call, day: modelDay(time), activate: () => db.open(1, "", 42) };
}

test("model gateway scopes model access, replaces untrusted options and enforces the daily limit", async (t) => {
  const sent = [];
  const fixture = await modelFixture(t, async (url, options) => {
    sent.push(JSON.parse(options.body));
    assert.equal(url.href, modelEnv.KLAS_BOT_URL);
    assert.equal(
      options.headers.Authorization,
      "Bearer " + modelEnv.KLAS_BOT_KEY,
    );
    assert.equal(options.redirect, "error");
    if (sent.length === 2)
      return new Response(modelEnv.KLAS_BOT_KEY, { status: 401 });
    if (sent.length === 3)
      return new Response(modelEnv.KLAS_BOT_KEY, { status: 429 });
    if (sent.length === 4)
      return new Response(modelEnv.KLAS_BOT_KEY, { status: 403 });
    if (sent.length === 5)
      return new Response(modelEnv.KLAS_BOT_KEY, { status: 500 });
    return Response.json(
      {
        choices: [{ message: { content: modelEnv.KLAS_BOT_KEY } }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      },
      { headers: { "x-hidden": modelEnv.KLAS_BOT_KEY } },
    );
  });
  const { db, call, day, activate } = fixture;
  assert.equal(day, "2026-12-26");
  assert.equal((await call(null, { token: "0".repeat(64) })).status, 401);
  assert.equal((await call()).status, 403);
  activate();
  const listing = await call();
  assert.equal((await listing.json()).data[0].id, modelEnv.KLAS_BOT_MODEL);
  assert.equal((await call({ messages: [], n: 2 })).status, 400);
  assert.equal((await call({ messages: [], max_tokens: 16385 })).status, 400);
  const response = await call({
    messages: [{ role: "user", content: "Merhaba" }],
    model: "foreign",
    api_key: "foreign",
    unknown: true,
    max_tokens: 25,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-hidden"), null);
  assert.ok(!(await response.text()).includes(modelEnv.KLAS_BOT_KEY));
  assert.deepEqual(Object.keys(sent[0]).sort(), [
    "max_tokens",
    "messages",
    "model",
  ]);
  assert.equal(sent[0].model, modelEnv.KLAS_BOT_MODEL);
  for (const status of [502, 429, 502, 502]) {
    const failed = await call({ messages: [] });
    assert.equal(failed.status, status);
    assert.ok(!(await failed.text()).includes(modelEnv.KLAS_BOT_KEY));
  }
  const quota = await call({ messages: [] });
  assert.equal(quota.status, 429);
  assert.match((await quota.json()).error.message, /Günlük/);
  assert.equal(sent.length, 5);
  assert.deepEqual(
    { ...db.modelUsage(1, day, "2026-12-27") },
    { requests: 5, prompt: 12, completion: 4 },
  );
  assert.ok(db.updateMember(1, "close"));
  assert.equal((await call({ messages: [] })).status, 403);
});

test(
  "model stream forwards early, accounts for usage and aborts on disconnect",
  { timeout: 5000 },
  async (t) => {
    let stream;
    let upstreamSignal;
    let notifyAbort;
    const aborted = new Promise((resolve) => {
      notifyAbort = resolve;
    });
    const { call, activate, db, day } = await modelFixture(
      t,
      async (_url, options) => {
        assert.deepEqual(JSON.parse(options.body).stream_options, {
          include_usage: true,
        });
        upstreamSignal = options.signal;
        upstreamSignal.addEventListener("abort", notifyAbort, { once: true });
        return new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
              stream.enqueue(Buffer.from('data: {"choices":[]}\n\n'));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    );
    activate();
    const first = await call({ model: "ignored", messages: [], stream: true });
    const reader = first.body.getReader();
    const chunk = await reader.read();
    assert.match(Buffer.from(chunk.value).toString(), /choices/);
    const split = Math.floor(modelEnv.KLAS_BOT_KEY.length / 2);
    stream.enqueue(
      Buffer.from('data: {"content":"' + modelEnv.KLAS_BOT_KEY.slice(0, split)),
    );
    stream.enqueue(Buffer.from(modelEnv.KLAS_BOT_KEY.slice(split) + '"}\n\n'));
    stream.enqueue(
      Buffer.from(
        'data: {"usage":{"prompt_tokens":8,"completion_tokens":3}}\n\n',
      ),
    );
    stream.enqueue(Buffer.from("data: [DONE]\n\n"));
    stream.close();
    let rest = "";
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      rest += Buffer.from(result.value).toString();
    }
    assert.match(rest, /\[DONE\]/);
    assert.ok(!rest.includes(modelEnv.KLAS_BOT_KEY));
    assert.match(rest, /\[gizlendi\]/);
    assert.deepEqual(
      { ...db.modelUsage(1, day, "2026-12-27") },
      { requests: 1, prompt: 8, completion: 3 },
    );
    const cancellation = new AbortController();
    const second = await call(
      { messages: [], stream: true },
      { signal: cancellation.signal },
    );
    const secondReader = second.body.getReader();
    await secondReader.read();
    cancellation.abort();
    await aborted;
    assert.equal(upstreamSignal.aborted, true);
  },
);

test("agent setup persists only the derived model token and preserves existing profiles", async () => {
  for (const active of ["Personal", null]) {
    const calls = [];
    const request = async (url, options) => {
      calls.push({
        path: url.pathname,
        method: options.method,
        body: options.body,
      });
      assert.equal(options.headers["X-Session-API-Key"], "agent-key");
      return Response.json({
        active_profile: active,
        profiles: [{ name: "Personal", model: "other model" }],
      });
    };
    await configureAgentModel({
      target: "http://agent1:8000",
      baseUrl: "http://accounts:8090/v1",
      key: "agent-key",
      model: modelEnv.KLAS_BOT_MODEL,
      request,
    });
    const writes = calls.filter((call) => call.method === "POST");
    assert.deepEqual(
      writes.map((call) => call.path),
      active
        ? ["/api/profiles/Klas"]
        : ["/api/profiles/Klas", "/api/profiles/Klas/activate"],
    );
    const profile = JSON.parse(writes[0].body);
    assert.equal(profile.llm.model, "openai/" + modelEnv.KLAS_BOT_MODEL);
    assert.equal(profile.llm.base_url, "http://accounts:8090/v1");
    assert.equal(profile.llm.api_key, modelToken("agent-key"));
    assert.equal(profile.include_secrets, true);
    assert.ok(!writes[0].body.includes(modelEnv.KLAS_BOT_KEY));
  }
});

const githubEnv = {
  KLAS_ADMIN_GITHUB_ID: "100",
  KLAS_GITHUB_CLIENT_ID: "fake-app-id",
  KLAS_GITHUB_CLIENT_SECRET: "private-test-secret",
};
const people = {
  owner: { id: 100, login: "owner", type: "User" },
  ada: { id: 101, login: "ada", type: "User" },
  can: { id: 102, login: "can", type: "User" },
  renamed: { id: 101, login: "new-ada", type: "User" },
  other: { id: 999, login: "new-ada", type: "User" },
  candidate: { id: 103, login: "candidate", type: "User" },
  bot: { id: 104, login: "bot", type: "Bot" },
};
const exchanges = [];
async function fakeGitHub(url, options) {
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  if (url === "https://github.com/login/oauth/access_token") {
    exchanges.push(options.body);
    const code = options.body.get("code");
    if (code === "timeout")
      throw new DOMException("private-test-secret", "TimeoutError");
    if (code === "bad")
      return Response.json({ error: "private-test-secret" }, { status: 502 });
    return Response.json({ access_token: "private-test-token-" + code });
  }
  if (url === "https://api.github.com/user")
    return Response.json(
      people[
        options.headers.Authorization.replace("Bearer private-test-token-", "")
      ],
    );
  assert.ok(url.startsWith("https://api.github.com/users/"));
  const name = url.split("/").at(-1);
  if (name === "offline") throw Error("private-test-secret");
  return people[name]
    ? Response.json(people[name])
    : new Response(null, { status: 404 });
}
const sessionCookie = (res) => res.headers["set-cookie"]?.[0]?.split(";")[0];
async function begin(call) {
  const started = await call("admin", "/hesap/github");
  assert.equal(started.status, 303);
  assert.match(
    started.headers["set-cookie"][0],
    /^__Host-.*Secure; HttpOnly; SameSite=Lax; Max-Age=600/,
  );
  const query = new URL(started.headers.location).searchParams;
  return {
    state: query.get("state"),
    challenge: query.get("code_challenge"),
    cookie: sessionCookie(started),
  };
}
function complete(call, flow, code, state = flow.state) {
  const query = new URLSearchParams({ code, ...(state ? { state } : {}) });
  return call("admin", "/hesap/github/donus?" + query, flow.cookie);
}
async function accept(call, result, host = "u1") {
  const url = new URL(result.headers.location);
  const landing = await call(host, url.pathname + url.search);
  assert.equal(landing.headers["referrer-policy"], "no-referrer");
  assert.equal(landing.status, 303);
  const ticket = sessionCookie(landing);
  const confirmation = await call(host, landing.headers.location, ticket);
  assert.match(confirmation.body, /olarak devam et/);
  assert.equal(confirmation.headers["set-cookie"], undefined);
  const session = await call(host, "/hesap/gecis", ticket, {});
  return { ...session, cookie: sessionCookie(session), ticket };
}

test("an old account schema is rejected without altering its bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "klas-legacy-test-"));
  try {
    const file = join(dir, "accounts.sqlite");
    const old = new DatabaseSync(file);
    old.exec(
      "CREATE TABLE users(slot INTEGER, name TEXT); INSERT INTO users VALUES(0,'old');",
    );
    old.close();
    const before = readFileSync(file);
    assert.throws(() => accounts(file, 1), /Eski Klas hesap veritabanı/);
    assert.deepEqual(readFileSync(file), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the agent environment excludes OAuth and administrator settings", () => {
  assert.deepEqual(
    agentEnvironment({
      PATH: "example",
      LOCAL_BACKEND_API_KEY: "fake-local-key",
      KLAS_GITHUB_CLIENT_SECRET_FILE: "example",
      klas_github_client_secret: "fake",
      KLAS_ADMIN_GITHUB_ID: "1",
      KLAS_BOT_KEY: "fake",
    }),
    { PATH: "example", LOCAL_BACKEND_API_KEY: "fake-local-key" },
  );
});

test("both GitHub OAuth requests carry a deadline that aborts the fetch", async (t) => {
  // Shorten only the timer. Keep the real AbortSignal behavior.
  const deadline = AbortSignal.timeout;
  const observed = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds) => {
    observed.push(milliseconds);
    return deadline(5);
  });
  const keepAlive = setTimeout(() => {}, 500);
  t.after(() => clearTimeout(keepAlive));
  for (const failProfile of [false, true]) {
    const client = github(githubEnv, async (url, { signal }) => {
      if (failProfile && url.endsWith("/access_token"))
        return Response.json({ access_token: "fake" });
      await once(signal, "abort");
      throw signal.reason;
    });
    await assert.rejects(
      client.exchange(
        "fake-code",
        "fake-verifier",
        "https://admin.klas.test/hesap/github/donus",
      ),
    );
  }
  assert.deepEqual(observed, [10000, 10000, 10000]);
});

test("local gateway protects the agent and keeps accounts available without it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "klas-local-test-"));
  const received = [];
  const agent = createServer((req, res) => {
    received.push(req.headers);
    res.setHeader("Set-Cookie", "agent=private");
    res.end("fake agent");
  });
  agent.listen(0, "127.0.0.1");
  await once(agent, "listening");
  let server;
  t.after(async () => {
    await server?.close();
    await new Promise((resolve) => agent.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const target = "http://127.0.0.1:" + agent.address().port;
  let enabled = true;
  const options = {
    dir,
    target,
    port: 0,
    modelPort: 0,
    env: {},
    agentAvailable: () => enabled,
  };
  server = await startLocal(options);
  const call = (host, path, { cookie, form, origin, upgrade = false } = {}) =>
    new Promise((resolve, reject) => {
      const hostname = host + ".localhost:" + server.port;
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path,
          method: form ? "POST" : "GET",
          headers: {
            Host: hostname,
            Origin: origin || "http://" + hostname,
            "Content-Type": "application/x-www-form-urlencoded",
            ...(cookie ? { Cookie: cookie } : {}),
            ...(upgrade ? { Connection: "Upgrade", Upgrade: "websocket" } : {}),
          },
        },
        async (res) => {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          });
        },
      );
      req.on("error", reject);
      req.end(form ? new URLSearchParams(form).toString() : undefined);
    });
  assert.match(
    (await call("u1", "/hesap")).body,
    /GitHub girişi yapılandırılmamış/,
  );
  const key = server.key;
  await server.close();
  server = await startLocal({
    ...options,
    env: githubEnv,
    githubRequest: fakeGitHub,
  });
  assert.equal(server.key, key);
  const invoke = (host, path, cookie, form) =>
    call(host, path, { cookie, form });
  const admin = sessionCookie(
    await complete(invoke, await begin(invoke), "owner"),
  );
  assert.match(
    (await call("admin", "/hesap", { cookie: admin })).body,
    /Kendime çalışma alanı aç/,
  );
  assert.equal(
    (
      await call("admin", "/hesap/uyeler", {
        cookie: admin,
        form: { op: "self" },
      })
    ).status,
    201,
  );
  assert.match(
    (await call("admin", "/hesap", { cookie: admin })).body,
    /Sohbetlerim/,
  );
  const handoff = await call("admin", "/hesap/uyeler", {
    cookie: admin,
    form: { op: "workspace" },
  });
  assert.equal((await call("u1", "/")).headers.location, "/hesap");
  const member = await accept(invoke, handoff);
  assert.equal(member.headers.location, "/");
  const cookie = sessionCookie(member);
  const proxied = await call("u1", "/", { cookie });
  assert.equal(proxied.body, "fake agent");
  assert.equal(proxied.headers["set-cookie"], undefined);
  assert.equal(received[0].cookie, undefined);
  assert.equal(received[0].host, new URL(target).host);
  assert.equal(received[0].origin, target);
  assert.equal((await call("other", "/")).status, 403);
  assert.equal((await call("u1", "/ws", { upgrade: true })).status, 403);
  assert.equal(
    (
      await call("u1", "/ws", {
        upgrade: true,
        cookie,
        origin: "http://foreign.test",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call("u1", "/api", {
        form: {},
        cookie,
        origin: "http://foreign.test",
      })
    ).status,
    403,
  );
  enabled = false;
  const offline = await call("u1", "/", { cookie });
  assert.equal(offline.status, 503);
  assert.match(offline.body, /Ajan çalışmıyor/);
  assert.equal((await call("u1", "/hesap", { cookie })).status, 200);
});

test("NVIDIA profile stays offline without a mounted secret", () => {
  const overlay = JSON.parse(
    readFileSync(new URL("./nvidia.compose.json", import.meta.url)),
  );
  const { environment, secrets } = overlay.services.accounts;
  assert.deepEqual(Object.keys(overlay.services), ["accounts"]);
  assert.equal(environment.KLAS_BOT_PROVIDER, "nvidia");
  assert.equal(environment.KLAS_BOT_KEY_FILE, "/run/secrets/" + secrets[0]);
  assert.equal(
    nvidiaEndpoint,
    "https://integrate.api.nvidia.com/v1/chat/completions",
  );
  assert.equal(
    modelClient({
      KLAS_BOT_PROVIDER: "nvidia",
      KLAS_BOT_URL: "http://localhost:1234",
    }),
    null,
  );
  assert.equal(
    modelClient({ KLAS_BOT_MODEL: nvidiaModel, KLAS_BOT_URL: nvidiaEndpoint }),
    null,
  );
  assert.equal(
    modelClient({
      KLAS_BOT_MODEL: nvidiaModel,
      KLAS_BOT_URL: "http://integrate.api.nvidia.com/v1/chat/completions",
    }),
    null,
  );
});

test("provider errors keep response details private", async () => {
  const env = {
    KLAS_BOT_MODEL: nvidiaModel,
    KLAS_BOT_URL: "http://127.0.0.1/v1/chat/completions",
  };
  for (const [status, expected] of [
    [401, /reddedildi/],
    [403, /reddedildi/],
    [404, /bulunamadı/],
    [429, /sınırına/],
  ]) {
    const client = modelClient(env, async (_, opts) => {
      assert.equal(opts.redirect, "error");
      return new Response("sensitive", { status });
    });
    const message = await client([]);
    assert.match(message, expected);
    assert.doesNotMatch(message, /sensitive/);
  }
  for (const response of [
    Response.json({ choices: [] }),
    new Response("invalid"),
    new Response("sensitive", { status: 500 }),
  ]) {
    await assert.rejects(modelClient(env, async () => response)([]));
  }
});

test("only the edge publishes ports, each user gets a separate network, state and key", () => {
  const { compose, caddy } = deployment("klas.example.org", 2);
  const { agent1, agent2, accounts } = compose.services;
  assert.notEqual(
    agent1.environment.LOCAL_BACKEND_API_KEY,
    agent2.environment.LOCAL_BACKEND_API_KEY,
  );
  assert.deepEqual(agent1.networks, ["agent1"]);
  assert.deepEqual(agent2.networks, ["agent2"]);
  assert.ok(!agent1.ports && !agent2.ports && !accounts.ports);
  assert.notEqual(agent1.volumes[0], agent2.volumes[0]);
  assert.equal(caddy.match(/forward_auth accounts:8080/g).length, 2);
  assert.throws(() => deployment("x.org\nfoo", 2));
});

test("owner activation, isolated sessions, read-only admin history and logout", async (t) => {
  let time = Date.now();
  const received = [];
  const provider = createServer(async (req, res) => {
    let data = "";
    for await (const part of req) data += part;
    received.push({
      path: req.url,
      method: req.method,
      authenticated: !!req.headers.authorization,
      payload: JSON.parse(data),
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              reasoning_content: "internal",
              content: "Test yazmayı önceliklendir.",
            },
          },
        ],
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => provider.close());
  const db = accounts(":memory:", 2, () => time, {
    KLAS_BOT_MODEL: nvidiaModel,
    KLAS_BOT_URL:
      "http://127.0.0.1:" +
      provider.address().port +
      new URL(nvidiaEndpoint).pathname,
  });
  const calls = [];
  const service = gateway({
    now: () => time,
    githubEnv,
    githubRequest: fakeGitHub,
    db,
    domain: "klas.test",
    keys: ["first", "second"],
    drive: { configured: true },
    backup: { panel: () => "<p>Drive test panel</p>" },
    request: async (url, opts) => {
      calls.push([url.toString(), opts.headers["X-Session-API-Key"]]);
      return Response.json({
        items: [
          {
            id: "abc",
            title: "<script>title</script>",
            llm_message: {
              role: "user",
              content: [{ type: "text", text: "<script>message</script>" }],
            },
          },
        ],
        next_page_id: "older",
      });
    },
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => {
    service.close();
    db.close();
  });
  function call(
    host,
    path,
    cookie = "",
    form,
    origin = "https://" + host + ".klas.test",
  ) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: service.address().port,
          path,
          method: form ? "POST" : "GET",
          headers: {
            host: host + ".klas.test",
            cookie,
            origin,
            "content-type": "application/x-www-form-urlencoded",
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              body,
              cookie: res.headers["set-cookie"]?.[0]?.split(";")[0],
              headers: res.headers,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(form ? new URLSearchParams(form).toString() : undefined);
    });
  }
  const admin = await complete(call, await begin(call), "owner");
  assert.equal(admin.status, 303);
  assert.match(
    admin.headers["set-cookie"][0],
    /Secure; HttpOnly; SameSite=Lax/,
  );
  const invite = (name) =>
    call("admin", "/hesap/davet", admin.cookie, { name });
  assert.equal((await invite("ada")).status, 201);
  assert.equal((await invite("candidate")).status, 201);
  assert.equal(
    (
      await call("admin", "/hesap/uyeler", admin.cookie, {
        op: "remove",
        slot: 2,
      })
    ).status,
    303,
  );
  assert.equal(
    (await complete(call, await begin(call), "candidate")).status,
    403,
  );
  assert.equal((await invite("can")).status, 201);
  const ada = await accept(
    call,
    await complete(call, await begin(call), "ada"),
  );
  assert.equal(ada.status, 303);
  assert.equal(ada.headers.location, "/canvas/");
  const can = await accept(
    call,
    await complete(call, await begin(call), "can"),
    "u2",
  );
  assert.equal((await call("u1", "/internal-check", ada.cookie)).status, 204);
  assert.equal((await call("u2", "/internal-check", ada.cookie)).status, 303);
  assert.equal((await call("u1", "/internal-check", can.cookie)).status, 303);
  assert.equal(
    (await call("u1", "/hesap/davet", ada.cookie, { name: "ali" })).status,
    403,
  );
  assert.equal(
    (
      await call(
        "admin",
        "/hesap/davet",
        admin.cookie,
        { name: "ali" },
        "https://u1.klas.test",
      )
    ).status,
    403,
  );
  const history = "/hesap/sohbetler?uye=2";
  assert.equal((await call("admin", history, ada.cookie)).status, 401);
  assert.equal((await call("u1", history, ada.cookie)).status, 403);
  assert.equal(
    (await call("admin", history + "&id=..", admin.cookie)).status,
    404,
  );
  assert.equal((await call("admin", history, admin.cookie, {})).status, 404);
  assert.equal(calls.length, 0);
  const plan = "/hesap/plan";
  const create = {
    op: "new",
    name: "Deneme",
    goal: "Proje verisi",
    sources: "README.md",
  };
  assert.equal((await call("u1", plan, ada.cookie, create)).status, 403);
  assert.equal((await call("admin", plan, admin.cookie, create)).status, 303);
  assert.equal(
    (
      await call("admin", plan, admin.cookie, {
        op: "add",
        project: 1,
        owner: 1,
        title: "Test yaz",
      })
    ).status,
    303,
  );
  const change = { op: "status", project: 1, task: 1, stage: 1, version: 1 };
  const bot = "/hesap/bot";
  const createBot = {
    op: "create",
    project: 1,
    name: "glm",
    type: "ai",
    prompt: "Planla",
    time: "09:00",
    schedule: "off",
  };
  assert.equal((await call("u1", bot, ada.cookie, createBot)).status, 303);
  const ask = {
    op: "ask",
    name: "glm",
    question: "İlk adım?",
    model: "other",
    url: "https://invalid.invalid/",
  };
  assert.equal((await call("u2", bot, can.cookie, ask)).status, 400);
  assert.equal((await call("u1", bot, "", ask)).status, 401);
  const answer = await call("u1", bot, ada.cookie, ask);
  assert.equal(answer.status, 200);
  assert.equal(JSON.parse(answer.body).result, "Test yazmayı önceliklendir.");
  assert.doesNotMatch(answer.body, /internal/);
  assert.equal(received.length, 1);
  const [{ method, path, authenticated, payload }] = received;
  assert.equal(method, "POST");
  assert.equal(path, "/v1/chat/completions");
  assert.equal(authenticated, false);
  assert.equal(payload.model, "z-ai/glm-5.3-flash");
  assert.equal(payload.stream, false);
  assert.deepEqual(
    payload.messages.map((m) => m.role),
    ["system", "user"],
  );
  assert.match(
    payload.messages[1].content,
    /Proje verisi[\s\S]*Test yaz[\s\S]*Planla[\s\S]*İlk adım/,
  );
  assert.equal((await call("u2", plan, can.cookie, change)).status, 400);
  assert.equal((await call("u1", plan, ada.cookie, change)).status, 303);
  const draft = await call("u1", "/hesap/taslak?proje=1&gorev=1", ada.cookie);
  const journal = "/hesap/gunluk?proje=1";
  assert.equal(
    (await call("u1", "/hesap/drive/bagla", ada.cookie)).status,
    403,
  );
  assert.equal(
    (await call("u1", "/hesap/drive", ada.cookie, { op: "disconnect" })).status,
    403,
  );
  assert.equal((await call("admin", "/hesap/drive/donus?code=x")).status, 401);
  assert.equal((await call("u1", journal)).status, 401);
  assert.equal((await call("u2", journal, ada.cookie)).status, 401);
  assert.match(
    (await call("u2", journal, can.cookie)).body,
    /Görev durumu değişti/,
  );
  const exportResult = await call("u1", journal + "&indir=1", ada.cookie);
  assert.equal(
    exportResult.headers["content-disposition"],
    'attachment; filename="proje-1-gunluk.md"',
  );
  assert.match(exportResult.body, /Görev durumu değişti/);
  assert.match(draft.body, /Proje verisi/);
  assert.match(draft.body, /Test yaz/);
  assert.match(draft.body, /oh:home-prompt-draft/);
  const extra = await accept(
    call,
    await complete(call, await begin(call), "ada"),
  );
  const devices = await call("u1", "/hesap/cihaz", ada.cookie);
  const ref = devices.body.match(/name="ref" value="([\w-]+)"/)[1];
  assert.equal(
    (await call("u2", "/hesap/cihaz", can.cookie, { ref })).status,
    403,
  );
  assert.equal(
    (await call("u1", "/hesap/cihaz", ada.cookie, { ref })).status,
    303,
  );
  assert.equal((await call("u1", "/internal-check", extra.cookie)).status, 303);
  assert.match(
    (await call("admin", history, admin.cookie)).body,
    /&lt;script&gt;title/,
  );
  const result = await call(
    "admin",
    history + "&id=abc&sayfa=older",
    admin.cookie,
  );
  assert.match(result.body, /&lt;script&gt;message/);
  assert.deepEqual(calls[1], [
    "http://agent2:8000/api/conversations/abc/events/search?limit=50&page_id=older",
    "second",
  ]);
  calls.length = 0;
  const own = await call("u1", "/hesap/hafta", ada.cookie);
  assert.equal(own.status, 200);
  assert.match(own.body, /Haftalık özet/);
  assert.ok(
    calls.length &&
      calls.every(([url]) => url.startsWith("http://agent1:8000/")),
  );
  const overview = await call("admin", "/hesap/hafta", admin.cookie);
  assert.match(overview.body, /<h2>ada<\/h2>/);
  assert.match(overview.body, /<h2>can<\/h2>/);
  assert.doesNotMatch(overview.body, /&lt;script&gt;message/);
  assert.equal((await call("u1", "/hesap/cikis", ada.cookie, {})).status, 303);
  assert.equal((await call("u1", "/internal-check", ada.cookie)).status, 303);
  assert.equal(
    (await accept(call, await complete(call, await begin(call), "ada"))).status,
    303,
  );
  assert.equal((await invite("missing")).status, 404);
  assert.equal((await invite("bot")).status, 404);
  assert.equal((await invite("offline")).status, 502);
  assert.equal((await invite("a--b")).status, 400);
  assert.match((await invite("ada")).body, /zaten ekli/);
  assert.match((await invite("candidate")).body, /kontenjanı dolu/);

  const flow = await begin(call);
  assert.equal((await complete(call, flow, "ada", "")).status, 403);
  assert.equal((await complete(call, flow, "ada", "wrong")).status, 403);
  assert.equal(
    (await complete(call, { ...flow, cookie: "" }, "ada")).status,
    403,
  );
  const handoff = await complete(call, flow, "renamed");
  assert.equal(handoff.status, 303);
  const verifier = exchanges.at(-1).get("code_verifier");
  assert.equal(
    createHash("sha256").update(verifier).digest("base64url"),
    flow.challenge,
  );
  assert.equal((await complete(call, flow, "renamed")).status, 403);
  const ticketPath =
    new URL(handoff.headers.location).pathname +
    new URL(handoff.headers.location).search;
  assert.equal((await call("u2", ticketPath)).status, 403);
  const landing = await call("u1", ticketPath);
  assert.equal(
    (await call("u1", "/internal-check", sessionCookie(landing))).status,
    303,
  );
  assert.equal(
    (
      await call(
        "u1",
        "/hesap/gecis",
        sessionCookie(landing),
        {},
        "https://foreign.test",
      )
    ).status,
    403,
  );
  const renamed = await accept(call, handoff);
  assert.equal(renamed.status, 303);
  assert.match((await call("u1", "/hesap", renamed.cookie)).body, /new-ada/);
  assert.equal(
    (await call("u1", "/hesap/gecis", renamed.ticket, {})).status,
    403,
  );
  const stranger = await complete(call, await begin(call), "other");
  assert.equal(stranger.status, 403);
  assert.match(stranger.body, /davetli değil/);
  assert.equal(stranger.headers["set-cookie"], undefined);
  const staleTicket = await complete(call, await begin(call), "ada");
  const staleState = await begin(call);
  time += 600001;
  assert.equal((await complete(call, staleState, "ada")).status, 403);
  const oldTicket = new URL(staleTicket.headers.location);
  assert.equal(
    (await call("u1", oldTicket.pathname + oldTicket.search)).status,
    403,
  );
  for (const code of ["bad", "timeout"]) {
    const result = await complete(call, await begin(call), code);
    assert.equal(result.status, 502);
    assert.doesNotMatch(
      result.body + JSON.stringify(result.headers),
      /private-test-(secret|token)/,
    );
  }
  const manage = (op, slot) =>
    call("admin", "/hesap/uyeler", admin.cookie, { op, slot });
  assert.equal((await manage("close", 1)).status, 303);
  assert.equal(
    (await call("u1", "/internal-check", renamed.cookie)).status,
    303,
  );
  assert.equal((await manage("remove", 1)).status, 400);
  assert.equal((await complete(call, await begin(call), "ada")).status, 403);
  assert.equal((await manage("open", 1)).status, 303);
  assert.equal(
    (await call("u1", "/internal-check", renamed.cookie)).status,
    303,
  );

  const emergency = (code, host = "admin") =>
    call(host, "/hesap/acil", "", { code });
  const replaced = db.issueEmergency();
  const current = db.issueEmergency();
  assert.equal((await emergency(replaced)).status, 403);
  assert.equal((await emergency(current, "u1")).status, 403);
  const recovered = await emergency(current);
  assert.equal(recovered.status, 303);
  assert.ok(!JSON.stringify(recovered).includes(current));
  assert.equal((await emergency(current)).status, 403);
  for (let index = 0; index < 5; index++)
    assert.equal((await emergency("wrong")).status, 403);
  assert.equal((await emergency("wrong")).status, 429);
  const expired = db.issueEmergency();
  time += 900001;
  assert.equal((await emergency(expired)).status, 403);
  time += lifetime * 1000;
  assert.equal((await call("u2", "/internal-check", can.cookie)).status, 303);
});
