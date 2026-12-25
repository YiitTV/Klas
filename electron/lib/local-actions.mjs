import { readFile, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import {
  checkLocalTarget,
  launchLinuxFile,
  linuxTerminal,
} from "./local-targets.mjs";

const extensions = ["exe", "cmd", "bat"];

// No renderer-supplied paths or shell arguments. Only a native picker can
// register a local target. Always show the full target again before launch.
export function createLocalActions({
  app,
  dialog,
  shell,
  platform = process.platform,
}) {
  let busy = false;
  const linux = platform === "linux";
  const terminal = linux ? "terminal" : "cmd";
  return async (win, input, trusted, origin) => {
    if (busy || typeof input !== "string" || input.length > 100 || !trusted())
      return;
    if (origin && input && !/^[\p{L}\d_-]{1,40}$/u.test(input.trim())) return;
    busy = true;
    const info = (message, detail) =>
      dialog.showMessageBox(win, {
        title: "Klas · Bu bilgisayar",
        message,
        detail: origin ? detail + "\n\nİsteyen adres: " + origin : detail,
      });
    const confirm = async (message, detail, button) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: "Klas · Bu bilgisayar",
        message,
        detail: origin ? detail + "\n\nİsteyen adres: " + origin : detail,
        buttons: ["İptal", button],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1 && trusted();
    };
    try {
      const file = join(app.getPath("userData"), "klas-actions.json");
      let actions = new Map();
      try {
        actions = new Map(
          Object.entries(JSON.parse(await readFile(file, "utf8"))),
        );
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!trusted()) return;
      const command = input.trim().toLocaleLowerCase("tr-TR");
      const match = /^(?:(ekle|sil) )?([\p{L}\d_-]{1,40})$/u.exec(command);
      const [, op, name] = match ?? [];
      if (
        !name ||
        ["ekle", "sil", "ayarlar"].includes(name) ||
        (op && (origin || name === terminal))
      ) {
        await info(
          "Bilgisayar kısayolları",
          [
            ...(origin
              ? ["Kısayolları eklemek veya kaldırmak için yerel modu açın."]
              : [
                  "/pc ekle oyun   ·   Oyun dosyasını seç",
                  linux
                    ? "/pc ekle test   ·   Çalıştırılabilir bir dosya seç"
                    : "/pc ekle test   ·   Hazır bir .cmd veya .bat dosyası seç",
                  "/pc sil test   ·   Kısayolu kaldır",
                ]),
            "oyunu aç   ·   Kaydettiğin oyunu başlat",
            linux
              ? "/pc terminal   ·   Terminali aç"
              : "/pc cmd   ·   Komut İstemi’ni aç",
            "/pc test   ·   Kaydettiğin testi çalıştır",
            "",
            "Kayıtlı kısayollar: " + ([...actions.keys()].join(", ") || "Yok"),
          ].join("\n"),
        );
        return;
      }
      if (op === "ekle") {
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
          title: "Kısayol ekle · " + name,
          properties: ["openFile"],
          ...(!linux && {
            filters: [{ name: "Program veya komut dosyası", extensions }],
          }),
        });
        if (canceled || !trusted()) return;
        const target = filePaths[0];
        if (!(await checkLocalTarget(target, platform)) || !trusted())
          throw new Error();
        if (
          !(await confirm(
            "Kısayol kaydedilsin mi?",
            name + "\n" + target,
            "Kaydet",
          ))
        )
          return;
        actions.set(name, target);
      } else {
        const target =
          name === terminal
            ? linux
              ? await linuxTerminal()
              : win32.join(process.env.SystemRoot, "System32", "cmd.exe")
            : actions.get(name);
        if (!target) {
          await info(
            "Kısayol bulunamadı",
            name === terminal
              ? "Desteklenen bir terminal bulunamadı."
              : "Yerel modda /pc ekle " + name + " yazıp dosyayı seçin.",
          );
          return;
        }
        if (!op) {
          if (!(await checkLocalTarget(target, platform)) || !trusted())
            throw new Error();
          if (
            !(await confirm(
              "Bu bilgisayarda çalıştırılsın mı?",
              name +
                "\n" +
                target +
                "\n\nYalnızca güvendiğiniz dosyaları çalıştırın.",
              "Çalıştır",
            ))
          )
            return;
          if (linux) {
            if ((await checkLocalTarget(target, platform)) && trusted())
              await launchLinuxFile(target);
            return;
          }
          const error = await shell.openPath(target);
          if (error) await info("Dosya açılamadı", error);
          return;
        }
        if (
          !(await confirm(
            "Kısayol kaldırılsın mı?",
            name + "\nDosya silinmez.",
            "Kaldır",
          ))
        )
          return;
        actions.delete(name);
      }
      await writeFile(
        file,
        JSON.stringify(Object.fromEntries(actions), null, 2),
      );
    } catch {
      if (trusted())
        await info(
          "İşlem tamamlanamadı",
          "Yerel dosyayı ve erişim izinlerini kontrol edin.",
        );
    } finally {
      busy = false;
    }
  };
}
