import type { WorktreeAutoCleanupRunSummary } from "@traycer/protocol/host/worktree-auto-cleanup-schemas";

/** A completed cleanup run that deleted all three of its candidates. */
export function runFixture(
  overrides: Partial<WorktreeAutoCleanupRunSummary> & {
    readonly runId: string;
  },
): WorktreeAutoCleanupRunSummary {
  return {
    policyRevision: 1,
    inactivityDays: 30,
    cutoffAt: 1_000,
    startedAt: 2_000,
    completedAt: 3_000,
    status: "completed",
    evaluatedCount: 12,
    candidateCount: 3,
    deletedCount: 3,
    skippedCount: 0,
    failedCount: 0,
    interruptedCount: 0,
    budgetExhausted: false,
    ...overrides,
  };
}
