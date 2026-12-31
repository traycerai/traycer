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
 * Optional capability: the caller checks useHostMethodSupport(hostId,
 * "a2aReview.decide") first. Up to 100 messages share an environment and
 * optional comment. Each gets its own decision, so even a failed call can
 * partly succeed. Invalidate the original host's queue on settlement unless the
 * response is a refusal, which latches immediately for this opening.
 * FIFO calls can wait in transport, so check the signal at dispatch.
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
