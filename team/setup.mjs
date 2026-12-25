import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function deployment(domain, count, env = process.env) {
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 20
  )
    throw Error("Alan adı ve 1–20 arasında üye sayısı girin.");
  const keys = Array.from({ length: count }, () =>
    randomBytes(32).toString("hex"),
  );
  const networks = { portal: {} },
    volumes = { accounts: {}, certs: {} };
  const services = {
    accounts: {
      image: "node:24-slim",
      restart: "unless-stopped",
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
        ].map((name) => `../${name}.mjs:/app/${name}.mjs:ro`),
      ],
    },
    edge: {
      image: "caddy:2-alpine",
      restart: "unless-stopped",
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
  let caddy = `{
  admin off
}
admin.${domain} {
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
      pids_limit: 512,
      mem_limit: "2304m",
      cpus: 1.5,
    };
    caddy += `
${host} {
  route {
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { compose, caddy } = deployment(
    process.argv[2],
    Number(process.argv[3]),
  );
  const dir = join(dirname(fileURLToPath(import.meta.url)), "runtime");
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "compose.json"), JSON.stringify(compose, null, 2), {
    mode: 0o600,
  });
  writeFileSync(join(dir, "Caddyfile"), caddy);
}
