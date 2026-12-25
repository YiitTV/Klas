import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import { posix, win32 } from "node:path";

const terminals = [
  "/usr/bin/x-terminal-emulator",
  "/usr/bin/gnome-terminal",
  "/usr/bin/konsole",
  "/usr/bin/xfce4-terminal",
  "/usr/bin/xterm",
];

export function validLocalPath(path, platform) {
  if (typeof path !== "string" || /[\x00-\x1f\x7f]/.test(path)) return false;
  if (platform === "win32") {
    return (
      /^[a-z]:\\[^:]*\.(exe|cmd|bat)$/i.test(path) &&
      win32.normalize(path) === path
    );
  }
  return (
    platform === "linux" &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.endsWith("/") &&
    !path.toLowerCase().endsWith(".desktop") &&
    posix.normalize(path) === path
  );
}

export async function checkLocalTarget(path, platform) {
  if (!validLocalPath(path, platform)) return false;
  if (platform === "win32") return true;
  try {
    if (!(await lstat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function linuxTerminal() {
  for (const candidate of terminals) {
    const path = await realpath(candidate).catch(() => null);
    if (path && (await checkLocalTarget(path, "linux"))) return path;
  }
  return null;
}

export function launchLinuxFile(path) {
  return new Promise((resolve, reject) => {
    const child = spawn(path, [], {
      shell: false,
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
