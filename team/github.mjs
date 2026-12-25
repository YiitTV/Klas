import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { digest, secret } from "./accounts.mjs";

export const githubLogin = /^[a-z\d]+(?:-[a-z\d]+)*$/i;
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const identity = (user) =>
  user?.type === "User" &&
  validId(user.id) &&
  typeof user.login === "string" &&
  user.login.length <= 39 &&
  githubLogin.test(user.login);

export function github(env, request) {
  const id = env.KLAS_GITHUB_CLIENT_ID?.trim();
  const adminId = /^\d+$/.test(env.KLAS_ADMIN_GITHUB_ID || "")
    ? Number(env.KLAS_ADMIN_GITHUB_ID)
    : null;
  let clientSecret;
  try {
    clientSecret = (
      env.KLAS_GITHUB_CLIENT_SECRET_FILE
        ? readFileSync(env.KLAS_GITHUB_CLIENT_SECRET_FILE, "utf8")
        : env.KLAS_GITHUB_CLIENT_SECRET
    )?.trim();
  } catch {
    // An unreadable secret disables OAuth.
  }
  const configured = Boolean(id && clientSecret && validId(adminId));
  const headers = { Accept: "application/json", "User-Agent": "Klas" };
  const fetchGitHub = (url, options = {}) =>
    request(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  const userEndpoint = "https://api.github.com/user";

  return {
    configured,
    adminId,
    authorize(state, verifier, callback) {
      const url = new URL("https://github.com/login/oauth/authorize");
      url.search = new URLSearchParams({
        client_id: id,
        redirect_uri: callback,
        state,
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      });
      return url.href;
    },
    async exchange(code, verifier, callback) {
      const response = await fetchGitHub(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            client_id: id,
            client_secret: clientSecret,
            code,
            code_verifier: verifier,
            redirect_uri: callback,
          }),
        },
      );
      if (!response.ok) throw Error();
      const { access_token: token } = await response.json();
      if (typeof token !== "string" || !token) throw Error();
      const profile = await fetchGitHub(userEndpoint, {
        headers: { ...headers, Authorization: "Bearer " + token },
      });
      if (!profile.ok) throw Error();
      const user = await profile.json();
      if (!identity(user)) throw Error();
      return { id: user.id, login: user.login };
    },
    async lookup(login) {
      const response = await fetchGitHub(
        userEndpoint + "s/" + encodeURIComponent(login),
        { headers },
      );
      if (response.status === 404) return null;
      if (!response.ok) throw Error();
      const user = await response.json();
      return identity(user) ? { id: user.id, login: user.login } : null;
    },
  };
}

export function shortLived(now, lifetime, limit = 256) {
  const records = new Map();
  return {
    add(value) {
      for (const [key, item] of records) {
        if (item.expires <= now()) records.delete(key);
      }
      if (records.size >= limit) return null;
      const token = secret();
      records.set(digest(token), { value, expires: now() + lifetime });
      return token;
    },
    get(token, matches, consume = false) {
      if (!/^[\w-]{43}$/.test(token || "")) return null;
      const key = digest(token);
      const item = records.get(key);
      if (!item) return null;
      if (item.expires <= now()) {
        records.delete(key);
        return null;
      }
      if (!matches(item.value)) return null;
      if (consume) records.delete(key);
      return item.value;
    },
    remove(matches) {
      for (const [key, item] of records)
        if (matches(item.value)) records.delete(key);
    },
  };
}
