import type { WorktreeAutoCleanupPolicyState } from "@traycer/protocol/host/worktree-auto-cleanup-schemas";
import type { Listing, ListingSource } from "./listing";
import type { Entry, Overlay } from "./model";

const HOUR = 3_600_000;

function worktree(
  repoLabel: string,
  branch: string,
  hoursAgo: number,
  facts: Partial<Entry>,
): Entry {
  const now = Date.now();
  return {
    worktreePath: `~/.traycer/worktrees/${repoLabel}/${branch.replaceAll("/", "-")}`,
    repoLabel,
    repoIdentifier: { owner: "sample", repo: repoLabel },
    branch,
    uncommittedCount: 0,
    inUse: false,
    gitRemovable: true,
    scripts: null,
    owners: [],
    createdAt: now - hoursAgo * 2 * HOUR,
    lastActivityAt: now - hoursAgo * HOUR,
    branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: false },
    prState: "none",
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: now,
    gitUnreadable: false,
    ...facts,
  };
}

const entries: readonly Entry[] = [
  worktree("mobile-app", "feature/settings", 1, {
    inUse: true,
    uncommittedCount: 2,
  }),
  worktree("mobile-app", "fix/keyboard", 30, {
    branchStatus: { ahead: 3, behind: 1, mergedIntoDefault: false },
  }),
  worktree("website", "landing-page", 220, {
    branchStatus: { ahead: 0, behind: 6, mergedIntoDefault: true },
  }),
  worktree("website", "docs/install", 400, {}),
];

const listing: Listing = {
  entries,
  overlays: new Map(
    entries.map((entry): [string, Overlay] => [
      entry.worktreePath,
      { entry, errored: false, remembered: false },
    ]),
  ),
  loading: false,
  refreshing: false,
  problem: null,
  at: Date.now(),
};

export const sampleListing: ListingSource = {
  getSnapshot: () => listing,
  subscribe: () => () => undefined,
  show: () => undefined,
  sweep: () => () => undefined,
  refresh: () => Promise.resolve(),
  retry: () => undefined,
  reread: () => undefined,
};

export const samplePolicy: WorktreeAutoCleanupPolicyState = {
  enabled: false,
  inactivityDays: 14,
  revision: 0,
  updatedAt: null,
  updatedByUserId: null,
  lastEvaluatedAt: null,
  nextEvaluationAt: null,
  pausedReason: null,
  bounds: { minDays: 1, maxDays: 365 },
  scope: "proven",
};
