import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { clearSandboxPressAfter } from "@/hooks/sandboxes/sandbox-press-labels";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWritePress, type WritePress } from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import {
  useQueryClient,
  type MutationFunctionContext,
  type UseMutationResult,
} from "@tanstack/react-query";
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
  sandboxDestroyMutationOptions,
  SandboxDestroySkippedError,
  type SandboxDestroyRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";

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

const pressesByBatch = new WeakMap<MutationFunctionContext, Set<() => void>>();

/**
 * `Destroy all idle`: destroys the enumerated rows the confirmation named,
 * one by one, and never more. Each target is re-read at execution: a row
 * that woke or is no longer authorized is skipped rather than destroyed, and a
 * retry passes only failed targets, so it never widens the set. The server
 * rechecks authority per target. Each request carries whoever is signed in
 * when it is sent, so the batch stops before any read or destroy once the
 * account that confirmed it (`startedBy`) is no longer the one signed in.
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
      execution,
    ): Promise<readonly SandboxBatchResult[]> => {
      if (binding === null) {
        throw new Error("Sign in to destroy these sandboxes.");
      }
      const batchPresses =
        pressesByBatch.get(execution) ?? new Set<() => void>();
      pressesByBatch.set(execution, batchPresses);
      const stopIfAccountChanged = (): void => {
        if (signedInUserId() !== startedBy) {
          throw new Error("The account changed, so the batch stopped.");
        }
      };
      const results: SandboxBatchResult[] = [];
      for (const target of targets) {
        stopIfAccountChanged();
        const row = sandboxDestroyMutationOptions(
          {
            id: target.sandboxId,
            hostId: target.hostId,
            displayName: target.name,
          },
          { binding, queryClient, runnerHost, batchPresses },
        );
        const mutation = queryClient.getMutationCache().build(queryClient, {
          ...row,
          // Every row on the batch's own press.
          mutationFn: (request: SandboxDestroyRequest) =>
            row.mutationFn(request, write),
        });
        try {
          const gone = await mutation.execute({ idleOnly: true, startedBy });
          results.push({
            ...target,
            outcome: { kind: gone ? "destroyed" : "destroying" },
          });
        } catch (error) {
          // The batch's sign-in ended: the rest is not sent, and it fails as
          // that press.
          if (error instanceof SettingsSaveSignInEndedError) throw error;
          const message =
            error instanceof Error
              ? error.message
              : "Couldn't destroy this sandbox.";
          results.push({
            ...target,
            outcome: {
              kind:
                error instanceof SandboxDestroySkippedError
                  ? "skipped"
                  : "failed",
              message,
            },
          });
        }
      }
      return results;
    },
    onSettled: (...[, , , context, execution]) => {
      const presses = pressesByBatch.get(execution);
      pressesByBatch.delete(execution);
      const clear = (): void => {
        for (const clearPress of presses ?? []) clearPress();
      };
      if (!settledForStartingAccount(context)) {
        clear();
        return;
      }
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      const refresh = queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      if (presses !== undefined) void clearSandboxPressAfter(refresh, clear);
      refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    },
    onError: (error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      toastFromAuthError(error, "Couldn't destroy the idle sandboxes.");
    },
  });
  return useAccountFencedMutation(mutation);
}
