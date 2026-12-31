import { describe, expect, it } from "vitest";
import { workspaceBootstrapCommand as dockerBootstrap } from "../src/workspaces/docker.js";
import { WorkspaceRuntimeError } from "../src/workspaces/runtime.js";
import { workspaceBootstrapCommand as vercelBootstrap } from "../src/workspaces/vercel.js";

const input = {
  id: "ws_0123456789abcdef",
  image: "facility-runner:test",
  ports: [],
};

/**
 * The nested daemon started with `--storage-driver=vfs`, which copies every layer instead of stacking
 * them. Issue #560 measures that at 6.34 GB where overlay2 needs 0.69 GB, and `runner/Dockerfile`
 * already installs fuse-overlayfs in the runner-base stage both runtime images inherit — the capability
 * was present and unused.
 *
 * Both providers build their own bootstrap script and both pinned the same driver, so the contract is
 * checked against each. That duplication is itself part of issue #455: with no shared conformance suite,
 * a fix applied to one provider silently leaves the other behind.
 *
 * These cases hold the two properties that make the switch safe rather than a gamble: the choice is
 * probed at runtime with `vfs` still the fallback, and the driver actually chosen is recorded so a host
 * silently falling back is visible to an operator instead of inferred from slow stories.
 */
const providers = [
  { name: "docker", build: dockerBootstrap },
  { name: "vercel", build: vercelBootstrap },
] as const;

describe.each(providers)("nested storage driver selection: $name", ({ name, build }) => {
  const script = build(input).split("\n");
  const trimmed = script.map((line) => line.trim());
  const start = trimmed.findIndex((line) => /(^|nohup )dockerd /.test(line));
  const dockerd = trimmed[start] ?? "";

  it(`starts a nested daemon (${name})`, () => {
    // Guards the selector itself: without this, a script shape change could make every index below
    // silently equal -1 and still report success.
    expect(start).toBeGreaterThan(-1);
    expect(dockerd).toContain("--data-root=/workspace/.facility/docker");
  });

  it("does not pin the nested daemon to vfs", () => {
    expect(/--storage-driver=vfs(\s|$)/.test(dockerd)).toBe(false);
    expect(dockerd).toContain('--storage-driver="$storage"');
  });

  it("probes for a usable FUSE device before choosing the faster driver", () => {
    expect(trimmed.some((line) => line.includes("-c /dev/fuse"))).toBe(true);
    expect(trimmed.some((line) => line.includes("-e /dev/fuse"))).toBe(false);
    expect(trimmed.some((line) => line.includes("command -v fuse-overlayfs"))).toBe(true);
    expect(trimmed.some((line) => line.includes("storage=fuse-overlayfs"))).toBe(true);
  });

  it("keeps vfs when an existing vfs data root is already present", () => {
    const chosen = trimmed.find((line) => line.includes("storage=fuse-overlayfs")) ?? "";
    expect(chosen).toContain("! -d /workspace/.facility/docker/vfs");
  });

  it("keeps vfs as the fallback so a host without FUSE still starts", () => {
    const probe = trimmed.indexOf("storage=vfs");
    const chosen = trimmed.findIndex((line) => line.includes("storage=fuse-overlayfs"));
    expect(probe).toBeGreaterThan(-1);
    expect(chosen).toBeGreaterThan(-1);
    expect(probe).toBeLessThan(chosen);
    expect(chosen).toBeLessThan(start);
  });

  it("records the driver the daemon actually started with", () => {
    const record = trimmed.findIndex((line) => line.includes(".facility/storage-driver"));
    expect(record).toBeGreaterThan(-1);
    expect(record).toBeLessThan(start);
    expect(trimmed[record]).toContain('"$storage"');
  });

  it("still fails closed on a preview without a gateway token", () => {
    expect(() =>
      build({ id: input.id, image: input.image, ports: [{ service: "app", port: 3_000 }] }),
    ).toThrowError(WorkspaceRuntimeError);
  });

  it("keeps the shell strict so a failed probe cannot start a half-configured daemon", () => {
    expect(trimmed[0]).toBe("set -eu");
    expect(script.join("\n")).toContain(name === "docker" ? "exec sleep infinity" : "docker info");
  });
});
