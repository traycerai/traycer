import { describe, expect, it } from "vitest";
import {
  decideUpdateExecutorCohort,
  type UpdateExecutorCohortVerdict,
} from "../update-executor-cohort";

// The CLI's rollout fence: CLI-owned, static release policy, not a
// runtime/environment toggle. There is deliberately no shipped setter or
// exported test-only bypass.
//
// Every shipped platform uses the executor. Keep the policy centralized
// so a rollout can narrow it and tests can mock shadow refusals.
describe("decideUpdateExecutorCohort - static, eligible on every shipped platform", () => {
  it.each(["darwin", "win32", "linux"] as const)(
    "returns eligible for %s with zero side effects",
    (platform) => {
      expect(decideUpdateExecutorCohort(platform)).toEqual({
        kind: "eligible",
        platform,
      });
    },
  );

  it("is a pure function of its argument - repeated calls with the same platform are stable and never mutate module state observable by a later call", () => {
    const first = decideUpdateExecutorCohort("linux");
    const second = decideUpdateExecutorCohort("linux");
    expect(first).toEqual(second);
    expect(decideUpdateExecutorCohort("darwin")).toEqual({
      kind: "eligible",
      platform: "darwin",
    });
  });

  it("exposes no enable seam of any kind", async () => {
    const moduleExports: Record<string, unknown> =
      await import("../update-executor-cohort");
    const seamNames = Object.keys(moduleExports).filter(
      (name) => name !== "decideUpdateExecutorCohort",
    );
    expect(seamNames).toEqual([]);
  });

  // The type must represent every shipped host platform independently of
  // rollout policy so tests can model eligibility without casts.
  it("production RETURNS eligible for darwin - the verdict the old arm could not even express", () => {
    const expressible: UpdateExecutorCohortVerdict = {
      kind: "eligible",
      platform: "darwin",
    };
    expect(expressible.kind).toBe("eligible");

    // The same platform, through the real shipped policy.
    expect(decideUpdateExecutorCohort("darwin")).toEqual(expressible);
  });

  // The shadow verdict is still REACHABLE - a narrowed rollout, and every
  // caller's refusal arm, depend on it being constructible. Deleting the arm
  // (rather than the policy that stopped selecting it) would silently make
  // those arms dead code.
  it("still expresses the shadow verdict, so a narrowed rollout stays representable", () => {
    const shadow: UpdateExecutorCohortVerdict = {
      kind: "shadow",
      reason: "disabled",
    };
    expect(shadow.kind).toBe("shadow");
  });
});
