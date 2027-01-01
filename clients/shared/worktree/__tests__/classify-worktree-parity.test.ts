import { describe, expect, it } from "vitest";
import * as protocolClassifier from "@traycer/protocol/worktree/classify-worktree";
import * as sharedClassifier from "@traycer-clients/shared/worktree/classify-worktree";

/**
 * The protocol suite covers behavior. Compare identity here because a
 * second implementation could match today's inputs and drift later.
 */
describe("shared worktree classifier re-export", () => {
  it("forwards the protocol module's exports by identity", () => {
    expect(sharedClassifier.classifyWorktreeTier).toBe(
      protocolClassifier.classifyWorktreeTier,
    );
    expect(sharedClassifier.classifyWorktree).toBe(
      protocolClassifier.classifyWorktree,
    );
    expect(sharedClassifier.describeReviewReasons).toBe(
      protocolClassifier.describeReviewReasons,
    );
    expect(sharedClassifier.provenRemovable).toBe(
      protocolClassifier.provenRemovable,
    );
    expect(sharedClassifier.worktreeTierRank).toBe(
      protocolClassifier.worktreeTierRank,
    );
    expect(sharedClassifier.WORKTREE_TIER_LABEL).toBe(
      protocolClassifier.WORKTREE_TIER_LABEL,
    );
    expect(sharedClassifier.WORKTREE_TIER_TOOLTIP).toBe(
      protocolClassifier.WORKTREE_TIER_TOOLTIP,
    );
    expect(sharedClassifier.WORKTREE_TIER_ORDER).toBe(
      protocolClassifier.WORKTREE_TIER_ORDER,
    );
    expect(sharedClassifier.GIT_UNREADABLE_REASON).toBe(
      protocolClassifier.GIT_UNREADABLE_REASON,
    );
  });

  it("re-exports every value the protocol module publishes", () => {
    expect(Object.keys(sharedClassifier).sort()).toEqual(
      Object.keys(protocolClassifier).sort(),
    );
  });
});
