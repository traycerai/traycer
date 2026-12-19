import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useQueryClient } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";

/**
 * What a cancel press did: `cancelled` only when the control plane cancelled
 * this wait for the account that pressed. Every other settled answer (a wait
 * already over or replaced, a 409, a 404, a changed sign-in) cancelled
 * nothing, and the list refresh moves the wait's line on.
 */
type SandboxWaitCancelOutcome = "cancelled" | "not-cancelled";

/** A cancel belongs to the displayed operation, even if a new wake replaces it. */
export function useSandboxCancelWake(
  sandboxId: string,
  operationId: string,
  userId: string | null,
) {
  const client = useQueryClient();
  const binding = useHostBinding();
  return usePressCapturedMutation<
    SandboxWaitCancelOutcome,
    Error,
    void,
    PressSignIn | null
  >(() => (binding === null ? null : pressSignIn(binding.auth)), {
    mutationKey: sandboxMutationKeys.cancelWake(userId, sandboxId, operationId),
    retry: false,
    mutationFn: async (
      _variables: void,
      press,
    ): Promise<SandboxWaitCancelOutcome> => {
      if (binding === null || press === null) return "not-cancelled";
      const { auth } = binding;
      const current = (): boolean =>
        press.isCurrent() && signedInUserId() === userId;
      if (!current() || !auth.supportsCapacityWait()) return "not-cancelled";
      const queryKey = sandboxQueryKeys.list(auth, userId);
      const replaced = (): boolean => {
        const list = client.getQueryData<SandboxListResponse | null>(queryKey);
        // A detached receipt can outlive its sign-in. Require proof from
        // this account's list even when the old control is still mounted.
        const row = list?.sandboxes.find((item) => item.id === sandboxId);
        return (
          row === undefined ||
          sandboxCapacityWait(row)?.operationId !== operationId
        );
      };
      const stillQueued = (): boolean => current() && !replaced();
      if (replaced()) return "not-cancelled";
      let ok = false;
      try {
        const result = await auth.cancelSandboxWake(sandboxId, operationId);
        if (result.kind === "ok") {
          ok = current();
        } else if (
          stillQueued() &&
          !(
            result.kind === "refused" &&
            (result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT ||
              result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND)
          )
        ) {
          throw new SandboxOperationError(result);
        }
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
      return ok && current() ? "cancelled" : "not-cancelled";
    },
  });
}
