import { describe, expect, it } from "vitest";
import { workspaceBootstrapCommand } from "../src/workspaces/docker.js";
import { WorkspaceRuntimeError } from "../src/workspaces/runtime.js";

const input = {
  id: "ws_0123456789abcdef",
  image: "facility-runner:test",
  ports: [],
};

/**
 * The nested daemon previously always started with `--storage-driver=vfs`, which copies every layer
 * instead of stacking them. issue #560 measures that at 6.34 GB where overlay2 needs 0.69 GB, and the
 * runtime image already installs fuse-overlayfs (runner/Dockerfile, in the runner-base stage both the
 * Docker and Vercel images inherit) — the capability was present and unused.
 *
 * These cases hold the two properties that make the switch safe rather than a gamble: the choice must be
 * probed at runtime with `vfs` still the fallback, and the driver actually chosen must be recorded so a
 * host silently falling back is visible to an operator instead of inferred from slow stories.
 */
describe("nested storage driver selection", () => {
  const script = workspaceBootstrapCommand(input).split("\n");
  const dockerd = script.find((line) => line.startsWith("dockerd ")) ?? "";

  it("does not pin the nested daemon to vfs", () => {
    expect(/--storage-driver=vfs(\s|$)/.test(dockerd)).toBe(false);
    expect(dockerd).toContain('--storage-driver="$storage"');
  });

  it("probes for FUSE before choosing the faster driver", () => {
    expect(script.some((line) => line.includes("-e /dev/fuse"))).toBe(true);
    expect(script.some((line) => line.includes("command -v fuse-overlayfs"))).toBe(true);
    expect(script.some((line) => line.includes("storage=fuse-overlayfs"))).toBe(true);
  });

  it("keeps vfs as the fallback so a host without FUSE still starts", () => {
    expect(script.some((line) => /^storage=vfs$/.test(line))).toBe(true);
    const probe = script.findIndex((line) => line === "storage=vfs");
    const chosen = script.findIndex((line) => line.includes("storage=fuse-overlayfs"));
    const start = script.findIndex((line) => line.startsWith("dockerd "));
    expect(probe).toBeLessThan(chosen);
    expect(chosen).toBeLessThan(start);
  });

  it("records the driver the daemon actually started with", () => {
    const record = script.findIndex((line) => line.includes(".facility/storage-driver"));
    const start = script.findIndex((line) => line.startsWith("dockerd "));
    expect(record).toBeGreaterThan(-1);
    expect(record).toBeLessThan(start);
    expect(script[record]).toContain('"$storage"');
  });

  it("still fails closed on a preview without a gateway token", () => {
    expect(() =>
      workspaceBootstrapCommand({
        id: input.id,
        image: input.image,
        ports: [{ service: "app", port: 3_000 }],
      }),
    ).toThrowError(WorkspaceRuntimeError);
  });

  it("keeps the shell strict so a failed probe cannot start a half-configured daemon", () => {
    expect(script[0]).toBe("set -eu");
    expect(script.at(-1)).toBe("exec sleep infinity");
  });
});
