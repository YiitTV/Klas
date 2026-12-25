import { ProjectError } from "./github-app.mjs";

const program = String.raw`
import fnmatch, hashlib, hmac, json, os, re, shlex, stat, subprocess, tempfile
from pathlib import Path
from urllib.parse import urlsplit

def git(*args, cwd=None, data=None, check=True, identity=None):
    result = subprocess.run(
        ["git", "-c", "core.hooksPath=" + os.devnull, "--literal-pathspecs", *args],
        cwd=cwd, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", **(identity or {})},
    )
    if check and result.returncode:
        raise RuntimeError("git")
    return result

def credential():
    key = os.getenv("OH_SESSION_API_KEYS_0") or os.getenv("LOCAL_BACKEND_API_KEY")
    if not key:
        raise RuntimeError("credential")
    secret = hmac.new(key.encode(), b"klas-git", hashlib.sha256).hexdigest()
    address = urlsplit(config["remote"])
    folder = Path.home() / ".klas-git"
    folder.mkdir(mode=0o700, exist_ok=True)
    filename = folder / ("proje-" + str(config["project"]))
    content = f"{address.scheme}://klas:{secret}@{address.netloc}{address.path}\n"
    fd, temporary = tempfile.mkstemp(dir=folder, prefix="credentials-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(content)
        os.chmod(temporary, 0o600)
        os.replace(temporary, filename)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return "store --file=" + shlex.quote(str(filename))

def auth(*args, **options):
    return git("-c", "credential.helper=", "-c", "credential.helper="+helper,
               "-c", "credential.useHttpPath=true", *args, **options)

def hidden(name, location):
    parts = name.casefold().split("/")
    patterns = (".env*", "*.pem", "*.key", "id_*", "credentials*.json")
    if any(fnmatch.fnmatchcase(part, pattern) for part in parts for pattern in patterns):
        return True
    try:
        details = location.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISREG(details.st_mode) and details.st_size > 50 * 1024 * 1024

def changed_files(before, after):
    return [os.fsdecode(name) for name in git("diff", "--name-only", "--no-renames", "-z",
            before, after, cwd=workspace).stdout.split(b"\0") if name]

def commit(message):
    git("commit", "--allow-empty", "-m", message, cwd=workspace, identity={
        "GIT_AUTHOR_NAME": config["login"], "GIT_AUTHOR_EMAIL": config["email"],
        "GIT_COMMITTER_NAME": config["login"], "GIT_COMMITTER_EMAIL": config["email"],
    })

def publish(skipped):
    head = git("rev-parse", "HEAD", cwd=workspace).stdout.decode().strip()
    saved = git("config", "--local", "--get", "klas.savedHead", cwd=workspace, check=False).stdout.decode().strip()
    if head == saved:
        return {"skipped":skipped, "saved":False, "sha":head}
    if re.fullmatch("[a-f0-9]{40}", saved) and git("cat-file", "-e", saved+"^{commit}", cwd=workspace, check=False).returncode == 0:
        files = changed_files(saved, head)
    else:
        files = [os.fsdecode(name) for name in git("diff-tree", "--root", "--first-parent",
                 "--no-commit-id", "--name-only", "-r", "-z", head, cwd=workspace).stdout.split(b"\0") if name]
    auth("push", config["remote"], "HEAD:refs/heads/"+branch, cwd=workspace)
    git("config", "--local", "klas.savedHead", head, cwd=workspace)
    return {"skipped":skipped, "saved":True, "sha":head, "files":files[:20], "count":len(files)}

def save():
    skipped, allowed = [], []
    output = git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", cwd=workspace).stdout
    for record in output.split(b"\0"):
        if not record:
            continue
        name = os.fsdecode(record[3:])
        if hidden(name, workspace / name):
            skipped.append(name)
            if record[:1] not in (b" ", b"?"):
                git("restore", "--staged", "--", name, cwd=workspace)
        else:
            allowed.append(os.fsencode(name))
    if allowed:
        git("add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul",
            cwd=workspace, data=b"\0".join(allowed)+b"\0")
    staged = git("diff", "--cached", "--name-only", "--no-renames", "-z", cwd=workspace).stdout
    for raw in staged.split(b"\0"):
        if not raw:
            continue
        name = os.fsdecode(raw)
        size = git("cat-file", "-s", ":"+name, cwd=workspace, check=False)
        if hidden(name,workspace / name) or (size.returncode == 0 and int(size.stdout) > 50*1024*1024):
            git("restore", "--staged", "--", name, cwd=workspace)
            if name not in skipped:
                skipped.append(name)
    changed = git("diff", "--cached", "--quiet", cwd=workspace, check=False).returncode
    if changed not in (0, 1):
        raise RuntimeError("git")
    if changed:
        commit(config["message"])
    return publish(skipped)

def history():
    rows=[]
    for sha in git("rev-list","--first-parent","--max-count=30","HEAD",cwd=workspace).stdout.decode().splitlines():
        timestamp,author=git("show","-s","--format=%ct%x00%an",sha,cwd=workspace).stdout.decode("utf-8","replace").strip().split("\0",1)
        parent=git("rev-parse","--verify",sha+"^",cwd=workspace,check=False)
        if parent.returncode:
            names=git("ls-tree","-r","--name-only","-z",sha,cwd=workspace).stdout.split(b"\0")
            count=sum(bool(name) for name in names)
        else:
            count=len(changed_files(parent.stdout.decode().strip(),sha))
        rows.append({"sha":sha,"at":int(timestamp)*1000,"author":author[:120],"count":count})
    return {"history":rows}

def restore():
    sha=config["sha"]
    if git("merge-base","--is-ancestor",sha,"HEAD",cwd=workspace,check=False).returncode:
        return {"error":"ancestor"}
    untracked=set(git("ls-files","--others","-z",cwd=workspace).stdout.split(b"\0"))
    checkpoint=save()
    skipped=set(checkpoint["skipped"])
    paths=[]
    for name in changed_files("HEAD",sha):
        location=workspace / name
        parents=location.relative_to(workspace).parts[:-1]
        if any((workspace.joinpath(*parents[:n])).is_symlink() or
               (workspace.joinpath(*parents[:n])).is_file() for n in range(1,len(parents)+1)):
            skipped.add(name)
            continue
        target=git("cat-file","-s",sha+":"+name,cwd=workspace,check=False)
        current=git("cat-file","-s","HEAD:"+name,cwd=workspace,check=False)
        encoded=os.fsencode(name)
        if (encoded in untracked or hidden(name,location) or location.is_dir() or
            any(info.returncode==0 and int(info.stdout)>50*1024*1024 for info in (target,current)) or
            (current.returncode and os.path.lexists(location))):
            skipped.add(name)
        else:
            paths.append(encoded)
    try:
        if paths:
            git("restore","--source="+sha,"--staged","--worktree","--pathspec-from-file=-","--pathspec-file-nul",
                cwd=workspace,data=b"\0".join(paths)+b"\0")
        commit("Klas: "+config["login"]+" geri dönüş ["+sha[:12]+"]")
        return {**publish(sorted(skipped)),"checkpoint":checkpoint}
    except RuntimeError:
        return {"error":"restore","checkpoint":checkpoint}

def run():
    global helper, workspace, branch
    root = Path.home() / "klas-projeler" if config["local"] else Path("/projects")
    root.mkdir(exist_ok=True, parents=True)
    workspace = root / ("proje-" + str(config["project"]))
    branch = "klas/u" + str(config["slot"])
    helper = credential() if config["op"] != "history" else None
    if not workspace.exists() and config["op"] == "open":
        with tempfile.TemporaryDirectory(prefix=".klas-clone-",dir=root) as temporary:
            clone = Path(temporary) / "workspace"
            auth("clone", "--", config["remote"], str(clone))
            ref = "refs/remotes/origin/" + branch
            if git("show-ref", "--verify", "--quiet", ref, cwd=clone, check=False).returncode == 0:
                git("switch", "-c", branch, ref, cwd=clone)
            else:
                git("switch", "-c", branch, cwd=clone)
            initial = git("rev-parse", "HEAD", cwd=clone).stdout.decode().strip()
            git("config", "--local", "klas.savedHead", initial, cwd=clone)
            git("config", "--local", "klas.repoId", str(config["repo"]), cwd=clone)
            if workspace.exists():
                return {"error":"workspace"}
            os.rename(clone,workspace)
    if workspace.is_symlink() or not (workspace / ".git").is_dir():
        return {"error":"workspace"}
    identity = git("config", "--local", "--get", "klas.repoId", cwd=workspace, check=False).stdout.decode().strip()
    current = git("branch","--show-current",cwd=workspace).stdout.decode().strip()
    if identity != str(config["repo"]) or current != branch:
        return {"error":"workspace"}
    if config["op"] == "history":
        return history()
    if config["op"] != "open" and any((workspace / ".git" / name).exists() for name in
            ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply")):
        return {"error":"dirty"}
    git("config", "--local", "user.name", config["login"], cwd=workspace)
    git("config", "--local", "user.email", config["email"], cwd=workspace)
    git("config", "--local", "--replace-all", "credential.helper", "", cwd=workspace)
    git("config", "--local", "--add", "credential.helper", helper, cwd=workspace)
    git("config", "--local", "credential.useHttpPath", "true", cwd=workspace)
    if config["op"] == "save":
        return save()
    if config["op"] == "restore":
        return restore()
    if config["op"] == "update":
        if git("status","--porcelain",cwd=workspace).stdout:
            return {"error":"dirty"}
        auth("fetch", config["remote"], "refs/heads/" + config["defaultBranch"], cwd=workspace)
        result=git("merge","--no-edit","FETCH_HEAD",cwd=workspace,check=False)
        if result.returncode:
            if (workspace / ".git" / "MERGE_HEAD").exists():
                git("merge","--abort",cwd=workspace)
            return {"error":"conflict"}
        # Publish the merge now, so the next save does not credit teammates'
        # files to this member in the journal.
        return publish([])
    return {}

try:
    result=run()
except (OSError, ValueError, RuntimeError):
    result={"error":"git"}
print(json.dumps(result,ensure_ascii=True))
`;

export async function workspaceCommand({
  agentUrl,
  key,
  project,
  repo,
  slot,
  user,
  base,
  local,
  op,
  note = "",
  sha,
  time,
  request = fetch,
}) {
  const id = Number(project);
  if (op === "restore" && !/^[a-f0-9]{40}$/.test(sha || ""))
    throw new ProjectError("Geçerli bir kayıt kimliği seçin.");
  if (
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !Number.isSafeInteger(slot) ||
    slot < 1 ||
    !/^[a-z\d]+(?:-[a-z\d]+)*$/i.test(user.login) ||
    !Number.isSafeInteger(user.github_id)
  )
    throw new ProjectError("Çalışma alanı bilgileri geçersiz.");
  const config = {
    project: id,
    repo: repo.repo_id,
    slot,
    local,
    op,
    sha,
    defaultBranch: repo.default_branch,
    login: user.login,
    email: user.github_id + "+" + user.login + "@users.noreply.github.com",
    remote: base + "/git/" + id + ".git",
    message:
      "Klas: " +
      user.login +
      " kaydı · " +
      new Intl.DateTimeFormat("tr-TR", {
        timeZone: "Europe/Istanbul",
        dateStyle: "short",
        timeStyle: "medium",
      }).format(time) +
      (note ? "\n\n" + note : ""),
  };
  const source =
    "import json\nconfig = json.loads(" +
    JSON.stringify(JSON.stringify(config)) +
    ")\n" +
    program;
  const command =
    "\"$(command -v python || command -v python3)\" - <<'KLAS_PY'\n" +
    source +
    "\nKLAS_PY";
  let result;
  try {
    const response = await request(
      new URL("/api/bash/execute_bash_command", agentUrl),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Session-API-Key": key,
        },
        redirect: "error",
        signal: AbortSignal.timeout(110000),
        body: JSON.stringify({ command, timeout: 100 }),
      },
    );
    if (!response.ok) throw Error();
    const output = await response.json();
    if (output.exit_code !== 0 || typeof output.stdout !== "string")
      throw Error();
    result = JSON.parse(output.stdout.trim().split("\n").at(-1));
  } catch {
    throw new ProjectError(
      "Ajan komutu tamamlanamadı. Ajanın açık olduğunu kontrol edin.",
    );
  }
  const errors = {
    ancestor: "Bu kayıt üyenin dal geçmişinde bulunmuyor.",
    restore:
      "Geri dönüş tamamlanamadı. Önceki çalışma kayıt olarak korundu. Projeyi kontrol edin.",
    workspace:
      "Çalışma alanı farklı bir depoya veya dala ait. Mevcut klasör değiştirilmedi.",
    dirty:
      "Güncellemeyi almadan önce çalışma alanındaki değişiklikleri kaydedin.",
    conflict:
      "Birleştirme çakıştı. Güncelleme iptal edildi ve çalışma alanı korundu.",
    git: "Git işlemi tamamlanamadı. Depoyu, dalı ve ajan bağlantısını kontrol edin.",
  };
  const normalize = (value) => ({
    saved: value?.saved === true && /^[a-f0-9]{40}$/.test(value.sha),
    sha: /^[a-f0-9]{40}$/.test(value?.sha || "") ? value.sha : null,
    files: Array.isArray(value?.files)
      ? value.files
          .filter((name) => typeof name === "string")
          .slice(0, 20)
          .map((name) => name.slice(0, 240))
      : [],
    count:
      Number.isSafeInteger(value?.count) && value.count >= 0 ? value.count : 0,
    skipped: Array.isArray(value?.skipped)
      ? value.skipped
          .filter((name) => typeof name === "string")
          .slice(0, 200)
          .map((name) => name.slice(0, 240))
      : [],
  });
  const checkpoint = normalize(result?.checkpoint);
  if (!result || result.error) {
    const error = new ProjectError(
      Object.hasOwn(errors, result?.error) ? errors[result.error] : errors.git,
    );
    error.checkpoint = checkpoint;
    throw error;
  }
  return {
    ...normalize(result),
    checkpoint,
    history: Array.isArray(result.history)
      ? result.history
          .slice(0, 30)
          .filter(
            (row) =>
              row &&
              /^[a-f0-9]{40}$/.test(row.sha) &&
              Number.isSafeInteger(row.at) &&
              row.at >= 0 &&
              row.at < 8640000000000000 &&
              typeof row.author === "string" &&
              Number.isSafeInteger(row.count) &&
              row.count >= 0,
          )
      : [],
  };
}
