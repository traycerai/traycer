import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { toast } from "sonner";
import {
  recordOverlappedResumeFailure,
  resumeObservedAwake,
} from "@/lib/sandboxes/observed-resume";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxLifecycleVerb,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_VERB_FETCH_TIMEOUT_MS } from "@traycer-clients/shared/host-client/sandbox-control";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";

/**
 * How a verb ended: `settled` (`200`, at rest, with the state the row reached,
 * which need not be the verb's own: a suspend can land `stopped`), `moving`
 * (`202`, still moving at the server's deadline), or `gone`
 * (`404 sandbox_not_found`: the row was destroyed while the verb waited,
 * typically by the card's own Destroy - nothing to report, the destroy
 * already said it).
 */
export type SandboxVerbOutcome =
  | { readonly kind: "settled"; readonly state: HostSandboxState | null }
  | { readonly kind: "moving" }
  | { readonly kind: "gone" };

interface SandboxVerbContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the verb started. */
  readonly userId: string | null;
}

/**
 * `POST /api/sandboxes/:id/{suspend,resume,stop,start}` for one sandbox, the
 * card's lifecycle actions. Bound to the sandbox at hook level, so a
 * re-render cannot re-point a verb already in flight. `useSandboxOperation`
 * observes every caller's mutation for this sandbox, including confirmations.
 *
 * Resolves to a {@link SandboxVerbOutcome}. `202` (still moving at the
 * server's deadline) and a `404` for a row destroyed meanwhile are success
 * too: the list's next read shows where it landed. Success refreshes the
 * host list, the sandbox list, the fleet and the cost view (the burn moved),
 * as a destroy does. A caller's per-call callbacks run only for the account
 * that started the verb, as the hook's own do.
 */
export function useSandboxVerb(
  sandboxId: string,
): UseMutationResult<
  SandboxVerbOutcome,
  Error,
  SandboxLifecycleVerb,
  SandboxVerbContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const mutation = useMutation({
    mutationKey: sandboxMutationKeys.verb(sandboxId),
    onMutate: (): SandboxVerbContext => ({
      directory: binding === null ? null : binding.directory,
      userId: signedInUserId(),
    }),
    mutationFn: async (
      verb: SandboxLifecycleVerb,
    ): Promise<SandboxVerbOutcome> => {
      if (binding === null) {
        throw new Error("Sign in to change this sandbox.");
      }
      const result = await binding.auth.runSandboxVerb(
        sandboxId,
        verb,
        null,
        SANDBOX_VERB_FETCH_TIMEOUT_MS,
      );
      if (result.kind === "ok") {
        return result.settled
          ? { kind: "settled", state: result.state }
          : { kind: "moving" };
      }
      if (
        result.kind === "refused" &&
        result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
      ) {
        return { kind: "gone" };
      }
      throw new SandboxOperationError(result);
    },
    onError: (error, verb, context) => {
      if (verb !== "resume" || !settledForStartingAccount(context)) return;
      const mutations = queryClient.getMutationCache().getAll();
      const current = mutations.find(
        (entry) => entry.state.context === context,
      );
      if (current === undefined || !resumeObservedAwake(current)) return;
      const later = mutations.filter(
        (entry) =>
          entry.mutationId > current.mutationId &&
          entry.state.context !== null &&
          typeof entry.state.context === "object" &&
          "userId" in entry.state.context &&
          entry.state.context.userId === context.userId &&
          entry.options.mutationKey?.[3] === sandboxId &&
          (entry.options.mutationKey[2] === "verb" ||
            entry.options.mutationKey[2] === "destroy"),
      );
      if (later.length > 0) {
        recordOverlappedResumeFailure(
          current,
          Math.max(...later.map((entry) => entry.mutationId)),
        );
        toast.error(`Couldn't resume sandbox. ${error.message}`);
      }
    },
    onSettled: (_data, _error, _verb, context) => {
      // Settled, not success: a `sandbox_busy` refusal puts the row back to
      // `awake` and a conflict means it moved, so the lists are stale either
      // way.
      if (!settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    },
  });
  return useAccountFencedMutation(mutation);
}
