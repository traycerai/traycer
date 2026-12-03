import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  hostTaskReadsCacheKey,
  hostTaskReadsFromCache,
  isHostTaskContextsKey,
  sequenceTaskContextAnswers,
  type HostTaskReads,
} from "@/lib/epics/host-task-reads";

/**
 * The word host `hostId` last gave account `userId` on each task, across
 * every task-contexts answer the query cache holds for them
 * (`hostTaskReadsFromCache`), in the order this window received them.
 * Watches only that host's entries.
 */
export function useCachedHostTaskReads(
  hostId: string | null,
  userId: string | null,
): HostTaskReads {
  const cache = useQueryClient().getQueryCache();
  const held = useRef<{
    readonly key: string;
    readonly reads: HostTaskReads;
  } | null>(null);
  const subscribe = useCallback(
    (onChange: () => void) => {
      sequenceTaskContextAnswers(cache);
      if (hostId === null) return () => undefined;
      return cache.subscribe((event) => {
        const queryKey: unknown = event.query.queryKey;
        if (isHostTaskContextsKey(queryKey, hostId)) onChange();
      });
    },
    [cache, hostId],
  );
  const getSnapshot = useCallback(() => {
    const key = hostTaskReadsCacheKey(cache, hostId, userId);
    if (held.current?.key === key) return held.current.reads;
    const reads = hostTaskReadsFromCache(cache, hostId, userId);
    held.current = { key, reads };
    return reads;
  }, [cache, hostId, userId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
