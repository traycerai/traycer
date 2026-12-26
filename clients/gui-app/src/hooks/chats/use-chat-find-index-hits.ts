/**
 * The chat tile find's question to the host: which OLDER, unloaded messages
 * of this chat contain the text (`chat-find-index.ts`). The host answers it
 * with `chat.find`, from the chat's own records.
 *
 * ## Pages are on demand
 *
 * One request goes out per settled query, for page 1, and a further page only
 * when the demand grows ({@link ChatFindIndexDemand.pages}), which the adapter
 * does when the reader steps back from the oldest stop it has - or when the
 * pages so far named no message, and there is nothing to step back from. A
 * query that changes, or a bar that closes, drops the request's observer, and
 * the query layer aborts it.
 *
 * ## No bound on the loaded rows
 *
 * The host reads the newest messages first, the hydrated tail included, and
 * its hits there come back only to be dropped as held. No bound the client can
 * derive is safe. The skeleton orders rows by a placement key, and a record's
 * timestamp can be LATER than that of a row sorting after it: a
 * notification-anchor row stamped mid-turn sorts after the whole turn, whose
 * rows sit at its start, and a turn adopted from a notification keeps the
 * notification's early position while its records carry the run's time. A
 * bound taken from the hydrated rows silently excluded those records. So a
 * page of nothing but held messages is paged past on the reader's press like
 * any other.
 */
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  chatQueryFence,
  currentChatStream,
  useChatTranscriptRequester,
  type ChatReadPeer,
} from "./use-chat-locate-row";
import { useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  CHAT_FIND_MAX_PAGE_SIZE,
  CHAT_FIND_MAX_QUERY_CHARS,
  type ChatFindCorpus,
  type ChatFindRequest,
  type ChatFindResponse,
} from "@traycer/protocol/host/chat-find/schemas";
import {
  CHAT_FIND_INDEX_ABSENT,
  CHAT_FIND_INDEX_MAX_PAGES,
  type ChatFindIndexAnswer,
  type ChatFindIndexDemand,
  type ChatFindIndexHit,
  type ChatFindSearch,
} from "@/components/chat/chat-find-index";
import { useCourierNames } from "@/components/courier/use-courier-names";
import { CHAT_SEARCH_QUERY_OPTIONS } from "@/hooks/chats/use-chat-search-query";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { CHAT_SEARCH_BODY_MIN_QUERY_CHARS } from "@/lib/chat-search/chat-search-results";
import type { HostRpcRegistry } from "@/lib/host";

type ChatFindBaseRequest = Omit<ChatFindRequest, "cursor" | "limit">;

type ChatFindIndexPages =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "restart" }
  | {
      readonly kind: "ready";
      readonly hits: ReadonlyArray<ChatFindIndexHit>;
      readonly pagesRead: number;
      /** The last page's cursor, `null` when it is the last or in flight. */
      readonly nextCursor: string | null;
      readonly loadingMore: boolean;
    };

/**
 * Module scope, and plain data out: the query layer re-runs `combine` only
 * when a page changes and shares the result structurally, so an unchanged
 * answer keeps its identity across renders - which is what keeps the adapter
 * from rescanning the transcript on every streaming token.
 */
function combineChatFindIndexPages(
  results: Array<UseQueryResult<ChatFindResponse, HostRpcError>>,
): ChatFindIndexPages {
  if (results.length === 0) return { kind: "idle" };
  // Refused or unsupported: find degrades to the client scan alone. A later
  // page refused drops the pages before it too - rare, and the degrade is the
  // honest reading.
  if (results.some((result) => result.isError)) return { kind: "failed" };
  if (results[0].data === undefined) return { kind: "loading" };
  const pages = results.flatMap(({ data }) => (data === undefined ? [] : data));
  return {
    kind: "ready",
    hits: pages.flatMap((page) => page.hits),
    pagesRead: pages.length,
    nextCursor: results.at(-1)?.data?.nextCursor ?? null,
    loadingMore: pages.length < results.length,
  };
}

// A continuation can reach a newer served head before its index frame
// reaches this tile. Its empty restart reply belongs to neither page set.
function combinePoolFindPages(
  results: Array<UseQueryResult<ChatFindResponse, HostRpcError>>,
): ChatFindIndexPages {
  if (
    results.some(
      ({ data }) =>
        data?.hits.length === 0 && data.nextCursor?.startsWith("restart."),
    )
  )
    return { kind: "restart" };
  return combineChatFindIndexPages(results);
}

interface IndexWalk {
  readonly restarted: boolean;
  /** The request the cursors were issued for; any other starts over. */
  readonly key: string | null;
  readonly cursors: ReadonlyArray<string>;
}

const NO_CURSORS: ReadonlyArray<string> = [];
const NO_WALK: IndexWalk = { restarted: false, key: null, cursors: NO_CURSORS };

/** Whether the host is worth asking: past the protocol's cap it refuses. */
function askable(search: ChatFindSearch): boolean {
  return (
    search.query.trim().length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS &&
    search.query.length <= CHAT_FIND_MAX_QUERY_CHARS
  );
}

/**
 * The cursor to ask for next: only once the reader has asked past what is
 * loaded (`wantedPages`) or nothing has been found yet, the last page named
 * one, and nothing is in flight.
 */
function nextIndexCursor(
  pages: ChatFindIndexPages,
  cursors: ReadonlyArray<string>,
  wantedPages: number,
): string | null {
  if (pages.kind !== "ready" || pages.loadingMore) return null;
  const cursor = pages.nextCursor;
  if (cursor === null || cursors.includes(cursor)) return null;
  const upTo =
    pages.hits.length === 0 ? CHAT_FIND_INDEX_MAX_PAGES : wantedPages;
  return cursors.length + 1 < upTo ? cursor : null;
}

export function useChatFindIndexHits(
  args: Pick<ChatReadPeer, "poolStream"> & {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly hostId: string | null;
    readonly epicId: string;
    readonly chatId: string;
    readonly corpus: ChatFindCorpus;
    readonly drawsNames: boolean;
    /** `null` while there is nothing to ask: no query, or nothing unhydrated. */
    readonly demand: ChatFindIndexDemand | null;
  },
): ChatFindIndexAnswer {
  const { chatId, corpus, demand, drawsNames, epicId, poolStream } = args;
  const hostId = poolStream === undefined ? args.hostId : POOL_HOST_ID;
  const client = useChatTranscriptRequester(args);
  const fence = chatQueryFence(poolStream);
  const served = useHostMethodSupport(hostId, "chat.find") === true;
  const { canExecute } = useReactiveHostReadiness(client);
  const search = demand === null ? null : demand.search;
  const readNames = useCourierNames();
  const base = useMemo<ChatFindBaseRequest | null>(
    () =>
      search === null ||
      !fence.open ||
      !served ||
      !canExecute ||
      !askable(search)
        ? null
        : {
            epicId,
            chatId,
            corpus,
            ...search,
            ids: drawsNames ? readNames().idsNamed(search) : [],
          },
    [
      canExecute,
      chatId,
      corpus,
      drawsNames,
      epicId,
      fence.open,
      readNames,
      search,
      served,
    ],
  );

  // A pool reconnect can open a different published head. Neither a cursor
  // nor a still-fresh page belongs to the new subscription.
  const streamKey =
    poolStream === undefined ? undefined : JSON.stringify(fence.identity);
  const walkKey =
    base === null ? null : JSON.stringify([hostId, streamKey, base]);
  const [walk, setWalk] = useState<IndexWalk>(NO_WALK);
  const restarted = walk.key === walkKey && walk.restarted;
  const poolWalk = restarted
    ? JSON.stringify([streamKey, "restart"])
    : streamKey;
  const cursors = walk.key === walkKey ? walk.cursors : NO_CURSORS;
  const dispatchSignal = useMemo(
    () =>
      poolStream === undefined
        ? undefined
        : guardHostDispatch(new AbortController().signal, () =>
            currentChatStream(poolStream),
          ),
    [poolStream],
  );
  const pages = useHostQueries<
    HostRpcRegistry,
    "chat.find",
    ChatFindIndexPages
  >({
    client,
    requests:
      base === null
        ? []
        : [null, ...cursors].map((cursor) => ({
            method: "chat.find" as const,
            ...(dispatchSignal === undefined ? {} : { dispatchSignal }),
            params: { ...base, cursor, limit: CHAT_FIND_MAX_PAGE_SIZE },
          })),
    cacheKeyIdentity: poolWalk,
    ...fence.dispatchGuard,
    options: CHAT_SEARCH_QUERY_OPTIONS,
    combine:
      poolStream === undefined
        ? combineChatFindIndexPages
        : combinePoolFindPages,
  });
  // React's "adjust state during render" idiom: the walk settles in one
  // extra pass.
  const next = nextIndexCursor(
    pages,
    cursors,
    Math.min(demand === null ? 1 : demand.pages, CHAT_FIND_INDEX_MAX_PAGES),
  );
  // One restart per checked window. If the head moves again, use the
  // loaded scan until the index update gives the walk a fresh identity.
  if (pages.kind === "restart" && !restarted)
    setWalk({ key: walkKey, restarted: true, cursors: NO_CURSORS });
  if (next !== null)
    setWalk({ key: walkKey, restarted, cursors: [...cursors, next] });

  return useMemo<ChatFindIndexAnswer>(() => {
    if (search === null) return CHAT_FIND_INDEX_ABSENT;
    const identity = poolWalk === undefined ? {} : { poolWalk };
    if (pages.kind === "loading")
      return { kind: "pending", search, ...identity };
    if (pages.kind !== "ready") return CHAT_FIND_INDEX_ABSENT;
    return {
      kind: "ready",
      search,
      ...identity,
      hits: pages.hits,
      pages: pages.pagesRead,
      more: pages.loadingMore || pages.nextCursor !== null,
      loadingMore: pages.loadingMore,
    };
  }, [pages, search, poolWalk]);
}
