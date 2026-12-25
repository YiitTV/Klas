import { esc } from "./pages.mjs";
import { gitSha, ProjectError, safeRepoName } from "./github-app.mjs";
import { workspaceCommand } from "./workspace.mjs";

const format = (time) =>
  new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul",
    dateStyle: "short",
    timeStyle: "short",
  }).format(time);
const requireProject = (condition, message) => {
  if (!condition) throw new ProjectError(message);
};

export function projectService({
  db,
  app,
  keys,
  agentUrl,
  base,
  local = false,
  now = Date.now,
  request = fetch,
  canWork = () => true,
  backup,
}) {
  const running = new Map();
  const reviewing = new Set();
  let stopped = false;
  async function work(repo, slot, op, { note = "", sha } = {}) {
    const project = repo.project_id;
    requireProject(!stopped, "Çalışma alanı servisi kapanıyor.");
    requireProject(
      !running.has(slot),
      "Bu üye için bir çalışma alanı işlemi zaten sürüyor.",
    );
    const user = db.workspaceIdentity(slot);
    requireProject(user, "Üye erişimi kapalı.");
    if (op !== "open")
      requireProject(
        db.projectWork(project, slot)?.ready,
        "Önce projeyi açın.",
      );
    db.trackWorkspace(project, slot);
    const record = (result, kind, noteText = "") => {
      if (result?.saved)
        db.logProject(
          project,
          slot,
          kind,
          {
            files: result.files,
            count: result.count,
            note: noteText,
            ...(kind === "restored" ? { target: sha } : {}),
          },
          result.sha,
          user.login,
        );
    };
    const job = (async () => {
      try {
        requireProject(
          canWork(),
          "Yerel ajan çalışmıyor. Çalışma alanı açılamadı.",
        );
        const result = await workspaceCommand({
          project,
          repo,
          slot,
          user,
          local,
          base,
          op,
          note,
          sha,
          time: now(),
          request,
          agentUrl: agentUrl(slot),
          key: keys[slot - 1],
        });
        if (db.projectRepo(project)?.repo_id !== repo.repo_id) return;
        if (op === "open") db.opened(project, slot);
        if (op === "restore") {
          record(result.checkpoint, "saved");
          record(result, "restored");
          if (result.saved)
            backup?.enqueue(project, slot, result.sha, "restored");
        }
        if (op === "save") {
          record(result, "saved", note);
          if (result.saved) backup?.enqueue(project, slot, result.sha, "saved");
        }
        if (op === "save" || op === "restore")
          db.saveResult(project, slot, {
            ok: result.saved,
            skipped: result.skipped,
          });
        if (op === "update") {
          db.workspaceUpdated(project, slot);
          db.logProject(project, slot, "updated", {}, null, user.login);
          backup?.enqueue(project, slot, result.sha, "updated");
        }
        return result;
      } catch (error) {
        if (
          op !== "history" &&
          db.projectRepo(project)?.repo_id === repo.repo_id
        ) {
          record(error?.checkpoint, "saved");
          if (error?.checkpoint?.saved)
            backup?.enqueue(project, slot, error.checkpoint.sha, "saved");
          db.saveResult(project, slot, {
            ok: error?.checkpoint?.saved,
            error:
              error instanceof ProjectError
                ? error.message
                : "Çalışma alanı işlemi tamamlanamadı.",
          });
        }
        throw error;
      }
    })();
    running.set(slot, { project, job });
    try {
      return await job;
    } finally {
      running.delete(slot);
    }
  }

  async function reviewPull(repo, member) {
    const entry = db.projectWork(repo.project_id, member);
    requireProject(
      Number.isSafeInteger(entry?.pull),
      "Onay isteği bulunamadı.",
    );
    const pull = await app.pull(repo, entry.pull);
    requireProject(
      pull?.number === entry.pull &&
        pull.state === "open" &&
        pull.head?.repo?.id === repo.repo_id &&
        pull.base?.repo?.id === repo.repo_id &&
        pull.base?.ref === repo.default_branch &&
        pull.head?.ref === "klas/u" + member &&
        gitSha(pull.head?.sha),
      "Onay isteği açık değil veya dal bilgileri değişti.",
    );
    return pull;
  }

  async function action(project, slot, form, login) {
    requireProject(
      !stopped && db.plan().projects.some((item) => item.id === project),
      "Proje bulunamadı.",
    );
    const op = form.get("op");
    if (["connect", "detach", "accept", "return"].includes(op))
      requireProject(slot === 0, "Yalnızca yönetici bu işlemi yapabilir.");
    else requireProject(slot > 0, "Bir üye hesabıyla işlem yapın.");
    const repo = db.projectRepo(project);
    if (op === "connect") {
      requireProject(
        !repo && !reviewing.has(project),
        "Projeye zaten depo bağlı veya bir işlem sürüyor.",
      );
      const full_name = form.get("repo")?.trim();
      const raw = form.get("repoId");
      const repo_id = Number(raw);
      requireProject(
        safeRepoName(full_name) &&
          /^\d+$/.test(raw || "") &&
          Number.isSafeInteger(repo_id) &&
          repo_id > 0,
        "Depo adı veya sayısal depo kimliği geçersiz.",
      );
      reviewing.add(project);
      try {
        const verified = await app.verify({ repo_id, full_name });
        requireProject(
          !/^klas\/u\d+$/.test(verified.default_branch),
          "Varsayılan dal bir Klas üye dalı olamaz.",
        );
        requireProject(
          db.connectRepo(project, verified),
          "Bu depo veya proje zaten bağlı.",
        );
        db.logProject(
          project,
          slot,
          "connected",
          { repo: verified.full_name },
          null,
          login,
        );
      } finally {
        reviewing.delete(project);
      }
      return;
    }
    requireProject(repo, "Projeye depo bağlı değil.");
    if (op === "detach") {
      requireProject(
        !reviewing.has(project) &&
          ![...running.values()].some((entry) => entry.project === project),
        "Proje işlemi sürüyor. Tamamlanmasını bekleyin.",
      );
      db.detachRepo(project);
      db.logProject(
        project,
        slot,
        "detached",
        { repo: repo.full_name },
        null,
        login,
      );
      return;
    }
    if (op === "save") {
      const note = form.get("note")?.trim() || "";
      requireProject(
        note.length <= 500 && !note.includes("\0"),
        "Not en fazla 500 karakter olabilir.",
      );
      return work(repo, slot, op, { note });
    }
    if (op === "restore") {
      requireProject(
        form.get("confirm") === "1" && gitSha(form.get("sha")),
        "Önce geri dönüşü gözden geçirin.",
      );
      return work(repo, slot, op, { sha: form.get("sha") });
    }
    if (["open", "update"].includes(op)) return work(repo, slot, op);
    if (op === "propose") {
      requireProject(!reviewing.has(project), "Bir onay işlemi zaten sürüyor.");
      reviewing.add(project);
      try {
        await work(repo, slot, "save");
        requireProject(
          await app.tip(repo, slot),
          "Onaya gönderilecek bir değişiklik yok.",
        );
        const pull = await app.propose(repo, slot);
        requireProject(
          Number.isSafeInteger(pull?.number) && pull.number > 0,
          "GitHub onay numarası okunamadı.",
        );
        db.propose(project, slot, pull.number);
        db.logProject(
          project,
          slot,
          "proposed",
          { pull: pull.number },
          gitSha(pull.head?.sha) ? pull.head.sha : null,
          login,
        );
      } finally {
        reviewing.delete(project);
      }
      return;
    }
    const member = Number(form.get("member"));
    requireProject(
      Number.isSafeInteger(member) && member > 0,
      "Üye bulunamadı.",
    );
    if (op === "return") {
      const note = form.get("note")?.trim();
      requireProject(
        note && note.length <= 2000,
        "En fazla 2.000 karakterlik bir not yazın.",
      );
      requireProject(!reviewing.has(project), "Bir onay işlemi zaten sürüyor.");
      requireProject(
        db.returnReview(project, member, note),
        "Onay isteği bulunamadı.",
      );
      db.logProject(
        project,
        slot,
        "returned",
        { note, pull: db.projectWork(project, member)?.pull },
        null,
        login,
      );
      return;
    }
    requireProject(
      op === "accept" && !reviewing.has(project),
      "Geçersiz işlem veya onay sürüyor.",
    );
    reviewing.add(project);
    try {
      const pull = await reviewPull(repo, member);
      const sha = form.get("sha");
      requireProject(
        sha === pull.head.sha && Number(form.get("pull")) === pull.number,
        "Dal değişti. Farkı yeniden açın.",
      );
      const mergedSha = await app.merge(repo, pull.number, sha);
      if (gitSha(mergedSha)) backup?.enqueue(project, 0, mergedSha, "accepted");
      db.merged(project, member);
      db.logProject(
        project,
        slot,
        "accepted",
        { pull: pull.number },
        sha,
        login,
      );
    } finally {
      reviewing.delete(project);
    }
  }

  const button = (op, label, extra = "") =>
    `<form method="post"><input type="hidden" name="op" value="${op}">${extra}<button>${label}</button></form>`;
  const memberField = (slot) =>
    `<input type="hidden" name="member" value="${slot}">`;
  const projectPath = (id) => "/hesap/depo?proje=" + id;
  async function screen(
    project,
    slot,
    selected,
    query = new URLSearchParams(),
  ) {
    const repo = db.projectRepo(project);
    if (!repo) {
      if (slot) return "<p>Bu projeye GitHub deposu bağlı değil.</p>";
      return (
        (app.configured ? "" : "<p>GitHub App yapılandırılmamış.</p>") +
        button(
          "connect",
          "Depoyu bağla",
          '<label>Gizli depo (sahip/depo)<input name="repo" required maxlength="140"></label><label>Sayısal depo kimliği<input name="repoId" required inputmode="numeric"></label>',
        )
      );
    }
    const title =
      "<h2>" +
      esc(repo.full_name) +
      "</h2><p>Varsayılan dal · " +
      esc(repo.default_branch) +
      "</p>";
    if (slot) {
      const backedUp = backup?.projectTime(project);
      const state = db.projectWork(project, slot);
      const skipped = JSON.parse(state?.skipped || "[]");
      const stale = db.mergeTime(project) > (state?.updated_at || 0);
      let history = "";
      if (state?.ready && query.get("gecmis") === "1") {
        const { history: entries } = await work(repo, slot, "history");
        const chosen = query.get("don");
        if (chosen) {
          const item = entries.find((entry) => entry.sha === chosen);
          requireProject(
            item,
            "Seçilen kayıt son 30 kayıt arasında bulunmuyor.",
          );
          history =
            `<h2>Geri dönüşü onayla</h2><p>Dosyalar ${esc(format(item.at))} anındaki haline dönecek. Şimdiki hal geçmişte kalır.</p>` +
            button(
              "restore",
              "Bu hale dön",
              `<input type="hidden" name="confirm" value="1"><input type="hidden" name="sha" value="${item.sha}">`,
            ) +
            `<p><a href="${projectPath(project)}&amp;gecmis=1">Vazgeç</a></p>`;
        } else {
          history =
            "<h2>Son 30 kayıt</h2>" +
            entries
              .map(
                (item) =>
                  `<div class="row"><span>${item.sha.slice(0, 12)} · ${esc(format(item.at))} · ${esc(item.author)} · ${item.count} dosya</span><a href="${projectPath(project)}&amp;gecmis=1&amp;don=${item.sha}">Bu hale dön</a></div>`,
              )
              .join("");
        }
      }
      return (
        title +
        (backup
          ? "<p>Son yedek · " +
            (backedUp ? esc(format(backedUp)) : "Henüz yok") +
            "</p>"
          : "") +
        (state?.saved_at
          ? "<p>Son başarılı kayıt · " + format(state.saved_at) + "</p>"
          : "<p>Henüz kayıt yapılmadı.</p>") +
        (state?.error ? '<p role="alert">' + esc(state.error) + "</p>" : "") +
        (skipped.length
          ? "<h3>Atlanan dosyalar (en fazla 200)</h3><ul>" +
            skipped.map((name) => "<li>" + esc(name) + "</li>").join("") +
            "</ul>"
          : "") +
        (state?.feedback
          ? "<h3>Yönetici notu</h3><p>" + esc(state.feedback) + "</p>"
          : state?.pull
            ? "<p>Onay bekliyor · #" + state.pull + "</p>"
            : "") +
        button("open", "Projeyi aç") +
        (state?.ready
          ? button(
              "save",
              "Kaydet",
              '<label>Ne yaptın, neden? (isteğe bağlı)<textarea name="note" maxlength="500"></textarea></label>',
            ) +
            `<p><a href="${projectPath(project)}&amp;gecmis=1">Kayıt geçmişini göster</a></p>` +
            history +
            button("propose", "Onaya gönder") +
            (stale
              ? "<p>Ana projede yenilik var.</p>" +
                button("update", "Güncellemeyi al")
              : "")
          : "")
      );
    }
    let html =
      title +
      button("detach", "Depoyu ayır") +
      db
        .projectReviews(project)
        .map(
          (row) =>
            `<p><a href="${projectPath(project)}&amp;uye=${row.slot}">Üye ${row.slot} · PR #${row.pull}</a></p>`,
        )
        .join("");
    if (!selected) return html;
    const pull = await reviewPull(repo, selected);
    const files = await app.files(repo, pull.number);
    requireProject(Array.isArray(files), "Dosya farkı okunamadı.");
    const latest = await reviewPull(repo, selected);
    requireProject(
      latest.head.sha === pull.head.sha,
      "Dal değişti. Farkı yeniden açın.",
    );
    let remaining = 48000;
    let truncated = pull.changed_files > 30 || files.length > 30;
    for (const file of files.slice(0, 30)) {
      const patch = typeof file.patch === "string" ? file.patch : "";
      const shown = patch.slice(0, Math.min(8000, remaining));
      const lines = patch.split("\n");
      const providerTruncated =
        Number.isSafeInteger(file.additions) &&
        Number.isSafeInteger(file.deletions) &&
        (lines.filter((line) => line.startsWith("+")).length < file.additions ||
          lines.filter((line) => line.startsWith("-")).length < file.deletions);
      const incomplete =
        !patch || shown.length < patch.length || providerTruncated;
      remaining -= shown.length;
      truncated ||= incomplete;
      html +=
        "<h3>" +
        esc(String(file.filename).slice(0, 500)) +
        "</h3>" +
        (shown
          ? "<pre>" + esc(shown) + "</pre>"
          : "<p>Satır farkı yok veya GitHub farkı vermedi.</p>") +
        (shown && incomplete ? "<p>Dosya farkı kesildi.</p>" : "");
    }
    if (truncated) html += "<p>Farkın bir bölümü gösteriliyor.</p>";
    return (
      html +
      button(
        "accept",
        "Kabul et",
        memberField(selected) +
          `<input type="hidden" name="pull" value="${pull.number}"><input type="hidden" name="sha" value="${pull.head.sha}">`,
      ) +
      button(
        "return",
        "Geri gönder",
        memberField(selected) +
          '<label>Not<textarea required name="note" maxlength="2000"></textarea></label>',
      )
    );
  }

  let timer;
  let tick;
  function schedule() {
    if (timer || stopped) return;
    timer = setInterval(() => {
      if (tick) return;
      tick = (async () => {
        for (const target of db.autoSaveTargets()) {
          if (stopped) break;
          const repo = db.projectRepo(target.project_id);
          if (repo && !running.has(target.slot))
            await work(repo, target.slot, "save").catch(() => {});
        }
      })()
        .catch(() => console.error("Otomatik proje kaydı tamamlanamadı."))
        .finally(() => {
          tick = undefined;
        });
    }, 120000).unref();
  }
  return {
    action,
    screen,
    schedule,
    async close() {
      stopped = true;
      clearInterval(timer);
      await tick;
      await Promise.allSettled([...running.values()].map((entry) => entry.job));
    },
  };
}
