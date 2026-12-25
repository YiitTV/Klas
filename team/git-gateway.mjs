import { createHmac, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { safeRepoName } from "./github-app.mjs";

const maxBody = 200 * 1024 * 1024;
const maxCommands = 64 * 1024;
const zero = "0".repeat(40);
export const gitPassword = (key) =>
  createHmac("sha256", key).update("klas-git").digest("hex");

class GitRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const reject = (status, message) => {
  throw new GitRequestError(status, message);
};

export async function inspectPush(chunks, slot) {
  const buffered = [];
  let prefix = Buffer.alloc(0);
  let length;
  let seen = 0;
  for (;;) {
    const next = await chunks.next();
    if (next.done) reject(400, "Git komut bölümü eksik.");
    const chunk = Buffer.from(next.value);
    seen += chunk.length;
    if (seen > maxBody) reject(413, "Git gövdesi 200 MB sınırını aşıyor.");
    buffered.push(chunk);
    if (prefix.length < 4) {
      prefix = Buffer.concat([
        prefix,
        chunk.subarray(0, maxCommands - prefix.length),
      ]);
    } else if (prefix.length < (length ?? maxCommands) + 4) {
      prefix = Buffer.concat([
        prefix,
        chunk.subarray(0, maxCommands - prefix.length),
      ]);
    }
    if (prefix.length < 4) continue;
    const header = prefix.toString("latin1", 0, 4);
    if (!/^[a-f\d]{4}$/i.test(header))
      reject(400, "Git pkt-line başlığı geçersiz.");
    length = Number.parseInt(header, 16);
    if (length < 5 || length + 4 > maxCommands)
      reject(400, "Git komut uzunluğu geçersiz.");
    if (prefix.length < length + 4) continue;
    if (prefix.toString("latin1", length, length + 4) !== "0000")
      reject(403, "Yalnızca tek ve imzasız dal güncellemesi kabul edilir.");
    const command = prefix.toString("latin1", 4, length);
    const match =
      /^([a-f0-9]{40}) ([a-f0-9]{40}) (refs\/heads\/[^\x00\s]+)\x00([\x20-\x7e]*)\n?$/.exec(
        command,
      );
    if (!match || match[0].length !== command.length)
      reject(400, "Git dal komutu geçersiz.");
    const [, old, nextId, ref, capabilities] = match;
    if (
      nextId === zero ||
      ref !== "refs/heads/klas/u" + slot ||
      /(?:^| )push-(?:options|cert)(?:[ =]|$)/.test(capabilities)
    )
      reject(403, "Bu dal işlemi kabul edilmiyor.");
    return { old, nextId, buffered };
  }
}

export function gitGateway({ db, keys, app, request = fetch }) {
  const passwords = keys.map((key) => Buffer.from(gitPassword(key), "hex"));
  return async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(300000),
    ]);
    try {
      const match =
        /^\/git\/([1-9]\d{0,14})\.git\/(?:info\/refs\?service=(git-(?:upload|receive)-pack)|(git-(?:upload|receive)-pack))$/.exec(
          req.url || "",
        );
      if (!match || req.method !== (match[2] ? "GET" : "POST"))
        reject(404, "Git uç noktası bulunamadı.");
      const basic = /^Basic ([A-Za-z0-9+/=]{1,256})$/i.exec(
        req.headers.authorization || "",
      );
      const credentials = basic
        ? Buffer.from(basic[1], "base64").toString("utf8")
        : "";
      const auth = /^klas:([a-f0-9]{64})$/.exec(credentials);
      let slot = 0;
      if (auth) {
        const supplied = Buffer.from(auth[1], "hex");
        for (const [index, password] of passwords.entries())
          if (timingSafeEqual(password, supplied)) slot = index + 1;
      }
      if (!slot) reject(401, "Git kimlik bilgisi geçersiz.");
      if (!db.modelAllowed(slot)) reject(403, "Git erişimi kapalı.");
      const repo = db.projectRepo(Number(match[1]));
      if (!repo || !safeRepoName(repo.full_name))
        reject(404, "Projeye depo bağlı değil.");
      if (!app.configured) reject(503, "GitHub App yapılandırılmamış.");
      const service = match[2] || match[3];
      const suffix = match[2] ? "info/refs?service=" + service : service;
      const headers = {};
      let body;
      if (match[3]) {
        // Git compresses long fetch negotiations. Those carry no ref updates, so
        // they pass through as they are. A push must stay readable for the check.
        const encoding = req.headers["content-encoding"];
        if (encoding === "gzip" && service === "git-upload-pack")
          headers["Content-Encoding"] = "gzip";
        else if (encoding && encoding !== "identity")
          reject(415, "Sıkıştırılmış Git istek gövdesi kabul edilmiyor.");
        if (Number(req.headers["content-length"]) > maxBody)
          reject(413, "Git gövdesi 200 MB sınırını aşıyor.");
        if (
          req.headers["content-type"] !==
          "application/x-" + service + "-request"
        )
          reject(415, "Git içerik türü geçersiz.");
        headers["Content-Type"] = "application/x-" + service + "-request";
        const input = req.iterator({ destroyOnReturn: false });
        // Before a push over http.postBuffer (1 MB) Git sends a lone flush packet
        // to test its credentials. It changes nothing, so answer it here.
        if (
          service === "git-receive-pack" &&
          req.headers["content-length"] === "4"
        ) {
          let probe = "";
          for await (const chunk of input) probe += chunk.toString("latin1");
          if (probe !== "0000") reject(400, "Git komut bölümü eksik.");
          res.writeHead(200, {
            "Content-Type": "application/x-git-receive-pack-result",
            "Cache-Control": "no-store",
          });
          return void res.end();
        }
        let initial = [];
        if (service === "git-receive-pack") {
          const command = await inspectPush(input, slot);
          initial = command.buffered;
          const currentRepo = await app.verify(repo);
          if (
            currentRepo.default_branch !== repo.default_branch ||
            currentRepo.default_branch === "klas/u" + slot
          )
            reject(
              403,
              "Varsayılan dal değişti. Yönetici depo bağlantısını kontrol etmeli.",
            );
          const current = await app.tip(repo, slot);
          if (command.old !== (current ?? zero))
            reject(409, "Dal değişti. Güncelleyip yeniden deneyin.");
        }
        async function* limited() {
          let size = 0;
          for (const chunk of initial) {
            size += chunk.length;
            yield chunk;
          }
          for await (const chunk of input) {
            size += chunk.length;
            if (size > maxBody)
              reject(413, "Git gövdesi 200 MB sınırını aşıyor.");
            yield chunk;
          }
        }
        body = Readable.from(limited());
      }
      const token = await app.token(repo);
      if (
        !db.modelAllowed(slot) ||
        db.projectRepo(repo.project_id)?.repo_id !== repo.repo_id
      )
        reject(403, "Git erişimi değişti.");
      const basicToken = Buffer.from("x-access-token:" + token).toString(
        "base64",
      );
      const upstream = await request(
        "https://github.com/" + repo.full_name + ".git/" + suffix,
        {
          method: req.method,
          headers: {
            ...headers,
            Authorization: "Basic " + basicToken,
            ...(service === "git-upload-pack" &&
            req.headers["git-protocol"] === "version=2"
              ? { "Git-Protocol": "version=2" }
              : {}),
          },
          ...(body ? { body, duplex: "half" } : {}),
          redirect: "error",
          signal,
        },
      );
      if (!upstream.ok || !upstream.body) {
        void upstream.body?.cancel().catch(() => {});
        reject(502, "GitHub Git işlemini tamamlayamadı.");
      }
      res.writeHead(200, {
        "Content-Type":
          "application/x-" +
          service +
          (match[2] ? "-advertisement" : "-result"),
        "Cache-Control": "no-store",
      });
      async function* safeResponse(chunks) {
        const secrets = [Buffer.from(token), Buffer.from(basicToken)];
        const keep = Math.max(...secrets.map((secret) => secret.length)) - 1;
        let tail = Buffer.alloc(0);
        for await (const chunk of chunks) {
          const data = Buffer.concat([tail, Buffer.from(chunk)]);
          if (secrets.some((secret) => data.includes(secret)))
            throw new Error("Unexpected credential in Git response");
          const boundary = Math.max(0, data.length - keep);
          if (boundary) yield data.subarray(0, boundary);
          tail = data.subarray(boundary);
        }
        if (tail.length) yield tail;
      }
      await pipeline(Readable.fromWeb(upstream.body), safeResponse, res, {
        signal,
      });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      const safe =
        error instanceof GitRequestError
          ? error
          : error.cause instanceof GitRequestError
            ? error.cause
            : null;
      const status = safe?.status ?? 502;
      res.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
        ...(status === 401
          ? { "WWW-Authenticate": 'Basic realm="Klas Git"' }
          : {}),
      });
      res.end(safe?.message ?? "GitHub Git işlemi tamamlanamadı.");
    } finally {
      req.resume();
    }
  };
}
