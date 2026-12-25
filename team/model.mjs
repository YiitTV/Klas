import { readFileSync } from "node:fs";

export const nvidiaEndpoint =
  "https://integrate.api.nvidia.com/v1/chat/completions";
export const nvidiaModel = "z-ai/glm-5.3-flash";

export function modelClient(env, request = fetch) {
  const profile = env.KLAS_BOT_PROVIDER;
  if (profile && profile !== "nvidia") return null;
  const model = profile ? nvidiaModel : env.KLAS_BOT_MODEL?.trim();
  if (!model) return null;
  let url;
  try {
    url = new URL(profile ? nvidiaEndpoint : env.KLAS_BOT_URL);
  } catch {
    return null;
  }
  const local = ["localhost", "127.0.0.1", "[::1]", "9router"].includes(
    url.hostname,
  );
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (local && url.protocol === "http:"))
  )
    return null;
  const nvidia = url.hostname === "integrate.api.nvidia.com";
  if (nvidia && url.href !== nvidiaEndpoint) return null;
  function key() {
    const file = env.KLAS_BOT_KEY_FILE;
    return (file ? readFileSync(file, "utf8") : env.KLAS_BOT_KEY || "").trim();
  }
  try {
    if ((nvidia || env.KLAS_BOT_KEY_FILE) && !key()) return null;
  } catch {
    return null;
  }
  return async (messages) => {
    const token = key();
    if ((nvidia || env.KLAS_BOT_KEY_FILE) && !token) throw Error();
    const res = await request(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(nvidia ? 90000 : 30000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: model === nvidiaModel ? 4096 : 900,
        messages,
      }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if ([401, 403].includes(res.status))
        return "Model erişimi reddedildi. Sunucudaki anahtarı ve model izinlerini kontrol edin.";
      if (res.status === 429)
        return "Model sağlayıcısının kullanım sınırına ulaşıldı.";
      if (res.status === 404) return "Model veya API adresi bulunamadı.";
      throw Error();
    }
    const text = (await res.json()).choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw Error();
    return token && text.includes(token)
      ? "Model yanıtı güvenlik nedeniyle gösterilmedi."
      : text.trim();
  };
}
