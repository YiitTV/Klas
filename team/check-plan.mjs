import assert from "node:assert/strict";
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
