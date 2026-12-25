const { contextBridge, ipcRenderer } = require("electron");

const domain = process.argv
  .find((arg) => arg.startsWith("--klas-team-domain="))
  ?.slice("--klas-team-domain=".length);
const suffix = "." + domain;
const host = window.location.hostname;
const prefix = host.endsWith(suffix) ? host.slice(0, -suffix.length) : "";
const isMember = /^u[1-9][0-9]*$/.test(prefix);
if (
  process.isMainFrame &&
  domain &&
  window.location.protocol === "https:" &&
  !window.location.port &&
  (prefix === "admin" || isMember)
) {
  let fullScreen = Boolean(ipcRenderer.sendSync("window:full-screen:get"));
  const listeners = new Set();
  ipcRenderer.on("window:full-screen", (_event, value) => {
    fullScreen = Boolean(value);
    for (const listener of listeners) listener(fullScreen);
  });
  contextBridge.exposeInMainWorld("desktopShell", {
    platform: process.platform,
    isFullScreen: () => fullScreen,
    onFullScreenChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...(isMember &&
      ["win32", "linux"].includes(process.platform) && {
        localAction: (action) =>
          ipcRenderer.invoke("klas:local-action", action),
      }),
  });
}
