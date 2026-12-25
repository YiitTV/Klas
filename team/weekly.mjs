import { countUsage } from "./plan.mjs";

// Read only the account's own agent. Never send conversation content to the
// weekly page. Fail visibly instead of reporting a truncated total as exact.
export async function usage(
  member,
  key,
  range,
  request = fetch,
  base = "http://agent" + member.slot + ":8000",
) {
  const signal = AbortSignal.timeout(12000);
  let budget = 100;
  const totals = {
    ...member,
    messages: 0,
    replies: 0,
    chats: 0,
    days: new Set(),
  };
  async function pages(path, params, visit) {
    let cursor;
    const seen = new Set();
    do {
      if (!budget-- || signal.aborted) throw Error("limit");
      const url = new URL("/api/conversations/" + path, base);
      url.search = new URLSearchParams({ limit: "50", ...params }).toString();
      if (cursor) url.searchParams.set("page_id", cursor);
      const res = await request(url, {
        headers: { "X-Session-API-Key": key },
        redirect: "error",
        signal,
      });
      if (!res.ok) throw Error("unavailable");
      const data = await res.json();
      if (!Array.isArray(data.items)) throw Error("bad response");
      await visit(data.items);
      cursor = data.next_page_id;
      if (cursor && seen.has(cursor)) throw Error("repeated cursor");
      seen.add(cursor);
    } while (cursor);
  }
  try {
    if (!key) throw Error("missing key");
    const visited = new Set();
    await pages("search", {}, async (chats) => {
      for (const chat of chats) {
        if (
          Date.parse(chat.updated_at) < range.from ||
          Date.parse(chat.created_at) >= range.to ||
          visited.has(chat.id)
        )
          continue;
        if (!chat.id || !/^[A-Za-z0-9_-]+$/.test(chat.id))
          throw Error("invalid id");
        visited.add(chat.id);
        const before = totals.messages;
        const ids = new Set();
        await pages(
          chat.id + "/events/search",
          {
            timestamp__gte: new Date(range.from).toISOString(),
            timestamp__lt: new Date(range.to).toISOString(),
          },
          async (events) => {
            const unique = events.filter((e) => {
              if (!e.id) return true;
              if (ids.has(e.id)) return false;
              ids.add(e.id);
              return true;
            });
            const counts = countUsage(unique, range);
            totals.messages += counts.messages;
            totals.replies += counts.replies;
            for (const day of counts.days) totals.days.add(day);
          },
        );
        if (totals.messages > before) totals.chats++;
      }
    });
    return { ...totals, days: totals.days.size };
  } catch {
    return { ...member, missing: true };
  }
}
