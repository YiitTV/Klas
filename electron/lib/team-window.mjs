import {
  BrowserWindow,
  dialog,
  session,
  shell,
  systemPreferences,
} from "electron";
import { join } from "node:path";
import { navigationDecision, shortcutSource } from "./team-url-policy.mjs";

export function createTeamWindow(
  { domain, host },
  { directory, icon, onFailure },
) {
  const partition = session.fromPartition("persist:klas-ekip");
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: "#0b0e14",
    icon,
    webPreferences: {
      session: partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(directory, "preload-team.cjs"),
      additionalArguments: ["--klas-team-domain=" + domain],
    },
  });
  const contents = win.webContents;
  contents.on(
    "certificate-error",
    (event, _url, _error, _certificate, callback) => {
      event.preventDefault();
      callback(false);
    },
  );
  let generation = 0;
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) generation += 1;
  });
  win.on("enter-full-screen", () => contents.send("window:full-screen", true));
  win.on("leave-full-screen", () => contents.send("window:full-screen", false));

  function route(raw, decision) {
    if (decision !== "drive" && decision !== "external") return;
    if (decision === "drive") {
      void dialog.showMessageBox(win, {
        type: "info",
        message: "Drive bağlantısını tarayıcıda, yönetici girişiyle tamamla",
      });
    }
    void shell.openExternal(raw).catch(() => {
      if (!win.isDestroyed())
        dialog.showErrorBox("Klas", "Sistem tarayıcısı açılamadı.");
    });
  }
  contents.on("will-navigate", (event) => {
    const decision = navigationDecision(event.url, domain);
    if (decision === "inside") return;
    event.preventDefault();
    route(event.url, decision);
  });
  contents.on("will-redirect", (event) => {
    if (
      !event.isMainFrame ||
      navigationDecision(event.url, domain) === "inside"
    )
      return;
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    const decision = navigationDecision(url, domain);
    if (decision === "inside") void contents.loadURL(url).catch(() => {});
    else route(url, decision);
    return { action: "deny" };
  });

  const memberOrigin = (url, isMainFrame) =>
    shortcutSource(url, domain, { mainFrame: isMainFrame, focused: true });
  const isMemberRequest = (sender, url, isMainFrame) => {
    if (win.isDestroyed() || sender !== contents) return false;
    const origin = memberOrigin(url, isMainFrame);
    return Boolean(origin && origin === memberOrigin(contents.getURL(), true));
  };
  partition.setPermissionCheckHandler(
    (sender, permission, origin, details) =>
      isMemberRequest(sender, origin, details.isMainFrame) &&
      (permission === "clipboard-sanitized-write" ||
        (permission === "media" && details.mediaType === "audio")),
  );
  partition.setPermissionRequestHandler(
    (sender, permission, callback, details) => {
      const trusted = () =>
        isMemberRequest(sender, details.requestingUrl, details.isMainFrame);
      if (!trusted()) return callback(false);
      if (permission === "clipboard-sanitized-write") return callback(true);
      if (
        permission !== "media" ||
        details.mediaTypes?.length !== 1 ||
        details.mediaTypes[0] !== "audio"
      )
        return callback(false);
      const current = generation;
      const approve = async () => {
        if (process.platform === "darwin")
          return systemPreferences.askForMediaAccess("microphone");
        if (
          process.platform === "win32" &&
          ["denied", "restricted"].includes(
            systemPreferences.getMediaAccessStatus("microphone"),
          )
        )
          return false;
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          message: "Bu oturumda mikrofon kullanımına izin verilsin mi?",
          detail: memberOrigin(details.requestingUrl, true),
          buttons: ["Reddet", "İzin ver"],
          defaultId: 0,
          cancelId: 0,
        });
        return response === 1;
      };
      void approve().then(
        (allowed) =>
          callback(Boolean(allowed && current === generation && trusted())),
        () => callback(false),
      );
    },
  );
  const handleDownload = (event, item, sender) => {
    if (sender !== contents) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({ title: "İndirilen dosyayı kaydet" });
  };
  partition.on("will-download", handleDownload);
  win.on("closed", () =>
    partition.removeListener("will-download", handleDownload),
  );

  // Use Chromium's normal certificate checks. Never retry with a certificate exception.
  contents.on(
    "did-fail-load",
    (_event, error, _description, _url, isMainFrame) => {
      if (isMainFrame && error !== -3) onFailure(win);
    },
  );
  void contents
    .loadURL("https://" + host + "." + domain + "/hesap")
    .catch(() => {});
  return { win, domain, generation: () => generation };
}
