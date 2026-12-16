import type { A2aReviewListResponse } from "@traycer/protocol/host/a2a-review/schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostQueriesWithResponseMap } from "@/hooks/host/use-host-queries";
import { A2A_REVIEW_QUEUE_PAGE_LIMIT } from "@/lib/a2a-review/a2a-review-rows";
import {
  assertA2aReviewOpeningCurrent,
  refuseA2aReviewOpening,
} from "@/stores/a2a-review/a2a-review-queue-store";

/** One loaded page of the queue: where it starts, and its own cache entry. */
export interface A2aReviewListPageRequest {
  /** The last row of the page before it, or `null` for the first page. */
  readonly afterReviewId: string | null;
  /** `a2aReviewQueryKeys.pageIdentity` of this page's assignment. */
  readonly cacheKeyIdentity: string;
}

/**
 * A team environment's pending review queue, one query per loaded page.
 *
 * Every page polls on the method's table cadence while mounted, so rows
 * another admin decided leave without a press. The cloud rechecks the
 * caller's admin rights on every page, and a refusal is an answer
 * (`status: "refused"`), not an error.
 *
 * Each page's entry is its own assignment's, so it holds only answers fetched
 * for that assignment: a page that takes a cursor again never joins an
 * earlier request for it, and never reads an answer cached for one. A page is
 * sent only while the opening `lifetime` belongs to is current, and an answer
 * that lands after the opening ended is dropped. `enabled: false` stops every
 * page, polling included.
 *
 * A refusal answered for a page of the current assignments
 * (`isCurrentPage`, by its `cacheKeyIdentity`) latches for the opening as it
 * arrives, before anything renders; one for a stale assignment is ignored.
 */
export function useA2aReviewListQuery(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly environmentId: string;
  readonly pages: ReadonlyArray<A2aReviewListPageRequest>;
  readonly lifetime: AbortSignal;
  readonly isCurrentPage: (cacheKeyIdentity: string) => boolean;
  readonly enabled: boolean;
}): Array<HostQueryResult<A2aReviewListResponse>> {
  return useHostQueriesWithResponseMap({
    client: args.client,
    requests: args.pages.map((page) => ({
      method: "a2aReview.list" as const,
      params: {
        environmentId: args.environmentId,
        afterReviewId: page.afterReviewId,
        limit: A2A_REVIEW_QUEUE_PAGE_LIMIT,
      },
      cacheKeyIdentity: page.cacheKeyIdentity,
    })),
    cacheKeyIdentity: undefined,
    options: { poll: true, enabled: args.enabled },
    preflight: () => assertA2aReviewOpeningCurrent(args.lifetime),
    mapResponse: ({ response, queryKey }) => {
      assertA2aReviewOpeningCurrent(args.lifetime);
      const identity = queryKey.at(-1);
      if (
        response.status === "refused" &&
        typeof identity === "string" &&
        args.isCurrentPage(identity)
      ) {
        refuseA2aReviewOpening(args.lifetime, response.reason);
      }
      return response;
    },
  });
}
