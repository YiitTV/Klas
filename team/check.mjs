import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import { accounts, lifetime } from "./accounts.mjs";
import { gateway } from "./server.mjs";
import { deployment } from "./setup.mjs";

test("only the edge publishes ports, each user gets a separate network, state and key", () => {
  const { compose, caddy } = deployment("klas.example.org", 2);
  const { agent1, agent2, accounts } = compose.services;
  assert.notEqual(
    agent1.environment.LOCAL_BACKEND_API_KEY,
    agent2.environment.LOCAL_BACKEND_API_KEY,
  );
  assert.deepEqual(agent1.networks, ["agent1"]);
  assert.deepEqual(agent2.networks, ["agent2"]);
  assert.ok(!agent1.ports && !agent2.ports && !accounts.ports);
  assert.notEqual(agent1.volumes[0], agent2.volumes[0]);
  assert.equal(caddy.match(/forward_auth accounts:8080/g).length, 2);
  assert.throws(() => deployment("x.org\nfoo", 2));
});

test("owner activation, isolated sessions, read-only admin history and logout", async (t) => {
  let time = Date.now();
  const db = accounts(":memory:", 2, () => time);
  const calls = [];
  const service = gateway({
    db,
    domain: "klas.test",
    keys: ["first", "second"],
    request: async (url, opts) => {
      calls.push([url.toString(), opts.headers["X-Session-API-Key"]]);
      return Response.json({
        items: [
          {
            id: "abc",
            title: "<script>title</script>",
            llm_message: {
              role: "user",
              content: [{ type: "text", text: "<script>message</script>" }],
            },
          },
        ],
        next_page_id: "older",
      });
    },
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => {
    service.close();
    db.close();
  });
  function call(
    host,
    path,
    cookie = "",
    form,
    origin = "https://" + host + ".klas.test",
  ) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: service.address().port,
          path,
          method: form ? "POST" : "GET",
          headers: {
            host: host + ".klas.test",
            cookie,
            origin,
            "content-type": "application/x-www-form-urlencoded",
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              body,
              cookie: res.headers["set-cookie"]?.[0]?.split(";")[0],
              headers: res.headers,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(form ? new URLSearchParams(form).toString() : undefined);
    });
  }
  const login = (host, name, code = "") =>
    call(host, "/hesap/giris", "", {
      name,
      password: "sample-password-for-test",
      code,
      role: "admin",
    });
  const initial = db.bootstrap();
  assert.equal((await login("admin", "admin", "bad")).status, 401);
  const admin = await login("admin", "admin", initial);
  assert.equal(admin.status, 303);
  assert.match(
    admin.headers["set-cookie"][0],
    /Secure; HttpOnly; SameSite=Strict/,
  );
  assert.equal(db.bootstrap(), null);
  assert.equal((await login("admin", "admin", initial)).status, 401);
  const invite = (name) =>
    call("admin", "/hesap/davet", admin.cookie, { name });
  assert.equal((await invite("admin")).status, 400);
  const issue = async (name) =>
    (await invite(name)).body.match(/<code>([\w-]{43})<\/code>/)[1];
  const old = await issue("ada");
  const code = await issue("ada");
  assert.equal((await login("u1", "ada", old)).status, 401);
  const ada = await login("u1", "ada", code);
  assert.equal(ada.status, 303);
  assert.equal((await login("u1", "ada", code)).status, 401);
  assert.equal((await invite("ada")).status, 400);
  const can = await login("u2", "can", await issue("can"));
  assert.equal((await invite("someone")).status, 400);
  assert.equal((await call("u1", "/internal-check", ada.cookie)).status, 204);
  assert.equal((await call("u2", "/internal-check", ada.cookie)).status, 303);
  assert.equal((await call("u1", "/internal-check", can.cookie)).status, 303);
  assert.equal(
    (await call("u1", "/hesap/davet", ada.cookie, { name: "ali" })).status,
    403,
  );
  assert.equal(
    (
      await call(
        "admin",
        "/hesap/davet",
        admin.cookie,
        { name: "ali" },
        "https://u1.klas.test",
      )
    ).status,
    403,
  );
  const history = "/hesap/sohbetler?uye=2";
  assert.equal((await call("admin", history, ada.cookie)).status, 401);
  assert.equal((await call("u1", history, ada.cookie)).status, 403);
  assert.equal(
    (await call("admin", history + "&id=..", admin.cookie)).status,
    404,
  );
  assert.equal((await call("admin", history, admin.cookie, {})).status, 404);
  assert.equal(calls.length, 0);
  const plan = "/hesap/plan";
  const create = {
    op: "new",
    name: "Deneme",
    goal: "Proje verisi",
    sources: "README.md",
  };
  assert.equal((await call("u1", plan, ada.cookie, create)).status, 403);
  assert.equal((await call("admin", plan, admin.cookie, create)).status, 303);
  assert.equal(
    (
      await call("admin", plan, admin.cookie, {
        op: "add",
        project: 1,
        owner: 1,
        title: "Test yaz",
      })
    ).status,
    303,
  );
  const change = { op: "status", project: 1, task: 1, stage: 1, version: 1 };
  assert.equal((await call("u2", plan, can.cookie, change)).status, 400);
  assert.equal((await call("u1", plan, ada.cookie, change)).status, 303);
  const draft = await call("u1", "/hesap/taslak?proje=1&gorev=1", ada.cookie);
  assert.match(draft.body, /Proje verisi/);
  assert.match(draft.body, /Test yaz/);
  assert.match(draft.body, /oh:home-prompt-draft/);
  const extra = await login("u1", "ada");
  const devices = await call("u1", "/hesap/cihaz", ada.cookie);
  const ref = devices.body.match(/name="ref" value="([\w-]+)"/)[1];
  assert.equal(
    (await call("u2", "/hesap/cihaz", can.cookie, { ref })).status,
    403,
  );
  assert.equal(
    (await call("u1", "/hesap/cihaz", ada.cookie, { ref })).status,
    303,
  );
  assert.equal((await call("u1", "/internal-check", extra.cookie)).status, 303);
  assert.match(
    (await call("admin", history, admin.cookie)).body,
    /&lt;script&gt;title/,
  );
  const result = await call(
    "admin",
    history + "&id=abc&sayfa=older",
    admin.cookie,
  );
  assert.match(result.body, /&lt;script&gt;message/);
  assert.deepEqual(calls[1], [
    "http://agent2:8000/api/conversations/abc/events/search?limit=50&page_id=older",
    "second",
  ]);
  calls.length = 0;
  const own = await call("u1", "/hesap/hafta", ada.cookie);
  assert.equal(own.status, 200);
  assert.match(own.body, /Haftalık özet/);
  assert.ok(
    calls.length &&
      calls.every(([url]) => url.startsWith("http://agent1:8000/")),
  );
  const overview = await call("admin", "/hesap/hafta", admin.cookie);
  assert.match(overview.body, /<h2>ada<\/h2>/);
  assert.match(overview.body, /<h2>can<\/h2>/);
  assert.doesNotMatch(overview.body, /&lt;script&gt;message/);
  assert.equal((await call("u1", "/hesap/cikis", ada.cookie, {})).status, 303);
  assert.equal((await call("u1", "/internal-check", ada.cookie)).status, 303);
  assert.equal((await login("u1", "ada")).status, 303);
  time += lifetime * 1000;
  assert.equal((await call("u2", "/internal-check", can.cookie)).status, 303);
});
