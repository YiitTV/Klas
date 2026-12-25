import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const agentLimits = { memoryMiB: 2048, cpus: 2, pids: 512 };
export const validDomain = (value) =>
  typeof value === "string" &&
  value.length <= 247 &&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);

export function deployment(domain, count, env = process.env, options = {}) {
  if (
    !validDomain(domain) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 20
  )
    throw Error("Alan adı ve 1–20 arasında üye sayısı girin.");
  const existing = options.keys ?? [];
  if (
    !Array.isArray(existing) ||
    existing.some(
      (key) => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key),
    ) ||
    new Set(existing).size !== existing.length ||
    existing.length > count
  )
    throw Error("Mevcut üye anahtarları geçersiz veya üye sayısı azaltılıyor.");
  const keys = Array.from(
    { length: count },
    (_, index) => existing[index] ?? randomBytes(32).toString("hex"),
  );
  const limits = { ...agentLimits, ...options.limits };
  if (
    !Number.isInteger(limits.memoryMiB) ||
    limits.memoryMiB < 512 ||
    limits.memoryMiB > 131072 ||
    !Number.isFinite(limits.cpus) ||
    limits.cpus < 0.25 ||
    limits.cpus > 64 ||
    !Number.isInteger(limits.pids) ||
    limits.pids < 64 ||
    limits.pids > 32768
  )
    throw Error("Ajan kaynak sınırları geçersiz.");
  const logging = {
    driver: "json-file",
    options: { "max-size": "10m", "max-file": "3" },
  };
  const healthcheck = (url, headers = "{}") => ({
    test: [
      "CMD",
      "node",
      "-e",
      `fetch(${JSON.stringify(url)},{headers:${headers},signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))`,
    ],
    interval: "30s",
    timeout: "7s",
    retries: 3,
    start_period: "120s",
  });
  const networks = { portal: {} },
    volumes = { accounts: {}, certs: {} };
  const services = {
    accounts: {
      image: "node:24-slim",
      restart: "unless-stopped",
      logging,
      healthcheck: healthcheck("http://127.0.0.1:8090/saglik"),
      working_dir: "/app",
      command: ["node", "server.mjs"],
      environment: {
        KLAS_DOMAIN: domain,
        KLAS_DATA: "/data",
        KLAS_GOOGLE_CLIENT_ID: "${KLAS_GOOGLE_CLIENT_ID:-}",
        KLAS_GOOGLE_CLIENT_SECRET: "${KLAS_GOOGLE_CLIENT_SECRET:-}",
        KLAS_GITHUB_CLIENT_ID: "${KLAS_GITHUB_CLIENT_ID:-}",
        KLAS_GITHUB_CLIENT_SECRET: "${KLAS_GITHUB_CLIENT_SECRET:-}",
        KLAS_GITHUB_CLIENT_SECRET_FILE: "${KLAS_GITHUB_CLIENT_SECRET_FILE:-}",
        KLAS_GITHUB_APP_ID: "${KLAS_GITHUB_APP_ID:-}",
        KLAS_ADMIN_GITHUB_ID: "${KLAS_ADMIN_GITHUB_ID:-}",
        KLAS_KEYS: JSON.stringify(keys),
        KLAS_BOT_MODEL: "${KLAS_BOT_MODEL:-}",
        KLAS_BOT_URL: "${KLAS_BOT_URL:-}",
        KLAS_BOT_KEY: "${KLAS_BOT_KEY:-}",
        KLAS_BOT_KEY_FILE: "${KLAS_BOT_KEY_FILE:-}",
        KLAS_BOT_PROVIDER: "${KLAS_BOT_PROVIDER:-}",
        KLAS_MODEL_DAILY_REQUESTS: "${KLAS_MODEL_DAILY_REQUESTS:-}",
      },
      volumes: [
        "accounts:/data",
        ...[
          "server",
          "accounts",
          "pages",
          "board",
          "plan",
          "weekly",
          "bots",
          "runner",
          "model",
          "github",
          "llm",
          "agent-model",
          "github-app",
          "git-gateway",
          "projects",
          "workspace",
          "project-log",
          "google-drive",
          "backup",
          "backup-store",
          "veri-yedek",
        ].map((name) => `../${name}.mjs:/app/${name}.mjs:ro`),
      ],
    },
    edge: {
      image: "caddy:2-alpine",
      restart: "unless-stopped",
      logging,
      ports: ["80:80", "443:443"],
      volumes: ["certs:/data", "./Caddyfile:/etc/caddy/Caddyfile:ro"],
    },
  };
  const appKey = env.KLAS_GITHUB_PRIVATE_KEY_FILE?.trim();
  const secrets = {};
  const mountSecret = (name, path, variable) => {
    if (!path) return;
    secrets[name] = { file: path };
    (services.accounts.secrets ??= []).push(name);
    services.accounts.environment[variable] = "/run/secrets/" + name;
  };
  mountSecret("klas_github_app", appKey, "KLAS_GITHUB_PRIVATE_KEY_FILE");
  mountSecret(
    "klas_google_oauth",
    env.KLAS_GOOGLE_CLIENT_SECRET_FILE?.trim(),
    "KLAS_GOOGLE_CLIENT_SECRET_FILE",
  );
  mountSecret(
    "klas_github_login",
    env.KLAS_GITHUB_CLIENT_SECRET_FILE?.trim(),
    "KLAS_GITHUB_CLIENT_SECRET_FILE",
  );
  mountSecret(
    "klas_model_key",
    env.KLAS_BOT_KEY_FILE?.trim(),
    "KLAS_BOT_KEY_FILE",
  );
  if (options.settings)
    Object.assign(services.accounts.environment, options.settings);
  let caddy = `{
  admin off
}
admin.${domain} {
  respond /saglik 404
  reverse_proxy accounts:8080
}
`;
  keys.forEach((key, index) => {
    const name = "agent" + (index + 1),
      host = "u" + (index + 1) + "." + domain;
    networks[name] = {};
    volumes[name + "-state"] = {};
    volumes[name + "-projects"] = {};
    services[name] = {
      image: "klas:team",
      restart: "unless-stopped",
      logging,
      healthcheck: healthcheck(
        "http://127.0.0.1:8000/server_info",
        '{"X-Session-API-Key":process.env.LOCAL_BACKEND_API_KEY}',
      ),
      networks: [name],
      environment: {
        LOCAL_BACKEND_API_KEY: key,
        KLAS_TEAM: "1",
        AGENT_CANVAS_ALLOW_LAN_SESSION_KEY: "true",
        OH_ALLOWED_HOSTS: host,
      },
      volumes: [
        name + "-state:/home/openhands/.openhands",
        name + "-projects:/projects",
      ],
      security_opt: ["no-new-privileges:true"],
      cap_drop: ["ALL"],
      pids_limit: limits.pids,
      mem_limit: limits.memoryMiB + "m",
      cpus: limits.cpus,
    };
    caddy += `
${host} {
  route {
    respond /saglik 404
    @account path /hesap /hesap/*
    reverse_proxy @account accounts:8080
    forward_auth accounts:8080 {
      uri /internal-check
    }
    redir / /canvas/ 303
    reverse_proxy ${name}:8000 {
      header_up -Cookie
      header_down -Set-Cookie
      stream_timeout 5m
    }
  }
}
`;
  });
  services.accounts.networks = services.edge.networks = Object.keys(networks);
  return {
    compose: {
      name: "klas-team",
      services,
      networks,
      volumes,
      ...(Object.keys(secrets).length ? { secrets } : {}),
    },
    caddy,
  };
}

export function writeDeployment(dir, { compose, caddy }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, content] of [
    ["compose.json", JSON.stringify(compose, null, 2) + "\n"],
    ["Caddyfile", caddy],
  ]) {
    const file = join(dir, name);
    const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "runtime");
  if (existsSync(join(dir, "compose.json"))) {
    console.error(
      "Mevcut kurulum bulundu. Anahtarları korumak için node team/kur.mjs kullanın.",
    );
    process.exitCode = 1;
  } else {
    writeDeployment(dir, deployment(process.argv[2], Number(process.argv[3])));
  }
}
