import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { shellOptions } from "./package-manager.mjs";

test("leaves spawns unchanged off Windows", () => {
  assert.deepEqual(shellOptions(["lint"], "linux", {}), {});
  assert.deepEqual(shellOptions(["lint"], "darwin", {}), {});
});

test("spawns through a shell on Windows, where pnpm is a shim", () => {
  const args = ["--filter", "@facility/api", "exec", "vitest", "run", "test/a.test.ts"];
  assert.deepEqual(shellOptions(args, "win32", {}), { shell: true });
});

test("refuses to hand an unsafe argument to the shell", () => {
  assert.throws(() => shellOptions(["test/a b.test.ts"], "win32", {}), /unsafe argument/);
  assert.throws(() => shellOptions(["a&&b"], "win32", {}), /unsafe argument/);
  assert.throws(() => shellOptions(['a"b'], "win32", {}), /unsafe argument/);
});

test("the release gate resolves its spawn options through the guard", async () => {
  for (const name of ["verify.mjs", "test-critical.mjs"]) {
    const source = await readFile(new URL(`./${name}`, import.meta.url), "utf8");
    assert.match(source, /shellOptions\(args\)/, `${name} must resolve spawn options for Windows`);
  }
});
