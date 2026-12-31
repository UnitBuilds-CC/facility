import { describe, expect, it } from "vitest";

import { samePreviewCheckoutPath } from "../src/stories/preview-convergence-executor.js";

// Git and Node report the same Windows directory with different separators, which made
// assertCheckout reject every preview checkout on that platform. The canonical form has to absorb the
// representation difference without absorbing a real mismatch, so both directions are pinned here.
describe("preview checkout path comparison", () => {
  it("accepts the same Windows checkout spelled by git and by node", () => {
    expect(
      samePreviewCheckoutPath(
        "C:/Users/dev/workspace/facility/repos/acme/app",
        "C:\\Users\\dev\\workspace\\facility\\repos\\acme\\app",
      ),
    ).toBe(true);
  });

  it("accepts a trailing separator and repeated separators", () => {
    expect(samePreviewCheckoutPath("/srv/facility/app/", "/srv//facility/app")).toBe(true);
  });

  it("accepts a drive spec git lowercases", () => {
    expect(samePreviewCheckoutPath("c:/facility/app", "C:/facility/app")).toBe(true);
  });

  it("accepts an identical POSIX path", () => {
    expect(samePreviewCheckoutPath("/srv/facility/app", "/srv/facility/app")).toBe(true);
  });

  it("rejects a linked worktree that reports a different top level", () => {
    expect(
      samePreviewCheckoutPath("/srv/facility/app/.git/worktrees/feature", "/srv/facility/app"),
    ).toBe(false);
  });

  it("rejects a sibling directory that only shares a prefix", () => {
    expect(samePreviewCheckoutPath("/srv/facility/app", "/srv/facility/app-2")).toBe(false);
  });

  it("keeps POSIX case sensitivity so a real case mismatch still fails", () => {
    expect(samePreviewCheckoutPath("/srv/facility/App", "/srv/facility/app")).toBe(false);
  });

  it("does not resolve traversal segments into a false match", () => {
    expect(samePreviewCheckoutPath("/srv/facility/app/..", "/srv/facility")).toBe(false);
  });

  it("treats an empty value as a different path", () => {
    expect(samePreviewCheckoutPath("", "/srv/facility/app")).toBe(false);
    expect(samePreviewCheckoutPath("   ", "")).toBe(true);
  });
});
