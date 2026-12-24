import { DatabaseSync } from "node:sqlite";
import { botStore } from "./runner.mjs";
import { botPage } from "./bots.mjs";
import assert from "node:assert/strict";

test("scheduled bots isolate owners, survive restart and never execute model text", async () => {
  const db = new DatabaseSync(":memory:");
  let ts = Date.parse("2026-12-24T05:59Z"),
    calls = 0;
  const plan = () => ({
    projects: [{ id: 1, name: "<test>" }],
    tasks: [{ project: 1, title: "private", owner: 2 }],
  });
  const load = () =>
    botStore(
      db,
      plan,
      () => ts,
      { KLAS_BOT_URL: "https://example.org", KLAS_BOT_MODEL: "mock" },
      async (_, opts) => {
        calls++;
        if (opts.body.includes("private")) throw Error();
        return Response.json({
          choices: [{ message: { content: "<script>/pc cmd" } }],
        });
      },
    );
  let store = load();
  const create = {
    op: "create",
    type: "ai",
    project: 1,
    name: "dot",
    prompt: "test",
    schedule: "work",
    time: "09:00",
  };
  await store.act(1, create);
  await store.tick();
  assert.equal(calls, 0);
  ts += 60000;
  await store.tick();
  store = load();
  await store.tick();
  assert.equal(calls, 1);
  assert.match(botPage(1, plan(), store.list(1), true), /&lt;script&gt;/);
  await assert.rejects(store.act(2, { op: "ask", name: "dot" }));
  await store.act(1, { op: "pause", name: "dot" });
  ts += 86400000;
  await store.tick();
  assert.equal(calls, 1);
  await assert.rejects(
    store.act(1, { ...create, name: "bad", type: "pc", shortcut: "ekle test" }),
  );
  await store.act(1, { ...create, name: "game", type: "pc", shortcut: "oyun" });
  assert.equal(
    (await store.act(1, { op: "ask", name: "game" })).shortcut,
    "oyun",
  );
  db.close();
});
import test from "node:test";
import { change, emptyPlan, week, brief } from "./plan.mjs";
import { usage } from "./weekly.mjs";
import { board, report } from "./board.mjs";

const team = [
  { slot: 1, name: "ada", active: true },
  { slot: 2, name: "can", active: true },
];
test("project context, permissions and versioned task transitions", () => {
  const plan = emptyPlan();
  const apply = (slot, op, form) =>
    change(
      plan,
      slot,
      team,
      { op, project: 1, task: 1, version: 1, ...form },
      100,
    );
  const project = {
    name: "Demo",
    goal: "Takım planı",
    facts: "SQLite",
    sources: "team/plan.mjs",
  };
  assert.throws(() => apply(1, "new", project));
  apply(0, "new", project);
  assert.throws(() => apply(0, "add", { title: "Görev", owner: 5 }));
  apply(0, "add", { title: "<script>", owner: 1, criteria: "Testler geçmeli" });
  assert.throws(() => apply(2, "status", { stage: "3" }));
  assert.throws(() => apply(1, "assign", { owner: 2, title: "Görev" }));
  assert.throws(() => apply(1, "status", { stage: "2" }));
  apply(1, "status", { stage: "2", note: "Veri bekleniyor" });
  assert.throws(() => apply(0, "status", { stage: "3" }));
  apply(1, "status", { stage: "3", version: 2 });
  assert.equal(plan.tasks[0].finished, 100);
  const summary = report(
    0,
    { from: 1, to: 200 },
    [{ ...team[0], missing: true }],
    plan,
    false,
  );
  assert.match(summary, /1<\/span><small>Biten görev/);
  apply(0, "edit", { ...project, facts: "Güncel karar" });
  assert.match(brief(plan.projects[0], plan.tasks[0]), /Güncel karar/);
  const html = board(plan, 1, team, new URLSearchParams());
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  apply(1, "status", { stage: "1", version: 3 });
  assert.equal(plan.tasks[0].finished, null);
});
test("Istanbul weeks, pagination, duplicate events, partial metrics", async () => {
  const date = Date.parse("2026-12-20T21:00:00Z");
  const range = week(date);
  assert.equal(range.from, date);
  assert.equal(week(date, true).to, date);
  const event = (id, role, ts) => ({
    id,
    timestamp: new Date(ts).toISOString(),
    llm_message: { role },
  });
  const mock = async (url) => {
    if (!url.pathname.includes("events"))
      return Response.json({ items: [{ id: "c" }] });
    if (!url.searchParams.has("page_id"))
      return Response.json({
        items: [event(1, "user", date), event(2, "user", date - 1)],
        next_page_id: "after",
      });
    return Response.json({
      items: [
        event(1, "user", date),
        event(3, "assistant", date + 500),
        event(4, "user", date + 86400000),
        event(5, "user", range.to),
      ],
    });
  };
  const row = await usage(team[0], "key", range, mock);
  assert.deepEqual(row, {
    ...team[0],
    days: 2,
    messages: 2,
    replies: 1,
    chats: 1,
  });
  assert.equal(
    (await usage(team[0], "key", range, async () => Response.error())).missing,
    true,
  );
});
