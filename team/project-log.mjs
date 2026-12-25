import { esc } from "./pages.mjs";
import { stages } from "./plan.mjs";
import { ProjectError } from "./github-app.mjs";

const timestamp = (time) =>
  new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(time);
const day = (value, fallback, end = false) => {
  if (!value) return fallback;
  const time = Date.parse(value + "T00:00:00+03:00");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(time) ||
    new Date(time + 10800000).toISOString().slice(0, 10) !== value
  )
    throw new ProjectError("Geçerli bir tarih aralığı seçin.");
  return time + (end ? 86400000 : 0);
};
const whole = (value, fallback) => {
  if (value === null || value === "") return fallback;
  const number = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(number) ||
    number > 100000000
  )
    throw new ProjectError("Günlük süzgeci geçersiz.");
  return number;
};
const labels = {
  connected: "Depo bağlandı",
  detached: "Depo ayrıldı",
  saved: "Kayıt yapıldı",
  restored: "Geri dönüldü",
  proposed: "Onaya gönderildi",
  accepted: "Kabul edildi",
  returned: "Geri gönderildi",
  updated: "Güncelleme alındı",
  task: "Görev durumu değişti",
};
function details(row) {
  const data = row.detail;
  const subject =
    row.kind === "task"
      ? data.title +
        " · " +
        (stages[data.from] ?? "") +
        " → " +
        (stages[data.to] ?? "")
      : [
          data.repo,
          data.pull ? "PR #" + data.pull : "",
          data.target ? "Kayıt " + data.target.slice(0, 12) : "",
        ]
          .filter(Boolean)
          .join(" · ");
  return {
    subject,
    note: data.note || "",
    files: data.files || [],
    count: data.count ?? 0,
  };
}
// Values stay on one line and never start one, so only inline syntax needs an
// escape. The report must also read well when opened as plain text.
const markdown = (value) =>
  String(value ?? "")
    .replace(/[\x00-\x20\x7f\u2028\u2029]/gu, " ")
    .replace(/[\\`*_[\]<>&|~]/g, "\\$&");
export function projectJournal(db, project, query, download = false) {
  const filters = {
    from: day(query.get("basla"), -8640000000000000),
    to: day(query.get("bitis"), 8640000000000000, true),
    slot: whole(query.get("uye"), null),
  };
  if (filters.from >= filters.to)
    throw new ProjectError("Başlangıç tarihi bitiş tarihinden sonra olamaz.");
  const people = db.projectLogPeople(project.id);
  const total = db.projectLogCount(project.id, filters);
  const page = Math.min(
    whole(query.get("sayfa"), 0),
    Math.max(0, Math.ceil(total / 50) - 1),
  );
  const base =
    "/hesap/gunluk?" +
    new URLSearchParams({
      proje: String(project.id),
      basla: query.get("basla") || "",
      bitis: query.get("bitis") || "",
      uye: filters.slot === null ? "" : String(filters.slot),
    });
  if (download) {
    const lines = ["# " + markdown(project.name) + " · Proje günlüğü", ""];
    for (let offset = 0; offset * 50 < total; offset++) {
      for (const row of db.projectLog(project.id, filters, offset, true)) {
        const { subject, note, files, count } = details(row);
        lines.push(
          "- " +
            markdown(timestamp(row.at)) +
            " · " +
            markdown(row.login) +
            " · " +
            markdown(labels[row.kind]),
          ...(subject ? ["  - İş: " + markdown(subject)] : []),
          ...(row.sha ? ["  - Kayıt: " + markdown(row.sha)] : []),
          ...(note ? ["  - Neden: " + markdown(note)] : []),
          ...(count
            ? [
                "  - Dosyalar (" +
                  count +
                  "): " +
                  files.map(markdown).join(", "),
              ]
            : []),
        );
      }
    }
    return lines.join("\n") + "\n";
  }
  const rows = db.projectLog(project.id, filters, page);
  const list = rows
    .map((row) => {
      const { subject, note, files, count } = details(row);
      return `<article><h2>${esc(labels[row.kind])}</h2><p><time>${esc(timestamp(row.at))}</time> · ${esc(row.login)}${row.sha ? " · " + esc(row.sha.slice(0, 12)) : ""}</p>
      ${subject ? "<p>" + esc(subject) + "</p>" : ""}${note ? "<p>" + esc(note) + "</p>" : ""}
      ${count ? "<p>Değişen dosya · " + count + "</p><ul>" + files.map((file) => "<li>" + esc(file) + "</li>").join("") + "</ul>" : ""}</article>`;
    })
    .join("");
  return `<section class="klas-plan"><h1>${esc(project.name)} · Proje günlüğü</h1>
  <p><a href="/hesap/plan?proje=${project.id}">Proje planına dön</a></p>
  <form method="get"><input type="hidden" name="proje" value="${project.id}">
  <label>Başlangıç <input type="date" name="basla" value="${esc(query.get("basla"))}"></label>
  <label>Bitiş <input type="date" name="bitis" value="${esc(query.get("bitis"))}"></label>
  <label>Kişi <select name="uye"><option value="">Herkes</option>
  ${people.map((item) => `<option value="${item.slot}" ${item.slot === filters.slot ? "selected" : ""}>${esc(item.login)}</option>`).join("")}
  </select></label><button>Süz</button></form>
  <p><a href="${esc(base + "&indir=1")}">Rapor olarak indir</a></p>
  ${list || "<p>Bu aralıkta kayıt yok.</p>"}
  <p>${page ? `<a href="${esc(base + "&sayfa=" + (page - 1))}">Yeni kayıtlar</a> ` : ""}
  ${(page + 1) * 50 < total ? `<a href="${esc(base + "&sayfa=" + (page + 1))}">Eski kayıtlar</a>` : ""}</p></section>`;
}
