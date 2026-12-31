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
import { VercelWorkspaceRuntime } from "../src/workspaces/vercel.js";

/**
 * One contract, every provider. Issue #455 records that the WorkspaceRuntime implementations disagree and
 * that nothing in the repository asserts where. This file is that assertion: a provider enters the matrix by
 * declaring what it does, and every case below is checked against the declaration, so a provider cannot
 * change its semantics silently and neither can the interface.
 *
 * Two genuine disagreements are recorded as values rather than left untested. `stdin` is the open decision
 * in #455: the interface declares `stdin?: string`, the Docker and fake runtimes write it, and the Vercel
 * runtime rejects it. `resources` is the second one: only the Vercel runtime enforces the provider's
 * 2048 MiB-per-vCPU ratio, so a manifest that is legal on the other two is refused there. That asymmetry is
 * documented at apps/docs/docs/reference/project-manifest.md:142-143, so it is a designed difference rather
 * than a bug — which is precisely why it belongs in the matrix: it is the kind of rule a contributor breaks
 * by accident, and nothing in the default tier asserted it.
 *
 * Capability checks need no live workspace, so they run against every provider. Lifecycle checks need a
 * booted workspace, and only the fake can run one without external services; Docker and Vercel belong to
 * the gated tiers in docs/testing.md. That split is declared in `lifecycle` and asserted by name below, so
 * dropping a provider out of a group fails the suite instead of quietly shrinking it.
 */
type StdinSupport = "writes" | "rejects";
type ResourceValidation = "enforced" | "none";

interface Provider {
  name: string;
  stdin: StdinSupport;
  resources: ResourceValidation;
  lifecycle: boolean;
  /** A runtime with no credentials and no network access, for capability checks. */
  bare: () => WorkspaceRuntime;
  /** A booted workspace, only where the provider can run without external services. */
  boot?: (root: string) => Promise<{ runtime: WorkspaceRuntime; workspace: WorkspaceLocator }>;
}

const locator = (): WorkspaceLocator => ({
  id: "ws_providercontract0000",
  image: "facility-workspace:test",
  ports: [],
  externalRef: "external-under-test",
  volumeRef: "/workspace",
});

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const providers: Provider[] = [
  {
    name: "fake",
    stdin: "writes",
    resources: "none",
    lifecycle: true,
    bare: () => new FakeWorkspaceRuntime("/workspace"),
    boot: async (root) => {
      const runtime = new FakeWorkspaceRuntime(root);
      const created = await runtime.create({
        id: "ws_providercontract0000",
        image: "facility-workspace:test",
        ports: [{ service: "app", port: 3_000, websocket: true }],
      } satisfies CreateWorkspace);
      return { runtime, workspace: created as WorkspaceLocator };
    },
  },
  {
    name: "vercel",
    stdin: "rejects",
    resources: "enforced",
    lifecycle: false,
    // Deliberately no credentials. If a case below ever reached the network it would fail as an
    // authentication error rather than as the contract violation being asserted, which is what keeps
    // these checks inside AGENTS.md:6's "no live credentials or network access" requirement.
    bare: () => new VercelWorkspaceRuntime(),
  },
];

const lifecycleProviders = providers.filter((provider) => provider.lifecycle);

describe("provider matrix bookkeeping", () => {
  it("names the providers in every group, so a group cannot silently shrink", () => {
    expect(providers.map((provider) => provider.name)).toEqual(["fake", "vercel"]);
    expect(lifecycleProviders.map((provider) => provider.name)).toEqual(["fake"]);
  });

  it("requires at least one provider able to run the lifecycle contract", () => {
    // Without this, the lifecycle describe below would iterate an empty array and report success.
    expect(lifecycleProviders.length).toBeGreaterThan(0);
  });
});

describe.each(providers)("WorkspaceRuntime capabilities: $name", ({
  name,
  stdin,
  resources,
  bare,
  boot,
}) => {
  it("behaves exactly as the matrix declares for stdin", async () => {
    const runtime = bare();
    if (stdin === "rejects") {
      await expect(runtime.exec(locator(), { command: "sh", stdin: "data" })).rejects.toMatchObject(
        { code: "workspace_stdin_unsupported" },
      );
      return;
    }
    if (!boot) {
      throw new Error(`${name} declares stdin "writes" but has no boot() to prove it with`);
    }
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    const booted = await boot(root);
    const result = await booted.runtime.exec(booted.workspace, {
      command: "cat",
      stdin: "through-stdin",
      timeoutMs: 15_000,
    });
    expect(result.stdout).toBe("through-stdin");
  });

  it("matches the declared resource validation policy", () => {
    const candidate = (bare() as { validateCreate?: (input: Record<string, unknown>) => void })
      .validateCreate;
    if (resources === "none") {
      expect(candidate).toBeUndefined();
      return;
    }
    expect(candidate).toBeInstanceOf(Function);
    const validate = candidate as (input: Record<string, unknown>) => void;
    const attempt = (resources: Record<string, number>) => () =>
      validate({ id: "ws_x", image: "i", ports: [], resources });
    // Only cases a real .facility.yml can produce. The manifest schema bounds cpu to an integer 1-32 and
    // memory_mb to 512-65536 independently (project-environment.ts:62-68) and requires both, so out-of-range
    // and half-specified pairs are unreachable here and testing them would only exercise a cast. What IS
    // reachable is a legal manifest whose ratio Vercel refuses: apps/docs/docs/reference/project-manifest.md
    // states "Vercel allocates exactly 2048 MiB per vCPU. It rejects mismatched pairs before committing a
    // new workspace's configuration." That documented rule is what these cases pin.
    expect(() => validate({ id: "ws_x", image: "i", ports: [] })).not.toThrow();
    expect(attempt({ cpu: 2, memoryMb: 4_096 })).not.toThrow();
    // The reference's own example pair.
    expect(attempt({ cpu: 4, memoryMb: 8_192 })).not.toThrow();
    // Upper bound is also on-ratio: 32 * 2048 = 65536.
    expect(attempt({ cpu: 32, memoryMb: 65_536 })).not.toThrow();
    // In-range on both fields, off-ratio: legal for Docker, refused by Vercel before it commits config.
    expect(attempt({ cpu: 2, memoryMb: 8_192 })).toThrowError(WorkspaceRuntimeError);
    expect(attempt({ cpu: 1, memoryMb: 512 })).toThrowError(WorkspaceRuntimeError);
    expect(attempt({ cpu: 2, memoryMb: 4_095 })).toThrowError(WorkspaceRuntimeError);
  });
});

describe("a rejecting provider decides before it connects", () => {
  it("refuses stdin with no credentials configured, so the suite stays offline", async () => {
    // An implementation that rejected stdin only after an API call would throw the same code here and
    // would also break the default suite's offline guarantee, so the exact error identity is asserted
    // rather than merely the rejection. AGENTS.md:6 requires exactly that of this tier.
    const runtime = new VercelWorkspaceRuntime();
    const failure = await runtime.exec(locator(), { command: "sh", stdin: "data" }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(WorkspaceRuntimeError);
    expect((failure as WorkspaceRuntimeError).code).toBe("workspace_stdin_unsupported");
  });
});

describe.each(lifecycleProviders)("WorkspaceRuntime lifecycle: $name", ({ name, boot }) => {
  async function started() {
    const root = await mkdtemp(join(tmpdir(), `facility-conformance-${name}-`));
    roots.push(root);
    if (!boot) {
      throw new Error(`${name} is in the lifecycle group but declares no boot()`);
    }
    return boot(root);
  }

  it("resolves the documented command result shape", async () => {
    const { runtime, workspace } = await started();
    const result = await runtime.exec(workspace, { command: "printf", args: ["shape"] });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("shape");
    expect(typeof result.stderr).toBe("string");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("refuses a command working directory outside the workspace root", async () => {
    const { runtime, workspace } = await started();
    await expect(
      runtime.exec(workspace, { command: "printf", args: ["x"], cwd: "../outside" }),
    ).rejects.toBeInstanceOf(WorkspaceRuntimeError);
  });

  it("reports cancellation as workspace_command_canceled and leaves the workspace usable", async () => {
    const { runtime, workspace } = await started();
    const controller = new AbortController();
    controller.abort();
    await expect(
      runtime.exec(workspace, { command: "sleep", args: ["30"], signal: controller.signal }),
    ).rejects.toMatchObject({ code: "workspace_command_canceled" });
    await expect(runtime.inspect(workspace)).resolves.toMatchObject({ state: "running" });
  });

  it("reports an exceeded timeout as workspace_command_timeout", async () => {
    const { runtime, workspace } = await started();
    await expect(
      runtime.exec(workspace, { command: "sleep", args: ["5"], timeoutMs: 1 }),
    ).rejects.toMatchObject({ code: "workspace_command_timeout" });
  });

  it("keeps suspension and wake on the same locator contract", async () => {
    const { runtime, workspace } = await started();
    await runtime.suspend(workspace);
    await expect(runtime.inspect(workspace)).resolves.toMatchObject({ state: "sleeping" });
    await runtime.wake(workspace);
    await expect(
      runtime.exec(workspace, { command: "printf", args: ["after-wake"] }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });
});
