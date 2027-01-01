import { invalidateListAfterMutation } from "@/lib/list-reads";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  type SandboxPatchRequest,
} from "@traycer/protocol/host/sandbox-control";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import { recordSandboxRowAnswer } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import {
  sandboxFailureMessage,
  sandboxPayerChangeFailureMessage,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";

/**
 * How a patch ended: `saved`, or `gone` (`404 sandbox_not_found` to a change
 * of settings: the row was destroyed before the save reached it, which the
 * caller says in its own words).
 */
export type SandboxPatchOutcome = "saved" | "gone";

interface SandboxPatchContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the patch started. */
  readonly userId: string | null;
}

function patchFailedTitle(request: SandboxPatchRequest): string {
  return request.accountContext === undefined
    ? "Couldn't save the sandbox's settings."
    : "Couldn't change who pays.";
}

/**
 * `PATCH /api/sandboxes/:id` for one sandbox: its name, its idle and resting
 * periods (each `null` in the request leaves that setting as it is; a resting
 * period of `0` is never) and, where the request names one, the account that
 * pays. Bound to the sandbox at hook level, so a
 * re-render cannot re-point a save already in flight.
 *
 * Settling refreshes the host list, the sandbox list, the fleet and the cost
 * view, as a lifecycle verb does: the name is the host's label, and a changed
 * resting period moves the row's deadline. A caller's per-call callbacks run
 * only for the account that started the save, as the hook's own do.
 */
export function useSandboxPatch(
  sandboxId: string,
): UseMutationResult<
  SandboxPatchOutcome,
  Error,
  SandboxPatchRequest,
  SandboxPatchContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    SandboxPatchOutcome,
    Error,
    SandboxPatchRequest,
    WritePress,
    SandboxPatchContext
  >(press, {
    mutationKey: sandboxMutationKeys.patch(sandboxId),
    onMutate: (): SandboxPatchContext => ({
      directory: binding === null ? null : binding.directory,
      userId: signedInUserId(),
    }),
    mutationFn: (request, write) =>
      onWritePress(
        write,
        "sandboxes.patch",
        patchFailedTitle(request),
        async (): Promise<SandboxPatchOutcome> => {
          if (binding === null) {
            throw new Error("Sign in to change this sandbox.");
          }
          const { auth } = binding;
          const startedBy = signedInUserId();
          const result = await auth.patchSandbox(sandboxId, request);
          if (result.kind === "ok") {
            // The list read that follows can fail, and nothing else says who
            // pays now.
            if (result.sandbox !== undefined)
              await recordSandboxRowAnswer(
                queryClient,
                sandboxQueryKeys.list(auth, startedBy),
                result.sandbox,
                () => signedInUserId() === startedBy,
              );
            return "saved";
          }
          // A payer change is also refused this way to whoever is not the
          // owner, and the server says so.
          if (
            request.hideDiskWarningForStopId === undefined &&
            request.accountContext === undefined &&
            result.kind === "refused" &&
            result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
          ) {
            return "gone";
          }
          throw new Error(
            request.accountContext === undefined
              ? sandboxFailureMessage(result)
              : sandboxPayerChangeFailureMessage(result),
          );
        },
      ),
    onSettled: (_data, _error, request, context) => {
      if (!settledForStartingAccount(context)) return;
      if (
        request.hideDiskWarningForStopId !== undefined ||
        request.renewRestingMinutes !== undefined
      ) {
        void invalidateListAfterMutation(queryClient, {
          queryKey: sandboxQueryKeys.listAll(),
        });
        return;
      }
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    },
    onError: (error, request, context) => {
      if (!settledForStartingAccount(context)) return;
      toastFromAuthError(error, patchFailedTitle(request));
    },
  });
  return useAccountFencedMutation(mutation);
}
