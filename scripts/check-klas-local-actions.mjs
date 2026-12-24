import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalActions } from "../electron/lib/local-actions.mjs";

test("desktop shortcuts require a picked local target and a fresh native confirmation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "klas-actions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let path = "C:\\Oyunlar\\Örnek oyun.exe";
  let answer = 1;
  let trusted = true;
  const launches = [];
  const run = createLocalActions({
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
