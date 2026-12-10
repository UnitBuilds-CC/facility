import { mkdir, mkdtemp, type rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeTempTree } from "./support/temp-tree.js";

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
