import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  SANDBOX_ACCESS_CODE_VERIFY_FAILED,
  type SandboxAccessDecision,
} from "@traycer/protocol/host/sandbox-secrets";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";

/**
 * How an access decision ended:
 *
 *  - `decided`: the request now stands at `status`, by this decision (or by
 *    the same one made a moment ago).
 *  - `already`: it had been decided otherwise, or had expired; `decidedBy`
 *    names who settled it when the broker says. Nothing this click changed.
 *  - `unverified`: Azure could not verify the access, so nothing was
 *    approved and the request is still open to answer again.
 *  - `gone`: the broker has no such request for this person.
 */
export type SandboxAccessDecideOutcome =
  | { readonly kind: "decided"; readonly status: string }
  | {
      readonly kind: "already";
      readonly status: string;
      readonly decidedBy: string | null;
    }
  | { readonly kind: "unverified" }
  | { readonly kind: "gone" };

/**
 * `POST .../sandbox-access/requests/:id/decide` for one request for access
 * that needs no stored secret: approved for that one sandbox, or declined.
 * Bound to the request at hook level, with one mutation key per request, as
 * a grant request's decision is. A decision that landed refreshes every
 * sandbox's grants summary, where the approval is listed.
 */
export function useSandboxAccessDecide(
  environmentId: string | null,
  requestId: string,
): UseMutationResult<SandboxAccessDecideOutcome, Error, SandboxAccessDecision> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: sandboxMutationKeys.decideSandboxAccessRequest(requestId),
    mutationFn: (decision: SandboxAccessDecision, write: WritePress) =>
      onWritePress(
        write,
        "sandboxes.accessRequests.decide",
        "Couldn't record your decision.",
        async (): Promise<SandboxAccessDecideOutcome> => {
          if (binding === null) {
            throw new Error("Sign in to answer this request.");
          }
          const result = await binding.auth.decideSandboxAccessRequest(
            environmentId,
            requestId,
            decision,
          );
          switch (result.kind) {
            case "ok":
              return { kind: "decided", status: result.status };
            case "conflict":
              return result.code === SANDBOX_ACCESS_CODE_VERIFY_FAILED
                ? { kind: "unverified" }
                : {
                    kind: "already",
                    status: result.status,
                    decidedBy: result.decidedBy,
                  };
            case "not-found":
              return { kind: "gone" };
            case "unauthorized":
              throw new Error("Sign in again to answer this request.");
            case "network-error":
              throw new Error("Couldn't reach Traycer. Try again in a moment.");
          }
        },
      ),
    onSuccess: (outcome) => {
      if (outcome.kind !== "decided") return;
      void queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.grantsAll(),
      });
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't record your decision.");
    },
  });
}

/**
 * `POST .../sandbox-access/:accessId/revoke`: withdraw access approved for
 * one sandbox. A repeat withdrawal answers `200` like the first. `not-found`
 * means this person cannot see the approval (a team member who does not
 * decide its requests), so it is an error, not a withdrawal. Either way the
 * summary refreshes.
 */
export function useSandboxAccessRevoke(
  environmentId: string | null,
  accessId: string,
): UseMutationResult<void, Error, void> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: sandboxMutationKeys.revokeSandboxAccess(accessId),
    mutationFn: (_input: void, write: WritePress) =>
      onWritePress(
        write,
        "sandboxes.access.revoke",
        "Couldn't withdraw this access.",
        async (): Promise<void> => {
          if (binding === null) {
            throw new Error("Sign in to withdraw this access.");
          }
          const result = await binding.auth.revokeSandboxAccess(
            environmentId,
            accessId,
          );
          switch (result.kind) {
            case "ok":
              return;
            case "not-found":
              throw new Error("You can't withdraw this access.");
            case "unauthorized":
              throw new Error("Sign in again to withdraw this access.");
            case "network-error":
              throw new Error("Couldn't reach Traycer. Try again in a moment.");
          }
        },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.grantsAll(),
      });
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't withdraw this access.");
    },
  });
}
