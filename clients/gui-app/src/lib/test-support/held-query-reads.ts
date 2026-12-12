import { QueryObserver, type QueryClient } from "@tanstack/react-query";

/**
 * Observers whose requests a test controls, and a record of what TanStack
 * publishes to the cache. They give a case explicit completion signals - "the
 * n-th request has been sent", "the n-th answer for this key has been
 * published" - so it never sleeps or polls for either.
 */

/**
 * One observer on `key`, fresh for `staleTime` ms. Request `call` (1-based) is
 * answered by `impl(call)`; `sent(n)` settles once the n-th request has been
 * sent.
 */
export function countedRead<T>(
  queryClient: QueryClient,
  key: readonly unknown[],
  impl: (call: number) => Promise<T>,
  staleTime: number,
) {
  let count = 0;
  let answer = impl;
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  // Named, and passed by reference: the request counter and the waiters are
  // observation instrumentation, not query input.
  const countingQueryFn = (): Promise<T> => {
    count += 1;
    const pending = answer(count);
    for (const waiter of waiters) {
      if (count >= waiter.count) waiter.resolve();
    }
    return pending;
  };
  const observer = new QueryObserver<T>(queryClient, {
    queryKey: key,
    queryFn: countingQueryFn,
    staleTime,
    retry: false,
  });
  const stop = observer.subscribe(() => undefined);
  return {
    observer,
    stop,
    /** How many requests have been sent so far. */
    fetches: (): number => count,
    /** Settles once the `n`-th request has been sent. */
    sent: (n: number): Promise<void> =>
      count >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.push({ count: n, resolve });
          }),
    /** Answers every later request with `next`. */
    setImpl: (next: (call: number) => Promise<T>): void => {
      answer = next;
    },
  };
}

/** A {@link countedRead} whose every request stays out until its resolver is called. */
export function heldRead<T>(queryClient: QueryClient, key: readonly unknown[]) {
  const asked: Array<(answer: T) => void> = [];
  const read = countedRead<T>(
    queryClient,
    key,
    () =>
      new Promise<T>((resolve) => {
        asked.push(resolve);
      }),
    Infinity,
  );
  return { ...read, asked };
}

/** Every answer TanStack publishes to the cache, in the order it is published. */
export function recordPublications(queryClient: QueryClient) {
  const published: Array<{ key: string; data: unknown }> = [];
  const waiters: Array<() => void> = [];
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    published.push({
      key: JSON.stringify(event.query.queryKey),
      data: event.action.data,
    });
    for (const check of [...waiters]) check();
  });
  const dataFor = <T>(key: readonly unknown[]): T[] =>
    published
      .filter((entry) => entry.key === JSON.stringify(key))
      // The cache holds whatever the case's own queries returned.
      .map((entry) => entry.data as T);
  const publishedWhere = <T>(
    key: readonly unknown[],
    matches: (all: T[]) => boolean,
  ): Promise<void> =>
    new Promise<void>((resolve) => {
      const check = (): void => {
        if (!matches(dataFor<T>(key))) return;
        waiters.splice(waiters.indexOf(check), 1);
        resolve();
      };
      waiters.push(check);
      check();
    });
  return {
    unsubscribe,
    dataFor,
    /** Settles once `count` answers have been published for `key`. */
    published: (key: readonly unknown[], count: number): Promise<void> =>
      publishedWhere(key, (all) => all.length >= count),
    /** Settles once the answers published for `key` so far satisfy `matches`. */
    publishedWhere,
  };
}
