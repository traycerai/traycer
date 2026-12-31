/**
 * Keep the clients' import path while sharing protocol precedence with
 * the host. `__tests__/classify-worktree-parity.test.ts` checks identity.
 */
export {
  GIT_UNREADABLE_REASON,
  WORKTREE_TIER_LABEL,
  WORKTREE_TIER_ORDER,
  WORKTREE_TIER_TOOLTIP,
  classifyWorktree,
  classifyWorktreeTier,
  describeReviewReasons,
  provenRemovable,
  worktreeTierRank,
} from "@traycer/protocol/worktree/classify-worktree";
export type {
  WorktreeClassification,
  WorktreeTier,
} from "@traycer/protocol/worktree/classify-worktree";
