import { createPrivateKey, randomUUID } from "node:crypto";
import { resolve4, resolve6 } from "node:dns/promises";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  agentLimits,
  deployment,
  validDomain,
  writeDeployment,
} from "./setup.mjs";

const runtime = fileURLToPath(new URL("./runtime/", import.meta.url));
const loginPattern = /^[a-z\d]+(?:-[a-z\d]+)*$/i;
const numeric = /^[1-9]\d{0,15}$/;
const clientId = /^[\w.-]{1,180}$/;
const literal = (value) =>
  typeof value === "string" && !value.startsWith("${") ? value : "";
const gib = 1024 ** 3;
const mib = 1024 ** 2;
const secretFields = {
  githubSecret: [
    "klas_github_login",
    "KLAS_GITHUB_CLIENT_SECRET",
    "github-login.key",
  ],
  appKey: ["klas_github_app", null, "github-app.pem"],
  modelKey: ["klas_model_key", "KLAS_BOT_KEY", "nvidia.key"],
  googleSecret: [
    "klas_google_oauth",
    "KLAS_GOOGLE_CLIENT_SECRET",
    "google-login.key",
  ],
};

export function validateInstall(domain, count, previous = 0) {
  if (!validDomain(domain))
    throw Error("Geçerli bir alan adı yazın. Örnek klas.ornek.org");
  if (!Number.isInteger(count) || count < 1 || count > 5)
    throw Error("Üye sayısı 1 ile 5 arasında olmalı.");
  if (count < previous)
    throw Error(
      "Mevcut üye sayısı azaltılamaz. Üye erişimini yönetim panelinden kapatın.",
    );
}

export function priorInstall(compose) {
  if (!compose)
    return { count: 0, keys: [], settings: {}, limits: agentLimits };
  const settings = compose.services?.accounts?.environment;
  const count = Object.keys(compose.services ?? {}).filter((name) =>
    /^agent[1-9]\d*$/.test(name),
  ).length;
  const unknown = () =>
    Error("Mevcut Compose üye anahtarları okunamadı. Dosya değiştirilmedi.");
  let keys;
  try {
    keys = JSON.parse(settings.KLAS_KEYS);
  } catch {
    throw unknown();
  }
  if (
    !Array.isArray(keys) ||
    !count ||
    keys.length !== count ||
    keys.some(
      (key) => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key),
    ) ||
    new Set(keys).size !== count ||
    !validDomain(settings.KLAS_DOMAIN)
  )
    throw unknown();
  const agent = compose.services.agent1;
  const limit = /^(\d+)(m|g)$/i.exec(agent.mem_limit || "");
  return {
    count,
    keys,
    settings,
    domain: settings.KLAS_DOMAIN,
    limits: {
      memoryMiB: limit
        ? Number(limit[1]) * (limit[2].toLowerCase() === "g" ? 1024 : 1)
        : agentLimits.memoryMiB,
      cpus: Number(agent.cpus) || agentLimits.cpus,
      pids: Number(agent.pids_limit) || agentLimits.pids,
    },
  };
}

export function summary({ domain, count, limits, google }) {
  return [
    "Yönetim adresi · https://admin." + domain + "/hesap",
    "Üye sayısı · " + count,
    "Ajan başına · " +
      limits.memoryMiB +
      " MiB RAM, " +
      limits.cpus +
      " CPU, " +
      limits.pids +
      " süreç",
    "Google Drive · " + (google ? "ayarlı" : "sonra eklenebilir"),
  ].join("\n");
}

export function installDeployment({
  domain,
  count,
  limits,
  previous,
  settings = {},
  secretPaths = {},
}) {
  const old = priorInstall(previous);
  validateInstall(domain, count, old.count);
  const env = {
    KLAS_GITHUB_CLIENT_SECRET_FILE: secretPaths.githubSecret,
    KLAS_GITHUB_PRIVATE_KEY_FILE: secretPaths.appKey,
    KLAS_BOT_KEY_FILE: secretPaths.modelKey,
    KLAS_GOOGLE_CLIENT_SECRET_FILE: secretPaths.googleSecret,
  };
  const allowedSettings = [
    "KLAS_GITHUB_CLIENT_ID",
    "KLAS_GITHUB_APP_ID",
    "KLAS_ADMIN_GITHUB_ID",
    "KLAS_GOOGLE_CLIENT_ID",
    "KLAS_MODEL_DAILY_REQUESTS",
    "KLAS_INSTALL_REVISION",
  ];
  const chosen = Object.fromEntries(
    allowedSettings.flatMap((key) => {
      const value = settings[key] ?? literal(old.settings[key]);
      return value ? [[key, value]] : [];
    }),
  );
  const result = deployment(domain, count, env, {
    keys: old.keys,
    limits,
    settings: {
      ...chosen,
      KLAS_BOT_PROVIDER: "nvidia",
      KLAS_BOT_KEY: "",
      KLAS_GITHUB_CLIENT_SECRET: "",
      KLAS_GOOGLE_CLIENT_SECRET: "",
    },
  });
  if (previous) {
    result.compose.name = previous.name || result.compose.name;
    result.compose.volumes = { ...result.compose.volumes, ...previous.volumes };
    const persistent = new Set([
      "/data",
      "/projects",
      "/home/openhands/.openhands",
    ]);
    const target = (bind) =>
      typeof bind === "string"
        ? /:(\/[^:]+)(?::[^:]+)?$/.exec(bind)?.[1]
        : bind?.target;
    for (const [name, service] of Object.entries(result.compose.services)) {
      const oldBinds = previous.services?.[name]?.volumes || [];
      service.volumes = service.volumes.map((bind) => {
        const location = target(bind);
        return persistent.has(location)
          ? (oldBinds.find((oldBind) => target(oldBind) === location) ?? bind)
          : bind;
      });
    }
  }
  result.compose.services.edge.environment = {
    KLAS_ROUTE_LAYOUT: domain + "/" + count,
  };
  return result;
}

export async function githubId(name, request = fetch) {
  if (name.length > 39 || !loginPattern.test(name))
    throw Error("GitHub kullanıcı adı geçersiz.");
  try {
    const response = await request(
      "https://api.github.com/users/" + encodeURIComponent(name),
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Klas installer",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    if (response.ok) {
      const profile = await response.json();
      if (
        profile.type === "User" &&
        Number.isSafeInteger(profile.id) &&
        profile.id > 0
      )
        return String(profile.id);
    }
  } catch {
    /* Print a fixed message without remote details. */
  }
  throw Error(
    "GitHub kullanıcı kimliği alınamadı. Adresi ve internet bağlantısını kontrol edin.",
  );
}

function send(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 8000,
    });
  } catch {
    return null;
  }
}

const normalizeIP = (address) =>
  isIP(address) === 6 ? new URL("http://[" + address + "]/").hostname : address;

async function checks({ domain, count, limits, ips, previous }) {
  const errors = [];
  if (process.platform !== "linux")
    errors.push("Sunucu kurulumunu Ubuntu üzerinde çalıştırın.");
  if (!send("docker", ["--version"]) || !send("docker", ["compose", "version"]))
    errors.push("Docker Engine ve Docker Compose eklentisini kurun.");
  else if (!send("docker", ["info", "--format", "{{.ServerVersion}}"]))
    errors.push("Docker çalışmıyor veya bu kullanıcının Docker erişimi yok.");
  const sockets = send("ss", ["-H", "-ltn"]);
  const published = send("docker", ["ps", "--format", "{{.Ports}}"]) || "";
  const own = previous
    ? send("docker", [
        "ps",
        "--filter",
        "label=com.docker.compose.project=" + (previous.name || "klas-team"),
        "--filter",
        "label=com.docker.compose.service=edge",
        "--format",
        "{{.Ports}}",
      ]) || ""
    : "";
  if (sockets === null)
    errors.push(
      "80 ve 443 denetlenemedi. Ubuntu iproute2 araçlarını kontrol edin.",
    );
  else
    for (const port of [80, 443]) {
      const mapped = (text) => new RegExp(":" + port + "->").test(text);
      const listening = sockets.split("\n").some((row) =>
        row
          .trim()
          .split(/\s+/)[3]
          ?.endsWith(":" + port),
      );
      if ((listening || mapped(published)) && !mapped(own))
        errors.push(
          port + " portu kullanımda. Çakışan web servisini belirleyin.",
        );
    }
  const wanted = new Set(ips.map(normalizeIP));
  const names = [
    "admin",
    ...Array.from({ length: count }, (_, i) => "u" + (i + 1)),
  ];
  const dns = await Promise.all(
    names.map(async (name) => {
      const host = name + "." + domain;
      const records = await Promise.allSettled([
        resolve4(host),
        resolve6(host),
      ]);
      const actual = records.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      );
      return actual.length &&
        actual.every((address) => wanted.has(normalizeIP(address)))
        ? null
        : host +
            " için A/AAAA kayıtlarını sunucunun dış IP adreslerine yönlendirin.";
    }),
  );
  errors.push(...dns.filter(Boolean));
  const needsRam = count * limits.memoryMiB + 2048;
  if (totalmem() / mib < needsRam)
    errors.push(
      "Bu sınırlarla en az " +
        needsRam +
        " MiB RAM gerekir. Daha büyük bir sunucu veya daha düşük ajan sınırları seçin.",
    );
  try {
    const disk = statfsSync(dirname(runtime));
    const minimum = 20 + 10 * count;
    if (disk.bavail * disk.bsize < minimum * gib)
      errors.push(
        "Depo diskinde en az " +
          minimum +
          " GiB boş yer açın. Docker farklı diskteyse orayı da kontrol edin.",
      );
    const dockerRoot = send("docker", [
      "info",
      "--format",
      "{{.DockerRootDir}}",
    ])?.trim();
    if (dockerRoot && dockerRoot.startsWith("/")) {
      try {
        const dockerDisk = statfsSync(dockerRoot);
        if (dockerDisk.bavail * dockerDisk.bsize < minimum * gib)
          errors.push(
            "Docker veri diskinde en az " + minimum + " GiB boş yer açın.",
          );
      } catch {
        console.log(
          "Docker veri dizininin boş alanını bu kullanıcı okuyamadı. Disk boşluğunu ayrıca kontrol edin.",
        );
      }
    }
  } catch {
    errors.push("Boş disk alanı okunamadı.");
  }
  return errors;
}

function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw Error(
      "Mevcut kurulum dosyası okunamadı. Dosyayı düzeltmeden ilerlenmez.",
    );
  }
}

function privateFile(path, value) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, value, { flag: "wx", mode: 0o600 });
  renameSync(temp, path);
}

async function main() {
  if (
    process.argv.length !== 2 ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY
  )
    throw Error("Sihirbazı etkileşimli terminalde argümansız çalıştırın.");
  const previous = readJson(join(runtime, "compose.json"));
  const old = priorInstall(previous);
  const defaults = readJson(join(runtime, "sihirbaz.json")) || {};
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  output.isTTY = true;
  output.columns = process.stdout.columns;
  const input = createInterface({
    input: process.stdin,
    output,
    terminal: true,
    historySize: 0,
  });
  const controller = new AbortController();
  input.on("SIGINT", () => controller.abort());
  const ask = async (label, current = "") =>
    (
      await input.question(
        label + (current ? " [" + current + "]" : "") + " ",
        { signal: controller.signal },
      )
    ).trim() || current;
  const hidden = async (label, hasValue) => {
    process.stdout.write(
      label + (hasValue ? " [boş bırakınca korunur]" : "") + " ",
    );
    muted = true;
    try {
      return (await input.question("", { signal: controller.signal })).trim();
    } finally {
      muted = false;
      process.stdout.write("\n");
    }
  };
  try {
    const domain = (await ask("Alan adı", old.domain)).toLowerCase();
    const count = Number(await ask("Üye sayısı (1–5)", String(old.count || 1)));
    validateInstall(domain, count, old.count);
    const ips = (
      await ask(
        "Sunucu panelindeki dış IP adresleri (birden fazlaysa boşlukla ayırın)",
        defaults.ips?.join(" "),
      )
    ).split(/\s+/);
    if (ips.some((ip) => !isIP(ip)))
      throw Error("En az bir geçerli dış IP adresi girin.");
    let limits = old.limits;
    if (
      (
        await ask("Ajan sınırlarını değiştirmek ister misiniz? (e/H)")
      ).toLowerCase() === "e"
    )
      limits = {
        memoryMiB: Number(
          await ask("Ajan belleği, MiB", String(limits.memoryMiB)),
        ),
        cpus: Number(await ask("Ajan CPU sınırı", String(limits.cpus))),
        pids: Number(await ask("Ajan süreç sınırı", String(limits.pids))),
      };
    // Validate limits without touching runtime files.
    deployment(domain, count, {}, { keys: old.keys, limits });
    if (availableParallelism() < 4)
      console.log("Bu sunucuda önerilen 4 vCPU’dan az işlemci görünüyor.");
    const failures = await checks({ domain, count, limits, ips, previous });
    if (failures.length) {
      for (const message of failures) console.error("• " + message);
      process.exitCode = 1;
      return;
    }
    const existing = (key) => literal(old.settings[key]);
    const appId = await ask("GitHub App ID", existing("KLAS_GITHUB_APP_ID"));
    const githubClient = await ask(
      "GitHub Client ID",
      existing("KLAS_GITHUB_CLIENT_ID"),
    );
    const login = await ask(
      "Yönetici GitHub kullanıcı adı (mevcut kimlik için boş bırakın)",
      defaults.login,
    );
    const adminId =
      login && (login !== defaults.login || !existing("KLAS_ADMIN_GITHUB_ID"))
        ? await githubId(login)
        : existing("KLAS_ADMIN_GITHUB_ID");
    const googleClient = await ask(
      "Google OAuth Client ID (isteğe bağlı)",
      existing("KLAS_GOOGLE_CLIENT_ID"),
    );
    if (
      !numeric.test(appId) ||
      !clientId.test(githubClient) ||
      !numeric.test(adminId) ||
      (googleClient && !clientId.test(googleClient))
    )
      throw Error("Uygulama veya yönetici kimliği geçersiz.");
    const paths = {},
      values = {};
    const secretDir = join(runtime, "secrets");
    if (existsSync(secretDir) && !lstatSync(secretDir).isDirectory())
      throw Error("Sır klasörü normal bir dizin olmalı.");
    for (const [field, [mount, variable, filename]] of Object.entries(
      secretFields,
    )) {
      const destination = join(secretDir, filename);
      const previousSource = previous?.secrets?.[mount]?.file;
      let prior;
      if (existsSync(destination)) {
        if (!lstatSync(destination).isFile())
          throw Error("Var olan sır ayarı normal bir dosya olmalı.");
        prior = readFileSync(destination, "utf8");
      } else if (
        typeof previousSource === "string" &&
        !previousSource.includes("$") &&
        existsSync(resolve(runtime, previousSource))
      )
        prior = readFileSync(resolve(runtime, previousSource), "utf8");
      else if (variable) prior = existing(variable);
      if (field === "googleSecret" && !googleClient) continue;
      let fresh;
      if (field === "appKey") {
        const path = await ask(
          "GitHub App özel anahtar PEM dosyasının yolu" +
            (prior ? " (boş bırakınca korunur)" : ""),
        );
        if (path) {
          try {
            fresh = readFileSync(resolve(path), "utf8");
          } catch {
            throw Error("Özel anahtar dosyası okunamadı.");
          }
        }
        try {
          if (
            createPrivateKey(fresh || prior || "").asymmetricKeyType !== "rsa"
          )
            throw Error();
        } catch {
          throw Error(
            "GitHub App için geçerli bir RSA özel anahtar dosyası gerekir.",
          );
        }
      } else {
        const title = {
          githubSecret: "GitHub Client Secret",
          modelKey: "NVIDIA API anahtarı",
          googleSecret: "Google Client Secret",
        }[field];
        fresh = await hidden(title, Boolean(prior));
      }
      const value = fresh || prior;
      if (!value) throw Error("Gerekli bir sır boş bırakıldı.");
      paths[field] = destination;
      if (fresh || !existsSync(destination)) values[field] = value;
    }
    const settings = {
      KLAS_GITHUB_APP_ID: appId,
      KLAS_GITHUB_CLIENT_ID: githubClient,
      KLAS_ADMIN_GITHUB_ID: adminId,
      KLAS_GOOGLE_CLIENT_ID: googleClient,
      KLAS_INSTALL_REVISION: Object.keys(values).length
        ? randomUUID()
        : existing("KLAS_INSTALL_REVISION"),
    };
    const result = installDeployment({
      domain,
      count,
      limits,
      previous,
      settings,
      secretPaths: paths,
    });
    mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    chmodSync(secretDir, 0o700);
    for (const [field, value] of Object.entries(values))
      privateFile(paths[field], value);
    for (const path of Object.values(paths)) chmodSync(path, 0o600);
    writeDeployment(runtime, result);
    privateFile(
      join(runtime, "sihirbaz.json"),
      JSON.stringify({ login, ips }) + "\n",
    );
    console.log(
      summary({ domain, count, limits, google: Boolean(googleClient) }),
    );
    console.log(
      "\nDepo kökünden çalıştırın:\ndocker compose -f team/runtime/compose.json up -d --wait",
    );
  } finally {
    input.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(
      error.name === "AbortError"
        ? "Kurulum iptal edildi."
        : error.code
          ? "Kurulum dosyası yazılamadı veya okunamadı. Klasör izinlerini kontrol edin."
          : error.message,
    );
    process.exitCode = 1;
  });
}
