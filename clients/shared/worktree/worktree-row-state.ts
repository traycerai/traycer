import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host/index";

/**
 * GUI badges and CLI cells use different labels for the same state.
 * Share the decision so a failure reported only in `setupState` appears
 * in both clients.
 * Ordering is precedence, first match wins:
 *
 *  1. blocked + git facts unresolved → `checking`
 *  2. blocked                        → `missing`
 *  3. setup lifecycle                → `setup-pending` / `setting-up` /
 *                                      `setup-failed` / `setup-cancelled`
 *  4. else                           → `ready`
 *
 * Only checking and missing block selection. Even a failed setup leaves
 * a usable directory that may need more configuration.
 */
export type WorktreeRowState =
  | "checking"
  | "missing"
  | "setup-pending"
  | "setting-up"
  | "setup-failed"
  | "setup-cancelled"
  | "ready";

/** Accept narrow rows and make the full set of dependencies explicit. */
export type WorktreeRowStateInput = Pick<
  WorktreeBindingSelectorRowV12,
  "disabledReason" | "isGitRepo" | "mode" | "setupState" | "isGitResolvePending"
>;

/**
 * Trust the host's pending flag. Pre-v1.2 hosts bridge to false because
 * they send no update to clear it. A pending default would leave blocked
 * rows checking forever.
 */
export function isWorkspaceResolvePending(
  row: Pick<WorktreeBindingSelectorRowV12, "isGitResolvePending">,
): boolean {
  return row.isGitResolvePending;
}

/**
 * Current hosts keep existing worktrees selectable during setup. Legacy
 * `setup_*` reasons block only a worktree that lacks a Git repository.
 * Unknown reasons fail schema parsing. Keep this switch exhaustive so
 * adding a protocol reason requires a decision about blocking.
 */
export function hasBlockingWorktreeSelectorReason(
  row: Pick<
    WorktreeBindingSelectorRowV12,
    "disabledReason" | "isGitRepo" | "mode"
  >,
): boolean {
  switch (row.disabledReason) {
    case null:
      return false;
    case "setup_pending":
    case "setup_running":
    case "setup_failed":
    case "setup_cancelled":
      return row.mode === "worktree" && !row.isGitRepo;
    case "missing_worktree_path":
      return true;
  }
}

/**
 * Unverified Git facts can yield a temporary `missing_worktree_path`, so
 * check pending status before declaring a blocked row missing. Apply the
 * same setup precedence to current states and legacy disabled reasons.
 */
export function worktreeRowState(row: WorktreeRowStateInput): WorktreeRowState {
  if (hasBlockingWorktreeSelectorReason(row)) {
    return isWorkspaceResolvePending(row) ? "checking" : "missing";
  }
  if (row.setupState === "pending" || row.disabledReason === "setup_pending") {
    return "setup-pending";
  }
  if (row.setupState === "running" || row.disabledReason === "setup_running") {
    return "setting-up";
  }
  if (row.setupState === "failed" || row.disabledReason === "setup_failed") {
    return "setup-failed";
  }
  if (
    row.setupState === "cancelled" ||
    row.disabledReason === "setup_cancelled"
  ) {
    return "setup-cancelled";
  }
  return "ready";
}
