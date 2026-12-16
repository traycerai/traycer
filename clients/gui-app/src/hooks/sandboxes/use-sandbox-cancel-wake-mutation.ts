import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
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
        const listed = (): SandboxSummary | undefined =>
          client
            .getQueryData<SandboxListResponse | null>(queryKey)
            ?.sandboxes.find((row) => row.id === sandboxId);
        const listedWait = (): string | undefined => {
          const row = listed();
          return row === undefined
            ? undefined
            : sandboxCapacityWait(row)?.operationId;
        };
        const stillQueued = (): boolean =>
          current() && listedWait() === operationId;
        // Details can show a newer wait than the cached row. Retire reads
        // started before the displayed operation and verify its exact ID.
        const verifyWait = async (): Promise<boolean> => {
          await client.cancelQueries({ queryKey, exact: true });
          if (!current()) return false;
          if (listedWait() === undefined) {
            await client.fetchQuery({
              ...sandboxListQueryOptions(auth, userId, true),
              staleTime: 0,
              retry: false,
            });
          }
          if (!current()) return false;
          const latest = listedWait();
          if (latest === undefined)
            throw new Error("The wait is no longer listed.");
          if (latest !== operationId) {
            // The replacement mounts a new button, so an error on the
            // original button would disappear with it.
            toast.warning("A different wait is active. Nothing was cancelled.");
            return false;
          }
          return true;
        };
        if (listedWait() !== operationId && !(await verifyWait())) return;
        if (!stillQueued()) return;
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
