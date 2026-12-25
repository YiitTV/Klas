import { github, githubLogin, shortLived } from "./github.mjs";
import { digest, secret } from "./accounts.mjs";
import { botPage } from "./bots.mjs";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { board, boardStyles, devices, nav, report } from "./board.mjs";
import { brief, week } from "./plan.mjs";
import { usage } from "./weekly.mjs";
import { pathToFileURL } from "node:url";
import { accounts, lifetime } from "./accounts.mjs";
import { page, login, dashboard, history, esc } from "./pages.mjs";
import { once } from "node:events";
import { agentModelSetup } from "./agent-model.mjs";
import { modelDailyLimit, modelDay, modelGateway } from "./llm.mjs";
import { resolveModelConfig } from "./model.mjs";
import { githubApp, ProjectError } from "./github-app.mjs";
import { gitGateway } from "./git-gateway.mjs";
import { projectService } from "./projects.mjs";
import { projectJournal } from "./project-log.mjs";
import { DriveError, driveClient } from "./google-drive.mjs";
import { backupService } from "./backup.mjs";

const cookie = "__Host-klas";
// Lax, not Strict: the browser withholds Strict cookies on the redirect that
// follows a GitHub sign-in. Every POST is checked against its Origin instead.
const sessionCookie = (id, age) =>
  `${cookie}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;

export function gateway({
  db,
  domain,
  keys,
  request = fetch,
  githubEnv = process.env,
  githubRequest = fetch,
  scheme = "https",
  home = "/canvas/",
  agentUrl = (slot) => "http://agent" + slot + ":8000",
  modelEnv = process.env,
  projects,
  drive,
  backup,
  driveCallback,
  onMemberEnabled = () => {},
  onMemberClosed = () => {},
  now = Date.now,
}) {
  const hosts = ["admin", ...keys.map((_, i) => "u" + (i + 1))].map(
    (prefix) => prefix + "." + domain,
  );
  const oauth = github(githubEnv, githubRequest);
  const states = shortLived(now, 600000);
  const tickets = shortLived(now, 60000);
  const adminOrigin = scheme + "://" + hosts[0];
  const callback = adminOrigin + "/hesap/github/donus";
  const driveReturn = driveCallback || adminOrigin + "/hesap/drive/donus";
  const driveStates = shortLived(now, 600000, 32);
  const driveCookie = "__Host-klas-drive";
  let emergencyUntil = 0;
  let emergencyAttempts = 0;
  const stateCookie = "__Host-klas-oauth";
  const ticketCookie = "__Host-klas-transfer";
  const transientCookie = (name, value, age) =>
    name +
    "=" +
    value +
    "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
    age;
  return createServer(async (req, res) => {
    const host = req.headers.host;
    const slot = hosts.indexOf(host);
    const admin = slot === 0;
    const nonce = randomBytes(18).toString("base64");
    const origin = scheme + "://" + host;
    const send = (status, body = "", headers = {}) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": /^\/hesap\/(?:github|drive)/.test(req.url || "")
          ? "no-referrer"
          : "same-origin",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'`,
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
      const id = sessionId(req);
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
      const loginLink = oauth.configured ? adminOrigin + "/hesap/github" : "";
      const loginError = (status, message) =>
        send(status, login(admin, loginLink, message));
      const open = (token, location, clearCookie) => {
        if (user) db.logout(id);
        const cookies = [sessionCookie(token, lifetime)];
        if (clearCookie) cookies.push(transientCookie(clearCookie, "", 0));
        return redirect(location, { "Set-Cookie": cookies });
      };
      const transfer = (memberSlot, githubId, name, headers = {}) => {
        const ticket = tickets.add({ slot: memberSlot, githubId, name });
        if (!ticket)
          return loginError(
            429,
            "Çok fazla bekleyen giriş var. Biraz sonra tekrar deneyin.",
          );
        return redirect(
          scheme + "://" + hosts[memberSlot] + "/hesap/gecis?bilet=" + ticket,
          { ...headers, "Referrer-Policy": "no-referrer" },
        );
      };
      if (path === "/hesap/github" || path === "/hesap/github/donus") {
        if (!admin || post) return send(403);
        if (!oauth.configured) return send(503, login(admin, ""));
        if (path === "/hesap/github") {
          const browser = secret();
          const verifier = secret();
          const state = states.add({ browser: digest(browser), verifier });
          if (!state)
            return loginError(
              429,
              "Çok fazla bekleyen giriş var. Biraz sonra tekrar deneyin.",
            );
          return redirect(oauth.authorize(state, verifier, callback), {
            "Set-Cookie": transientCookie(stateCookie, browser, 600),
            "Referrer-Policy": "no-referrer",
          });
        }
        const browser = cookieValue(req, stateCookie);
        const pending =
          browser &&
          states.get(
            query.get("state"),
            (entry) => entry.browser === digest(browser),
            true,
          );
        const code = query.get("code");
        if (!pending || !code || code.length > 1024)
          return loginError(
            403,
            "GitHub giriş isteği geçersiz veya süresi dolmuş.",
          );
        let profile;
        try {
          profile = await oauth.exchange(code, pending.verifier, callback);
        } catch {
          return loginError(
            502,
            "GitHub ile giriş tamamlanamadı. Tekrar deneyin.",
          );
        }
        const target = db.identify(profile, oauth.adminId);
        if (target === null)
          return loginError(
            403,
            "Bu GitHub hesabı davetli değil. Ekip yöneticine kullanıcı adını ilet.",
          );
        if (target === 0)
          return open(
            db.open(0, req.headers["user-agent"]),
            "/hesap",
            stateCookie,
          );
        return transfer(target, profile.id, profile.login, {
          "Set-Cookie": transientCookie(stateCookie, "", 0),
        });
      }
      if (path === "/hesap/gecis") {
        if (admin) return send(403);
        const matches = (entry) => entry.slot === slot;
        if (!post && query.has("bilet")) {
          const token = query.get("bilet");
          const headers = { "Referrer-Policy": "no-referrer" };
          if (!tickets.get(token, matches))
            return send(
              403,
              login(
                admin,
                loginLink,
                "Geçiş bileti geçersiz veya süresi dolmuş.",
              ),
              headers,
            );
          return redirect("/hesap/gecis", {
            ...headers,
            "Set-Cookie": transientCookie(ticketCookie, token, 60),
          });
        }
        const entry = tickets.get(
          cookieValue(req, ticketCookie),
          matches,
          post,
        );
        if (!entry)
          return loginError(403, "Geçiş bileti geçersiz veya süresi dolmuş.");
        if (post) {
          const wasActive = db.modelAllowed(slot);
          const token = db.open(
            slot,
            req.headers["user-agent"],
            entry.githubId,
          );
          if (token && !wasActive) onMemberEnabled(slot);
          return token
            ? open(token, home, ticketCookie)
            : loginError(403, "Bu çalışma alanına erişim kapalı.");
        }
        return send(
          200,
          page(
            "Geçiş",
            `<section class="login"><form method="post" action="/hesap/gecis"><button>${esc(entry.name)} olarak devam et</button></form></section>`,
          ),
        );
      }
      if (path === "/hesap/acil") {
        if (!admin) return send(403);
        if (post) {
          if (now() >= emergencyUntil) {
            emergencyUntil = now() + 60000;
            emergencyAttempts = 0;
          }
          if (++emergencyAttempts > 8)
            return loginError(429, "Bir dakika bekleyip tekrar deneyin.");
          const token = db.emergency(
            (await body()).get("code")?.trim(),
            req.headers["user-agent"],
          );
          if (token) return open(token, "/hesap");
          return loginError(
            403,
            "Acil giriş kodu geçersiz veya süresi dolmuş.",
          );
        }
        return send(
          200,
          page(
            "Acil giriş",
            `<section class="login"><h1>Acil yönetici girişi</h1><form method="post" action="/hesap/acil"><label>Acil giriş kodu<input name="code" type="password" required autocomplete="off"></label><button>Giriş yap</button></form></section>`,
          ),
        );
      }
      if (!user) return send(401, login(admin, loginLink));
      const view = (html) =>
        page("Ekip", html, user).replace("</style>", boardStyles + "</style>");
      if (path === "/hesap/drive" || path.startsWith("/hesap/drive/")) {
        if (!admin) return send(403);
        if (!drive || !backup) return send(404);
        const privacy = { "Referrer-Policy": "no-referrer" };
        const formatError = (error) =>
          send(
            400,
            view(
              '<p role="alert">' +
                esc(
                  error instanceof DriveError || error instanceof ProjectError
                    ? error.message
                    : "Drive işlemi tamamlanamadı.",
                ) +
                '</p><a href="/hesap">Hesaba dön</a>',
            ),
            privacy,
          );
        try {
          if (path === "/hesap/drive/bagla" && !post) {
            if (!drive.configured)
              return send(
                503,
                view("<p>Google Drive yapılandırılmamış.</p>"),
                privacy,
              );
            const browser = secret(),
              verifier = secret();
            const state = driveStates.add({
              browser: digest(browser),
              session: digest(id),
              verifier,
              generation: db.backups.auth()?.generation,
            });
            if (!state)
              throw new DriveError(
                "Çok fazla Drive bağlantısı başlatıldı. Biraz sonra tekrar deneyin.",
              );
            const challenge = createHash("sha256")
              .update(verifier)
              .digest("base64url");
            return redirect(drive.authorize(state, challenge, driveReturn), {
              ...privacy,
              "Set-Cookie": transientCookie(driveCookie, browser, 600),
            });
          }
          if (path === "/hesap/drive/donus" && !post) {
            const browser = cookieValue(req, driveCookie);
            const saved =
              browser &&
              driveStates.get(
                query.get("state"),
                (entry) =>
                  entry.browser === digest(browser) &&
                  entry.session === digest(id),
                true,
              );
            const code = query.get("code");
            if (!saved || !code || code.length > 2048)
              throw new DriveError(
                "Drive bağlantı isteği geçersiz veya süresi dolmuş.",
              );
            await drive.connect(
              code,
              saved.verifier,
              driveReturn,
              () =>
                Boolean(db.session(0, id)) &&
                db.backups.auth()?.generation === saved.generation,
            );
            backup.requestAll();
            return redirect("/hesap", {
              ...privacy,
              "Set-Cookie": transientCookie(driveCookie, "", 0),
            });
          }
          if (path === "/hesap/drive" && post) {
            const op = (await body()).get("op");
            if (op === "disconnect") {
              driveStates.remove((entry) => entry.session === digest(id));
              await drive.disconnect();
            } else if (op === "now" || op === "verify") {
              const authorization = db.backups.auth();
              if (!authorization || authorization.reconnect)
                throw new DriveError("Drive bağlantısı yenilenmeli.");
              if (op === "now") backup.requestAll();
              else backup.requestVerification();
            } else return send(400);
            return redirect("/hesap", privacy);
          }
          return send(404);
        } catch (error) {
          return formatError(error);
        }
      }
      const self =
        admin && user.github_id === oauth.adminId
          ? db.member(user.github_id)
          : null;
      const panel = (notice) =>
        dashboard(
          db.list(),
          notice,
          hosts.slice(1).map((host) => scheme + "://" + host + "/hesap"),
          admin && Boolean(user.github_id) && user.github_id === oauth.adminId,
          self,
        ) + (backup ? backup.panel() : "");
      const members = db.list().filter((m) => m.active);
      if (path === "/hesap/gunluk" && !post) {
        const project = db
          .plan()
          .projects.find((item) => item.id === Number(query.get("proje")));
        if (!project) return send(404);
        try {
          if (query.get("indir") === "1")
            return send(200, projectJournal(db, project, query, true), {
              "Content-Type": "text/markdown; charset=utf-8",
              "Content-Disposition": `attachment; filename="proje-${project.id}-gunluk.md"`,
            });
          return send(
            200,
            view(nav(slot, "plan") + projectJournal(db, project, query)),
          );
        } catch (error) {
          if (!(error instanceof ProjectError)) throw error;
          return send(
            400,
            view(nav(slot, "plan") + "<p>" + esc(error.message) + "</p>"),
          );
        }
      }
      if (path === "/hesap/depo" && projects) {
        const project = db
          .plan()
          .projects.find((item) => item.id === Number(query.get("proje")));
        if (!project) return send(404);
        const heading =
          nav(slot, "plan") +
          `<section class="klas-plan"><h1>${esc(project.name)}</h1><p><a href="/hesap/plan?proje=${project.id}">Proje planına dön</a></p>`;
        try {
          if (post) {
            const form = await body();
            if (
              !admin &&
              ["connect", "detach", "accept", "return"].includes(form.get("op"))
            )
              return send(403);
            await projects.action(project.id, slot, form, user.name);
            return redirect("/hesap/depo?proje=" + project.id);
          }
          return send(
            200,
            view(
              heading +
                (await projects.screen(
                  project.id,
                  slot,
                  Number(query.get("uye")),
                  query,
                )) +
                "</section>",
            ),
          );
        } catch (error) {
          return send(
            400,
            view(
              heading +
                `<p role="alert">${esc(error instanceof ProjectError ? error.message : "Proje işlemi tamamlanamadı.")}</p><a href="/hesap/depo?proje=${project.id}">Depo sayfasına dön</a></section>`,
            ),
          );
        }
      }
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
          return send(
            200,
            view(board(db.plan(), slot, members, query, Boolean(projects))),
          );
        const form = Object.fromEntries(await body());
        if (!admin && form.op !== "status") return send(403);
        try {
          const project = db.update(slot, form, user.name);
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
            window.top.location.assign(${JSON.stringify(home).replaceAll("<", "\\u003c")});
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
        const range = week(now(), previous);
        const rows = await Promise.all(
          db
            .list()
            .filter((m) => m.status !== 0 && (admin || m.slot === slot))
            .map(async (m) => ({
              ...(m.active
                ? await usage(
                    m,
                    keys[m.slot - 1],
                    range,
                    request,
                    agentUrl(m.slot),
                  )
                : { name: m.name, slot: m.slot, missing: true }),
              model: db.modelUsage(
                m.slot,
                modelDay(range.from),
                modelDay(range.to),
              ),
            })),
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
        const time = now();
        const day = modelDay(time);
        const tomorrow = modelDay(time + 86400000);
        const today = admin
          ? db.list().filter((member) => member.status !== 0)
          : [{ slot, name: user.name }];
        const requests = today
          .map(
            (member) =>
              `<li>${esc(member.name)} · ${db.modelUsage(member.slot, day, tomorrow).requests} / ${modelDailyLimit(modelEnv)}</li>`,
          )
          .join("");
        const modelStatus = `<section><h2>${resolveModelConfig(modelEnv) ? "Yapay zeka bağlı" : "Yapay zeka yapılandırılmamış"}</h2><p>Bugünkü model istekleri</p>${requests ? "<ul>" + requests + "</ul>" : "<p>Henüz etkinleşmiş üye yok.</p>"}</section>`;
        return send(
          200,
          view(
            nav(slot) +
              modelStatus +
              (admin
                ? panel()
                : `<h1>Hesabım</h1><a class="button" target="_top" href="${esc(home)}">Sohbetleri aç</a>`),
          ),
        );
      }
      if (!admin) return send(403);
      if (post && ["/hesap/davet", "/hesap/uyeler"].includes(path)) {
        const form = await body();
        const notice = (status, message) =>
          send(status, view(nav(slot) + panel("<p>" + esc(message) + "</p>")));
        if (path === "/hesap/uyeler") {
          const op = form.get("op");
          if (op === "workspace" && self && self.active !== -1)
            return transfer(self.slot, user.github_id, user.name);
          if (op === "self") {
            if (!user.github_id || user.github_id !== oauth.adminId)
              return send(403);
            return add({ id: user.github_id, login: user.name });
          }
          const memberSlot = Number(form.get("slot"));
          if (!db.updateMember(memberSlot, op))
            return notice(400, "Üye durumu değiştirilemedi.");
          if (op === "close" || op === "remove")
            tickets.remove((entry) => entry.slot === memberSlot);
          if (op === "close") onMemberClosed(memberSlot);
          if (op === "open") onMemberEnabled(memberSlot);
          return redirect("/hesap");
        }
        const name = form.get("name")?.trim() || "";
        if (name.length > 39 || !githubLogin.test(name))
          return notice(400, "Geçerli bir GitHub kullanıcı adı girin.");
        let profile;
        try {
          profile = await oauth.lookup(name);
        } catch {
          return notice(502, "GitHub’a ulaşılamadı. Tekrar deneyin.");
        }
        if (!profile) return notice(404, "GitHub kullanıcısı bulunamadı.");
        return add(profile);
        function add(profile) {
          const result = db.invite(profile);
          if (result.error === "duplicate")
            return notice(409, "Bu GitHub hesabı zaten ekli.");
          if (result.error === "full")
            return notice(409, "Üye kontenjanı dolu.");
          return notice(201, profile.login + " ekibe eklendi.");
        }
      }
      if (!post && path === "/hesap/sohbetler") {
        const member = db
          .list()
          .find((u) => u.status !== 0 && String(u.slot) === query.get("uye"));
        const conversation = query.get("id") || "";
        if (
          !member ||
          !keys[member.slot - 1] ||
          (conversation && !/^[a-zA-Z0-9_-]{1,128}$/.test(conversation))
        )
          return send(404);
        const endpoint = new URL(
          "/api/conversations/" +
            (conversation ? conversation + "/events/search" : "search"),
          agentUrl(member.slot),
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
  const command = process.argv[2];
  if (command && command !== "acil") {
    console.error(
      "Geçersiz hesap servisi komutu. Acil giriş için acil komutunu kullanın.",
    );
    process.exitCode = 1;
  } else {
    void start(command);
  }
}

async function start(command) {
  let db;
  let keys;
  const dataDir = process.env.KLAS_DATA || "/data";
  try {
    keys = command === "acil" ? [] : JSON.parse(process.env.KLAS_KEYS);
    db = accounts(
      join(dataDir, "klas.sqlite"),
      keys.length,
      Date.now,
      command === "acil" ? {} : process.env,
    );
  } catch (error) {
    console.error(
      error.message.startsWith("Eski Klas")
        ? error.message
        : "Klas veritabanı açılamadı.",
    );
    process.exitCode = 1;
    return;
  }
  if (command === "acil") {
    console.log(db.issueEmergency());
    db.close();
  } else {
    const app = githubApp(process.env);
    const drive = driveClient({
      env: process.env,
      dir: dataDir,
      store: db.backups,
    });
    const backup = backupService({ db, app, drive });
    const agentUrl = (slot) => "http://agent" + slot + ":8000";
    const projects = projectService({
      db,
      app,
      keys,
      agentUrl,
      base: "http://accounts:8090",
      backup,
    });
    let accountsServer;
    const models = modelGateway({
      db,
      keys,
      git: gitGateway({ db, keys, app }),
      health: async () => {
        if (!db.healthy() || !accountsServer?.listening) return false;
        const checks = await Promise.all(
          keys.map(async (key, index) => {
            const response = await fetch(agentUrl(index + 1) + "/server_info", {
              headers: { "X-Session-API-Key": key },
              redirect: "error",
              signal: AbortSignal.timeout(4000),
            });
            void response.body?.cancel().catch(() => {});
            return response.ok;
          }),
        );
        return checks.every(Boolean);
      },
    });
    models.listen(8090, "0.0.0.0");
    try {
      await once(models, "listening");
    } catch {
      console.error("İç model geçidi 8090 portunda başlatılamadı.");
      db.close();
      process.exitCode = 1;
      return;
    }
    const profiles = agentModelSetup({
      db,
      keys,
      agentUrl,
      baseUrl: "http://accounts:8090/v1",
    });
    accountsServer = gateway({
      db,
      domain: process.env.KLAS_DOMAIN,
      keys,
      agentUrl,
      projects,
      drive,
      backup,
      onMemberEnabled: profiles.start,
      onMemberClosed(slot) {
        profiles.stop(slot);
        models.abortRequests(slot);
      },
    }).listen(8080);
    for (const member of db.list())
      if (member.active) profiles.start(member.slot);
    const stopBots = scheduleBots(db);
    projects.schedule();
    backup.schedule();
    let closing = false;
    const close = async () => {
      if (closing) return;
      closing = true;
      const closed = new Promise((resolve) => accountsServer.close(resolve));
      const modelClosed = new Promise((resolve) => models.close(resolve));
      const drained = models.abortRequests();
      accountsServer.closeIdleConnections();
      models.closeAllConnections();
      await Promise.all([
        closed,
        modelClosed,
        drained,
        profiles.close(),
        projects.close(),
        backup.close(),
        stopBots(),
      ]);
      db.close();
    };
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
  }
}

function cookieValue(req, name) {
  return (req.headers.cookie || "")
    .split(/;\s*/)
    .find((part) => part.startsWith(name + "="))
    ?.slice(name.length + 1);
}
export function sessionId(req) {
  const id = cookieValue(req, cookie);
  return /^[\w-]{43}$/.test(id || "") ? id : undefined;
}
export function scheduleBots(db) {
  let stopped = false;
  let timer;
  let running;
  const tick = () => {
    running = Promise.resolve()
      .then(() => db.bots.tick())
      .catch(() => {
        console.error("Bot zamanlayıcısı çalışmadı.");
      })
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, 30000).unref();
      });
  };
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
