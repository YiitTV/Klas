import { createHmac, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolveModelConfig } from "./model.mjs";

const limitBytes = 8 * 1024 * 1024;
const timeout = 120000;
const oversized = Symbol();
const fields = [
  "messages",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "stream",
  "stream_options",
  "response_format",
  "reasoning_effort",
];
export const modelToken = (key) =>
  createHmac("sha256", key).update("klas-model").digest("hex");
export const modelDay = (time) =>
  new Date(time + 10800000).toISOString().slice(0, 10);
export function modelDailyLimit(env) {
  const value = Number(env.KLAS_MODEL_DAILY_REQUESTS);
  return Number.isSafeInteger(value) && value >= 1 ? value : 300;
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
function error(res, status, message) {
  const type =
    {
      400: "invalid_request_error",
      401: "authentication_error",
      403: "permission_error",
      404: "invalid_request_error",
      413: "invalid_request_error",
      429: "rate_limit_error",
    }[status] ?? "api_error";
  json(res, status, { error: { message, type, param: null, code: null } });
}

async function readBody(req) {
  // The unprocessed remainder is discarded so a large request can receive a 413.
  if (Number(req.headers["content-length"]) > limitBytes) {
    req.resume();
    return oversized;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limitBytes) {
      req.resume();
      return oversized;
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function normalize(body, model) {
  if (
    !body ||
    !Array.isArray(body.messages) ||
    (body.n !== undefined && body.n !== 1) ||
    (body.stream !== undefined && typeof body.stream !== "boolean")
  )
    return null;
  for (const field of ["max_tokens", "max_completion_tokens"]) {
    if (
      body[field] != null &&
      (!Number.isSafeInteger(body[field]) ||
        body[field] < 1 ||
        body[field] > 16384)
    )
      return null;
  }
  const result = { model };
  for (const field of fields)
    if (Object.hasOwn(body, field)) result[field] = body[field];
  if (result.max_tokens == null && result.max_completion_tokens == null)
    result.max_tokens = 16384;
  if (result.stream) result.stream_options = { include_usage: true };
  return result;
}

function usageCounts(value) {
  const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
  if (!value || typeof value !== "object") return null;
  return [count(value.prompt_tokens), count(value.completion_tokens)];
}

// Forward ordinary chunks immediately. Retain only a possible partial match
// when the provider echoes its credential across two transport chunks.
function redact(token) {
  let tail = "";
  return (chunk, end = false) => {
    if (!token) return chunk;
    const text = tail + chunk;
    const clean = text.replaceAll(token, "[gizlendi]");
    tail = "";
    if (!end) {
      for (
        let size = Math.min(token.length - 1, clean.length);
        size > 0;
        size--
      ) {
        if (clean.endsWith(token.slice(0, size))) {
          tail = clean.slice(-size);
          break;
        }
      }
    }
    return clean.slice(0, clean.length - tail.length);
  };
}

export function modelGateway({
  db,
  keys,
  env = process.env,
  request = fetch,
  git,
  health,
  now = Date.now,
}) {
  const tokens = keys.map((key) => Buffer.from(modelToken(key), "hex"));
  const busy = new Map();
  const requests = new Map();
  const dailyLimit = modelDailyLimit(env);

  const server = createServer(async (req, res) => {
    if (health && req.method === "GET" && req.url === "/saglik") {
      let ready = false;
      try {
        ready = Boolean(await health());
      } catch {
        /* Reply without internal details. */
      }
      res.writeHead(ready ? 200 : 503, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      return void res.end(ready ? "Hazır\n" : "Hazır değil\n");
    }
    if (git && req.url?.startsWith("/git/")) return git(req, res);
    const models = req.method === "GET" && req.url === "/v1/models";
    if (
      !models &&
      !(req.method === "POST" && req.url === "/v1/chat/completions")
    )
      return error(res, 404, "Model uç noktası bulunamadı.");
    const bearer = /^Bearer ([a-f0-9]{64})$/i.exec(
      req.headers.authorization || "",
    );
    if (!bearer) return error(res, 401, "Model jetonu geçersiz.");
    const supplied = Buffer.from(bearer[1], "hex");
    let slot = 0;
    for (const [index, token] of tokens.entries()) {
      if (timingSafeEqual(token, supplied)) slot = index + 1;
    }
    if (!slot) return error(res, 401, "Model jetonu geçersiz.");
    if (!db.modelAllowed(slot))
      return error(res, 403, "Üyenin model erişimi kapalı.");
    const config = resolveModelConfig(env);
    if (!config) return error(res, 503, "Yapay zeka yapılandırılmamış.");
    if (models)
      return json(res, 200, {
        object: "list",
        data: [{ id: config.model, object: "model", owned_by: "klas" }],
      });
    if ((busy.get(slot) || 0) >= 2)
      return error(
        res,
        429,
        "Aynı anda en fazla iki model isteği gönderebilirsiniz.",
      );

    busy.set(slot, (busy.get(slot) || 0) + 1);
    const controller = new AbortController();
    let finish;
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    requests.set(controller, { slot, done });
    const abort = () => controller.abort();
    res.once("close", abort);
    let timer;
    let reader;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(abort, timeout).unref();
    };
    let day;
    let counts;
    try {
      let body;
      try {
        body = await readBody(req);
      } catch {
        if (!res.destroyed)
          error(res, 400, "İstek gövdesi geçerli JSON olmalıdır.");
        return;
      }
      if (res.destroyed || controller.signal.aborted) return;
      if (body === oversized)
        return error(res, 413, "Model isteği 8 MB sınırını aşıyor.");
      const payload = normalize(body, config.model);
      if (!payload)
        return error(
          res,
          400,
          "Model isteği geçersiz. Tek yanıt ve en fazla 16.384 çıktı tokenı istenebilir.",
        );
      if (!db.modelAllowed(slot))
        return error(res, 403, "Üyenin model erişimi kapalı.");
      day = modelDay(now());
      if (!db.reserveModelRequest(slot, day, dailyLimit))
        return error(res, 429, "Günlük model isteği sınırına ulaştınız.");
      arm();
      const upstream = await request(config.url, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(config.token ? { Authorization: "Bearer " + config.token } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!upstream.ok) {
        void upstream.body?.cancel().catch(() => {});
        return upstream.status === 429
          ? error(res, 429, "Model sağlayıcısının kullanım sınırına ulaşıldı.")
          : error(res, 502, "Model sağlayıcısı isteği tamamlayamadı.");
      }
      if (!upstream.body) throw Error();
      const upstreamType = upstream.headers.get("content-type");
      const type =
        config.token && upstreamType?.includes(config.token)
          ? null
          : upstreamType;
      reader = upstream.body.getReader();
      controller.signal.addEventListener(
        "abort",
        () => void reader.cancel().catch(() => {}),
        { once: true },
      );
      controller.signal.throwIfAborted();
      const decoder = new TextDecoder();
      const clean = redact(config.token);
      const outgoing = type ? { "Content-Type": type } : {};
      if (payload.stream) {
        res.writeHead(200, outgoing);
        res.flushHeaders();
      }
      let pending = "";
      let size = 0;
      let skipLine = false;
      while (true) {
        arm();
        const { value, done } = await reader.read();
        controller.signal.throwIfAborted();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (payload.stream) {
          const output = clean(chunk);
          if (output && !res.write(output))
            await once(res, "drain", { signal: controller.signal });
          const lines = (pending + chunk).split("\n");
          pending = lines.pop();
          for (const line of lines) {
            if (
              !skipLine &&
              line.startsWith("data:") &&
              line.length <= limitBytes
            ) {
              try {
                counts = usageCounts(JSON.parse(line.slice(5)).usage) || counts;
              } catch {
                /* Non-JSON events and [DONE] have no usage. */
              }
            }
            skipLine = false;
          }
          if (pending.length > limitBytes) {
            pending = "";
            skipLine = true;
          }
        } else {
          size += value.byteLength;
          if (size > limitBytes) throw Error();
          pending += chunk;
        }
      }
      if (payload.stream) {
        res.end(clean(decoder.decode(), true));
      } else {
        const answer = JSON.parse(pending + decoder.decode());
        counts = usageCounts(answer.usage);
        // Redact both literal and JSON-escaped representations without changing the response shape.
        const raw = JSON.stringify(answer);
        const serialized = config.token
          ? raw.replaceAll(
              JSON.stringify(config.token).slice(1, -1),
              "[gizlendi]",
            )
          : raw;
        res.writeHead(200, outgoing);
        res.end(serialized);
      }
    } catch {
      if (!res.destroyed) {
        if (res.headersSent) res.destroy();
        else error(res, 502, "Model sağlayıcısı isteği tamamlayamadı.");
      }
    } finally {
      clearTimeout(timer);
      res.off("close", abort);
      busy.set(slot, busy.get(slot) - 1);
      try {
        if (counts) db.recordModelTokens(slot, day, ...counts);
      } finally {
        if (reader) void reader.cancel().catch(() => {});
        requests.delete(controller);
        finish();
      }
    }
  });
  return Object.assign(server, {
    abortRequests(slot) {
      const stopped = [];
      for (const [controller, entry] of requests) {
        if (slot === undefined || slot === entry.slot) {
          stopped.push(entry.done);
          controller.abort();
        }
      }
      return Promise.all(stopped);
    },
  });
}
