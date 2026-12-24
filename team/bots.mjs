import { nav } from "./board.mjs";
import { esc } from "./pages.mjs";
import { week, stages } from "./plan.mjs";
const schedules = new Map([
  ["off", "Yalnızca çağrılınca"],
  ["daily", "Her gün"],
  ["work", "Hafta içi"],
  ...[
    "Pazar",
    "Pazartesi",
    "Salı",
    "Çarşamba",
    "Perşembe",
    "Cuma",
    "Cumartesi",
  ].map((day, i) => [String(i), day]),
]);
const types = new Map([
  ["plan", "Günlük plan"],
  ["week", "Haftalık rapor"],
  ["ai", "Özel yapay zekâ"],
  ["pc", "Bilgisayar kısayolu"],
]);
const local = (ms) => new Date(ms + 10800000).toISOString();
export function config(f, plan, now = Date.now()) {
  const name = f.name?.trim().toLowerCase(),
    project = Number(f.project),
    prompt = f.prompt?.trim() || "",
    shortcut = f.shortcut?.trim() || "";
  if (
    !/^[a-z][a-z0-9_-]{1,23}$/.test(name || "") ||
    !plan.projects.some((p) => p.id === project) ||
    !types.has(f.type) ||
    !schedules.has(f.schedule) ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time)
  )
    throw Error("Proje, bot adı ve çalışma saatini kontrol edin.");
  if (f.type === "ai" && (!prompt || prompt.length > 1500))
    throw Error("Bot için en fazla 1500 karakterlik bir talimat yazın.");
  if (
    f.type === "pc" &&
    (!/^[\p{L}\d_-]{1,40}$/u.test(shortcut) ||
      /^(cmd|ekle|sil|ayarlar)$/i.test(shortcut))
  )
    throw Error("Kayıtlı kısayolun adını girin.");
  return {
    name,
    project,
    type: f.type,
    prompt: f.type === "ai" ? prompt : "",
    shortcut: f.type === "pc" ? shortcut : "",
    schedule: f.schedule,
    time: f.time,
    since: now,
  };
}
export function due(b, now) {
  const day = local(now).slice(0, 10),
    time = Date.parse(day + "T" + b.time + ":00+03:00"),
    d = new Date(time + 10800000).getUTCDay();
  return !b.paused &&
    now >= time &&
    time >= b.since &&
    b.last !== day &&
    (b.schedule === "daily" ||
      b.schedule === String(d) ||
      (b.schedule === "work" && d > 0 && d < 6))
    ? day
    : null;
}
export function context(b, plan, slot) {
  return {
    project: plan.projects.find((p) => p.id === b.project),
    tasks: plan.tasks.filter(
      (t) => t.project === b.project && (!slot || slot === t.owner),
    ),
  };
}
export function summary(b, plan, slot, now = Date.now()) {
  if (b.type === "pc")
    return (
      "Windows uygulamasının sohbetine yapıştırıp onaylayın.\n@" +
      b.name +
      " /pc " +
      b.shortcut
    );
  if (b.type === "ai") return "Bu önizlemede model bağlantısı kapalı.";
  const { project, tasks } = context(b, plan, slot),
    day = local(now).slice(0, 10);
  const open = tasks
    .filter((t) => t.stage !== 3)
    .sort((a, c) => (a.due || "z").localeCompare(c.due || "z"));
  const done = tasks.filter(
    (t) => t.stage === 3 && t.finished >= week(now).from && t.finished <= now,
  );
  const lines = [project.name + " · " + day];
  if (b.type === "week")
    lines.push(
      "Bu hafta tamamlanan " + done.length + " görev",
      ...done.map((t) => "✓ " + t.title),
    );
  lines.push(
    "Açık görevler · " + open.length,
    ...open.map(
      (t) =>
        (t.due && t.due < day ? "Gecikti" : stages[t.stage]) +
        " · " +
        t.title +
        (t.due ? " · " + t.due : ""),
    ),
  );
  return lines.join("\n");
}
export function botPage(slot, plan, bots, enabled, note = "") {
  const options = (m) =>
    Array.from(
      m,
      ([v, n]) => '<option value="' + v + '">' + esc(n) + "</option>",
    ).join("");
  const start =
    nav(slot, "bot") +
    '<section class="klas-plan"><h1>Botlarım</h1><p>İstanbul saatiyle çalışır. Sohbette @botadı yazarak da çağırabilirsiniz.</p>' +
    (note ? '<p role="status">' + esc(note) + "</p>" : "");
  if (!plan.projects.length)
    return (
      start +
      '<a href="/hesap/plan">Önce bir proje oluşturulmalı.</a></section>'
    );
  const projects = new Map(plan.projects.map((p) => [p.id, p.name]));
  return (
    start +
    "<details " +
    (!bots.length ? "open" : "") +
    '><summary>+ Bot oluştur</summary><form action="/hesap/bot" method="post"><label>Bot adı<input name="name" placeholder="dot" pattern="[a-z][a-z0-9_\\-]{1,23}" required></label><div class="split"><label>Proje<select name="project">' +
    options(projects) +
    '</select></label><label>Görev<select name="type">' +
    options(types) +
    '</select></label></div><label>Özel yapay zekâ talimatı<textarea name="prompt" maxlength="1500" placeholder="Bekleyen işleri incele ve ilk üç adımı öner."></textarea></label><p class="muted">' +
    (enabled
      ? "Model sağlayıcısına proje notları, ilgili görevler ve sorunuz gönderilir."
      : "Model bağlantısı kapalı. Plan ve raporlar modelsiz çalışır.") +
    '</p><label>Bilgisayar botu için kayıtlı kısayol<input name="shortcut" placeholder="oyun"></label><p class="muted">Zamanlama yalnızca hatırlatma oluşturur. Çalıştırmak için masaüstünde onay gerekir.</p><div class="split"><label>Sıklık<select name="schedule">' +
    options(schedules) +
    '</select></label><label>Saat<input type="time" required name="time" value="09:00"></label></div><input type="hidden" name="op" value="create"><button>Kaydet</button></form></details>' +
    bots
      .map(
        (b) =>
          '<article class="task"><h2>@' +
          esc(b.name) +
          "</h2><p>" +
          esc(projects.get(b.project)) +
          " · " +
          types.get(b.type) +
          " · " +
          (b.paused
            ? "Duraklatıldı"
            : schedules.get(b.schedule) +
              (b.schedule === "off" ? "" : " " + b.time)) +
          "</p>" +
          (b.result
            ? "<small>" +
              local(b.at).slice(0, 16).replace("T", " ") +
              "</small><pre>" +
              esc(b.result) +
              "</pre>"
            : "<p>Henüz çalışmadı.</p>") +
          '<form method="post" action="/hesap/bot"><input type="hidden" name="name" value="' +
          esc(b.name) +
          '"><div class="row">' +
          (b.paused
            ? ""
            : '<button name="op" value="run">Şimdi çalıştır</button>') +
          '<button class="minor" name="op" value="' +
          (b.paused ? "resume" : "pause") +
          '">' +
          (b.paused ? "Devam et" : "Duraklat") +
          '</button><details><summary>Sil</summary><button class="minor" name="op" value="delete">Silmeyi onayla</button></details></div></form></article>',
      )
      .join("") +
    "</section>"
  );
}
