import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalActions } from "../electron/lib/local-actions.mjs";
import {
  checkLocalTarget,
  validLocalPath,
} from "../electron/lib/local-targets.mjs";
import {
  navigationDecision,
  parseTeamAddress,
  shortcutSource,
} from "../electron/lib/team-url-policy.mjs";

test("desktop shortcuts require a picked local target and a fresh native confirmation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "klas-actions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let path = "C:\\Oyunlar\\Örnek oyun.exe";
  let answer = 1;
  let trusted = true;
  const launches = [];
  const run = createLocalActions({
    platform: "win32",
    app: { getPath: () => dir },
    shell: { openPath: async (target) => launches.push(target) && "" },
    dialog: {
      showOpenDialog: async () => ({ filePaths: [path] }),
      showMessageBox: async (_, options) => {
        if (options.buttons) {
          assert.equal(options.defaultId, 0);
          assert.equal(options.cancelId, 0);
        }
        return { response: answer };
      },
    },
  });
  const send = (action) => run({}, action, () => trusted);
  await send("ekle oyun");
  answer = 0;
  await send("oyun");
  answer = 1;
  trusted = false;
  await send("oyun");
  trusted = true;
  await send("oyun & dir");
  await send("cmd /c echo hello");
  await send(path);
  assert.deepEqual(launches, []);
  await send("oyun");
  assert.deepEqual(launches, [path]);
  await send("sil oyun");
  await send("oyun");
  for (path of ["\\\\share\\test.exe", "C:\\a\\..\\b.cmd", "C:\\test.txt"]) {
    await send("ekle test");
    await send("test");
  }
  assert.equal(launches.length, 1);
  path = "C:\\Tests\\local.cmd";
  await send("ekle test");
  await send("test");
  assert.equal(launches.at(-1), path);
});

test("only exact configured HTTPS team hosts may navigate inside or request shortcuts", () => {
  const domain = "klas.ornek.org";
  const flags = { focused: true, mainFrame: true };
  assert.deepEqual(parseTeamAddress(domain), { domain, host: "u1" });
  assert.deepEqual(parseTeamAddress("HTTPS://ADMIN.KLAS.ORNEK.ORG/hesap"), {
    domain,
    host: "admin",
  });
  assert.deepEqual(parseTeamAddress("u3.klas.ornek.org"), {
    domain,
    host: "u3",
  });
  for (const invalid of [
    "u1.klas.ornek.org@another.org",
    "https://u:p@klas.ornek.org",
    "klas.ornek.org:443",
    "http://klas.ornek.org",
    "127.0.0.1",
    "[::1]",
    "0x7f.0.0.1",
    "klas.ornek.org.",
    "xn--klas-9za.ornek.org",
    "klâs.ornek.org",
  ])
    assert.equal(parseTeamAddress(invalid), null, invalid);
  for (const url of [
    "https://klas.ornek.org.saldirgan.com",
    "https://u1.klas.ornek.org.saldirgan.com",
    "https://u1.klas.ornek.org@another.org",
    "https://u1.klas.ornek.org.:443",
    "https://u1.klas.ornek.org:443",
    "https://u1.klas.ornek.org.",
    "https://xn--klas-9za.ornek.org",
    "https://extra.u1.klas.ornek.org",
    "http://u1.klas.ornek.org",
  ]) {
    assert.equal(navigationDecision(url, domain), "external", url);
    assert.equal(shortcutSource(url, domain, flags), null, url);
  }
  const member = "https://U1.KLAS.ORNEK.ORG/canvas/";
  assert.equal(navigationDecision(member, domain), "inside");
  assert.equal(
    shortcutSource(member, domain, flags),
    "https://u1.klas.ornek.org",
  );
  assert.equal(
    shortcutSource(member, domain, { ...flags, focused: false }),
    null,
  );
  assert.equal(
    shortcutSource(member, domain, { ...flags, mainFrame: false }),
    null,
  );
  const drive = "https://admin.klas.ornek.org/hesap/drive/bagla";
  assert.equal(navigationDecision(drive, domain), "drive");
  assert.equal(shortcutSource(drive, domain, flags), null);
  assert.equal(
    navigationDecision("https://github.com/login/oauth/authorize", domain),
    "inside",
  );
  assert.equal(shortcutSource("https://github.com/", domain, flags), null);
  assert.equal(navigationDecision("file:///tmp/test", domain), "deny");
});

test("team shortcuts can only use a saved name and the native confirmation identifies the requester", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "klas-team-actions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = "C:\\Games\\example.exe";
  const file = join(dir, "klas-actions.json");
  await writeFile(file, JSON.stringify({ oyun: target }));
  const launches = [];
  const confirmations = [];
  const run = createLocalActions({
    platform: "win32",
    app: { getPath: () => dir },
    shell: {
      openPath: async (path) => {
        launches.push(path);
        return "";
      },
    },
    dialog: {
      showOpenDialog: () => assert.fail("Server must not invoke the picker"),
      showMessageBox: async (_, options) => {
        confirmations.push(options);
        return { response: 1 };
      },
    },
  });
  const origin = "https://u1.klas.ornek.org";
  const send = (input) => run({}, input, () => true, origin);
  for (const input of ["ekle oyun", "sil oyun", "oyun --flag", target])
    await send(input);
  assert.equal(confirmations.length, 0);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { oyun: target });
  await send("oyun");
  assert.ok(confirmations[0].detail.includes(origin));
  assert.deepEqual(launches, [target]);
});

test("Windows and Linux shortcuts have distinct path rules", async (t) => {
  assert.equal(validLocalPath("C:\\Games\\test.cmd", "win32"), true);
  assert.equal(validLocalPath("C:\\Games\\test.cmd", "linux"), false);
  assert.equal(validLocalPath("\\\\server\\share\\test.exe", "win32"), false);
  assert.equal(validLocalPath("/opt/Test Program/run", "linux"), true);
  for (const unsafe of [
    "relative",
    "//share/program",
    "/opt/../test",
    "/opt/test.desktop",
  ]) {
    assert.equal(validLocalPath(unsafe, "linux"), false, unsafe);
  }
  if (process.platform !== "linux") return;
  const dir = await mkdtemp(join(tmpdir(), "klas-linux-actions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test");
  await writeFile(file, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
  assert.equal(await checkLocalTarget(file, "linux"), false);
  await chmod(file, 0o700);
  assert.equal(await checkLocalTarget(file, "linux"), true);
  const link = join(dir, "link");
  await symlink(file, link);
  assert.equal(await checkLocalTarget(link, "linux"), false);
  assert.equal(await checkLocalTarget(dir, "linux"), false);
});
