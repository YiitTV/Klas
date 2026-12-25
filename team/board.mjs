import { esc } from "./pages.mjs";
import { brief, stages } from "./plan.mjs";

export const boardStyles = `nav.team{display:flex;gap:20px;flex-wrap:wrap;border-bottom:1px solid #2b352e;padding:0 0 15px;margin-bottom:24px}
nav.team a,.projects a{text-decoration:none;color:#bbc8bf;font-size:15px}nav.team a[aria-current],.projects a[aria-current],nav.team a:hover{color:#8ef08e}
.projects{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:16px 0}.projects a{padding:6px 12px;background:#18221d;border-radius:8px}
.klas-plan select,.klas-plan textarea{background:#151b17;color:inherit;border:1px solid #39483f;border-radius:9px;padding:10px;font:inherit;display:block;width:100%;margin:6px 0 14px}
.klas-plan textarea{resize:vertical;min-height:90px}.klas-plan summary{cursor:pointer;color:#d5e5da}.klas-plan details[open] summary{margin-bottom:14px}
.klas-plan button{padding:8px 14px;font-size:14px}.klas-plan .split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:16px}
.klas-plan .task{padding:17px 0;border-top:1px solid #303933;border-bottom:0}.klas-plan .task h2{margin:0}.klas-plan .task details{margin:10px 0 0}.klas-plan .task p{color:#adbcb1;font-size:15px}
.klas-plan pre{white-space:pre-wrap;background:#161e19;color:#d1ded3;border-radius:12px;padding:16px;overflow-wrap:anywhere;font:15px/1.55 system-ui}
.klas-plan .muted{font-size:14px;color:#a9b7ad}.klas-plan .late{color:#f2bc82}
.klas-plan .progress{display:block;width:100%;height:7px;accent-color:#7aec79;margin:12px 0 24px}
.klas-plan .num{color:#92f58e;font-size:32px;font-weight:600;line-height:1.3}
.klas-plan .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:20px 0}
.klas-plan .metric{display:grid;gap:4px}.klas-plan .row{gap:10px}
.klas-plan .minor{background:#25322a;color:#d9e7dc}.klas-plan form{max-width:640px}
.klas-plan a:focus-visible,.klas-plan button:focus-visible{outline:2px solid #7aec79;outline-offset:3px}
@media(max-width:560px){nav.team{gap:12px}nav.team a{font-size:14px}.klas-plan .row{align-items:start}} `;
export function nav(slot, active = "") {
  const links = [
    ["plan", "Projeler"],
    ["bot", "Botlar"],
    ["hafta", "Haftalık özet"],
    ["cihaz", "Cihazlarım"],
    ["", slot ? "Hesabım" : "Üyeler"],
  ];
  return (
    '<nav class="team">' +
    links
      .map(
        ([path, label]) =>
          `<a href="/hesap${path ? "/" + path : ""}" ${active === path ? 'aria-current="page"' : ""}>${label}</a>`,
      )
      .join("") +
    "</nav>"
  );
}
const date = (ms) =>
  new Date(ms).toLocaleDateString("tr-TR", {
    timeZone: "Europe/Istanbul",
    day: "numeric",
    month: "long",
  });
const start = (op, project, task) =>
  `<form method="post" action="/hesap/plan"><input type="hidden" name="op" value="${op}"><input type="hidden" name="project" value="${project?.id ?? ""}"><input type="hidden" name="task" value="${task?.id ?? ""}"><input type="hidden" name="version" value="${task?.version ?? project?.version ?? ""}">`;
const text = (key, label, value, max, required = false) =>
  `<label>${label}<textarea name="${key}" maxlength="${max}" ${required ? "required" : ""}>${esc(value)}</textarea></label>`;
const projectForm = (p) =>
  `${start(p ? "edit" : "new", p)}<label>Proje adı<input name="name" maxlength="80" value="${esc(p?.name)}" required></label>${text("goal", "Amaç ve kapsam", p?.goal, 1000, true)}${text("facts", "Doğrulanmış bilgiler ve alınan kararlar", p?.facts, 2000)}${text("sources", "Referans dosyalar ve kaynaklar", p?.sources, 1000)}<p class="muted">Tüm ekip bu notları görür. Parola ve API anahtarı eklemeyin.</p><button>${p ? "Bilgileri güncelle" : "Proje oluştur"}</button></form>`;
function taskForm(p, members, t) {
  return (
    start(t ? "assign" : "add", p, t) +
    `<label>Görev<input name="title" required maxlength="160" value="${esc(t?.title)}"></label>
 <div class="split"><label>Sorumlu<select required name="owner">${members.map((m) => `<option value="${m.slot}" ${t?.owner === m.slot ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
 <label>Son tarih<input type="date" name="due" value="${esc(t?.due)}"></label></div>${text("criteria", "Görev hangi koşulda tamamlanmış sayılır?", t?.criteria, 500)}<button>${t ? "Kaydet" : "Görevi ata"}</button></form>`
  );
}
export function board(data, slot, members, query, repos = false) {
  const p =
    data.projects.find((p) => p.id === Number(query.get("proje"))) ??
    data.projects.at(-1);
  const projects = data.projects
    .map(
      (x) =>
        `<a href="/hesap/plan?proje=${x.id}" ${x === p ? 'aria-current="page"' : ""}>${esc(x.name)}</a>`,
    )
    .join("");
  const section =
    nav(slot, "plan") +
    '<section class="klas-plan"><h1>Proje planı</h1><div class="projects">' +
    projects +
    "</div>" +
    (!slot
      ? `<details ${p ? "" : "open"}><summary>Yeni proje</summary>${projectForm()}</details>`
      : "");
  if (!p)
    return (
      section +
      (slot ? "<p>Yönetici henüz bir proje oluşturmadı.</p>" : "") +
      "</section>"
    );
  const all = data.tasks.filter((t) => t.project === p.id);
  const done = all.filter((t) => t.stage === 3).length;
  const only = slot && query.get("ben") === "1";
  const tasks = all
    .filter((t) => !only || t.owner === slot)
    .sort(
      (a, b) =>
        Number(a.stage === 3) - Number(b.stage === 3) ||
        (a.due || "9999").localeCompare(b.due || "9999"),
    );
  const today = new Date(Date.now() + 10800000).toISOString().slice(0, 10);
  const draft = (t) =>
    `<details><summary>Ajanın göreceği bilgiler</summary><pre>${esc(brief(p, t))}</pre>${slot ? `<a class="button" href="/hesap/taslak?proje=${p.id}&amp;gorev=${t?.id ?? ""}">Sohbete taşı</a>` : ""}</details>`;
  return (
    section +
    `<h2>${esc(p.name)}</h2><p>${esc(p.goal)}</p>
 ${repos ? `<p><a href="/hesap/depo?proje=${p.id}">GitHub deposu ve çalışma alanı</a></p>` : ""}
 <p><a href="/hesap/gunluk?proje=${p.id}">Proje günlüğü</a></p>
 <small>Proje bilgisi · Sürüm ${p.version} · ${date(p.updated)}</small>
 ${!slot ? `<details><summary>Proje bilgilerini düzenle</summary>${projectForm(p)}</details>` : ""}
 ${draft()}
 <div class="row"><strong>${done} / ${all.length} görev tamamlandı</strong>
 ${slot ? `<a href="/hesap/plan?proje=${p.id}&amp;ben=${only ? 0 : 1}">${only ? "Tüm görevler" : "Bana atananlar"}</a>` : ""}</div>
 <progress aria-label="Tamamlanan görevler" class="progress" max="${all.length || 1}" value="${done}"></progress>
 ${!slot ? (members.length ? `<details><summary>Görev ekle</summary>${taskForm(p, members)}</details>` : "<p>Görev atamak için önce bir üye hesabı etkinleştirin.</p>") : ""}
 ${
   tasks
     .map((t) => {
       const m = members.find((m) => m.slot === t.owner);
       const late = t.stage !== 3 && t.due && t.due < today;
       return `<article class="task"><div class="row"><h2>${esc(t.title)}</h2><strong>${stages[t.stage]}</strong></div>
 <p>${esc(m?.name ?? "—")} ${t.due ? `· <span class="${late ? "late" : ""}">${late ? "Gecikti · " : ""}${date(t.due)}</span>` : ""}</p>
 ${t.criteria ? `<p>${esc(t.criteria)}</p>` : ""}${t.note ? `<p>Not · ${esc(t.note)}</p>` : ""}
 ${!slot || t.owner === slot ? `<details><summary>Durumu güncelle</summary>${start("status", p, t)}<label>Durum<select name="stage">${stages.map((s, i) => `<option value="${i}" ${i === t.stage ? "selected" : ""}>${s}</option>`).join("")}</select></label>${text("note", "İlerleme veya bekleme nedeni", t.note, 400)}<button>Güncelle</button></form></details>` : ""}
 ${!slot && t.stage !== 3 ? `<details><summary>Görevi düzenle</summary>${taskForm(p, members, t)}</details>` : ""}${draft(t)}</article>`;
     })
     .join("") || "<p>Gösterilecek görev yok.</p>"
 }</section>`
  );
}
export function report(slot, range, rows, plan, previous) {
  const metric = (name, value) =>
    `<div class="metric"><span class="num">${value}</span><small>${name}</small></div>`;
  return (
    nav(slot, "hafta") +
    `<section class="klas-plan"><h1>Haftalık özet</h1><div class="row"><b>${date(range.from)} – ${date(range.to - 1)}</b><a href="/hesap/hafta?onceki=${previous ? 0 : 1}">${previous ? "Bu hafta" : "Geçen hafta"}</a></div>
 ${
   rows
     .map((r) => {
       const done = plan.tasks.filter(
         (t) =>
           t.owner === r.slot &&
           t.stage === 3 &&
           t.finished >= range.from &&
           t.finished < range.to,
       ).length;
       return `<article><h2>${esc(r.name)}</h2>${r.missing ? "<p>Kullanım verisine ulaşılamadı.</p>" : ""}<div class="metrics">${r.missing ? "" : metric("Mesaj", r.messages) + metric("Ajan yanıtı", r.replies) + metric("Aktif sohbet", r.chats) + metric("Aktif gün", r.days)}${r.model ? metric("Model isteği", r.model.requests) + metric("Girdi tokenı", r.model.prompt) + metric("Çıktı tokenı", r.model.completion) : ""}${metric("Biten görev", done)}</div></article>`;
     })
     .join("") || "<p>Henüz etkin üye yok.</p>"
 }
 <p class="muted">İstanbul saatine göre pazartesiden pazara kadar kayıtlarda bulunan mesajlar sayılır. Aktif gün ve sohbetler gönderdiğiniz mesajlara göre hesaplanır. Yeniden açılan görevler tamamlanmış sayılmaz.</p></section>`
  );
}
export function devices(slot, items) {
  return (
    nav(slot, "cihaz") +
    `<section class="klas-plan"><h1>Cihazlarım</h1><p>Açık oturumlarınız. Tanımadığınız bir tarayıcının erişimini sonlandırabilirsiniz.</p>${items.map((d) => `<div class="row"><div><strong>${esc(d.label)}</strong><br><small>Bitiş · ${new Date(d.expires).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" })}</small></div>${d.current ? "Bu oturum" : `<form method="post" action="/hesap/cihaz"><input type="hidden" name="ref" value="${esc(d.ref)}"><button class="minor">Oturumu kapat</button></form>`}</div>`).join("")}</section>`
  );
}
