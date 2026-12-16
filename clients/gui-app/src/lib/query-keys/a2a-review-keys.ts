import type { QueryKey } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const QUEUE_READ_METHODS = ["a2aReview.list", "a2aReview.read"] as const;

/**
 * Keys for a team environment's review queue. The reads are host queries,
 * keyed by `useHostQueries` under the answering host's method scope with an
 * identity segment last: the viewer and the opening they belong to, so no
 * opening, and no other account, ever reads another's rows or messages.
 */
export const a2aReviewQueryKeys = {
  /** Every queue page this host has read, for any environment. */
  listScope: (hostId: string) =>
    hostQueryKeys.methodScope(hostId, "a2aReview.list"),
  /** The identity segment of one viewer's message reads in one opening. */
  identity: (viewerId: string, openingId: number) =>
    JSON.stringify(["a2aReview", viewerId, openingId]),
  /**
   * The identity segment of one queue page in one opening: each assignment of
   * a cursor to a page has its own `generation`, so its entry is new.
   */
  pageIdentity: (viewerId: string, openingId: number, generation: number) =>
    JSON.stringify(["a2aReview", viewerId, openingId, generation]),
  /**
   * Whether `queryKey` is a list or message read of `environmentId` by
   * `viewerId`, from any opening on any host.
   */
  isViewerQueueRead: (
    queryKey: QueryKey,
    environmentId: string,
    viewerId: string,
  ): boolean => {
    const read = readQueueIdentity(queryKey);
    const params: unknown = queryKey.at(-2);
    return (
      read !== null &&
      read[1] === viewerId &&
      typeof params === "object" &&
      params !== null &&
      "environmentId" in params &&
      params.environmentId === environmentId
    );
  },
  /** Whether `queryKey` is a list or message read of one opening. */
  isOpeningRead: (
    queryKey: QueryKey,
    viewerId: string,
    openingId: number,
  ): boolean => {
    const read = readQueueIdentity(queryKey);
    return read !== null && read[1] === viewerId && read[2] === openingId;
  },
};

/** The parsed identity segment of a queue read's key, or `null`. */
function readQueueIdentity(queryKey: QueryKey): readonly unknown[] | null {
  if (
    !QUEUE_READ_METHODS.some((method) =>
      hostQueryKeys.matchesMethodOnAnyHost(queryKey, method),
    )
  ) {
    return null;
  }
  const identity: unknown = queryKey.at(-1);
  // Only the builders above write this prefix, so what follows it parses.
  if (typeof identity !== "string" || !identity.startsWith('["a2aReview",'))
    return null;
  const parsed: unknown = JSON.parse(identity);
  return Array.isArray(parsed) && parsed[0] === "a2aReview" ? parsed : null;
}

export const a2aReviewMutationKeys = {
  decide: () => ["a2aReview.decide"] as const,
};
