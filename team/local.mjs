import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { createProxyServer } from "httpxy";
import {
  getProcessTreeSpawnOptions,
  signalProcessTree,
} from "../scripts/dev-process-utils.mjs";
import { accounts } from "./accounts.mjs";
import { gateway, scheduleBots, sessionId } from "./server.mjs";
import { agentModelSetup } from "./agent-model.mjs";
import { modelGateway } from "./llm.mjs";
import { githubApp } from "./github-app.mjs";
import { gitGateway } from "./git-gateway.mjs";
import { projectService } from "./projects.mjs";
import { driveClient } from "./google-drive.mjs";
import { backupService } from "./backup.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const agentTarget = "http://127.0.0.1:8000";
const agentPort = new URL(agentTarget).port;
const template = `# GitHub App bilgileri. Sırrı paylaşmayın.
KLAS_GITHUB_CLIENT_ID=
KLAS_GITHUB_CLIENT_SECRET=
KLAS_GITHUB_CLIENT_SECRET_FILE=
KLAS_ADMIN_GITHUB_ID=
# GitHub App kurulumu ve sunucuya özel anahtar dosyası.
KLAS_GITHUB_APP_ID=
KLAS_GITHUB_PRIVATE_KEY_FILE=
# Google Drive OAuth web istemcisi.
KLAS_GOOGLE_CLIENT_ID=
KLAS_GOOGLE_CLIENT_SECRET=
KLAS_GOOGLE_CLIENT_SECRET_FILE=
# Yalnızca yönetici kendi üye hesabıyla bu makinede çalışıyorsa 1 yazılabilir.
KLAS_YEREL_ANAHTARLI_AJAN=

# NVIDIA Build için sağlayıcıya nvidia yazın ve API anahtarını girin.
KLAS_BOT_PROVIDER=
KLAS_BOT_KEY=
# İsteğe bağlı olarak anahtarı ayrı bir dosyadan okuyun.
KLAS_BOT_KEY_FILE=
# Anahtarsız yerel OpenAI uyumlu sağlayıcı için tam chat/completions adresi.
KLAS_BOT_URL=
KLAS_BOT_MODEL=
# Üye başına günlük ana sohbet isteği sınırı (varsayılan 300).
KLAS_MODEL_DAILY_REQUESTS=
`;

function createFile(path, contents) {
  try {
    writeFileSync(path, contents, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

export async function startLocal({
  dir = join(homedir(), ".klas-yerel"),
  port = 8080,
  modelPort = 8090,
  target = agentTarget,
  agentAvailable = () => true,
  env = process.env,
  githubRequest,
  googleRequest,
  onLocalTrustLost = () => {},
  emergencyOnly = false,
} = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (emergencyOnly) {
    const db = accounts(join(dir, "klas.sqlite"), 1, Date.now, {});
    try {
      return db.issueEmergency();
    } finally {
      db.close();
    }
  }
  const envFile = join(dir, "yerel.env");
  createFile(envFile, template);
  const fileEnv = parseEnv(readFileSync(envFile, "utf8"));
  const config = {
    ...env,
    ...Object.fromEntries(
      Object.entries(fileEnv).filter(([, value]) => value.trim()),
    ),
  };
  const keyFile = join(dir, "agent.key");
  createFile(keyFile, randomBytes(32).toString("hex"));
  const key = readFileSync(keyFile, "utf8").trim();
  const db = accounts(join(dir, "klas.sqlite"), 1, Date.now, config);
  // A same-user agent can read local secret files even with a filtered environment.
  const providerSecretPresent = Boolean(
    config.KLAS_GOOGLE_CLIENT_SECRET ||
    config.KLAS_GOOGLE_CLIENT_SECRET_FILE ||
    config.KLAS_BOT_KEY ||
    config.KLAS_BOT_KEY_FILE ||
    config.KLAS_GITHUB_PRIVATE_KEY_FILE,
  );
  const memberIdentity = db.workspaceIdentity(1);
  const trustedOverride =
    providerSecretPresent &&
    fileEnv.KLAS_YEREL_ANAHTARLI_AJAN === "1" &&
    /^\d+$/.test(config.KLAS_ADMIN_GITHUB_ID || "") &&
    memberIdentity?.github_id === Number(config.KLAS_ADMIN_GITHUB_ID);
  const agentBlocked = providerSecretPresent && !trustedOverride;
  const app = githubApp(config);
  const drive = driveClient({
    env: config,
    dir: config.KLAS_DATA || dir,
    store: db.backups,
    request: googleRequest,
  });
  const backup = backupService({ db, app, drive });
  const models = modelGateway({
    db,
    keys: [key],
    env: config,
    git: gitGateway({ db, keys: [key], app }),
  });
  const modelSockets = new Set();
  models.on("connection", (socket) => {
    modelSockets.add(socket);
    socket.once("close", () => modelSockets.delete(socket));
  });
  const closeModels = () => {
    const drained = models.abortRequests();
    const closed = new Promise((resolve) => models.close(resolve));
    for (const socket of modelSockets) socket.destroy();
    return Promise.all([closed, drained]);
  };
  models.listen(modelPort, "127.0.0.1");
  try {
    await once(models, "listening");
  } catch (error) {
    db.close();
    if (error.code === "EADDRINUSE")
      throw Error("İç model geçidi portu dolu: " + modelPort);
    throw error;
  }
  const upstream = new URL(target);
  const proxy = createProxyServer({ ws: true, upgradeTimeout: 10000 });
  const stripCookies = (response) => delete response.headers["set-cookie"];
  proxy.on("proxyRes", stripCookies);
  proxy.on("proxyReqWs", (request) => {
    request.prependOnceListener("upgrade", stripCookies);
    request.prependOnceListener("response", stripCookies);
  });
  const sockets = new Set();
  const upgrades = new Set();
  const accountRequests = new Set();
  let route;
  let admin;
  let member;
  let domain;
  const server = createServer((req, res) => {
    const host = req.headers.host;
    if (host === domain) {
      const redirect = localDriveRedirect(req.method, req.url, domain);
      return res
        .writeHead(
          redirect ? 303 : 403,
          redirect
            ? {
                Location: redirect,
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "no-store",
              }
            : {},
        )
        .end();
    }
    if (!validRequest(req)) return res.writeHead(403).end();
    const { pathname } = new URL(req.url, "http://" + host);
    if (
      host === admin ||
      pathname === "/hesap" ||
      pathname.startsWith("/hesap/")
    ) {
      const request = Promise.resolve(route(req, res));
      accountRequests.add(request);
      void request
        .finally(() => accountRequests.delete(request))
        .catch(() => res.destroy());
      return;
    }
    if (foreignOrigin(req) && req.method !== "GET")
      return res.writeHead(403).end();
    if (!db.session(1, sessionId(req)))
      return res.writeHead(303, { Location: "/hesap" }).end();
    if (!agentAvailable()) return unavailable(res);
    upstreamHeaders(req);
    proxy.web(req, res, { target }).catch(() => {
      if (!res.headersSent) unavailable(res);
      else res.destroy();
    });
  });
  function validRequest(req) {
    return (
      (req.headers.host === admin || req.headers.host === member) &&
      typeof req.url === "string" &&
      /^\/(?!\/)/.test(req.url) &&
      !req.url.includes("\\")
    );
  }
  function foreignOrigin(req) {
    return (
      req.headers.origin && req.headers.origin !== "http://" + req.headers.host
    );
  }
  function upstreamHeaders(req) {
    delete req.headers.cookie;
    delete req.headers["set-cookie"];
    for (const name of Object.keys(req.headers)) {
      if (name === "forwarded" || name.startsWith("x-forwarded-"))
        delete req.headers[name];
    }
    req.headers.host = upstream.host;
    if (req.headers.origin) req.headers.origin = upstream.origin;
  }
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      !validRequest(req) ||
      req.headers.host !== member ||
      foreignOrigin(req) ||
      /^\/hesap(?:[/?]|$)/.test(req.url) ||
      !db.session(1, sessionId(req))
    ) {
      return socket.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
    }
    if (!agentAvailable())
      return socket.end(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
    upstreamHeaders(req);
    upgrades.add(socket);
    socket.once("close", () => upgrades.delete(socket));
    proxy.ws(req, socket, { target }, head).catch(() => socket.destroy());
  });
  server.listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
  } catch (error) {
    await closeModels();
    db.close();
    throw error;
  }
  domain = "localhost:" + server.address().port;
  admin = "admin." + domain;
  member = "u1." + domain;
  const internal = "http://127.0.0.1:" + models.address().port;
  const projects = projectService({
    db,
    app,
    keys: [key],
    agentUrl: () => target,
    base: internal,
    local: true,
    backup,
    canWork: () => !agentBlocked && agentAvailable(),
  });
  if (!agentBlocked) projects.schedule();
  backup.schedule();
  const profiles = agentModelSetup({
    db,
    keys: [key],
    env: config,
    agentUrl: () => target,
    baseUrl: internal + "/v1",
    canConfigure: () => !agentBlocked && agentAvailable(),
  });
  if (!agentBlocked && db.modelAllowed(1)) profiles.start(1);
  route = gateway({
    db,
    domain,
    keys: [key],
    githubEnv: config,
    modelEnv: config,
    githubRequest,
    projects,
    backup,
    drive,
    driveCallback: "http://" + domain + "/hesap/drive/donus",
    scheme: "http",
    home: "/",
    agentUrl: () => target,
    onMemberEnabled(slot) {
      if (
        !agentBlocked &&
        (!trustedOverride ||
          db.workspaceIdentity(slot)?.github_id ===
            Number(config.KLAS_ADMIN_GITHUB_ID))
      )
        profiles.start(slot);
    },
    onMemberClosed() {
      profiles.stop(1);
      models.abortRequests(1);
      if (trustedOverride) onLocalTrustLost();
      for (const socket of upgrades) socket.destroy();
    },
  }).listeners("request")[0];
  const stopBots = scheduleBots(db);
  let stopping;
  return {
    key,
    agentBlocked,
    trustedOverride,
    port: server.address().port,
    close() {
      stopping ??= (async () => {
        const closed = new Promise((resolve) => server.close(resolve));
        for (const socket of sockets) socket.destroy();
        await closed;
        await Promise.allSettled([...accountRequests]);
        await profiles.close();
        await projects.close();
        await backup.close();
        await closeModels();
        await stopBots();
        db.close();
      })();
      return stopping;
    },
  };
}

function unavailable(res) {
  res.writeHead(503, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(
    '<!doctype html><html lang="tr"><title>Ajan kapalı · Klas</title><h1>Ajan çalışmıyor</h1><p>Hesap sayfaları açık. Sohbet için ajanı başlatın.</p><a href="/hesap">Hesabı aç</a></html>',
  );
}

export function agentEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^KLAS_(GITHUB|ADMIN|BOT|GOOGLE)_/i.test(name),
    ),
  );
}

export function localDriveRedirect(method, path, domain) {
  if (
    method !== "GET" ||
    typeof path !== "string" ||
    path.length > 8192 ||
    !path.startsWith("/hesap/drive/donus?")
  )
    return null;
  const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  const state = query.get("state"),
    code = query.get("code");
  if (!/^[\w-]{43}$/.test(state || "") || !code || code.length > 2048)
    return null;
  return (
    "http://admin." +
    domain +
    "/hesap/drive/donus?" +
    new URLSearchParams({ state, code })
  );
}

async function main() {
  if (process.argv.includes("--acil")) {
    console.log(
      await startLocal({
        dir: process.env.KLAS_LOCAL_DIR || undefined,
        emergencyOnly: true,
      }),
    );
    return;
  }
  let child;
  let shuttingDown = false;
  const withoutAgent = process.argv.includes("--ajansiz");
  const hasBuild = existsSync(join(root, "build", "index.html"));
  const local = await startLocal({
    dir: process.env.KLAS_LOCAL_DIR || undefined,
    port: Number(process.env.KLAS_LOCAL_PORT || 8080),
    agentAvailable: () =>
      Boolean(child && child.exitCode === null && child.signalCode === null),
    onLocalTrustLost() {
      if (child) signalProcessTree(child, "SIGTERM");
    },
  });
  console.log(
    "Bu modda ajan Docker olmadan çalışır. Bu bilgisayardaki dosyalara erişebilir ve komut çalıştırabilir. Tanımadığınız kişileri davet etmeyin.",
  );
  console.log("Yönetici: http://admin.localhost:" + local.port);
  console.log("Üye: http://u1.localhost:" + local.port);
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (child) {
      signalProcessTree(child, "SIGTERM");
      const force = setTimeout(
        () => signalProcessTree(child, "SIGKILL"),
        3000,
      ).unref();
      child.once("exit", () => clearTimeout(force));
    }
    await local.close();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  if (local.agentBlocked) {
    console.log(
      "Özel anahtar ayarlı. Yerel ajan aynı işletim sistemi kullanıcısıyla çalıştığı için ajansız mod etkin.",
    );
    return;
  }
  if (withoutAgent || !hasBuild) {
    console.log(
      withoutAgent
        ? "Ajansız mod etkin."
        : "build/index.html bulunamadı. Ajansız mod etkin.",
    );
    return;
  }
  if (local.trustedOverride)
    console.log(
      "Yerel ajan aynı işletim sistemi hesabıyla çalışır ve bu hesaptaki gizli dosyaları okuyabilir.",
    );
  const portCheck = createServer();
  portCheck.listen(Number(agentPort), "127.0.0.1");
  try {
    await once(portCheck, "listening");
    await new Promise((resolve) => portCheck.close(resolve));
  } catch {
    console.log(
      `Ajan portu (${agentPort}) kullanılamıyor. Hesap sayfaları açık.`,
    );
    return;
  }
  if (shuttingDown) return;
  const childEnv = agentEnvironment(process.env);
  child = spawn(
    process.execPath,
    [join(root, "bin", "agent-canvas.mjs"), "--port", agentPort],
    getProcessTreeSpawnOptions({
      cwd: root,
      stdio: "inherit",
      env: { ...childEnv, KLAS_TEAM: "1", LOCAL_BACKEND_API_KEY: local.key },
    }),
  );
  child.on("error", () => {
    child = undefined;
    console.error("Ajan başlatılamadı. Hesap sayfaları açık.");
  });
  child.on("exit", () => console.log("Ajan kapandı. Hesap sayfaları açık."));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(
      error.message.startsWith("Eski Klas") ||
        error.message.startsWith("İç model geçidi portu dolu")
        ? error.message
        : "Yerel Klas başlatılamadı. Portu ve veri klasörünü kontrol edin.",
    );
    process.exitCode = 1;
  });
}
