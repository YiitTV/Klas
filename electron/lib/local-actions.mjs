import { readFile, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";

const extensions = ["exe", "cmd", "bat"];
const validTarget = (path) =>
  typeof path === "string" &&
  /^[a-z]:\\[^\x00-\x1f:]*\.(exe|cmd|bat)$/i.test(path) &&
  win32.normalize(path) === path;

// No renderer-supplied paths or shell arguments. Only a native picker can
// register a local target. Always show the full target again before launch.
export function createLocalActions({ app, dialog, shell }) {
  let busy = false;
  return async (win, input, trusted) => {
    if (busy || typeof input !== "string" || !trusted()) return;
    busy = true;
    const info = (message, detail) =>
      dialog.showMessageBox(win, {
        title: "Klas · Bu bilgisayar",
        message,
        detail,
      });
    const confirm = async (message, detail, button) => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        title: "Klas · Bu bilgisayar",
        message,
        detail,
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
        (op && name === "cmd")
      ) {
        await info(
          "Bilgisayar kısayolları",
          [
            "/pc ekle oyun   ·   Oyun dosyasını seç",
            "oyunu aç   ·   Kaydettiğin oyunu başlat",
            "/pc cmd   ·   Komut İstemi’ni aç",
            "/pc ekle test   ·   Hazır bir .cmd veya .bat dosyası seç",
            "/pc test   ·   Kaydettiğin testi çalıştır",
            "/pc sil test   ·   Kısayolu kaldır",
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
          filters: [{ name: "Program veya komut dosyası", extensions }],
        });
        if (canceled || !trusted()) return;
        const target = filePaths[0];
        if (!validTarget(target)) throw new Error();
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
          name === "cmd"
            ? win32.join(process.env.SystemRoot, "System32", "cmd.exe")
            : actions.get(name);
        if (!target) {
          await info(
            "Kısayol bulunamadı",
            "Önce /pc ekle " + name + " yazıp dosyayı seçin.",
          );
          return;
        }
        if (!op) {
          if (!validTarget(target)) throw new Error();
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
