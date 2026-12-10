import { rm } from "node:fs/promises";

const RetryableCodes = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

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
};

export async function removeTempTree(
  root: string,
  options: RemoveTempTreeOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? 8;
  const delayMs = options.delayMs ?? 25;
  const remove = options.remove ?? rm;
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
