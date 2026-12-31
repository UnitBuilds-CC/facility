import { describe, expect, it } from "vitest";
import { parseProjectManifest } from "../src/workspaces/project-environment.js";
import { resolveWorkspaceCwd } from "../src/workspaces/runtime.js";

const manifest = (primary: string) =>
  `version: 1\nrepositories:\n  primary: ${primary}\nenvironment:\n  setup: echo ready\n  start: 'true'\n`;

describe("project manifest repository paths", () => {
  it("reduces a repository URL to its owner and name", () => {
    expect(parseProjectManifest(manifest("github.com/acme/app")).repositories.primary).toBe(
      "acme/app",
    );
    expect(
      parseProjectManifest(manifest("https://github.com/theam/facility.git")).repositories.primary,
    ).toBe("theam/facility");
  });

  it("rejects dot-only segments that would traverse out of the workspace root", () => {
    const accepted: string[] = [];
    for (const primary of [
      "github.com/../..",
      "github.com/acme/..",
      "github.com/../app",
      "https://github.com/./app",
    ]) {
      try {
        parseProjectManifest(manifest(primary));
      } catch (error) {
        if ((error as { code?: string }).code !== "project_manifest_invalid") throw error;
        continue;
      }
      accepted.push(primary);
    }
    expect(accepted.join(", ")).toBe("");
  });

  it("keeps every accepted repository inside the workspace root as a path", () => {
    for (const primary of ["github.com/acme/app", "https://github.com/theam/facility.git"]) {
      const { repositories } = parseProjectManifest(manifest(primary));
      const cwd = resolveWorkspaceCwd("/workspace", `repos/${repositories.primary}`);
      expect(cwd.startsWith("/workspace/repos/")).toBe(true);
    }
  });
});
