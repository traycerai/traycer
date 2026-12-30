import { invalidateListAfterMutation, noteListJoin } from "@/lib/list-reads";
import {
  sandboxCapacityWait,
  type SandboxControlFailure,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useQueryClient } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  readSandboxListForPress,
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";

/**
 * What a cancel press did: `cancelled` only when the control plane cancelled
 * this wait for the account that pressed. Every other settled answer (a wait
 * already over or replaced, a 409 whose reread shows the wait ended, a 404, a
 * changed sign-in) cancelled nothing, and the list refresh moves the wait's
 * line on.
 */
type SandboxWaitCancelOutcome = "cancelled" | "not-cancelled";

/** Whether a cancel answer leaves the press nothing to report. */
async function cancelAnswered(
  result: SandboxControlFailure,
  stillQueued: () => boolean,
  reread: () => Promise<boolean>,
): Promise<boolean> {
  if (!stillQueued()) return true;
  if (result.kind !== "refused") return false;
  if (result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND) return true;
  // A conflict usually means the wait ended. The server can also refuse
  // while the same wait is still queued: then the press failed.
  if (result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)
    return !(await reread()) || !stillQueued();
  return false;
}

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
      /** Retires older reads, then reads this account's list afresh. */
      const reread = async (): Promise<boolean> => {
        // Cancelling a row's catch-up can start its second pass before we resume.
        const boundary = sandboxListReadBoundary();
        await client.cancelQueries({ queryKey, exact: true });
        if (!current()) return false;
        noteListJoin(client, queryKey, "capacity-wake:mutation");
        const options = {
          ...sandboxListQueryOptions(
            auth,
            userId,
            true,
            "capacity-wake:mutation",
          ),
          staleTime: 0,
          retry: false,
        };
        await readSandboxListForPress(client, auth, () =>
          client.fetchQuery(options),
        );
        const list = client.getQueryData<SandboxListResponse | null>(queryKey);
        return (
          current() && !!list && (sandboxListReadSequence(list) ?? 0) > boundary
        );
      };
      if (replaced()) {
        // Details shows a new sandbox's create answer until the list reads
        // past it. A wait this account's list still does not show fails the
        // press instead of passing as a cancel.
        if (!(await reread())) return "not-cancelled";
        if (replaced())
          throw new Error("The wait is not listed for this account.");
      }
      let ok = false;
      try {
        const result = await auth.cancelSandboxWake(sandboxId, operationId);
        if (result.kind === "ok") {
          ok = current();
        } else if (!(await cancelAnswered(result, stillQueued, reread))) {
          throw new SandboxOperationError(result);
        }
      } finally {
        // A read begun before cancellation can still show the old queue.
        if (stillQueued()) {
          await client.cancelQueries({ queryKey, exact: true });
          if (stillQueued()) {
            void binding.directory.refresh();
            await invalidateListAfterMutation(client, {
              queryKey,
              exact: true,
            });
          }
        }
      }
      return ok && current() ? "cancelled" : "not-cancelled";
    },
  });
}
