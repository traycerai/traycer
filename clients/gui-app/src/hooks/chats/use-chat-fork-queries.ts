import { useEffect, useMemo, useRef } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host/runtime";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { invalidateChatPublicationTargets } from "@/hooks/chats/use-chat-publication-targets";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * The host submits the deterministic decision. After adopting a clone
 * it tries to notify the user. The client observes the fork without
 * blocking on a choice or deleting data.
 *
 * Poll the app-wide host for episode transitions so fork-derived caches
 * can refresh without push updates. Check manifest support before the
 * first request. The retry filter alone only stops subsequent attempts.
 */

/**
 * The current host-level fork event, or null when none is open.
 *
 * Polled (`poll: true`, table-owned cadence - see
 * `HOST_METHOD_POLL_TABLE["host.chatFork.get"]`) rather than left to refetch
 * on mount/focus alone: no host-pushed invalidation channel exists for this
 * event today, so without a cadence a fork detected after this query first
 * cached would never surface.
 *
 * That edge is the only fork signal any client-side cache gets, so it drives
 * the fork-derived caches - today the chat publication-target map (see
 * `useRefreshForkDerivedCachesOnForkLifecycle`). Anything whose
 * correctness changes the moment a fork mints a redirect belongs on this edge
 * rather than on its own poll.
 */
export function useChatForkEventQuery(): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "host.chatFork.get">,
  HostRpcError
> {
  const client = useHostClient();
  const hostId = useAddressableHostId();
  const supportsGet = useHostSupportsMethod(hostId, "host.chatFork.get");
  const params = useMemo(() => ({}), []);
  const query = useHostQuery<HostRpcRegistry, "host.chatFork.get">({
    cacheKeyIdentity: undefined,
    client,
    method: "host.chatFork.get",
    params,
    options: {
      // `useHostQuery` already gates on a null `client` internally - see
      // `AGENTS.md`'s "owns host key + null gate" - so this only needs the
      // negotiated-manifest check.
      enabled: supportsGet,
      poll: true,
      retry: (failureCount, error) =>
        !isUnservedMethodCode(error.code) && failureCount < 2,
    },
  });
  useRefreshForkDerivedCachesOnForkLifecycle(hostId, query.data);
  return query;
}

interface ObservedForkLifecycle {
  readonly hostId: string;
  readonly key: string | null;
}

/**
 * Every cache whose answer a fork can invalidate, refreshed on the open/close
 * edges of the host's fork episode.
 *
 * `epic.listChatPublicationTargets` owns the chat -> publication-row redirect
 * the sidebar folds the cloud list on, and caches it for five minutes because
 * a redirect is minted once in a chat's life. A FORK is that once. Without
 * this, a sidebar mounted before the fork keeps folding post-fork rows under
 * the pre-fork `chatId` for the rest of that stale window, and the forked
 * chat renders its own backup as a phantom second row.
 *
 * It is host-scoped and this query is app-wide, so the ACTIVE host id is the
 * right scope: a fork episode is a fact about the host that detected
 * it. `hostId` is captured in the observed key so a host swap re-establishes a
 * baseline instead of reading the previous host's episode as an edge.
 */
function useRefreshForkDerivedCachesOnForkLifecycle(
  hostId: string | null,
  response: ResponseOfMethod<HostRpcRegistry, "host.chatFork.get"> | undefined,
): void {
  const queryClient = useQueryClient();
  const previousRef = useRef<ObservedForkLifecycle | null>(null);

  useEffect(() => {
    if (hostId === null || response === undefined) return;
    const nextKey = forkLifecycleKey(response);
    const previous = previousRef.current;
    const previousKey = previous?.hostId === hostId ? previous.key : undefined;
    previousRef.current = { hostId, key: nextKey };

    // The initial empty read establishes a baseline. An initial OPEN read is
    // still an edge: a fork-derived cache may have been read just before the
    // episode opened.
    if (
      previousKey === nextKey ||
      (previousKey === undefined && nextKey === null)
    ) {
      return;
    }
    invalidateChatPublicationTargets(queryClient, hostId);
  }, [hostId, queryClient, response]);
}

function forkLifecycleKey(
  response: ResponseOfMethod<HostRpcRegistry, "host.chatFork.get">,
): string | null {
  const event = response.event;
  if (event === null) return null;
  const chatIds = [...new Set(event.chats.map((chat) => chat.chatId))].sort();
  return JSON.stringify([event.episodeId, chatIds]);
}
