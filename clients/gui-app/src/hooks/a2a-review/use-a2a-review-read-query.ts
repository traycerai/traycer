import type { A2aReviewReadResponse } from "@traycer/protocol/host/a2a-review/schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostQueriesWithResponseMap } from "@/hooks/host/use-host-queries";
import {
  assertA2aReviewOpeningCurrent,
  refuseA2aReviewOpening,
} from "@/stores/a2a-review/a2a-review-queue-store";

/**
 * The full message of each expanded queue row, one read per row. A held
 * message's body does not change, so a window focus does not read it again.
 * An id the answer leaves out is no longer in this environment's queue.
 *
 * `identity` (`a2aReviewQueryKeys.identity`) scopes the cache to the viewer
 * and the opening, so a message read in an earlier opening, or by another
 * account, is read again rather than shown from the cache. A read is sent
 * only while the opening `lifetime` belongs to is current, and an answer that
 * lands after the opening ended is dropped. A refusal latches for the opening
 * as it arrives, before anything renders.
 */
export function useA2aReviewReadQuery(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly environmentId: string;
  readonly reviewIds: ReadonlyArray<string>;
  readonly identity: string;
  readonly lifetime: AbortSignal;
}): Array<HostQueryResult<A2aReviewReadResponse>> {
  return useHostQueriesWithResponseMap({
    client: args.client,
    requests: args.reviewIds.map((reviewId) => ({
      method: "a2aReview.read" as const,
      params: { environmentId: args.environmentId, reviewIds: [reviewId] },
    })),
    cacheKeyIdentity: args.identity,
    options: { refetchOnWindowFocus: false },
    preflight: () => assertA2aReviewOpeningCurrent(args.lifetime),
    mapResponse: ({ response }) => {
      assertA2aReviewOpeningCurrent(args.lifetime);
      if (response.status === "refused") {
        refuseA2aReviewOpening(args.lifetime, response.reason);
      }
      return response;
    },
  });
}
