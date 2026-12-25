import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useQueryClient,
  type QueryCacheNotifyEvent,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  HostRpcError,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  type ChatRecordSummaryV116,
  type TaskChatRole,
} from "@traycer/protocol/host/epic/chat-records";
import { UNARCHIVED_FIRST_LIST_ENABLED } from "@/hooks/chats/unarchived-first-list-switch";
import {
  useHostQueriesWithResponseMap,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { CHAT_SEARCH_DEBOUNCE_MS } from "@/lib/chat-search/chat-search-results";
import type { HostRpcRegistry } from "@/lib/host";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

const METHOD = "epic.listChatRecords";

const SELECT_FLOOR: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
};

/**
 * Whether the app asks a peer that negotiated `version` for title searches.
 * With `UNARCHIVED_FIRST_LIST_ENABLED` off a task holds its whole list, so
 * each surface matches the titles it holds and asks no peer.
 */
export function servesChatTitleSearch(version: SchemaVersion | null): boolean {
  return (
    UNARCHIVED_FIRST_LIST_ENABLED &&
    version !== null &&
    (version.major > 1 || version.minor >= CHAT_RECORD_SELECT_LIST_MINOR)
  );
}

/**
 * Whether the host `client` reaches answers a task's title searches itself,
 * as `useChatTitleSearch` on that client decides it. Below the floor a surface
 * keeps its own matcher over the rows it holds.
 */
export function useChatTitleSearchServed(
  client: HostClient<HostRpcRegistry> | null,
): boolean {
  return servesChatTitleSearch(
    useHostMethodSchemaVersion(useReactiveHostReadiness(client).hostId, METHOD),
  );
}

/** Which rows a search reads: the unarchived (`exclude`) or archived (`only`). */
export type ChatTitleSearchScope = "exclude" | "only";

export interface ChatTitleSearchRequest {
  /** The client of the host serving the task. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly viewerUserId: string;
  /**
   * The task store's `ingestFenceIdentity`. A replaced session, on the same
   * host or another, is a different search, so no answer outlives it.
   */
  readonly sessionFence: number | null;
  /** Surfaces tied to a list must wait for its coverage and drop pages across changes. */
  readonly coverage?: { readonly epoch: number; readonly pending: boolean };
  /** As typed. Surrounding spaces do not narrow the search. */
  readonly text: string;
  /** Whether empty `text` lists every row in scope; otherwise it asks nothing. */
  readonly listsEmptyText: boolean;
  /**
   * Which opening of the surface asks. A surface that stays mounted from one
   * opening to the next counts them here. A new one asks afresh, as changed
   * text does: it takes up none of the earlier one's further pages, and asks
   * even though the host refused the viewer before.
   */
  readonly opening: number;
  /** `null` reads every row, those with no role included. */
  readonly roles: ReadonlyArray<TaskChatRole> | null;
  /** Read in order, each to its last page before the next one starts. */
  readonly scopes: ReadonlyArray<ChatTitleSearchScope>;
  readonly limit: number;
}

/** What follows the rows a search has delivered. */
export type ChatTitleSearchMore =
  /** Every scope has ended: the rows are the whole answer. */
  | { readonly kind: "none" }
  | { readonly kind: "available"; readonly load: () => void }
  | { readonly kind: "loading" }
  /** The next page failed; the rows before it stay. */
  | { readonly kind: "failed"; readonly retry: () => void };

export type ChatTitleSearch =
  /** The peer answers no title search: the surface keeps its own matcher. */
  | { readonly kind: "unserved" }
  /** Nothing to ask: empty text on a surface that does not list it. */
  | { readonly kind: "idle" }
  /** The text is longer than a search may be: nothing is asked or answered. */
  | { readonly kind: "unsearchable" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | {
      readonly kind: "ready";
      /** Each chat once, in the order the peer answered. */
      readonly rows: ReadonlyArray<ChatRecordSummaryV116>;
      readonly more: ChatTitleSearchMore;
    };

interface SearchPage {
  readonly chats: ReadonlyArray<ChatRecordSummaryV116>;
  readonly next: string | null;
}

interface PageCursor {
  /** Index into the request's `scopes`. */
  readonly scope: number;
  readonly after: string | null;
}

/**
 * The pages a search has asked past its first, for one search. A search with
 * different inputs starts again from its first page, and a search returned to
 * does not take up the pages it had before.
 */
interface SearchChain {
  readonly search: string;
  readonly continuations: ReadonlyArray<PageCursor>;
  /**
   * How many times a stale cursor started this search over: once on its own,
   * then once per retry the person asks for.
   */
  readonly restarts: number;
  /**
   * The rows answered before the last restart, shown until the first page
   * answers again: a refused cursor does not take back the rows before it.
   */
  readonly carried: ReadonlyArray<ChatRecordSummaryV116>;
}

const UNSERVED: ChatTitleSearch = { kind: "unserved" };
const IDLE: ChatTitleSearch = { kind: "idle" };
const UNSEARCHABLE: ChatTitleSearch = { kind: "unsearchable" };
const LOADING: ChatTitleSearch = { kind: "loading" };
const MORE_NONE: ChatTitleSearchMore = { kind: "none" };
const MORE_LOADING: ChatTitleSearchMore = { kind: "loading" };

const SEARCH_QUERY_OPTIONS = {
  // Not again what meets the same answer: a host without the method, a request
  // or cursor it rejects, and a lasting refusal.
  retry: (failureCount: number, error: HostRpcError) =>
    failureCount < 2 &&
    !isUnservedMethodCode(error.code) &&
    error.code !== "E_INVALID_ARGUMENT" &&
    lastingHostRefusal(error) === null,
  // A page is an answer to one query, cut at one moment. The rows it names
  // that the task holds are drawn from the task, which stays current.
  staleTime: 30_000,
  refetchOnWindowFocus: false,
} as const;

function pageOf(response: ResponseOfMethod<HostRpcRegistry, typeof METHOD>) {
  if (response.kind !== "page") {
    throw new Error(
      `epic.listChatRecords answered a title search with "${response.kind}".`,
    );
  }
  return { chats: response.chats, next: response.next } satisfies SearchPage;
}

function freshChain(search: string): SearchChain {
  return { search, continuations: [], restarts: 0, carried: [] };
}

/**
 * `current` started over from its first page, keeping the rows it showed: the
 * pages before the refused one, or, while its first page has not answered,
 * the rows that stood in for it.
 */
function restartedChain(
  current: SearchChain,
  results: ReadonlyArray<HostQueryResult<SearchPage>>,
  staleAt: number,
): SearchChain {
  return {
    ...current,
    continuations: [],
    restarts: current.restarts + 1,
    carried:
      results[0].data === undefined
        ? current.carried
        : answeredRows(results.slice(0, staleAt)),
  };
}

/**
 * The chats of a task whose own title contains `text`, read from the peer
 * serving the task: titles starting with the text first, then the newest
 * created, each scope after the one before it.
 *
 * A changed `text` drops the earlier answer at once and asks again only once
 * typing pauses; the request in flight for the earlier text is cancelled, as
 * it is when the surface closes. A page establishes nothing about a chat it
 * does not name: an omitted chat is not a removed one.
 */
export function useChatTitleSearch(
  request: ChatTitleSearchRequest,
): ChatTitleSearch {
  const { client, epicId, viewerUserId, sessionFence, roles, scopes, limit } =
    request;
  const hostId = useReactiveHostReadiness(client).hostId;
  const version = useHostMethodSchemaVersion(hostId, METHOD);
  const served = servesChatTitleSearch(version);
  const text = request.text.trim();
  const settled = useQuietText(text);
  const searchable = text.length <= CHAT_SEARCH_MAX_QUERY_CHARS;
  const asks = served && searchable && searchAsks(request, text);
  const versionKey = versionKeyOf(version);
  const accessScope = JSON.stringify([
    hostId,
    viewerUserId,
    epicId,
    sessionFence,
  ]);
  const access = useAccessLatch(accessScope);
  const options = useMemo(
    () => ({
      ...SEARCH_QUERY_OPTIONS,
      meta: {
        [ACCESS_SCOPE_META]: accessScope,
        [ACCESS_REFUSALS_META]: access.refusals,
      },
    }),
    [accessScope, access.refusals],
  );
  const query = JSON.stringify([
    hostId,
    viewerUserId,
    epicId,
    sessionFence,
    versionKey,
    text,
    roles,
    scopes,
    limit,
    request.opening,
  ]);
  const hold = useHoldWhileRefused(query, access);
  // A coverage change retires cached pages without lifting an access refusal.
  const epoch = request.coverage?.epoch ?? 0;
  const search = JSON.stringify([query, access.refusals, epoch]);
  const [chain, setChain] = useState<SearchChain>(() => freshChain(search));
  const current = chain.search === search ? chain : freshChain(search);
  const pages: ReadonlyArray<PageCursor> =
    asks && settled && !hold.held
      ? [{ scope: 0, after: null }, ...current.continuations]
      : [];
  const requests = pages.map(
    (page): HostRequestSpec<HostRpcRegistry, typeof METHOD> => ({
      method: METHOD,
      params: {
        epicId,
        hasDocReplica: false,
        knownRevision: null,
        select: {
          kind: "search",
          text,
          roles: roles === null ? null : [...roles],
          archived: scopes[page.scope],
          after: page.after,
          limit,
        },
      },
    }),
  );
  const results = useHostQueriesWithResponseMap<
    HostRpcRegistry,
    typeof METHOD,
    SearchPage
  >({
    client,
    requests,
    cacheKeyIdentity: JSON.stringify([
      viewerUserId,
      sessionFence,
      versionKey,
      access.refusals,
      current.restarts,
      epoch,
    ]),
    options,
    requiredHostMethodVersion: () => SELECT_FLOOR,
    mapResponse: ({ response }) => pageOf(response),
  });

  const append = (after: PageCursor, from: number): void => {
    setChain((previous) => {
      const base = previous.search === search ? previous : freshChain(search);
      // Another append already moved past the page this one continues.
      if (base.continuations.length !== from) return base;
      return { ...base, continuations: [...base.continuations, after] };
    });
  };

  const { staleCursor, restartAt, nextScope } = chainMoves(
    pages,
    results,
    scopes.length,
    current.restarts,
  );
  const restarting = restartAt !== null;
  const advancesScope = nextScope !== null;
  // A refused viewer outranks every other answer: nothing is shown, restarts,
  // advances or stands in for a page until one asked after the latest refusal
  // succeeds.
  const denied = access.refused || results.some(refusesAccess);
  const adjusted = adjustedChain({
    stored: chain,
    current,
    results,
    denied,
    restartAt,
    nextScope,
  });
  if (adjusted !== null) setChain(adjusted);

  const retryPage = (index: number): void => {
    if (hostId !== null) redialHostForRetry(hostId);
    void results[index].refetch();
  };
  const refused = refusedAnswer(denied, results, () => {
    if (!hold.held) {
      // Asked since the refusal, which started the search over: only its
      // first page is out, and it failed for a passing reason.
      retryPage(0);
      return;
    }
    if (hostId !== null) redialHostForRetry(hostId);
    hold.ask();
  });
  return (
    unaskedState({ served, searchable, asks, settled }) ??
    refused ??
    answerOf({
      pages,
      results,
      carried: current.carried,
      staleAt: staleCursor,
      restarting,
      advancesScope,
      retry: (index) => {
        if (index === staleCursor) {
          // The refused cursor can only be replaced: start over from the top.
          setChain(restartedChain(current, results, index));
          return;
        }
        retryPage(index);
      },
      append,
    })
  );
}

/**
 * Where the pages' answers move the chain: the page whose cursor the host
 * refused, if any; that page, when it starts the search over on its own,
 * which it does once; and the next scope, when the last page ended its scope
 * and another follows.
 */
function chainMoves(
  pages: ReadonlyArray<PageCursor>,
  results: ReadonlyArray<HostQueryResult<SearchPage>>,
  scopeCount: number,
  restarts: number,
): {
  readonly staleCursor: number | null;
  readonly restartAt: number | null;
  readonly nextScope: number | null;
} {
  const staleCursor = staleCursorIndex(pages, results);
  const last = pages.at(-1);
  const advances =
    staleCursor === null &&
    last !== undefined &&
    results.at(-1)?.data?.next === null &&
    last.scope + 1 < scopeCount;
  return {
    staleCursor,
    restartAt: restarts === 0 ? staleCursor : null,
    nextScope: advances ? last.scope + 1 : null,
  };
}

/**
 * The chain this render moves to, or `null` when it stays. Adjusted during
 * render, as React documents for state that follows another value. Each
 * settles: a new search, or a new refusal, is taken up once, a
 * restart is counted, so it happens once, and an advance moves on to a later
 * scope, of which there are few. While refused, nothing restarts or advances.
 */
function adjustedChain(args: {
  readonly stored: SearchChain;
  readonly current: SearchChain;
  readonly results: ReadonlyArray<HostQueryResult<SearchPage>>;
  readonly denied: boolean;
  readonly restartAt: number | null;
  readonly nextScope: number | null;
}): SearchChain | null {
  const { stored, current } = args;
  if (stored.search !== current.search) return current;
  if (args.denied) return null;
  if (args.restartAt !== null) {
    return restartedChain(current, args.results, args.restartAt);
  }
  if (args.nextScope === null) return null;
  return {
    ...current,
    continuations: [
      ...current.continuations,
      { scope: args.nextScope, after: null },
    ],
  };
}

/**
 * Whether a surface holds off asking while the host refuses the viewer. It
 * asks only for what the person asked since the latest refusal: by opening
 * or changing the search, or by a retry. Nothing asks again on its own, so
 * pages one surface is refused and pages another is answered cannot set each
 * other off without end.
 */
function useHoldWhileRefused(
  query: string,
  access: AccessLatch,
): { readonly held: boolean; readonly ask: () => void } {
  const [asked, setAsked] = useState(() => ({
    query,
    refusals: access.refusals,
  }));
  // Taken up during render, as React documents for state that follows a value.
  if (asked.query !== query) setAsked({ query, refusals: access.refusals });
  return {
    held: access.refused && asked.refusals !== access.refusals,
    ask: () => {
      setAsked({ query, refusals: access.refusals });
    },
  };
}

/**
 * Whether `text` has gone unchanged for the debounce since its last edit. An
 * edit undone within it is still an edit, and a surface that opens with text
 * already typed opens on one: the text asks only once typing pauses.
 */
function useQuietText(text: string): boolean {
  const [edit, setEdit] = useState(() => ({
    text,
    count: text.length > 0 ? 1 : 0,
  }));
  // Counted during render, as React documents for state that follows a value.
  if (edit.text !== text) setEdit({ text, count: edit.count + 1 });
  const [quietCount, setQuietCount] = useState(0);
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setQuietCount(edit.count);
    }, CHAT_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [edit.count]);
  return edit.text === text && quietCount === edit.count;
}

function versionKeyOf(version: SchemaVersion | null): string | null {
  return version === null ? null : `${version.major}.${version.minor}`;
}

/** The answer before any page is asked for; `null` once pages are asked. */
function unaskedState(gate: {
  readonly served: boolean;
  readonly searchable: boolean;
  readonly asks: boolean;
  readonly settled: boolean;
}): ChatTitleSearch | null {
  if (!gate.served) return UNSERVED;
  if (!gate.searchable) return UNSEARCHABLE;
  if (!gate.asks) return IDLE;
  return gate.settled ? null : LOADING;
}

/** Whether a served, searchable request has anything to ask. */
function searchAsks(request: ChatTitleSearchRequest, text: string): boolean {
  return (
    request.epicId.length > 0 &&
    request.viewerUserId.length > 0 &&
    !request.coverage?.pending &&
    request.scopes.length > 0 &&
    (text.length > 0 || request.listsEmptyText)
  );
}

/** Each chat of `results`' answered pages once, in the order they came. */
function answeredRows(
  results: ReadonlyArray<HostQueryResult<SearchPage>>,
): ReadonlyArray<ChatRecordSummaryV116> {
  const rows: ChatRecordSummaryV116[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    for (const row of result.data?.chats ?? []) {
      if (seen.has(row.chatId)) continue;
      seen.add(row.chatId);
      rows.push(row);
    }
  }
  return rows;
}

/**
 * The search as its pages stand: every row up to the first page not yet
 * answered, and what follows them.
 */
function answerOf(args: {
  readonly pages: ReadonlyArray<PageCursor>;
  readonly results: ReadonlyArray<HostQueryResult<SearchPage>>;
  readonly carried: ReadonlyArray<ChatRecordSummaryV116>;
  /** The page whose cursor the host refused, if any: its rows are not kept. */
  readonly staleAt: number | null;
  /** The refused cursor is starting the search over, which is no failure. */
  readonly restarting: boolean;
  /** The last page ended its scope and the next scope's first page follows. */
  readonly advancesScope: boolean;
  /** Asks for page `index` again. */
  readonly retry: (index: number) => void;
  readonly append: (after: PageCursor, from: number) => void;
}): ChatTitleSearch {
  const { pages, results } = args;
  const answered: SearchPage[] = [];
  for (const [index, result] of results.entries()) {
    if (result.data === undefined || index === args.staleAt) {
      const restarts = args.restarting && index === args.staleAt;
      return unansweredPage(args, index, result.isError && !restarts);
    }
    // A cursor refused further on decides instead: the rows past it are not
    // kept, and its retry starts the search over.
    if (result.isError && args.staleAt === null) {
      return unrefreshedPage(args, index);
    }
    answered.push(result.data);
  }
  const rows = answeredRows(results);
  const index = pages.length - 1;
  const { next } = answered[index];
  const { scope } = pages[index];
  if (next !== null) {
    return ready(rows, {
      kind: "available",
      load: () => args.append({ scope, after: next }, index),
    });
  }
  return ready(rows, args.advancesScope ? MORE_LOADING : MORE_NONE);
}

/**
 * The answer when page `index` is not answered, or was refused: pending or
 * `failed`, after the rows of the pages before it. Before the first page
 * answers again after a restart, the rows shown before it stand in.
 */
function unansweredPage(
  args: {
    readonly results: ReadonlyArray<HostQueryResult<SearchPage>>;
    readonly carried: ReadonlyArray<ChatRecordSummaryV116>;
    readonly retry: (index: number) => void;
  },
  index: number,
  failed: boolean,
): ChatTitleSearch {
  const retry = (): void => args.retry(index);
  const rows =
    index === 0 ? args.carried : answeredRows(args.results.slice(0, index));
  if (index === 0 && rows.length === 0) {
    return failed ? { kind: "failed", retry } : LOADING;
  }
  return ready(rows, failed ? { kind: "failed", retry } : MORE_LOADING);
}

/**
 * The answer when page `index` holds an earlier read and asking it again
 * failed: the rows held stay, with the failure after them. With no row held
 * it is the failure alone, because the earlier read cannot say that nothing
 * matches now.
 */
function unrefreshedPage(
  args: {
    readonly results: ReadonlyArray<HostQueryResult<SearchPage>>;
    readonly retry: (index: number) => void;
  },
  index: number,
): ChatTitleSearch {
  const retry = (): void => args.retry(index);
  const asking = args.results[index].isFetching;
  const rows = answeredRows(args.results);
  if (rows.length === 0) return asking ? LOADING : { kind: "failed", retry };
  return ready(rows, asking ? MORE_LOADING : { kind: "failed", retry });
}

/**
 * The answer while the viewer is refused, `null` otherwise. No row shows:
 * loading while a page is asked again, failed until then.
 */
function refusedAnswer(
  denied: boolean,
  results: ReadonlyArray<HostQueryResult<SearchPage>>,
  retry: () => void,
): ChatTitleSearch | null {
  if (!denied) return null;
  if (results.some((result) => result.isFetching)) return LOADING;
  return { kind: "failed", retry };
}

/** The query meta naming the task scope a search page belongs to. */
const ACCESS_SCOPE_META = "chatTitleSearchAccessScope";
/** The query meta naming the refusal count its key carries. */
const ACCESS_REFUSALS_META = "chatTitleSearchRefusals";

/**
 * Where the viewer stands with a task's host for its title searches, shared
 * by every surface searching it. The viewer stays refused until a search page
 * asked after the latest refusal succeeds.
 */
interface AccessLatch {
  /**
   * The refusals met so far. Every search key carries the count, so no answer
   * read before a refusal, cached or still in flight, is shown after it; and
   * every fetch under a key began after the refusal its count names.
   */
  readonly refusals: number;
  readonly refused: boolean;
}

const OPEN_LATCH: AccessLatch = { refusals: 0, refused: false };

type CacheAction = Extract<
  QueryCacheNotifyEvent,
  { readonly type: "updated" }
>["action"];

/** Each query client's latches, by task scope. */
const latchesByClient = new WeakMap<QueryClient, Map<string, AccessLatch>>();
const latchListeners = new Set<() => void>();

/**
 * `queryClient`'s latches, kept from its cache's own events once a surface
 * first searches with it: a page's outcome counts when it settles, whatever
 * is rendered then.
 */
function latchesOf(queryClient: QueryClient): Map<string, AccessLatch> {
  const existing = latchesByClient.get(queryClient);
  if (existing !== undefined) return existing;
  const latches = new Map<string, AccessLatch>();
  latchesByClient.set(queryClient, latches);
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const scope = event.query.meta?.[ACCESS_SCOPE_META];
    const refusals = event.query.meta?.[ACCESS_REFUSALS_META];
    if (typeof scope !== "string" || typeof refusals !== "number") return;
    recordOutcome(latches, scope, refusals, event.action);
  });
  return latches;
}

/**
 * A search page's refusal or success, as it settles, for a page whose key
 * carries `keyRefusals`. A success lifts the refusal only under the latest
 * one's key: only a fetch begun since that refusal could answer there.
 */
function recordOutcome(
  latches: Map<string, AccessLatch>,
  scope: string,
  keyRefusals: number,
  action: CacheAction,
): void {
  const latch = latches.get(scope) ?? OPEN_LATCH;
  if (action.type === "error" && isRefusal(action.error)) {
    writeLatch(latches, scope, { refusals: latch.refusals + 1, refused: true });
  } else if (
    action.type === "success" &&
    latch.refused &&
    keyRefusals === latch.refusals
  ) {
    writeLatch(latches, scope, { ...latch, refused: false });
  }
}

function writeLatch(
  latches: Map<string, AccessLatch>,
  scope: string,
  latch: AccessLatch,
): void {
  latches.set(scope, latch);
  for (const listener of latchListeners) listener();
}

function useAccessLatch(scope: string): AccessLatch {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => {
      latchesOf(queryClient);
      latchListeners.add(listener);
      return () => {
        latchListeners.delete(listener);
      };
    },
    [queryClient],
  );
  return useSyncExternalStore(
    subscribe,
    () => latchesByClient.get(queryClient)?.get(scope) ?? OPEN_LATCH,
  );
}

/**
 * The host refused the viewer, on this answer or on a refetch of it: signed
 * out or without access. Every match is taken back. A host's own passing
 * trouble is not a refusal.
 */
function refusesAccess(result: HostQueryResult<SearchPage>): boolean {
  return result.isError && isRefusal(result.error);
}

/** Signed out or without access: a refusal, not the host's passing trouble. */
function isRefusal(error: unknown): boolean {
  const refusal = lastingHostRefusal(error);
  return refusal === "signed-out" || refusal === "access-refused";
}

function ready(
  rows: ReadonlyArray<ChatRecordSummaryV116>,
  more: ChatTitleSearchMore,
): ChatTitleSearch {
  return { kind: "ready", rows, more };
}

/**
 * The page whose cursor the host refused, which only a fresh first page can
 * replace: a cursor outlives neither a restart of the host nor a change in
 * what it continues.
 */
function staleCursorIndex(
  pages: ReadonlyArray<PageCursor>,
  results: ReadonlyArray<HostQueryResult<SearchPage>>,
): number | null {
  // A refused refetch keeps the page's earlier data beside its error: that
  // data continues a cursor the host no longer honours.
  const index = results.findIndex(
    (result, position) =>
      result.isError &&
      result.error.code === "E_INVALID_ARGUMENT" &&
      pages[position].after !== null,
  );
  return index === -1 ? null : index;
}
