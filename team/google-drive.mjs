import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  createReadStream,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const driveScope = "https://www.googleapis.com/auth/drive.file";
const google = "https://www.googleapis.com";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const fields = "id,name,parents,trashed,md5Checksum,size,mimeType";
const folderMime = "application/vnd.google-apps.folder";
export class DriveError extends Error {
  constructor(message, code = "") {
    super(message);
    this.code = code;
  }
}

export function driveClient({
  env,
  dir,
  store,
  request = fetch,
  now = Date.now,
}) {
  const id = env.KLAS_GOOGLE_CLIENT_ID?.trim();
  let secret;
  try {
    secret = (
      env.KLAS_GOOGLE_CLIENT_SECRET_FILE
        ? readFileSync(env.KLAS_GOOGLE_CLIENT_SECRET_FILE, "utf8")
        : env.KLAS_GOOGLE_CLIENT_SECRET
    )?.trim();
  } catch {
    /* Missing secrets disable OAuth. */
  }
  const configured = Boolean(id && secret);
  const keyPath = join(dir, "drive.key");
  let cached;
  let refreshing;
  let connection;

  function cancel(generation) {
    if (connection && connection.generation === generation) {
      connection.controller.abort();
      connection = undefined;
    }
  }

  function connectionSignal(generation) {
    if (store.auth()?.generation !== generation)
      throw new DriveError("Drive bağlantısı değişti.");
    if (connection?.generation !== generation) {
      connection?.controller.abort();
      connection = { generation, controller: new AbortController() };
    }
    return connection.controller.signal;
  }

  function key(create = false) {
    if (create) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    const result = readFileSync(keyPath);
    if (result.length !== 32) throw Error();
    return result;
  }
  function seal(token, generation, create = false) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(create), iv);
    cipher.setAAD(Buffer.from(generation));
    return Buffer.concat([
      iv,
      cipher.update(token, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
  }
  function unseal(row) {
    const blob = Buffer.from(row.sealed, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key(), blob.subarray(0, 12));
    cipher.setAAD(Buffer.from(row.generation));
    cipher.setAuthTag(blob.subarray(-16));
    return Buffer.concat([
      cipher.update(blob.subarray(12, -16)),
      cipher.final(),
    ]).toString("utf8");
  }
  const safeFetch = async (url, options = {}, timeout = 15000) => {
    try {
      const deadline = AbortSignal.timeout(timeout);
      return await request(url, {
        ...options,
        redirect: "error",
        signal: options.signal
          ? AbortSignal.any([deadline, options.signal])
          : deadline,
      });
    } catch {
      throw new DriveError("Google Drive isteği tamamlanamadı.");
    }
  };
  async function exchange(params, refresh = false) {
    const response = await safeFetch(tokenEndpoint, {
      method: "POST",
      body: new URLSearchParams({
        ...params,
        client_id: id,
        client_secret: secret,
      }),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new DriveError("Google yetkilendirmesi okunamadı.");
    }
    if (!response.ok || !result?.access_token) {
      if (refresh && result?.error === "invalid_grant")
        throw new DriveError("Drive bağlantısı yenilenmeli", "reconnect");
      throw new DriveError("Google Drive yetkilendirmesi tamamlanamadı.");
    }
    if (
      (!refresh || result.scope !== undefined) &&
      (typeof result.scope !== "string" || result.scope.trim() !== driveScope)
    )
      throw new DriveError("Yedek için yalnızca drive.file izni verilmelidir.");
    return result;
  }
  function remember(response, generation) {
    const expires =
      now() + Math.max(0, Number(response.expires_in) || 0) * 1000;
    cached = { token: response.access_token, generation, expires };
    return cached.token;
  }
  async function access(generation) {
    const row = store.auth();
    if (!configured || !row || row.generation !== generation)
      throw new DriveError("Google Drive bağlantısı yok.");
    if (row.reconnect)
      throw new DriveError("Drive bağlantısı yenilenmeli", "reconnect");
    if (cached?.generation === generation && cached.expires - now() > 60000)
      return cached.token;
    if (refreshing?.generation === generation) return refreshing.promise;
    const promise = (async () => {
      try {
        let token;
        try {
          token = unseal(row);
        } catch {
          throw new DriveError("Drive bağlantısı yenilenmeli", "reconnect");
        }
        const response = await exchange(
          { grant_type: "refresh_token", refresh_token: token },
          true,
        );
        if (store.auth()?.generation !== generation)
          throw new DriveError("Drive bağlantısı değişti.");
        if (response.refresh_token)
          store.rotate(generation, seal(response.refresh_token, generation));
        return remember(response, generation);
      } catch (error) {
        if (error.code === "reconnect") store.reconnect(generation);
        throw error;
      }
    })();
    refreshing = { generation, promise };
    try {
      return await promise;
    } finally {
      if (refreshing?.promise === promise) refreshing = undefined;
    }
  }

  async function checked(response, missing = false) {
    if (response.ok) return response;
    if (response.status === 404 && missing) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const info = await response.json().catch(() => null);
    const reasons = info?.error?.errors?.map?.((entry) => entry.reason) || [];
    if (response.status === 403 && reasons.includes("storageQuotaExceeded"))
      throw new DriveError("Google Drive dolu", "storage");
    if (
      response.status === 429 ||
      (response.status === 403 &&
        reasons.some((reason) =>
          [
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "sharingRateLimitExceeded",
          ].includes(reason),
        ))
    )
      throw new DriveError("Google Drive istek sınırına ulaşıldı", "rate");
    if (response.status === 403)
      throw new DriveError(
        "Google Drive dosya işlemine izin vermedi.",
        "permission",
      );
    if (response.status === 401) {
      cached = undefined;
      throw new DriveError(
        "Google Drive oturumu sona erdi. Yeniden denenecek.",
      );
    }
    throw new DriveError("Google Drive işlemi tamamlanamadı.");
  }

  const quote = (value) =>
    "'" + String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'";
  const filePath = (file) => "/drive/v3/files/" + encodeURIComponent(file);
  return {
    configured,
    cancel,
    authorize(state, challenge, callback) {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: id,
        redirect_uri: callback,
        response_type: "code",
        scope: driveScope,
        access_type: "offline",
        prompt: "consent",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return url.href;
    },
    async connect(code, verifier, callback, canCommit = () => true) {
      if (!configured) throw new DriveError("Google Drive yapılandırılmamış.");
      const response = await exchange({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: callback,
      });
      if (!response.refresh_token)
        throw new DriveError(
          "Google yenileme yetkisi vermedi. Bağlantıyı yeniden kurun.",
        );
      if (!canCommit()) throw new DriveError("Yönetici oturumu sona erdi.");
      const generation = randomUUID();
      let sealed;
      try {
        sealed = seal(response.refresh_token, generation, true);
      } catch {
        throw new DriveError("Drive şifreleme anahtarı hazırlanamadı.");
      }
      cancel(store.auth()?.generation);
      store.connect(generation, sealed);
      remember(response, generation);
    },
    async disconnect() {
      const row = store.auth();
      if (!row) return;
      store.disconnect(row.generation);
      cancel(row.generation);
      cached = undefined;
      try {
        const response = await safeFetch(
          "https://oauth2.googleapis.com/revoke",
          {
            method: "POST",
            body: new URLSearchParams({ token: unseal(row) }),
          },
        );
        void response.body?.cancel().catch(() => {});
      } catch {
        /* The local credential has already been removed. */
      }
    },
    session(generation) {
      async function send(
        path,
        { method = "GET", body, headers = {}, missing = false } = {},
      ) {
        const response = await safeFetch(google + path, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: {
            Authorization: "Bearer " + (await access(generation)),
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...headers,
          },
          signal: connectionSignal(generation),
        });
        return checked(response, missing);
      }
      async function metadata(file) {
        return (
          (
            await send(filePath(file) + "?fields=" + fields, { missing: true })
          )?.json() ?? null
        );
      }
      async function find(parent, marker) {
        const q =
          "trashed = false and " +
          quote(parent) +
          " in parents and appProperties has { key = 'klas' and value = " +
          quote(marker) +
          " }";
        return (
          (
            await (
              await send(
                "/drive/v3/files?" +
                  new URLSearchParams({
                    q,
                    fields: "files(" + fields + ")",
                    pageSize: "20",
                  }),
              )
            ).json()
          ).files || []
        );
      }
      return {
        metadata,
        async folder(parent, name, marker) {
          const existing = (await find(parent, marker)).find(
            (file) => file.mimeType === folderMime,
          );
          if (existing) return existing;
          return (
            await send("/drive/v3/files?fields=" + fields, {
              method: "POST",
              body: {
                name,
                mimeType: folderMime,
                parents: [parent],
                appProperties: { klas: marker },
              },
            })
          ).json();
        },
        async upload(parent, name, marker, data, file) {
          if (!file)
            file = (await find(parent, marker)).find(
              (item) => item.mimeType !== folderMime,
            )?.id;
          if (!data.size) {
            // An empty file has no bytes to PUT to a resumable session.
            const path =
              "/upload" + (file ? filePath(file) : "/drive/v3/files");
            const boundary = randomUUID();
            const meta = {
              name,
              ...(file
                ? {}
                : { parents: [parent], appProperties: { klas: marker } }),
            };
            const response = await safeFetch(
              google + path + "?uploadType=multipart&fields=" + fields,
              {
                method: file ? "PATCH" : "POST",
                headers: {
                  Authorization: "Bearer " + (await access(generation)),
                  "Content-Type": "multipart/related; boundary=" + boundary,
                },
                signal: connectionSignal(generation),
                body:
                  "--" +
                  boundary +
                  "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
                  JSON.stringify(meta) +
                  "\r\n--" +
                  boundary +
                  "\r\nContent-Type: application/octet-stream\r\n\r\n\r\n--" +
                  boundary +
                  "--",
              },
            );
            return (await checked(response)).json();
          }
          const setup = await send(
            "/upload" +
              (file ? filePath(file) : "/drive/v3/files") +
              "?uploadType=resumable&fields=" +
              fields,
            {
              method: file ? "PATCH" : "POST",
              headers: {
                "X-Upload-Content-Length": String(data.size),
                "X-Upload-Content-Type": "application/octet-stream",
              },
              body: {
                name,
                ...(file
                  ? {}
                  : { parents: [parent], appProperties: { klas: marker } }),
              },
            },
          );
          let target;
          try {
            target = new URL(setup.headers.get("location"));
          } catch {
            throw new DriveError("Drive yükleme adresi geçersiz.");
          }
          await setup.body?.cancel();
          if (
            target.origin !== google ||
            target.username ||
            target.password ||
            !target.pathname.startsWith("/upload/drive/v3/files")
          )
            throw new DriveError("Drive yükleme adresi geçersiz.");
          const bearer = await access(generation);
          const stream = createReadStream(data.path);
          try {
            const response = await safeFetch(
              target,
              {
                method: "PUT",
                body: stream,
                duplex: "half",
                headers: {
                  Authorization: "Bearer " + bearer,
                  "Content-Type": "application/octet-stream",
                  "Content-Length": String(data.size),
                },
                signal: connectionSignal(generation),
              },
              300000,
            );
            return (await checked(response)).json();
          } finally {
            stream.destroy();
          }
        },
        async trash(file) {
          const response = await send(filePath(file) + "?fields=id", {
            method: "PATCH",
            body: { trashed: true },
            missing: true,
          });
          void response?.body?.cancel().catch(() => {});
        },
        async download(file) {
          const response = await send(filePath(file) + "?alt=media", {
            missing: true,
          });
          return response?.body ?? null;
        },
      };
    },
  };
}
