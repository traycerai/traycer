import { useCallback, useId, useMemo, useSyncExternalStore } from "react";
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type QueryClient,
  type QueryFunction,
} from "@tanstack/react-query";
import {
  CHAT_TITLE_SEARCH_MAX_TEXT,
  type ChatTitleSearchHit,
  type ChatTitleSearchRank,
  type ChatTitleSearchRequest,
} from "@traycer/protocol/host/epic/chat-title-search";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import {
  readChatTitlePage,
  type ChatTitlePage,
} from "@/lib/chats/read-chat-title-page";
import { invalidateAfterRead } from "@/lib/query/invalidate-after-read";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  getEpicSessionHandleHostClient,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const METHOD = "epic.searchChatTitles";
const VERSION = { major: 1, minor: 0 };
const EMPTY_HITS: readonly ChatTitleSearchHit[] = [];

export function useChatTitleSearchSupport(
  handle: OpenEpicStoreHandle | null,
): boolean {
  const hostId = handle === null ? null : getEpicSessionHandleHostId(handle);
  return useHostSupportsMethod(hostId, METHOD);
}

function searchScope(handle: OpenEpicStoreHandle | null): number | null {
  const state = handle?.store.getState();
  return state === undefined || state.accessLost || state.epicDeleted !== null
    ? null
    : state.ingestFenceIdentity;
}

function refusedSearch(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error.code === "FORBIDDEN" ||
      error.code === "UNAUTHENTICATED" ||
      error.code === "UNAUTHORIZED" ||
      error.code === "E_ROLE_FORBIDDEN")
  );
}

export interface ChatTitleSearch {
  readonly supported: boolean;
  readonly hits: readonly ChatTitleSearchHit[];
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  readonly retry: () => void;
}

function searchStatus(args: {
  readonly active: boolean;
  readonly failed: boolean;
  readonly loading: boolean;
}): ChatTitleSearch["status"] {
  if (!args.active) return "idle";
  if (args.failed) return "error";
  return args.loading ? "loading" : "ready";
}

export function useChatTitleSearch(args: {
  readonly handle: OpenEpicStoreHandle | null;
  readonly text: string;
  readonly archived: ChatTitleSearchRequest["archived"];
  readonly roles: ChatTitleSearchRequest["roles"];
  readonly limit: number;
}): ChatTitleSearch {
  const { handle, archived, roles, limit } = args;
  const hostId = handle === null ? null : getEpicSessionHandleHostId(handle);
  const supported = useChatTitleSearchSupport(handle);
  const text = args.text.trim().slice(0, CHAT_TITLE_SEARCH_MAX_TEXT);
  const active = supported && text.length > 0;
  const client =
    active && handle !== null ? getEpicSessionHandleHostClient(handle) : null;
  const viewer = useRequestContextUserId(client);
  const box = useId();
  const subscribe = useCallback(
    (change: () => void) =>
      handle?.store.subscribe(change) ?? (() => undefined),
    [handle],
  );
  const readScope = useCallback(() => searchScope(handle), [handle]);
  const scope = useSyncExternalStore(subscribe, readScope, readScope);
  const epicId = handle?.epicId ?? "";
  const enabled =
    active && scope !== null && client !== null && viewer === handle?.userId;
  const input = { epicId, text, archived, roles, limit, hasDocReplica: false };
  // Dormant boxes share one idle entry, without cache timers or a key for
  // each keystroke on a peer that cannot answer this method.
  const cache = enabled
    ? {
        queryKey: [
          ...hostQueryKeys.methodScope(hostId, METHOD),
          input,
          box,
          viewer,
          scope,
        ],
        gcTime: 0,
      }
    : { queryKey: ["idle-chat-title-search"], gcTime: Infinity };
  // The key identifies the serving host, viewer, and store generation. Keep
  // the session objects in the reader so a later rebind cannot redirect it.
  const readPage: QueryFunction<
    ChatTitlePage,
    readonly unknown[],
    ChatTitleSearchRank | null
  > = ({ pageParam, signal }) => {
    if (!enabled) throw new Error("Chat title search is unavailable.");
    const current = () =>
      searchScope(handle) === scope &&
      client.getRequestContextUserId() === viewer;
    return readChatTitlePage({
      request: { ...input, after: pageParam },
      signal,
      send: async (request) => {
        if (!current()) throw new Error("Chat title search scope changed.");
        const answer = await client.requestWithSignalRequiringHostMethodVersion(
          METHOD,
          request,
          signal,
          { method: METHOD, version: VERSION },
        );
        if (!current()) throw new Error("Chat title search scope changed.");
        return answer;
      },
    });
  };
  const query = useInfiniteQuery(
    infiniteQueryOptions({
      ...cache,
      enabled,
      initialPageParam: null as ChatTitleSearchRank | null,
      queryFn: readPage,
      getNextPageParam: (page) => page.after,
      retry: false,
      networkMode: "always",
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    }),
  );
  const hits = useMemo(() => {
    if (!enabled || refusedSearch(query.error) || query.data === undefined)
      return EMPTY_HITS;
    const seen = new Set<string>();
    return query.data.pages.flatMap((page) =>
      page.hits.filter(({ chatId }) => {
        if (seen.has(chatId)) return false;
        seen.add(chatId);
        return true;
      }),
    );
  }, [enabled, query.data, query.error]);

  return {
    supported,
    hits,
    status: searchStatus({
      active,
      failed: !enabled || query.isError,
      loading: query.isPending || query.isFetching,
    }),
    hasMore: enabled && query.hasNextPage && !query.isError,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetching && !query.isError)
        void query.fetchNextPage({ cancelRefetch: false });
    },
    retry: () => {
      if (enabled && !query.isFetching)
        void query.refetch({ cancelRefetch: false });
    },
  };
}

/** A title search already scanning can finish. A burst owes one fresh answer. */
export function invalidateChatTitleSearches(
  client: QueryClient,
  scope: { readonly epicId: string } | { readonly hostId: string },
): void {
  const queries = client.getQueryCache().findAll(
    "epicId" in scope
      ? {
          predicate: ({ queryKey }) =>
            hostQueryKeys.matchesTaskMethodOnAnyHost(
              queryKey,
              METHOD,
              scope.epicId,
            ),
        }
      : { queryKey: hostQueryKeys.methodScope(scope.hostId, METHOD) },
  );
  for (const query of queries) void invalidateAfterRead(client, query.queryKey);
}
