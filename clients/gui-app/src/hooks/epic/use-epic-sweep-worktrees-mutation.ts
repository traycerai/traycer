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
  /** In-use rows the user selected deliberately: deleteByPath with stopOwners. */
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
 * The Sweep action: streams one host-owned batch command for every approved
 * path via the shared cleanup runner (host-side busy-check intact, headless
 * teardown best-effort), then refreshes the worktree listing/binding caches so the
 * history PR pills, task rollups, and the task-status strip converge. Not
 * `useHostMutation`: there is no single host RPC here - the whole mutation is
 * the streamed multi-path run. `hostId` comes from the candidate query's
 * settled act-time proof, so a host swap between proof and confirm cannot
 * redirect the command or its cache invalidation.
 *
 * Every stream opens on the confirm's press: once its sign-in ended none
 * opens, and those worktrees settle as not removed. Its toasts are said only
 * where that press may still be told, and the caches refresh either way.
 *
 * Runs in the BACKGROUND (matching Settings worktree deletion): the dialog
 * closes at confirm, the kickoff is acknowledged once the host-connection
 * guard has passed, and the outcome lands as a summary toast when every
 * stream settles.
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
      // Acknowledged here rather than in `onMutate`: the proof's host identity
      // is already frozen in the variables, so the command cannot move onto
      // whichever host happens to be active now.
      const count = variables.worktrees.length;
      if (writePressTold(write)) {
        toast.info(
          `Sweeping ${count} worktree${count === 1 ? "" : "s"} in the background…`,
        );
      }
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
      if (sweepTold(variables)) emitSweepSummaryToast(result);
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
      if (sweepTold(variables)) toast.error(error.message);
    },
  });
}

/**
 * Drops staged + remembered composer intents that reference the worktrees a
 * settled sweep ACTUALLY removed (failed paths keep their intents - the
 * worktree still exists). Without this, a pick staged before the sweep keeps
 * offering the deleted worktree as an "existing worktree" in new chats: the
 * staged tier is deliberately never re-validated by the composer seeding.
 *
 * `hostId` is the host the removal ran on (the dialog's act-time proof, frozen
 * in the variables). Both stores scope by it, so only that machine's staged
 * slots and remembered defaults are touched - an identically-named path or
 * branch on another host still materializes there and keeps its pick.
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
 * Worktree paths with an in-flight sweep, read from the mutation cache by the
 * shared key rather than from one hook instance. The Sweep dialog is mounted
 * independently per surface (a History row and the task-status strip each
 * render their own), so a component-local `isPending` would only ever see the
 * run IT started - reopening from the other surface would happily re-stream
 * the same paths. Mirrors `usePendingSetPinnedEpicIds`.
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
    // The reason the host gave, on screen at the moment of the action. The
    // report context below stays fixed product copy: a report is public and
    // these reasons name absolute paths.
    summary.detail === null ? undefined : { description: summary.detail },
    {
      title: "Sweep incomplete",
      message: null,
      code: null,
      source: "Worktree sweep",
    },
  );
}
