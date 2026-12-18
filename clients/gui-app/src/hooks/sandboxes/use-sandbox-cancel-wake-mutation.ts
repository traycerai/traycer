import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useQueryClient } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";

/** A cancel belongs to the displayed operation, even if a new wake replaces it. */
export function useSandboxCancelWake(
  sandboxId: string,
  operationId: string,
  userId: string | null,
) {
  const client = useQueryClient();
  const binding = useHostBinding();
  return usePressCapturedMutation<void, Error, void, PressSignIn | null>(
    () => (binding === null ? null : pressSignIn(binding.auth)),
    {
      mutationKey: sandboxMutationKeys.cancelWake(
        userId,
        sandboxId,
        operationId,
      ),
      retry: false,
      mutationFn: async (_variables: void, press) => {
        if (binding === null || press === null) return;
        const { auth } = binding;
        const current = (): boolean =>
          press.isCurrent() && signedInUserId() === userId;
        if (!current() || !auth.supportsCapacityWait()) return;
        const queryKey = sandboxQueryKeys.list(auth, userId);
        const replaced = (): boolean => {
          const list = client.getQueryData<SandboxListResponse | null>(
            queryKey,
          );
          // A detached receipt can outlive its sign-in. Require proof from
          // this account's list even when the old control is still mounted.
          const row = list?.sandboxes.find((item) => item.id === sandboxId);
          return (
            row === undefined ||
            sandboxCapacityWait(row)?.operationId !== operationId
          );
        };
        const stillQueued = (): boolean => current() && !replaced();
        if (replaced()) {
          // Details shows a new sandbox's create answer until the list reads
          // past it. Retire older reads and ask again; a wait this account's
          // list still does not show fails the press instead of passing as a
          // cancel.
          await client.cancelQueries({ queryKey, exact: true });
          if (!current()) return;
          await client.fetchQuery({
            ...sandboxListQueryOptions(auth, userId, true),
            staleTime: 0,
            retry: false,
          });
          if (!current()) return;
          if (replaced())
            throw new Error("The wait is not listed for this account.");
        }
        try {
          const result = await auth.cancelSandboxWake(sandboxId, operationId);
          if (!stillQueued() || result.kind === "ok") return;
          if (
            result.kind === "refused" &&
            (result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT ||
              result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND)
          )
            return;
          throw new SandboxOperationError(result);
        } finally {
          // A read begun before cancellation can still show the old queue.
          if (stillQueued()) {
            await client.cancelQueries({ queryKey, exact: true });
            if (stillQueued()) {
              void binding.directory.refresh();
              await client.invalidateQueries({ queryKey, exact: true });
            }
          }
        }
      },
    },
  );
}
