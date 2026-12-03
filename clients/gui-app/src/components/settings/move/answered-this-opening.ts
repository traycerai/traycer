import { useCallback, useState, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";

/**
 * Whether a dialog's read has answered since the dialog opened and is not
 * being read again. The cache can still hold an earlier opening's answer,
 * which is not what the computer would answer now.
 */
export function answeredThisOpening(read: {
  readonly isFetchedAfterMount: boolean;
  readonly isFetching: boolean;
}): boolean {
  return read.isFetchedAfterMount && !read.isFetching;
}

/** The answers a cache entry has taken; 0 for none. A refusal is not one: the entry keeps the data it held before it. */
export function answerCount(queryClient: QueryClient, hash: string): number {
  return queryClient.getQueryCache().get(hash)?.state.dataUpdateCount ?? 0;
}

/**
 * {@link answerCount}, kept current by that entry's own events only. The
 * cache tells its listeners at once when any query is built, which happens
 * while some other component renders; that is never this entry's answer.
 */
export function useAnswerCount(queryClient: QueryClient, hash: string): number {
  const subscribe = useCallback(
    (onChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) onChange();
      }),
    [queryClient, hash],
  );
  return useSyncExternalStore(subscribe, () => answerCount(queryClient, hash));
}

/** `data`, once the entry `hash` names has answered since this component first read it; null before. */
export function useAnsweredSinceMount<Data>(
  queryClient: QueryClient,
  hash: string,
  data: Data | null,
): Data | null {
  const [start, setStart] = useState(() => ({
    hash,
    count: answerCount(queryClient, hash),
  }));
  if (start.hash !== hash)
    setStart({ hash, count: answerCount(queryClient, hash) });
  const count = useAnswerCount(queryClient, hash);
  return start.hash === hash && count > start.count ? data : null;
}
