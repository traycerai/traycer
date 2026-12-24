import {
  classifyWorktreeTier,
  describeReviewReasons,
} from "@traycer-clients/shared/worktree/classify-worktree";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type { EpicSweepWorktreeRow } from "@/hooks/epic/use-epic-sweep-worktree-candidates-query";
import { sweepEligibleTier } from "@/lib/worktree/sweep-candidates";
import { formatUnknownHolderConsequence } from "@/lib/worktree/teardown-holder-copy";

export const SWEEP_UNCHECKED_COPY =
  "Nothing was removed — the selected worktrees couldn't be checked.";

/**
 * How a row is NAMED to a person - the branch when there is one, else the
 * path. A display label only: two worktrees on the same branch share it, so
 * it must never stand in for the row's identity. Selection, reconciliation
 * and session outcomes all key on `entry.worktreePath`.
 */
export function worktreeIdentity(row: EpicSweepWorktreeRow): string {
  return row.entry.branch ?? row.entry.worktreePath;
}

function worktreeNoun(count: number): string {
  return `${String(count)} worktree${count === 1 ? "" : "s"}`;
}

/**
 * The Choose step's primary action. It always cues removal - never "review"
 * or "preview" - because review is an automatic safety step on the way, not
 * the person's goal.
 */
export function removeButtonLabel(count: number): string {
  return `Remove ${worktreeNoun(count)}`;
}

export function isBulkScopeRow(row: EpicSweepWorktreeRow): boolean {
  return !row.disabled;
}

export function isElevatedRow(row: EpicSweepWorktreeRow): boolean {
  return (
    row.note === "in-use" || row.note === "not-landed" || row.note === "shared"
  );
}

export function selectionIsSafeOnly(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
): boolean {
  if (rows.length === 0) return false;
  return rows.every((row) => !isElevatedRow(row));
}

export function selectionHasUnproven(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
): boolean {
  return rows.some((row) => row.note === "not-landed");
}

export function selectionHasInUse(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
): boolean {
  return rows.some((row) => row.note === "in-use");
}

export function selectionHasShared(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
): boolean {
  return rows.some((row) => row.note === "shared");
}

/**
 * The consequences step's final action. The categories (stopping work,
 * unproven landings, broken bindings) are explained in the body above it; the
 * button states the outcome.
 */
export function finalSweepButtonLabel(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
): string {
  return `Confirm and remove ${worktreeNoun(rows.length)}`;
}

export function externalOwnerCount(
  row: EpicSweepWorktreeRow,
  selectedEpicIds: ReadonlySet<string>,
): number {
  return distinctExternalEpicIds([row], selectedEpicIds).length;
}

export function distinctExternalEpicIds(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
  selectedEpicIds: ReadonlySet<string>,
): readonly string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const owner of row.entry.owners) {
      if (selectedEpicIds.has(owner.epicId) || seen.has(owner.epicId)) {
        continue;
      }
      seen.add(owner.epicId);
      ids.push(owner.epicId);
    }
  }
  return ids;
}

export function sharedRowHint(
  row: EpicSweepWorktreeRow,
  selectedEpicIds: ReadonlySet<string>,
): string {
  const count = externalOwnerCount(row, selectedEpicIds);
  return count === 1
    ? "Also used by 1 other task. That task will lose access to this worktree."
    : `Also used by ${String(count)} other tasks. Those tasks will lose access to this worktree.`;
}

export function unprovenRowHint(row: EpicSweepWorktreeRow): string {
  const reasons = describeReviewReasons({ ...row.entry, inUse: false });
  if (reasons.length === 0) {
    return "Review before removing. Changes could be lost.";
  }
  const joined = reasons.join("; ");
  const punctuated = joined.endsWith(".") ? joined : `${joined}.`;
  return `Review before removing: ${punctuated}`;
}

/**
 * Whether removing this worktree may lose work. A row carries one note, and
 * `in-use` and `shared` come before `not-landed`, so the note alone does not
 * say; this reads the facts the note is not showing.
 */
function mayLoseWork(row: EpicSweepWorktreeRow): boolean {
  return !sweepEligibleTier(
    classifyWorktreeTier({ ...row.entry, inUse: false }),
  );
}

/**
 * Whether what the person agreed to for a worktree still covers what a fresh
 * check found there. Agreeing to stop work in an in-use worktree covers
 * whatever is running when the delete runs, and more of the unlanded work the
 * review already warned about. A loss or an affected Task the person was not
 * shown is never covered.
 */
export function consentCoversRow(
  consented: EpicSweepWorktreeRow,
  fresh: EpicSweepWorktreeRow,
  selectedEpicIds: ReadonlySet<string>,
): boolean {
  if (fresh.note === "in-use" && consented.note !== "in-use") return false;
  const shown = new Set(distinctExternalEpicIds([consented], selectedEpicIds));
  if (
    distinctExternalEpicIds([fresh], selectedEpicIds).some(
      (epicId) => !shown.has(epicId),
    )
  ) {
    return false;
  }
  if (!mayLoseWork(fresh)) return true;
  if (!mayLoseWork(consented)) return false;
  // Another branch at the same path is other work, which was not shown.
  if (fresh.entry.branch !== consented.entry.branch) return false;
  if (consented.note === "in-use") return true;
  // The hint does not count commits on a branch whose PR is open or closed.
  return (
    unprovenRowHint(fresh) === unprovenRowHint(consented) &&
    fresh.entry.uncommittedCount <= consented.entry.uncommittedCount &&
    aheadWithinConsent(fresh, consented)
  );
}

/** A `null` count is unknown, not zero, so it cannot stand in for a known one. */
function aheadWithinConsent(
  fresh: EpicSweepWorktreeRow,
  consented: EpicSweepWorktreeRow,
): boolean {
  const freshAhead = fresh.entry.branchStatus?.ahead ?? null;
  const consentedAhead = consented.entry.branchStatus?.ahead ?? null;
  if (freshAhead === null) return consentedAhead === null;
  return freshAhead <= (consentedAhead ?? 0);
}

export function selectAllCountCopy(input: {
  readonly selected: number;
  readonly total: number;
}): string {
  return `${String(input.selected)} of ${String(input.total)} selected`;
}

export function safeSummaryCopy(
  worktreeCount: number,
  branchCount: number,
): string {
  const trees = worktreeCount === 1 ? "worktree" : "worktrees";
  const branches = branchCount === 1 ? "branch" : "branches";
  return `${String(worktreeCount)} ${trees} and ${String(branchCount)} local ${branches} will be removed. Nothing is running in them, and no unmerged work was found.`;
}

export function removalSummaryCopy(
  worktreeCount: number,
  branchCount: number,
): { readonly worktrees: string; readonly branches: string } {
  const trees = worktreeCount === 1 ? "worktree" : "worktrees";
  const branchWord = branchCount === 1 ? "branch" : "branches";
  return {
    worktrees: `${String(worktreeCount)} ${trees} will be removed`,
    branches: `${String(branchCount)} local ${branchWord} will be deleted from this host`,
  };
}

export function bindingHeading(taskCount: number): string {
  if (taskCount === 1) return "1 other Task is affected";
  return `${String(taskCount)} other Tasks are affected`;
}

export type SweepSessionOutcomeKind = "uncertain" | "failed";

/**
 * Per-path sweep outcome that outlives the disposable review snapshot
 * (Back, Choose re-render, later HOLDERS_CHANGED receipts).
 */
export interface SweepSessionOutcome {
  readonly kind: SweepSessionOutcomeKind;
  readonly identity: string;
}

export interface SweepReviewSnapshot {
  readonly paths: readonly string[];
  readonly unproven: readonly EpicSweepWorktreeRow[];
  readonly inUse: readonly EpicSweepWorktreeRow[];
  readonly shared: readonly EpicSweepWorktreeRow[];
  /**
   * Rows the next confirm will submit. Removed, uncertain, and failed
   * outcomes are not in this list — uncertain must not be replayed, and
   * failed needs a fresh Choose-step selection.
   */
  readonly all: readonly EpicSweepWorktreeRow[];
  readonly disclosedHolders: readonly WorktreeBusyHolder[];
  readonly branchNames: readonly string[];
  /** Identities of session-uncertain paths; merge, never rebuild from `all`. */
  readonly pendingUncertain: readonly string[];
  /** Identities of session-failed paths still awaiting a deliberate retry. */
  readonly retryableFailed: readonly string[];
}

export function captureReviewSnapshot(
  rows: ReadonlyArray<EpicSweepWorktreeRow>,
  selectedEpicIds: ReadonlySet<string>,
  deferred:
    | {
        readonly pendingUncertain: readonly string[];
        readonly retryableFailed: readonly string[];
      }
    | undefined,
): SweepReviewSnapshot {
  const disclosedHolders = rows.flatMap((row) =>
    row.note === "in-use" ? [...row.holders] : [],
  );
  return {
    paths: rows.map((row) => row.entry.worktreePath),
    unproven: rows.filter(mayLoseWork),
    inUse: rows.filter((row) => row.note === "in-use"),
    shared: rows.filter((row) => externalOwnerCount(row, selectedEpicIds) > 0),
    all: rows,
    disclosedHolders,
    branchNames: rows.flatMap((row) =>
      row.entry.branch === null ? [] : [row.entry.branch],
    ),
    pendingUncertain: deferred?.pendingUncertain ?? [],
    retryableFailed: deferred?.retryableFailed ?? [],
  };
}

export function bannersFromSessionOutcomes(
  outcomes: ReadonlyMap<string, SweepSessionOutcome>,
): {
  readonly pendingUncertain: readonly string[];
  readonly retryableFailed: readonly string[];
} {
  const pendingUncertain: string[] = [];
  const retryableFailed: string[] = [];
  for (const outcome of outcomes.values()) {
    if (outcome.kind === "uncertain") {
      pendingUncertain.push(outcome.identity);
    } else {
      retryableFailed.push(outcome.identity);
    }
  }
  return { pendingUncertain, retryableFailed };
}

export function mergeSessionOutcomes(
  current: ReadonlyMap<string, SweepSessionOutcome>,
  result: {
    readonly removed: ReadonlyArray<string>;
    readonly uncertain: ReadonlyArray<string>;
    readonly failed: ReadonlyArray<string>;
  },
  identityByPath: ReadonlyMap<string, string>,
): ReadonlyMap<string, SweepSessionOutcome> {
  const next = new Map(current);
  for (const path of result.removed) {
    next.delete(path);
  }
  for (const path of result.uncertain) {
    next.set(path, {
      kind: "uncertain",
      identity: identityByPath.get(path) ?? path,
    });
  }
  for (const path of result.failed) {
    if (next.get(path)?.kind === "uncertain") continue;
    next.set(path, {
      kind: "failed",
      identity: identityByPath.get(path) ?? path,
    });
  }
  return next;
}

/**
 * After a completed proof/refresh: vanished uncertain paths drop (deletion
 * finished); still-listed uncertain paths re-enable (deletion did not happen).
 * Failed paths stay while listed and drop when gone.
 */
export function reconcileSessionOutcomes(
  current: ReadonlyMap<string, SweepSessionOutcome>,
  freshRows: ReadonlyArray<EpicSweepWorktreeRow>,
): ReadonlyMap<string, SweepSessionOutcome> {
  if (current.size === 0) return current;
  const listed = new Set(freshRows.map((row) => row.entry.worktreePath));
  const next = new Map<string, SweepSessionOutcome>();
  for (const [path, outcome] of current) {
    if (outcome.kind === "uncertain") continue;
    if (!listed.has(path)) continue;
    next.set(path, outcome);
  }
  return next.size === current.size ? current : next;
}

export function unknownConsequenceForRow(
  row: EpicSweepWorktreeRow,
): string | null {
  if (row.note !== "in-use") return null;
  if (row.holdersStatus !== "unknown") return null;
  return formatUnknownHolderConsequence(worktreeIdentity(row));
}
