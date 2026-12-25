import { setTimeout as delay } from "node:timers/promises";
import { modelToken } from "./llm.mjs";
import { resolveModelConfig } from "./model.mjs";

// Mirrors ProfilesClient and SaveProfileRequest from the OpenHands SDK.
export async function configureAgentModel({
  target,
  baseUrl,
  key,
  model,
  request = fetch,
  signal,
}) {
  const call = async (path, payload) => {
    const response = await request(new URL(path, target), {
      method: payload ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(5000),
        ...(signal ? [signal] : []),
      ]),
      headers: {
        "X-Session-API-Key": key,
        ...(payload ? { "Content-Type": "application/json" } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw Error("Ajan profiline erişilemedi.");
    }
    return response;
  };
  const initial = await (await call("/api/profiles")).json();
  if (!Array.isArray(initial.profiles))
    throw Error("Ajan profil listesi okunamadı.");
  const hasActiveModel = ({ active_profile, profiles }) => {
    if (!active_profile) return false;
    const active = profiles.find((profile) => profile.name === active_profile);
    return !active || Boolean(active.model);
  };
  const saved = await call("/api/profiles/Klas", {
    include_secrets: true,
    llm: {
      model: "openai/" + model,
      base_url: baseUrl,
      api_key: modelToken(key),
      api_mode: "chat",
    },
  });
  await saved.body?.cancel();
  if (hasActiveModel(initial)) return;
  // Recheck after saving so a user selection made during the save is honored.
  const latest = await (await call("/api/profiles")).json();
  if (Array.isArray(latest.profiles) && !hasActiveModel(latest)) {
    const activated = await call("/api/profiles/Klas/activate", {});
    await activated.body?.cancel();
  }
}

export function agentModelSetup({
  db,
  keys,
  env = process.env,
  agentUrl,
  baseUrl,
  canConfigure = () => true,
}) {
  const jobs = new Map();
  let closed = false;
  function start(slot) {
    if (closed || !db.modelAllowed(slot) || !resolveModelConfig(env)) return;
    const existing = jobs.get(slot);
    if (existing) {
      if (existing.controller.signal.aborted)
        void existing.task.then(() => start(slot));
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([
      AbortSignal.timeout(300000),
      controller.signal,
    ]);
    let connected = false;
    const task = (async () => {
      while (!signal.aborted && db.modelAllowed(slot)) {
        const config = resolveModelConfig(env);
        if (!config) break;
        if (canConfigure()) {
          try {
            await configureAgentModel({
              target: agentUrl(slot),
              baseUrl,
              key: keys[slot - 1],
              model: config.model,
              signal,
            });
            connected = true;
            break;
          } catch {
            // Wait for the agent to finish starting, without logging its response.
          }
        }
        await delay(3000, undefined, { signal, ref: false }).catch(() => {});
      }
      if (!connected && !controller.signal.aborted && signal.aborted) {
        console.error(
          "Klas model profili beş dakika içinde ayarlanamadı. Üye: " + slot,
        );
      }
    })().finally(() => jobs.delete(slot));
    jobs.set(slot, { controller, task });
  }
  return {
    start,
    stop(slot) {
      jobs.get(slot)?.controller.abort();
    },
    async close() {
      closed = true;
      const running = [...jobs.values()];
      for (const { controller } of running) controller.abort();
      await Promise.all(running.map((job) => job.task));
    },
  };
}
