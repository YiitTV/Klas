import { sign } from "node:crypto";
import { readFileSync } from "node:fs";

const repoPattern = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;
export const safeRepoName = (name) =>
  typeof name === "string" &&
  repoPattern.test(name) &&
  !/\/\.{1,2}$/.test(name);
export const gitSha = (sha) =>
  typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha);

export class ProjectError extends Error {}
const fail = (message) => new ProjectError(message);

export function appJwt(appId, key, time = Date.now()) {
  const now = Math.floor(time / 1000);
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const data =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iss: appId, iat: now - 30, exp: now + 510 });
  return (
    data +
    "." +
    sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")
  );
}

export function githubApp(
  env,
  request = fetch,
  now = Date.now,
  readKey = readFileSync,
) {
  const appId = env.KLAS_GITHUB_APP_ID?.trim();
  const file = env.KLAS_GITHUB_PRIVATE_KEY_FILE?.trim();
  const configured = Boolean(/^\d+$/.test(appId || "") && file);
  const cached = new Map();
  async function api(path, token, options = {}) {
    let response;
    try {
      response = await request("https://api.github.com" + path, {
        method: options.method || "GET",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Klas",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) return await response.json();
      void response.body?.cancel().catch(() => {});
    } catch {
      throw fail("GitHub isteği tamamlanamadı.");
    }
    if (options.missing && response.status === 404) return null;
    if (options.merge && [405, 409, 422].includes(response.status))
      throw fail("Dal değişti veya birleştirme çakışıyor. Farkı yeniden açın.");
    throw fail("GitHub depoya veya işleme izin vermedi.");
  }
  async function issue(repoId, fullName) {
    let jwt;
    try {
      jwt = appJwt(appId, readKey(file, "utf8"), now());
    } catch {
      throw fail("GitHub App özel anahtarı okunamadı veya geçersiz.");
    }
    const installation = await api("/repos/" + fullName + "/installation", jwt);
    if (!Number.isSafeInteger(installation?.id) || installation.id < 1)
      throw fail("Depoda GitHub App kurulumu bulunamadı.");
    const response = await api(
      "/app/installations/" + installation.id + "/access_tokens",
      jwt,
      {
        method: "POST",
        body: {
          repository_ids: [repoId],
          permissions: {
            contents: "write",
            pull_requests: "write",
            metadata: "read",
          },
        },
      },
    );
    const expires = Date.parse(response.expires_at);
    if (
      typeof response.token !== "string" ||
      !/^[\w-]+$/.test(response.token) ||
      !(expires > now())
    )
      throw fail("GitHub kurulum jetonu alınamadı.");
    return { token: response.token, expires };
  }
  async function token(repo) {
    if (!configured) throw fail("GitHub App yapılandırılmamış.");
    if (
      !safeRepoName(repo.full_name) ||
      !Number.isSafeInteger(repo.repo_id) ||
      repo.repo_id < 1
    )
      throw fail("Depo adı veya sayısal depo kimliği geçersiz.");
    const key = repo.repo_id + "/" + repo.full_name.toLowerCase();
    const entry = cached.get(key);
    if (entry?.pending) return (await entry.pending).token;
    if (entry && entry.expires - now() > 300000) return entry.token;
    const pending = issue(repo.repo_id, repo.full_name);
    cached.set(key, { pending });
    try {
      const fresh = await pending;
      cached.set(key, fresh);
      return fresh.token;
    } catch (error) {
      cached.delete(key);
      throw error;
    }
  }
  const path = (repo, suffix = "") => "/repos/" + repo.full_name + suffix;
  return {
    configured,
    token,
    async verify(repo) {
      const info = await api(path(repo), await token(repo));
      if (
        info.id !== repo.repo_id ||
        !safeRepoName(info.full_name) ||
        info.full_name.toLowerCase() !== repo.full_name.toLowerCase()
      )
        throw fail("GitHub depo kimliği ve adı eşleşmiyor.");
      if (info.private !== true || info.visibility !== "private")
        throw fail("Yalnızca gizli GitHub depoları bağlanabilir.");
      if (typeof info.default_branch !== "string" || !info.default_branch)
        throw fail("Varsayılan dal bulunamadı.");
      return {
        repo_id: info.id,
        full_name: info.full_name,
        default_branch: info.default_branch,
      };
    },
    async tip(repo, slot) {
      const ref = await api(
        path(repo, "/git/ref/heads/klas/u" + slot),
        await token(repo),
        { missing: true },
      );
      if (ref && !gitSha(ref.object?.sha))
        throw fail("GitHub dal ucu okunamadı.");
      return ref ? ref.object.sha : null;
    },
    async defaultTip(repo) {
      const branch = repo.default_branch
        .split("/")
        .map(encodeURIComponent)
        .join("/");
      const ref = await api(
        path(repo, "/git/ref/heads/" + branch),
        await token(repo),
      );
      if (!gitSha(ref.object?.sha)) throw fail("Ana dal ucu okunamadı.");
      return ref.object.sha;
    },
    async tree(repo, sha) {
      if (!gitSha(sha)) throw fail("GitHub kayıt kimliği geçersiz.");
      const auth = await token(repo);
      const commit = await api(path(repo, "/git/commits/" + sha), auth);
      if (!gitSha(commit.tree?.sha))
        throw fail("GitHub dosya ağacı okunamadı.");
      const tree = await api(
        path(repo, "/git/trees/" + commit.tree.sha + "?recursive=1"),
        auth,
      );
      if (tree.truncated !== false || !Array.isArray(tree.tree))
        throw fail("GitHub dosya ağacı tam alınamadı. Yedek tamamlanmadı.");
      return tree.tree;
    },
    async backupContent(repo, sha, archive = false) {
      if (!gitSha(sha)) throw fail("GitHub kayıt kimliği geçersiz.");
      let response;
      try {
        response = await request(
          "https://api.github.com" +
            path(repo, (archive ? "/zipball/" : "/git/blobs/") + sha),
          {
            headers: {
              Authorization: "Bearer " + (await token(repo)),
              "User-Agent": "Klas",
              "X-GitHub-Api-Version": "2022-11-28",
              Accept: archive
                ? "application/vnd.github+json"
                : "application/vnd.github.raw+json",
            },
            redirect: archive ? "manual" : "error",
            signal: AbortSignal.timeout(archive ? 15000 : 300000),
          },
        );
        if (archive && [301, 302, 303, 307, 308].includes(response.status)) {
          const location = new URL(response.headers.get("location"));
          void response.body?.cancel().catch(() => {});
          if (
            location.origin !== "https://codeload.github.com" ||
            location.username ||
            location.password ||
            location.hash
          )
            throw Error();
          response = await request(location, {
            redirect: "error",
            signal: AbortSignal.timeout(300000),
          });
        } else if (archive) throw Error();
        if (!response.ok || !response.body) throw Error();
        return response.body;
      } catch {
        void response?.body?.cancel().catch(() => {});
        throw fail("GitHub yedek içeriği güvenli biçimde indirilemedi.");
      }
    },
    async propose(repo, slot) {
      const auth = await token(repo);
      const head = "klas/u" + slot;
      const existing = await api(
        path(repo, "/pulls?") +
          new URLSearchParams({
            state: "open",
            head: repo.full_name.split("/")[0] + ":" + head,
            base: repo.default_branch,
            per_page: "1",
          }),
        auth,
      );
      if (!Array.isArray(existing))
        throw fail("GitHub onay istekleri okunamadı.");
      return (
        existing[0] ||
        api(path(repo, "/pulls"), auth, {
          method: "POST",
          body: {
            head,
            base: repo.default_branch,
            title: "Klas çalışma alanı " + slot,
          },
        })
      );
    },
    async pull(repo, number) {
      return api(path(repo, "/pulls/" + number), await token(repo));
    },
    async files(repo, number) {
      return api(
        path(repo, "/pulls/" + number + "/files?per_page=30"),
        await token(repo),
      );
    },
    async merge(repo, number, sha) {
      const result = await api(
        path(repo, "/pulls/" + number + "/merge"),
        await token(repo),
        {
          method: "PUT",
          body: { sha },
          merge: true,
        },
      );
      if (result.merged !== true)
        throw fail(
          "Birleştirme tamamlanamadı. Dalı ve çakışmaları kontrol edin.",
        );
      return gitSha(result.sha) ? result.sha : null;
    },
  };
}
