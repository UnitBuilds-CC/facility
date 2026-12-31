import { mkdir, mkdtemp, type rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertTempTreeRoot, removeTempTree } from "./support/temp-tree.js";

type Stub = { remove: typeof rm; calls: () => number };

// A later empty code means the simulated lock cleared and the removal succeeded.
function stubRemoval(codes: string[]): Stub {
  let calls = 0;
  const remove = async () => {
    const code = codes[Math.min(calls, codes.length - 1)];
    calls += 1;
    if (code) throw Object.assign(new Error(`${code}: simulated teardown failure`), { code });
  };
  return { remove: remove as unknown as typeof rm, calls: () => calls };
}

const missingRoot = () => join(tmpdir(), "facility-temp-tree-absent");

describe("removeTempTree", () => {
  it("retries a transiently locked tree and reports success once the lock clears", async () => {
    const stub = stubRemoval(["EBUSY", "EBUSY", ""]);
    await expect(
      removeTempTree(missingRoot(), { attempts: 6, delayMs: 1, remove: stub.remove }),
    ).resolves.toBeUndefined();
    expect(stub.calls()).toBe(3);
  });

  it("gives up after the bounded number of attempts rather than looping forever", async () => {
    const stub = stubRemoval(["EBUSY"]);
    await expect(
      removeTempTree(missingRoot(), { attempts: 4, delayMs: 1, remove: stub.remove }),
    ).rejects.toMatchObject({ code: "EBUSY" });
    expect(stub.calls()).toBe(4);
  });

  it("does not spend attempts on a failure the retry cannot fix", async () => {
    const stub = stubRemoval(["EINVAL"]);
    await expect(
      removeTempTree(missingRoot(), { attempts: 6, delayMs: 1, remove: stub.remove }),
    ).rejects.toMatchObject({ code: "EINVAL" });
    expect(stub.calls()).toBe(1);
  });

  it("removes a real tree and treats a path that is already gone as success", async () => {
    const root = await mkdtemp(join(tmpdir(), "facility-temp-tree-"));
    await mkdir(join(root, "nested"), { recursive: true });
    await writeFile(join(root, "nested", "data.txt"), "retained");
    await removeTempTree(root, { attempts: 3, delayMs: 1 });
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(removeTempTree(root, { attempts: 3, delayMs: 1 })).resolves.toBeUndefined();
  });
});

// The helper deletes recursively and retries, so an unchecked path is not a single accident but a loop of them.
describe("temp tree containment", () => {
  it("refuses a directory outside the temp root without calling remove", async () => {
    const stub = stubRemoval([]);
    await expect(
      removeTempTree(process.cwd(), { remove: stub.remove, allowedRoot: tmpdir() }),
    ).rejects.toThrow(/not a directory below the temp root/);
    expect(stub.calls()).toBe(0);
    expect(() => assertTempTreeRoot(process.cwd(), tmpdir())).toThrow();
  });

  it("refuses the temp root itself, which a prefix test would wave through", () => {
    expect(() => assertTempTreeRoot(tmpdir(), tmpdir())).toThrow();
    expect(() =>
      assertTempTreeRoot(`${tmpdir()}${process.platform === "win32" ? "\\" : "/"}`, tmpdir()),
    ).toThrow();
  });

  it("refuses a sibling whose name starts with the temp root", () => {
    const base = tmpdir();
    expect(() => assertTempTreeRoot(`${base}-elsewhere`, base)).toThrow();
  });

  it("accepts a created directory below the temp root", async () => {
    const root = await mkdtemp(join(tmpdir(), "facility-temp-tree-"));
    expect(() => assertTempTreeRoot(root, tmpdir())).not.toThrow();
    await removeTempTree(root, { attempts: 2, delayMs: 1 });
  });

  it("matches a non-existent Windows target regardless of drive-letter case", () => {
    if (process.platform !== "win32") return;
    const base = tmpdir();
    const first = base[0];
    if (!first) return;
    const swappedDrive = `${first.toLowerCase() === first ? first.toUpperCase() : first.toLowerCase()}${base.slice(1)}`;
    expect(() =>
      assertTempTreeRoot(join(swappedDrive, "facility-temp-tree-drive-case"), base),
    ).not.toThrow();
  });
});
