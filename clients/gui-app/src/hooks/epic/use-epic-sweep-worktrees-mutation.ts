import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { useMemo } from "react";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  useMutationStateOf,
  selectMutationVariables,
} from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  useWritePress,
  writePressTold,
  type WritePress,
} from "@/hooks/use-write-press";
import { epicMutationKeys } from "@/lib/query-keys";
import { invalidateWorktreeListingAndBindingCaches } from "@/hooks/worktree/invalidations";
import { useWorktreeDeleteStreamTransportFactory } from "@/lib/host/use-worktree-delete-stream-transport";
import {
  runWorktreeCleanup,
  worktreeCleanupFailureDetail,
  type WorktreeCleanupFailure,
  type WorktreeCleanupOutcome,
} from "@/lib/epics/run-worktree-cleanup";
import { reportableWarningToast } from "@/lib/reportable-error-toast";
import { overMenu } from "@/lib/toast/over-menu";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { applyWorktreeStagingWrite } from "@/stores/worktree/worktree-intent-staging-store";
import type {
  RemovedBranchRepo,
  RemovedWorktreeRefs,
} from "@/lib/worktree/removed-worktree-refs";

/**
 * One approved sweep target. `branch` rides along (from the candidate row) so
 * completion can purge staged/remembered intents that reference the deleted
 * branch - the wire calls only consume `worktreePath`.
 */
export interface SweepTargetWorktree {
  readonly worktreePath: string;
  readonly branch: string | null;
  /**
   * Repository the branch belongs to, so the intent purge can qualify the
   * branch name and leave another repo's same-named branch alone. `null` when
   * the host could not identify the repo (no parseable origin).
   */
  readonly repoIdentifier: RemovedBranchRepo | null;
  /** In-use rows the user selected deliberately: deleted with stopOwners. */
  readonly stopOwners: boolean;
}

export interface SweepWorktreesVariables {
  /** Host on which the dialog's act-time safety proof was computed. */
  readonly hostId: string;
  /** The one Task that initiated the sweep; absent for bulk Task sweeps. */
  readonly epicId?: string;
  readonly worktrees: ReadonlyArray<SweepTargetWorktree>;
}

export interface SweepWorktreesResult {
  readonly removed: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<WorktreeCleanupFailure>;
  readonly uncertain: ReadonlyArray<string>;
  readonly hostId: string;
}

/** Each dispatch's press, which alone decides who may still be told of it. */
const sweepPresses = new WeakMap<SweepWorktreesVariables, WritePress>();

/** Whether a sweep's outcome may be said: always for one that never ran. */
function sweepTold(variables: SweepWorktreesVariables): boolean {
  const press = sweepPresses.get(variables);
  return press === undefined || writePressTold(press);
}

/**
 * After confirmation, stream one host-owned batch for all approved paths
 * in the background. Freeze the host from the proof for removal and cache
 * refresh. Keep host busy checks and best-effort headless teardown. Open
 * the stream only under the confirming sign-in and show a summary only
 * while its press may still receive it.
 * Refresh caches for settled paths even when suppressing the toast.
 */
export function useEpicSweepWorktrees(): UseMutationResult<
  SweepWorktreesResult,
  Error,
  SweepWorktreesVariables,
  AccountWriteLifetime
> {
  const queryClient = useQueryClient();
  const openStreamTransport = useWorktreeDeleteStreamTransportFactory();
  const press = useWritePress();
  return usePressCapturedMutation<
    SweepWorktreesResult,
    Error,
    SweepWorktreesVariables,
    WritePress,
    AccountWriteLifetime
  >(press, {
    mutationKey: epicMutationKeys.sweepWorktrees(),
    onMutate: captureAccountWriteLifetime,
    mutationFn: async (variables, write) => {
      sweepPresses.set(variables, write);
      const stopOwnersPaths = new Set(
        variables.worktrees.flatMap((target) =>
          target.stopOwners ? [target.worktreePath] : [],
        ),
      );
      const outcome = await runWorktreeCleanup(openStreamTransport(write), {
        hostId: variables.hostId,
        paths: variables.worktrees.map((target) => target.worktreePath),
        source: "task_sweep",
        epicId: variables.epicId,
        stopOwnersPaths,
      });
      return { ...outcome, hostId: variables.hostId };
    },
    onSuccess: (result, variables, lifetime) => {
      const settled =
        result.removed.length > 0 ||
        result.failed.length > 0 ||
        result.uncertain.length > 0;
      if (sweepTold(variables)) overMenu(() => emitSweepSummaryToast(result));
      if (settled) {
        purgeIntentsForRemovedWorktrees(
          result.hostId,
          variables.worktrees,
          result.removed,
          lifetime,
        );
        invalidateWorktreeListingAndBindingCaches(queryClient, result.hostId);
      }
    },
    onError: (error, variables) => {
      if (sweepTold(variables)) overMenu(() => toast.error(error.message));
    },
  });
}

/**
 * Composer seeding trusts staged choices without revalidation. Clear staged
 * and remembered choices only for confirmed removals on this host. Keep
 * failed paths and identical names on other hosts.
 */
function purgeIntentsForRemovedWorktrees(
  hostId: string,
  targets: ReadonlyArray<SweepTargetWorktree>,
  removedPaths: ReadonlyArray<string>,
  lifetime: AccountWriteLifetime,
): void {
  if (removedPaths.length === 0) return;
  const removedSet = new Set(removedPaths);
  const removed: RemovedWorktreeRefs = {
    worktreePaths: removedSet,
    branches: targets.flatMap((target) =>
      target.branch !== null && removedSet.has(target.worktreePath)
        ? [{ repoIdentifier: target.repoIdentifier, branch: target.branch }]
        : [],
    ),
  };
  applyWorktreeStagingWrite(lifetime, (staging) => {
    staging.purgeRemovedWorktreeIntents(hostId, removed);
  });
  applyAccountWrite(lifetime, () => {
    useWorktreeIntentMemoryStore
      .getState()
      .purgeRemovedWorktreeIntents(hostId, removed);
  });
}

/**
 * Share pending paths across surfaces so another dialog can disable
 * those paths while the mutation is pending.
 */
export function useSweepingWorktreePaths(
  hostId: string | null,
): ReadonlySet<string> {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.sweepWorktrees(),
      status: "pending",
    },
    selectMutationVariables,
  );
  return useMemo(
    () => sweepingWorktreePathsForHost(pendingVariables, hostId),
    [hostId, pendingVariables],
  );
}

export function sweepingWorktreePathsForHost(
  pendingVariables: ReadonlyArray<unknown>,
  hostId: string | null,
): ReadonlySet<string> {
  return new Set(
    pendingVariables.flatMap((variables) =>
      isSweepWorktreesVariables(variables) && variables.hostId === hostId
        ? variables.worktrees.map((target) => target.worktreePath)
        : [],
    ),
  );
}

function isSweepWorktreesVariables(
  value: unknown,
): value is SweepWorktreesVariables {
  if (value === null || typeof value !== "object") return false;
  if (!("hostId" in value) || !("worktrees" in value)) return false;
  const { hostId, worktrees } = value;
  if (typeof hostId !== "string") return false;
  if (!Array.isArray(worktrees)) return false;
  return worktrees.every(isSweepTargetWorktree);
}

function isSweepTargetWorktree(value: unknown): value is SweepTargetWorktree {
  if (value === null || typeof value !== "object") return false;
  if (!("worktreePath" in value)) return false;
  if (typeof value.worktreePath !== "string") return false;
  if (!("stopOwners" in value)) return true;
  return typeof value.stopOwners === "boolean";
}

export interface SweepWorktreeSummary {
  readonly level: "success" | "warning";
  readonly message: string;
  /**
   * Per-path failure reasons for the toast's on-screen description, or `null`
   * when the count line in `message` is all there is to say. Never goes into
   * the report-issue context - it names absolute paths.
   */
  readonly detail: string | null;
}

export function sweepWorktreeSummary(
  outcome: WorktreeCleanupOutcome,
): SweepWorktreeSummary | null {
  const removed = outcome.removed.length;
  const failed = outcome.failed.length;
  const uncertain = outcome.uncertain.length;
  if (removed === 0 && failed === 0 && uncertain === 0) return null;
  const parts: string[] = [];
  if (removed > 0) {
    parts.push(`${removed} worktree${removed === 1 ? "" : "s"} swept`);
  }
  if (failed > 0) {
    parts.push(
      `${failed} worktree${failed === 1 ? "" : "s"} couldn't be removed`,
    );
  }
  // A dropped observation is not a filesystem failure. The host still owns
  // the command and its durable completion row will carry the actual counts.
  if (uncertain > 0) {
    parts.push(
      `${uncertain} worktree${uncertain === 1 ? "" : "s"} unconfirmed`,
    );
  }
  return {
    level: failed === 0 && uncertain === 0 ? "success" : "warning",
    message: parts.join(", "),
    detail: worktreeCleanupFailureDetail(outcome.failed),
  };
}

function emitSweepSummaryToast(outcome: WorktreeCleanupOutcome): void {
  const summary = sweepWorktreeSummary(outcome);
  if (summary === null) return;
  if (summary.level === "success") {
    toast.success(summary.message);
    return;
  }
  reportableWarningToast(
    summary.message,
    // Keep absolute paths on screen and out of the public report.
    summary.detail === null ? undefined : { description: summary.detail },
    {
      title: "Sweep incomplete",
      message: null,
      code: null,
      source: "Worktree sweep",
    },
  );
}
