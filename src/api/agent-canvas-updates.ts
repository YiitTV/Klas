/**
 * Source of truth for "is a newer Klas published?".
 *
 * Klas is not on npm; its version is the one in the fork's main branch. The
 * upstream npm package must not be used here: its update commands would
 * replace Klas with OpenHands.
 */
const LATEST_VERSION_URL =
  "https://raw.githubusercontent.com/YiitTV/Klas/main/package.json";

export const AGENT_CANVAS_RELEASE_NOTES_URL =
  "https://github.com/YiitTV/Klas/commits/main";

/** Literal shell commands — intentionally not localized. */
export const AGENT_CANVAS_UPDATE_COMMANDS = {
  npm: "git pull; npm ci; npm run build",
  docker: "git pull && npm run build:docker",
} as const;

export async function fetchLatestAgentCanvasVersion(
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(LATEST_VERSION_URL, {
    signal,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`version check responded ${response.status}`);
  }
  const body: unknown = await response.json();
  const version = (body as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || !version.trim()) {
    throw new Error("version check response missing version");
  }
  return version.trim();
}
