// Temporary Docker integration test. Only the expensive model/agent processes
// are replaced. Exercise the real Caddy rules, database, cookies and TLS.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { request } from "node:https";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { deployment } from "./setup.mjs";

const root = mkdtempSync(
  join(dirname(fileURLToPath(import.meta.url)), ".team-check-"),
);
const { compose, caddy } = deployment("klas.localhost", 2);
compose.name = "klas-check-" + randomBytes(6).toString("hex");
compose.services.edge.ports = ["127.0.0.1:19443:443"];
for (const name of ["agent1", "agent2"]) {
  const svc = compose.services[name];
  svc.image = "node:24-slim";
  svc.command = [
    "node",
    "-e",
    `
    require("http").createServer((req,res)=>{
      if(req.headers.cookie) return res.writeHead(403).end();
      if(req.url.startsWith("/api/conversations/search")){
        if(req.headers["x-session-api-key"]!==process.env.LOCAL_BACKEND_API_KEY)return res.writeHead(403).end();
        return res.end(JSON.stringify({items:[{id:"1",title:"${name}-private"}]}));
      }
      res.end("${name}");
    }).listen(8000)
  `,
  ];
}
writeFileSync(join(root, "compose.json"), JSON.stringify(compose), {
  mode: 0o600,
});
writeFileSync(join(root, "Caddyfile"), caddy);
const docker = (...args) =>
  execFileSync("docker", ["compose", "-f", "compose.json", ...args], {
    cwd: root,
    encoding: "utf8",
  });
let ca;
function call(prefix, path, cookie = "", form) {
  const host = prefix + ".klas.localhost";
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 19443,
        servername: host,
        ca,
        method: form ? "POST" : "GET",
        path,
        headers: {
          host,
          cookie,
          origin: "https://" + host,
          "content-type": "application/x-www-form-urlencoded",
        },
      },
      (res) => {
        let body = "";
        res.on("data", (data) => {
          body += data;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body,
            cookie: res.headers["set-cookie"]?.[0]?.split(";")[0],
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(form ? new URLSearchParams(form).toString() : undefined);
  });
}
try {
  docker("config", "--quiet");
  docker("up", "-d");
  for (let i = 0; i < 30; i++) {
    try {
      docker(
        "cp",
        "edge:/data/caddy/pki/authorities/local/root.crt",
        "root.crt",
      );
      ca = readFileSync(join(root, "root.crt"));
      if ((await call("admin", "/hesap")).status === 401) break;
    } catch {
      /* wait for the initial local certificate */
    }
    await delay(1000);
  }
  const code = docker(
    "exec",
    "-T",
    "accounts",
    "node",
    "server.mjs",
    "bootstrap",
  ).trim();
  const password = randomBytes(24).toString("hex");
  const owner = await call("admin", "/hesap/giris", "", {
    name: "admin",
    password,
    code,
  });
  assert.equal(owner.status, 303);
  const invitation = await call("admin", "/hesap/davet", owner.cookie, {
    name: "ada",
  });
  assert.equal(invitation.status, 201);
  const token = invitation.body.match(/<code>([\w-]{43})<\/code>/)[1];
  const user = await call("u1", "/hesap/giris", "", {
    name: "ada",
    password,
    code: token,
  });
  assert.equal(user.status, 303);
  assert.equal((await call("u1", "/canvas/", user.cookie)).body, "agent1");
  for (const path of [
    "/canvas/",
    "/api/conversations/search",
    "/sockets",
    "/server_info",
  ]) {
    assert.equal((await call("u2", path, user.cookie)).status, 303);
    assert.equal((await call("u1", path)).status, 303);
  }
  assert.equal(
    (await call("u1", "/hesap/sohbetler?uye=2", user.cookie)).status,
    403,
  );
  assert.match(
    (await call("admin", "/hesap/sohbetler?uye=1", owner.cookie)).body,
    /agent1-private/,
  );
  assert.equal((await call("u1", "/hesap/cikis", user.cookie, {})).status, 303);
  assert.equal((await call("u1", "/canvas/", user.cookie)).status, 303);
  console.log("Klas team access checks passed");
} finally {
  try {
    docker("down", "-v");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
