import { botPage } from "./bots.mjs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { board, boardStyles, devices, nav, report } from "./board.mjs";
import { brief, week } from "./plan.mjs";
import { usage } from "./weekly.mjs";
import { pathToFileURL } from "node:url";
import { accounts, lifetime } from "./accounts.mjs";
import { page, login, dashboard, history, esc } from "./pages.mjs";

const cookie = "__Host-klas";
const sessionCookie = (id, age) =>
  `${cookie}=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;

export function gateway({ db, domain, keys, request = fetch }) {
  const hosts = ["admin", ...keys.map((_, i) => "u" + (i + 1))].map(
    (prefix) => prefix + "." + domain,
  );
  return createServer(async (req, res) => {
    const host = req.headers.host;
    const slot = hosts.indexOf(host);
    const admin = slot === 0;
    const nonce = randomBytes(18).toString("base64");
    const origin = "https://" + host;
    const send = (status, body = "", headers = {}) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
        "X-Content-Type-Options": "nosniff",
        ...headers,
      });
      res.end(body);
    };
    const redirect = (location, headers = {}) =>
      send(303, "", { Location: location, ...headers });
    try {
      if (slot < 0 || !req.url.startsWith("/") || req.url.startsWith("//"))
        return send(403);
      const { pathname: path, searchParams: query } = new URL(req.url, origin);
      if (req.headers.origin && req.headers.origin !== origin) return send(403);
      const id = (req.headers.cookie || "").match(
        /(?:^|;\s*)__Host-klas=([\w-]{43})(?:;|$)/,
      )?.[1];
      const user = db.session(slot, id);
      if (path === "/internal-check") {
        if (!user) return redirect("/hesap");
        return send(204);
      }
      const post = req.method === "POST";
      if (
        post &&
        (req.headers.origin !== origin ||
          req.headers["content-type"]?.split(";")[0] !==
            "application/x-www-form-urlencoded")
      )
        return send(403);
      if (!post && req.method !== "GET") return send(405);
      if (!admin && (path === "/hesap/sohbetler" || path === "/hesap/davet"))
        return send(403);
      const body = async () => {
        const parts = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 65536) throw new Error("form");
          parts.push(chunk);
        }
        return new URLSearchParams(Buffer.concat(parts).toString());
      };
      if (post && path === "/hesap/giris") {
        const form = await body();
        const token = await db.authenticate(
          slot,
          form.get("name"),
          form.get("password"),
          form.get("code")?.trim(),
          req.headers["user-agent"],
        );
        if (!token) return send(401, login(admin, true));
        if (user) db.logout(id);
        return redirect(admin ? "/hesap" : "/canvas/", {
          "Set-Cookie": sessionCookie(token, lifetime),
        });
      }
      if (!user) return send(401, login(admin));
      const view = (html) =>
        page("Ekip", html, user).replace("</style>", boardStyles + "</style>");
      const members = db.list().filter((m) => m.active);
      if (path === "/hesap/bot") {
        const screen = (note) =>
          view(
            botPage(slot, db.plan(), db.bots.list(slot), db.bots.enabled, note),
          );
        if (!post) return send(200, screen());
        const form = Object.fromEntries(await body());
        const json = { "Content-Type": "application/json" };
        try {
          const result = await db.bots.act(slot, form);
          if (form.op === "ask") return send(200, JSON.stringify(result), json);
          return redirect("/hesap/bot");
        } catch (err) {
          const msg = err.code ? "Bot işlemi başarısız." : err.message;
          return form.op === "ask"
            ? send(400, JSON.stringify({ result: msg }), json)
            : send(400, screen(msg));
        }
      }
      if (path === "/hesap/plan") {
        if (!post)
          return send(200, view(board(db.plan(), slot, members, query)));
        const form = Object.fromEntries(await body());
        if (!admin && form.op !== "status") return send(403);
        try {
          const project = db.update(slot, form);
          return redirect("/hesap/plan?proje=" + project);
        } catch (error) {
          const detail = error.code ? "İşlem tamamlanamadı." : error.message;
          return send(
            400,
            view(
              nav(slot, "plan") +
                `<p role="alert">${esc(detail)}</p><a href="/hesap/plan">Plana dön</a>`,
            ),
          );
        }
      }
      if (!post && path === "/hesap/taslak") {
        if (admin) return send(403);
        const data = db.plan();
        const project = data.projects.find(
          (p) => String(p.id) === query.get("proje"),
        );
        const task = data.tasks.find(
          (t) =>
            String(t.id) === query.get("gorev") && t.project === project?.id,
        );
        if (!project || (!task && query.get("gorev"))) return send(404);
        return send(
          200,
          view(
            nav(slot, "plan") +
              `<section class="klas-plan"><h1>Sohbet taslağı</h1>
        <p>Proje bilgilerini gözden geçirin. Mesaj otomatik gönderilmez.</p>
        <textarea id="draft" rows="14" aria-label="İlk mesaj">${esc(brief(project, task))}</textarea>
        <button id="open">Yeni sohbette aç</button><p role="status" id="notice"></p></section>
        <script nonce="${nonce}">document.getElementById("open").onclick=()=>{
          const key="oh:home-prompt-draft";
          try {
            const old=sessionStorage.getItem(key);
            if(old && !confirm("Mevcut taslağın sonuna proje bilgileri eklensin mi?"))return;
            sessionStorage.setItem(key,(old?old+"\\n\\n":"")+document.getElementById("draft").value);
            location.assign("/canvas/");
          }catch{document.getElementById("notice").textContent="Taslak kaydedilemedi. Metni kopyalayın."}
        }</script>`,
          ),
        );
      }
      if (path === "/hesap/cihaz") {
        if (post) {
          if (!db.revoke(slot, (await body()).get("ref"), id)) return send(403);
          return redirect("/hesap/cihaz");
        }
        return send(200, view(devices(slot, db.devices(slot, id))));
      }
      if (!post && path === "/hesap/hafta") {
        const previous = query.get("onceki") === "1";
        const range = week(Date.now(), previous);
        const rows = await Promise.all(
          members
            .filter((m) => admin || m.slot === slot)
            .map((m) => usage(m, keys[m.slot - 1], range, request)),
        );
        return send(200, view(report(slot, range, rows, db.plan(), previous)));
      }
      if (post && path === "/hesap/cikis") {
        db.logout(id);
        return redirect("/hesap", {
          "Set-Cookie": sessionCookie("", 0),
          "Clear-Site-Data": '"cache", "storage"',
        });
      }
      if (!post && ["/", "/hesap", "/hesap/"].includes(path)) {
        return send(
          200,
          view(
            nav(slot) +
              (admin
                ? dashboard(db.list())
                : '<h1>Hesabım</h1><a class="button" href="/canvas/">Sohbetleri aç</a>'),
          ),
        );
      }
      if (!admin) return send(403);
      if (post && path === "/hesap/davet") {
        const name = (await body()).get("name")?.trim() || "";
        const invite = db.invite(name);
        const detail = invite
          ? `<h2>${esc(name)} için davet</h2><p>Bağlantı ve kodu yalnızca bu kişiye iletin. Kod 24 saat geçerlidir.</p><code>https://${hosts[invite.slot]}/hesap</code><code>${invite.code}</code>`
          : "<p>Kullanıcı adı alınmış, geçersiz veya kontenjan dolu. Küçük Latin harfiyle başlayın ve 3–32 karakter kullanın.</p>";
        return send(
          invite ? 201 : 400,
          view(nav(slot) + dashboard(db.list(), detail)),
        );
      }
      if (!post && path === "/hesap/sohbetler") {
        const member = db
          .list()
          .find((u) => u.active && String(u.slot) === query.get("uye"));
        const conversation = query.get("id") || "";
        if (
          !member ||
          !keys[member.slot - 1] ||
          (conversation && !/^[a-zA-Z0-9_-]{1,128}$/.test(conversation))
        )
          return send(404);
        const endpoint = new URL(
          "http://agent" +
            member.slot +
            ":8000/api/conversations/" +
            (conversation ? conversation + "/events/search" : "search"),
        );
        endpoint.searchParams.set("limit", "50");
        if (query.get("sayfa"))
          endpoint.searchParams.set("page_id", query.get("sayfa"));
        const upstream = await request(endpoint, {
          headers: { "X-Session-API-Key": keys[member.slot - 1] },
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        if (!upstream.ok) throw new Error("upstream");
        const items = await upstream.json();
        return send(
          200,
          page("Sohbetler", history(member, conversation, items), user),
        );
      }
      send(404);
    } catch {
      send(
        502,
        page(
          "Hata",
          '<h1>İşlem tamamlanamadı</h1><a href="/hesap">Hesaba dön</a>',
        ),
      );
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const keys = JSON.parse(process.env.KLAS_KEYS);
  const db = accounts("/data/klas.sqlite", keys.length);
  if (process.argv[2] === "bootstrap") {
    console.log(db.bootstrap() ?? "Yönetici zaten etkin.");
    db.close();
  } else {
    gateway({ db, domain: process.env.KLAS_DOMAIN, keys }).listen(8080);
    async function schedule() {
      try {
        await db.bots.tick();
      } catch {
        console.error("Bot zamanlayıcısı çalışmadı.");
      }
      setTimeout(schedule, 30000).unref();
    }
    void schedule();
  }
}
