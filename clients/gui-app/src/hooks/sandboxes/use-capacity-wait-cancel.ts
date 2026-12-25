import { useQueryClient } from "@tanstack/react-query";
import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { sandboxMutationKeys } from "@/lib/query-keys";

export interface CapacityWaitCancel {
  readonly pending: boolean;
  /** The last press failed, and the wait goes on. */
  readonly failed: boolean;
  readonly run: () => void;
}

/** The Cancel of one wait for a machine, and how its last press went. */
export function useCapacityWaitCancel(input: {
  readonly sandboxId: string;
  readonly operationId: string;
  readonly userId: string | null;
  readonly onCancelled: (() => void) | null;
}): CapacityWaitCancel {
  const { userId, sandboxId, operationId, onCancelled } = input;
  const client = useQueryClient();
  const cancel = useSandboxCancelWake(sandboxId, operationId, userId);
  const mutationKey = sandboxMutationKeys.cancelWake(
    userId,
    sandboxId,
    operationId,
  );
  const pending = useIsMutatingOf({ mutationKey }) > 0;
  return {
    pending,
    failed: cancel.isError,
    run: () => {
      if (client.isMutating({ mutationKey }) !== 0) return;
      // The press acts on the start it found, even if this line unmounts.
      void cancel
        .mutateAsync()
        .then((outcome) => {
          if (outcome === "cancelled" && onCancelled !== null) onCancelled();
        })
        .catch(() => undefined);
    },
  };
}
