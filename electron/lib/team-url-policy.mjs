import { isExternalBrowsableUrl } from "./window-url-policy.mjs";

const member = /^u[1-9][0-9]*$/;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function httpsUrl(raw) {
  if (typeof raw !== "string") return null;
  const host = /^https:\/\/([a-z0-9.-]+)(?:[/?#]|$)/i
    .exec(raw)?.[1]
    .toLowerCase();
  if (!host || host.length > 253 || /[\\\x00-\x20\x7f]/.test(raw)) return null;
  const parts = host.split(".");
  if (
    parts.length < 2 ||
    !/[a-z]/.test(parts.at(-1)) ||
    parts.some((p) => !label.test(p) || p.startsWith("xn--"))
  )
    return null;
  try {
    const url = new URL(raw);
    return url.hostname === host ? url : null;
  } catch {
    return null;
  }
}

export function parseTeamAddress(input) {
  if (typeof input !== "string" || input.length > 4096) return null;
  const value = input.trim();
  const url = httpsUrl(
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : "https://" + value,
  );
  if (!url) return null;
  const [first, ...rest] = url.hostname.split(".");
  if (first !== "admin" && !member.test(first))
    return { domain: url.hostname, host: "u1" };
  if (rest.length < 2) return null;
  return { domain: rest.join("."), host: first };
}

function teamHost(url, domain) {
  const suffix = "." + domain;
  if (!url?.hostname.endsWith(suffix)) return "";
  const prefix = url.hostname.slice(0, -suffix.length);
  return prefix === "admin" || member.test(prefix) ? prefix : "";
}

export function navigationDecision(raw, domain) {
  const url = httpsUrl(raw);
  const host = teamHost(url, domain);
  if (host === "admin" && url.pathname === "/hesap/drive/bagla") return "drive";
  if (host || url?.hostname === "github.com") return "inside";
  return isExternalBrowsableUrl(raw) ? "external" : "deny";
}

export function shortcutSource(raw, domain, { mainFrame, focused }) {
  if (!mainFrame || !focused) return null;
  const url = httpsUrl(raw);
  return member.test(teamHost(url, domain)) ? url.origin : null;
}
