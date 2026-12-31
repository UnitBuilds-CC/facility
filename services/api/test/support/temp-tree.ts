import { realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const RetryableCodes = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

/**
 * This helper force-deletes recursively and retries on the codes Windows produces while a handle is still
 * closing, so a mis-set path would not fail once — it would hammer at it. Refuse anything that is not a
 * directory below the temp root before the first attempt.
 *
 * Both sides come from the same OS calls (`tmpdir()` and `realpathSync`), so they already share a
 * representation; no separator or case guesswork is needed, and neither is a platform special-case.
 */
export function assertTempTreeRoot(root: string, allowedRoot = tmpdir()): void {
  const canonical = (value: string) => {
    let real = value;
    try {
      real = realpathSync(value);
    } catch {
      real = resolve(value);
    }
    return real
      .replace(/[/\\]+/g, "/")
      .replace(/\/+$/, "")
      .replace(/^([a-zA-Z]):(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:`);
  };
  const base = canonical(allowedRoot);
  const target = canonical(root);
  if (target === base || !target.startsWith(`${base}/`)) {
    throw new Error(`refusing to delete ${root}: not a directory below the temp root ${base}`);
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type RemoveTempTreeOptions = {
  attempts?: number;
  delayMs?: number;
  remove?: typeof rm;
  allowedRoot?: string;
};

export async function removeTempTree(
  root: string,
  options: RemoveTempTreeOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? 8;
  const delayMs = options.delayMs ?? 25;
  const remove = options.remove ?? rm;
  assertTempTreeRoot(root, options.allowedRoot);
  let failure: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await remove(root, { force: true, recursive: true });
      return;
    } catch (error) {
      failure = error;
      const code = codeOf(error);
      if (code === undefined || !RetryableCodes.has(code)) throw error;
      if (attempt < attempts) await wait(delayMs * attempt);
    }
  }
  throw failure;
}

export async function removeTempTrees(
  roots: string[],
  options: RemoveTempTreeOptions = {},
): Promise<void> {
  const failures = await Promise.allSettled(roots.map((root) => removeTempTree(root, options)));
  for (const failure of failures) {
    if (failure.status === "rejected") throw failure.reason;
  }
}
