import { ProjectError } from "./github-app.mjs";

const program = String.raw`
import fnmatch, hashlib, hmac, json, os, shlex, stat, subprocess, tempfile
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
        git("commit", "-m", config["message"], cwd=workspace, identity={
            "GIT_AUTHOR_NAME": config["login"], "GIT_AUTHOR_EMAIL": config["email"],
            "GIT_COMMITTER_NAME": config["login"], "GIT_COMMITTER_EMAIL": config["email"],
        })
    head = git("rev-parse", "HEAD", cwd=workspace).stdout.decode().strip()
    saved = git("config", "--local", "--get", "klas.savedHead", cwd=workspace, check=False).stdout.decode().strip()
    if head == saved:
        return {"skipped":skipped, "saved":False}
    auth("push", config["remote"], "HEAD:refs/heads/"+branch, cwd=workspace)
    git("config", "--local", "klas.savedHead", head, cwd=workspace)
    return {"skipped":skipped, "saved":True}

def run():
    global helper, workspace, branch
    root = Path.home() / "klas-projeler" if config["local"] else Path("/projects")
    root.mkdir(exist_ok=True, parents=True)
    workspace = root / ("proje-" + str(config["project"]))
    branch = "klas/u" + str(config["slot"])
    helper = credential()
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
    if config["op"] == "update":
        if git("status","--porcelain",cwd=workspace).stdout:
            return {"error":"dirty"}
        auth("fetch", config["remote"], "refs/heads/" + config["defaultBranch"], cwd=workspace)
        result=git("merge","--no-edit","FETCH_HEAD",cwd=workspace,check=False)
        if result.returncode:
            if (workspace / ".git" / "MERGE_HEAD").exists():
                git("merge","--abort",cwd=workspace)
            return {"error":"conflict"}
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
  time,
  request = fetch,
}) {
  const id = Number(project);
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
      }).format(time),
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
    workspace:
      "Çalışma alanı farklı bir depoya veya dala ait. Mevcut klasör değiştirilmedi.",
    dirty:
      "Güncellemeyi almadan önce çalışma alanındaki değişiklikleri kaydedin.",
    conflict:
      "Birleştirme çakıştı. Güncelleme iptal edildi ve çalışma alanı korundu.",
    git: "Git işlemi tamamlanamadı. Depoyu, dalı ve ajan bağlantısını kontrol edin.",
  };
  if (!result || result.error)
    throw new ProjectError(errors[result?.error] || errors.git);
  return {
    saved: result.saved === true,
    skipped: Array.isArray(result.skipped)
      ? result.skipped
          .filter((name) => typeof name === "string")
          .slice(0, 200)
          .map((name) => name.slice(0, 240))
      : [],
  };
}
