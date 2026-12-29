import { invalidateListAfterMutation } from "@/lib/list-reads";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import {
  isSandboxAuthorityFailure,
  sandboxDestroyMutationOptions,
  SandboxDestroySkippedError,
  type SandboxDestroyBatchGuard,
  type SandboxDestroyRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";

/** Bounded concurrency so a 243-sandbox batch finishes promptly without saturating connections. */
export const SANDBOX_DESTROY_BATCH_CONCURRENCY = 6;

/** How long one read of the list, from its start, answers for a batch. */
const LIST_GOOD_FOR_MS = 5_000;

interface SharedListRead {
  readonly answer: Promise<SandboxListFetchResult>;
  goodUntil: number;
}

/**
 * A large batch runs for minutes, so a target is checked on a list that was
 * read a moment ago, not as the batch began. Targets sent together share one.
 * A slow answer is as old as its read: the sandboxes moved on meanwhile.
 */
function shareListRead(
  read: () => Promise<SandboxListFetchResult>,
): () => Promise<SandboxListFetchResult> {
  let latest: SharedListRead | null = null;
  return () => {
    if (latest !== null && Date.now() < latest.goodUntil) return latest.answer;
    const goodUntil = Date.now() + LIST_GOOD_FOR_MS;
    const next: SharedListRead = { answer: read(), goodUntil };
    latest = next;
    next.answer.then(
      (listed) => {
        if (listed.kind !== "ok") next.goodUntil = 0;
      },
      () => {
        next.goodUntil = 0;
      },
    );
    return next.answer;
  };
}

/** One target's own outcome: a batch never reports for the set as a whole. */
export type SandboxBatchOutcome =
  | { readonly kind: "destroyed" }
  | { readonly kind: "destroying" }
  | { readonly kind: "skipped"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

export interface SandboxBatchResult {
  readonly sandboxId: string;
  readonly name: string;
  readonly outcome: SandboxBatchOutcome;
}

export interface SandboxBatchTarget {
  readonly hostId: string;
  readonly sandboxId: string;
  readonly name: string;
  readonly guard: SandboxDestroyBatchGuard;
}

export interface SandboxDestroyBatchRequest {
  readonly targets: readonly SandboxBatchTarget[];
  /** The account signed in when the person confirmed the batch. */
  readonly startedBy: string | null;
}

interface SandboxDestroyBatchContext {
  readonly directory: HostDirectoryService | null;
  readonly userId: string | null;
}

/**
 * Batch sandbox removal (the ticked rows of Settings ▸ Sandboxes and
 * `Remove N offline sandboxes…`): checks each enumerated target against the
 * current account's authorized sandbox list, read a moment before, under the
 * target's own guard (an Automations host never passes), and runs destroys
 * with bounded concurrency. The server rechecks an `idle` or `offline`
 * target's state (`409 transition_conflict` becomes `skipped`) and every
 * target's authority.
 */
export function useSandboxDestroyBatch(): UseMutationResult<
  readonly SandboxBatchResult[],
  Error,
  SandboxDestroyBatchRequest,
  SandboxDestroyBatchContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    readonly SandboxBatchResult[],
    Error,
    SandboxDestroyBatchRequest,
    WritePress,
    SandboxDestroyBatchContext
  >(press, {
    mutationKey: sandboxMutationKeys.destroyBatch(userId),
    onMutate: ({
      startedBy,
    }: SandboxDestroyBatchRequest): SandboxDestroyBatchContext => ({
      directory: binding === null ? null : binding.directory,
      userId: startedBy,
    }),
    mutationFn: async (
      { targets, startedBy },
      write,
    ): Promise<readonly SandboxBatchResult[]> => {
      if (binding === null) {
        throw new Error("Sign in to destroy these sandboxes.");
      }
      const stopIfAccountChanged = (): void => {
        if (signedInUserId() !== startedBy) {
          throw new Error("The account changed, so the batch stopped.");
        }
      };
      if (targets.length === 0) return [];
      stopIfAccountChanged();

      const readList = shareListRead(() =>
        failedOnPress(
          write,
          "sandboxes.list",
          "Couldn't destroy these sandboxes.",
          () => binding.auth.listSandboxes("batch-destroy:mutation"),
        ),
      );
      const listed = await readList();
      stopIfAccountChanged();

      if (listed.kind !== "ok") {
        if (isSandboxAuthorityFailure(listed)) {
          const skipMessage = new SandboxDestroySkippedError("authority")
            .message;
          return targets.map((target) => ({
            ...target,
            outcome: { kind: "skipped", message: skipMessage },
          }));
        }
        const message = new SandboxOperationError(listed).message;
        return targets.map((target) => ({
          ...target,
          outcome: { kind: "failed", message },
        }));
      }

      const results = new Array<SandboxBatchResult | undefined>(targets.length);
      let cursor = 0;
      const abortState: { error: Error | null } = { error: null };

      const runWorker = async (): Promise<void> => {
        while (abortState.error === null && cursor < targets.length) {
          const index = cursor;
          cursor += 1;
          const target = targets[index];
          try {
            stopIfAccountChanged();
          } catch (accountErr) {
            abortState.error =
              accountErr instanceof Error
                ? accountErr
                : new Error("The account changed, so the batch stopped.");
            return;
          }
          const row = sandboxDestroyMutationOptions(
            {
              id: target.sandboxId,
              hostId: target.hostId,
              displayName: target.name,
            },
            { binding, queryClient, runnerHost, feedback: "batch" },
          );
          const rowMutation = queryClient
            .getMutationCache()
            .build(queryClient, {
              ...row,
              mutationFn: (request: SandboxDestroyRequest) =>
                row.mutationFn(request, write),
            });
          try {
            const req: SandboxDestroyRequest = {
              startedBy,
              guard: target.guard,
              readList,
            };
            const gone = await rowMutation.execute(req);
            results[index] = {
              ...target,
              outcome: { kind: gone ? "destroyed" : "destroying" },
            };
          } catch (error) {
            if (error instanceof SettingsSaveSignInEndedError) {
              abortState.error = error;
              return;
            }
            const message =
              error instanceof Error
                ? error.message
                : "Couldn't destroy this sandbox.";
            results[index] = {
              ...target,
              outcome: {
                kind:
                  error instanceof SandboxDestroySkippedError
                    ? "skipped"
                    : "failed",
                message,
              },
            };
          }
        }
      };

      const workerCount = Math.min(
        SANDBOX_DESTROY_BATCH_CONCURRENCY,
        targets.length,
      );
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      const readAbortError = (): Error | null => abortState.error;
      const aborted = readAbortError();
      if (aborted !== null) {
        throw aborted;
      }
      return targets.flatMap((_, idx) => {
        const entry = results[idx];
        return entry === undefined ? [] : [entry];
      });
    },
    onSettled: (_data, _error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    },
    onError: (error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      toastFromAuthError(error, "Couldn't destroy these sandboxes.");
    },
  });
  return useAccountFencedMutation(mutation);
}
