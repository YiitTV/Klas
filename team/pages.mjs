export const esc = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

export function page(title, content, user) {
  return `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Klas</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#eef3f0;background:#0b0e0c;font:16px/1.55 system-ui,sans-serif}header,main{max-width:900px;margin:auto;padding:24px}header,.row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}header{border-bottom:1px solid #29332d}header b{font-size:22px;letter-spacing:-1px}b i{font-style:normal;color:#71ec72}h1{font-size:clamp(25px,4vw,34px);letter-spacing:-.04em;line-height:1.2;margin:18px 0}h2{font-size:18px;margin:26px 0 12px}a{color:#91ed97;text-underline-offset:4px}p,small,summary{color:#b5c3bb}input,button,.button{font:inherit;padding:11px 14px;border-radius:10px;border:1px solid #39483f}input{display:block;width:100%;background:#151b17;color:inherit;margin:6px 0 18px}button,.button{background:#7aec79;color:#0b1a0d;border:none;font-weight:600;cursor:pointer;text-decoration:none}button:hover,.button:hover{background:#99f5a2}header button{background:#1f2923;color:#e4ece7;font-size:14px}label{font-size:14px}.login{max-width:400px;margin:7vh auto}.login button{width:100%}.row,article{padding:16px 0;border-bottom:1px solid #29332d}article p{white-space:pre-wrap;margin:6px 0;color:inherit}main{overflow-wrap:anywhere}code{display:block;background:#16271c;padding:12px;color:#b2ffc0;user-select:all;font-size:15px}details{margin:18px 0}summary{cursor:pointer}form{margin:0}time{font-size:13px;color:#adc1b5}
</style><header><b><i>K</i>las</b>${user ? `<form method="post" target="_top" action="/hesap/cikis">${esc(user.name)} &nbsp; <button>Çıkış yap</button></form>` : ""}</header><main>${content}</main></html>`;
}

export function login(admin, link, message = "") {
  return page(
    "Giriş",
    `<section class="login"><h1>${admin ? "Yönetici girişi" : "Klas’a giriş yap"}</h1>
  <p>${admin ? "Ekip hesaplarını ve sohbetleri yönetin." : "Yalnızca kendi sohbetlerinizi görebilirsiniz. Ekip yöneticisi tüm sohbetleri okuyabilir."}</p>
  ${message ? `<p role="alert">${esc(message)}</p>` : ""}
  ${link ? `<a class="button" target="_top" href="${esc(link)}">GitHub ile giriş yap</a>` : "<p>GitHub girişi yapılandırılmamış</p>"}
  ${admin ? '<p><a href="/hesap/acil">Acil giriş</a></p>' : ""}</section>`,
  );
}

export function dashboard(users, notice = "", links, canAddSelf, self) {
  const action = (op, label, slot = "") =>
    `<form method="post" action="/hesap/uyeler"><input type="hidden" name="op" value="${op}"><input type="hidden" name="slot" value="${slot}"><button>${label}</button></form>`;
  return `<h1>Ekip hesapları</h1><p>Bir üyeyi seçerek sohbetlerini salt okunur görüntüleyin.</p>
  ${self?.active >= 0 ? action("workspace", "Sohbetlerim") : canAddSelf && !self ? action("self", "Kendime çalışma alanı aç") : ""}
  ${
    users
      .map(
        (u) => `<div class="row"><strong>${esc(u.name)}</strong>
    ${u.status === 0 ? "<small>İlk giriş bekleniyor</small>" : u.status === -1 ? "<small>Erişim kapalı</small>" : ""}
    ${u.status !== 0 ? `<a href="/hesap/sohbetler?uye=${u.slot}">Sohbetleri gör</a>` : ""}
    ${u.status !== -1 ? `<a href="${esc(links[u.slot - 1])}">Üye bağlantısı</a>` : ""}
    ${u.status === 0 ? action("remove", "Daveti sil", u.slot) : u.active ? action("close", "Erişimi kapat", u.slot) : action("open", "Erişimi aç", u.slot)}</div>`,
      )
      .join("") || "<p>Henüz üye yok.</p>"
  }
  <h2>Üye davet et</h2><form method="post" action="/hesap/davet"><label>GitHub kullanıcı adı<input required name="name" maxlength="39"></label><button>Davet et</button></form>
  ${notice}`;
}

export function history(member, id, data) {
  const base = "/hesap/sohbetler?uye=" + member.slot;
  const rows = data.items
    .map((item) => {
      if (!id)
        return `<div class="row"><a href="${base}&amp;id=${encodeURIComponent(item.id)}">${esc(item.title || item.id)}</a><time>${esc(item.updated_at)}</time></div>`;
      const message = item.llm_message;
      if (!["user", "assistant"].includes(message?.role)) return "";
      const text = Array.isArray(message.content)
        ? message.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n")
        : message.content;
      return `<article><strong>${message.role === "user" ? esc(member.name) : "Ajan"}</strong> <time>${esc(item.timestamp)}</time><p>${esc(text || "Metin dışı mesaj")}</p></article>`;
    })
    .join("");
  const next = data.next_page_id
    ? `<p><a href="${base}&amp;id=${encodeURIComponent(id)}&amp;sayfa=${encodeURIComponent(data.next_page_id)}">Sonraki sayfa</a></p>`
    : "";
  return `<a href="/hesap">Ekip</a> / <a href="${base}">${esc(member.name)}</a><h1>${id ? "Mesajlar" : "Sohbetler"}</h1>${rows || "<p>Bu sayfada gösterilecek kayıt yok.</p>"}${next}`;
}
