import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type {
  A2aReviewDecideRequest,
  A2aReviewDecideResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  a2aReviewMutationKeys,
  a2aReviewQueryKeys,
} from "@/lib/query-keys/a2a-review-keys";
import { refuseA2aReviewOpening } from "@/stores/a2a-review/a2a-review-queue-store";

interface DecideContext {
  readonly hostId: string | null;
}

/** One decide call, and the lifetime that may still send it. */
export interface A2aReviewDecideVariables {
  readonly request: A2aReviewDecideRequest;
  /**
   * Once aborted, a call still queued in the transport is never sent. A call
   * already sent is abandoned: it may or may not have been decided.
   */
  readonly signal: AbortSignal;
  /** The queue opening this call decides for: a refusal latches on it. */
  readonly opening: AbortSignal;
}

/**
 * Approves or rejects up to 100 held messages of one environment with one
 * optional comment. Each message is decided on its own and answered on its
 * own; a refusal (`status: "refused"`) is an answer, not an error.
 *
 * Whatever the answer, the queue is read again afterwards on the host that
 * was asked: a call that failed may still have decided some messages. A
 * refusal is the exception: it latches for the opening as it arrives, before
 * anything is read again, and nothing is read again for it.
 *
 * OPTIONAL capability: the caller gates the decision on
 * `useHostSupportsMethod(hostId, "a2aReview.decide")`.
 *
 * The decide method is FIFO, so a call can wait in the transport behind
 * another: `signal` gates its dispatch there, not only before it is queued.
 */
export function useA2aReviewDecideMutation(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<
  A2aReviewDecideResponse,
  HostRpcError,
  A2aReviewDecideVariables,
  DecideContext
> {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "a2aReview.decide",
    DecideContext,
    A2aReviewDecideVariables
  >({
    client,
    method: "a2aReview.decide",
    mapVariables: (variables) => variables.request,
    dispatchSignalFor: (variables) => variables.signal,
    options: {
      mutationKey: a2aReviewMutationKeys.decide(),
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (data, variables) => {
        if (data.status === "refused") {
          refuseA2aReviewOpening(variables.opening, data.reason);
        }
      },
      onError: (error) =>
        toastFromHostError(error, "Couldn't save your decision."),
      onSettled: (data, _error, _variables, ctx) => {
        const hostId = ctx?.hostId ?? null;
        if (hostId === null || data?.status === "refused") return;
        void queryClient.invalidateQueries({
          queryKey: a2aReviewQueryKeys.listScope(hostId),
        });
      },
    },
  });
}
