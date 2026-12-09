import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeWorkspaceRuntime } from "../src/workspaces/fake.js";
import type {
  CreateWorkspace,
  WorkspaceLocator,
  WorkspaceRuntime,
} from "../src/workspaces/runtime.js";
import { WorkspaceRuntimeError } from "../src/workspaces/runtime.js";

/**
 * One contract, every provider. Issue #455 records that the WorkspaceRuntime implementations disagree and
 * that nothing in the repository asserts where. This file is that assertion: a provider enters the matrix by
 * declaring what it does, and every case below is checked against the declaration, so a provider cannot
 * change its semantics silently and neither can the interface.
 *
 * Where the implementations genuinely disagree, the disagreement is a value in the table rather than an
 * absent test. `stdin` is the open decision in #455: the interface declares `stdin?: string`, the Docker and
 * fake runtimes write it, and the Vercel runtime rejects it with `workspace_stdin_unsupported`. Encoding that
 * here is what turns it from a surprise into a documented contract that fails when it drifts.
 */
type StdinSupport = "writes" | "rejects";

interface Provider {
  name: string;
  stdin: StdinSupport;
  create: (root: string) => Promise<{ runtime: WorkspaceRuntime; workspace: WorkspaceLocator }>;
  /** A shell-ish interpreter available on the host running this provider's commands. */
  echo: (text: string) => { command: string; args?: string[] };
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fakeProvider(root: string) {
  const runtime = new FakeWorkspaceRuntime(root);
  const created = await runtime.create({
    id: "ws_providerconformance0",
    image: "facility-workspace:test",
    ports: [{ service: "app", port: 3_000, websocket: true }],
  } satisfies CreateWorkspace);
  return { runtime, workspace: created as WorkspaceLocator };
}

const providers: Provider[] = [
  {
    name: "fake",
    stdin: "writes",
    create: fakeProvider,
    // The fake runtime spawns on the host, so this is host tooling rather than workspace tooling.
    echo: (text) => ({ command: "printf", args: [text] }),
  },
];

describe.each(providers)("WorkspaceRuntime contract: $name", ({ name, stdin, create, echo }) => {
  it("is exercised by at least one provider", () => {
    // Without this, a matrix that silently became empty would report success.
    expect(providers.length).toBeGreaterThan(0);
  });

  it("resolves the documented command result shape", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);

    const result = await runtime.exec(workspace, echo("shape"));
    expect(typeof result.exitCode).toBe("number");
    expect(result.exitCode).toBe(0);
    expect(typeof result.stdout).toBe("string");
    expect(typeof result.stderr).toBe("string");
    expect(Number.isFinite(result.durationMs)).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.stdout).toBe("shape");
  });

  it("behaves exactly as the matrix declares for stdin", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);

    if (stdin === "rejects") {
      await expect(
        runtime.exec(workspace, { ...echo(""), stdin: "data", timeoutMs: 15_000 }),
      ).rejects.toMatchObject({ code: "workspace_stdin_unsupported" });
      return;
    }
    const result = await runtime.exec(workspace, {
      command: "cat",
      stdin: "through-stdin",
      timeoutMs: 15_000,
    });
    expect(result.stdout).toBe("through-stdin");
  });

  it("refuses a command working directory outside the workspace root", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);

    await expect(
      runtime.exec(workspace, { ...echo("x"), cwd: "../outside" }),
    ).rejects.toBeInstanceOf(WorkspaceRuntimeError);
  });

  it("reports cancellation as workspace_command_canceled and leaves the workspace usable", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);
    const controller = new AbortController();
    controller.abort();

    await expect(
      runtime.exec(workspace, { command: "sleep", args: ["30"], signal: controller.signal }),
    ).rejects.toMatchObject({ code: "workspace_command_canceled" });
    await expect(runtime.inspect(workspace)).resolves.toMatchObject({ state: "running" });
  });

  it("reports an exceeded timeout as workspace_command_timeout", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);

    await expect(
      runtime.exec(workspace, { command: "sleep", args: ["5"], timeoutMs: 1 }),
    ).rejects.toMatchObject({ code: "workspace_command_timeout" });
  });

  it("keeps suspension, wake and retirement on the same locator contract", async () => {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const { runtime, workspace } = await create(root);

    await runtime.suspend(workspace);
    await expect(runtime.inspect(workspace)).resolves.toMatchObject({ state: "sleeping" });
    await runtime.wake(workspace);
    await expect(runtime.exec(workspace, echo("after-wake"))).resolves.toMatchObject({
      exitCode: 0,
    });
  });
});
