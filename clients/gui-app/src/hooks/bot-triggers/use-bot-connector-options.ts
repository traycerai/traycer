import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBindingOptionsQuery,
  ConnectorBindingOptionsResponse,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  isBotConnectorOutage,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { isBotKey, isIdentifier } from "@/hooks/bot-triggers/bot-trigger-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type BotTriggerScopeOption = {
  readonly key: string;
  readonly label: string;
  /** Whether the service sends this choice's events to Traycer, where it says. */
  readonly sendsToTraycer?: boolean | undefined;
  /** The projects this choice touches, where the service says. */
  readonly projects?:
    | readonly { readonly key: string; readonly name: string }[]
    | undefined;
  /** The service's ids behind a choice listed by its name. */
  readonly ids?: readonly string[] | undefined;
};

export type BotTriggerScopeOptions = {
  readonly status:
    | "closed"
    | "loading"
    | "not_connected"
    | "unavailable"
    | "ready";
  readonly options: readonly BotTriggerScopeOption[];
  /**
   * The whole list, once its last page is read. It stays while the list is
   * read again, also when that fails.
   */
  readonly whole: readonly BotTriggerScopeOption[] | null;
  readonly retry: (() => void) | null;
  readonly hasMore: boolean;
  /** The page `loadMore` asks for. Null once there is none. */
  readonly nextPage: string | null;
  readonly loadingMore: boolean;
  /** The last later page didn't load. `loadMore` asks for it again. */
  readonly moreFailed: boolean;
  readonly loadMore: () => Promise<void>;
  /** The page of the service where a person changes these choices. */
  readonly manageUrl: string | null;
  /** Reads the list again from its first page. */
  readonly refresh: () => void;
  readonly refreshing: boolean;
};

type ExtraOptionPages = {
  readonly stamp: string;
  readonly options: ConnectorBindingOptionsResponse["options"];
  readonly nextCursor: string | null;
  readonly paged: boolean;
};

function failureKind(error: unknown): string | null {
  return error instanceof BotConnectorSettingsError ? error.failure.kind : null;
}

function uniqueOptions<T extends BotTriggerScopeOption>(
  options: readonly T[],
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const option of options) {
    if (seen.has(option.key)) continue;
    seen.add(option.key);
    unique.push(option);
  }
  return unique;
}

// The closed GitHub row reads the complete list. A newly opened menu still
// needs the original cursor to read later pages again.
type ScopeOptionsPage = ConnectorBindingOptionsResponse & {
  readonly firstPage?: ConnectorBindingOptionsResponse;
};

export function scopeOptionsQuery(input: {
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
}) {
  const { viewer, bot, provider, installKey, scopeKind, enabled } = input;
  return queryOptions<ScopeOptionsPage>({
    queryKey: botConnectorQueryKeys.options(viewer, bot, {
      provider,
      installKey,
      scopeKind,
    }),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (
        await sendBotConnectorRead(viewer, {
          op: "options.list",
          query: { ...bot, provider, installKey, scopeKind },
        })
      ).page,
    enabled:
      enabled &&
      viewer.ready &&
      isBotKey(bot) &&
      isIdentifier(installKey) &&
      isIdentifier(scopeKind),
    retry: retryBotConnectorRead,
    refetchOnWindowFocus: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function scopeStatus(input: {
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly pending: boolean;
  readonly kind: string | null;
  readonly hasPage: boolean;
  readonly laterClosed: boolean;
}): BotTriggerScopeOptions["status"] {
  if (!input.enabled || !input.ready) return "closed";
  if (input.pending) return "loading";
  if (input.kind === "not_connected" || input.laterClosed)
    return "not_connected";
  if (!input.hasPage) return "unavailable";
  return "ready";
}

function cursorOf(
  page: ConnectorBindingOptionsResponse | null,
  extra: ExtraOptionPages,
): string | null {
  if (extra.paged) return extra.nextCursor;
  if (page === null) return null;
  return page.nextCursor;
}

function listedOptions(
  status: BotTriggerScopeOptions["status"],
  page: ConnectorBindingOptionsResponse | null,
  extra: readonly BotTriggerScopeOption[],
): readonly BotTriggerScopeOption[] {
  if (status !== "ready" || page === null) return [];
  return uniqueOptions([...page.options, ...extra]);
}

/** What the last answers said, also while reading them again fails. */
function lastRead(
  page: ConnectorBindingOptionsResponse | undefined,
  extra: ExtraOptionPages,
): Pick<BotTriggerScopeOptions, "whole" | "manageUrl"> {
  if (page === undefined) return { whole: null, manageUrl: null };
  return {
    whole:
      cursorOf(page, extra) === null
        ? uniqueOptions([...page.options, ...extra.options])
        : null,
    manageUrl: page.manageUrl ?? null,
  };
}

/** The first page and the client a later page was asked under. */
type PageWatch = {
  readonly client: BotConnectorSettingsClient;
  readonly requestKey: string;
  readonly stamp: string;
};

function isNotConnected(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "not_connected"
  );
}

function pageIsCurrent(
  generationRef: { readonly current: number },
  watchRef: { readonly current: PageWatch },
  generation: number,
  captured: PageWatch,
): boolean {
  const watch = watchRef.current;
  return (
    generationRef.current === generation &&
    watch.client === captured.client &&
    watch.requestKey === captured.requestKey &&
    watch.stamp === captured.stamp
  );
}

function appendPage(
  current: ExtraOptionPages,
  stamp: string,
  page: ConnectorBindingOptionsResponse,
): ExtraOptionPages {
  if (current.stamp !== stamp) return current;
  return {
    stamp,
    options: [...current.options, ...page.options],
    nextCursor: page.nextCursor,
    paged: true,
  };
}

/**
 * Asks for the page after `cursor` and lands it only while this load is still
 * the current one: the same generation, client, request and first page. A
 * load that is no longer current leaves the spinner, pages and closed state to
 * the load that replaced it. Kept outside the hook so its try/finally does
 * not stop the React Compiler compiling the hook.
 */
async function loadLaterPage(input: {
  readonly viewer: BotConnectorViewer;
  readonly origin: BotConnectorSignIn;
  readonly cursor: string;
  readonly request: Omit<ConnectorBindingOptionsQuery, "cursor">;
  readonly watch: PageWatch;
  readonly generationRef: { current: number };
  readonly watchRef: { readonly current: PageWatch };
  readonly onPage: (page: ConnectorBindingOptionsResponse) => void;
  readonly setLoadingMore: (loading: boolean) => void;
  readonly setLaterClosed: (closed: boolean) => void;
  readonly setMoreFailed: (failed: boolean) => void;
}): Promise<void> {
  const { viewer, generationRef, watchRef, watch: captured } = input;
  const generation = generationRef.current + 1;
  generationRef.current = generation;
  const current = (): boolean =>
    pageIsCurrent(generationRef, watchRef, generation, captured);
  input.setLoadingMore(true);
  input.setMoreFailed(false);
  try {
    const answer = await sendBotConnectorCall(
      viewer.client,
      {
        op: "options.list",
        query: { ...input.request, cursor: input.cursor },
      },
      input.origin,
    );
    // A stale page, a replaced client, or a refreshed first page is dropped.
    if (!current()) return;
    if (liveSignIn(viewer.client, viewer.signIn) === null) return;
    input.onPage(answer.page);
  } catch (error) {
    if (!current()) return;
    if (liveSignIn(viewer.client, viewer.signIn) === null) return;
    if (isNotConnected(error)) input.setLaterClosed(true);
    else input.setMoreFailed(true);
  } finally {
    if (current()) input.setLoadingMore(false);
  }
}

/** Later pages stay local until a complete GitHub repository list can be shared. */
export function useBotTriggerScopeOptions(input: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
}): BotTriggerScopeOptions {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const optionsQuery = scopeOptionsQuery({ ...input, viewer });
  const query = useQuery(optionsQuery);
  const { queryKey } = optionsQuery;
  const requestKey = [
    viewer.userId ?? "",
    viewer.signIn === null ? "" : String(viewer.signIn.session),
    input.bot.taskId,
    input.bot.botOwnerKey,
    input.bot.botChatId,
    input.provider,
    input.installKey,
    input.scopeKind,
  ].join("\u0000");
  // Bumps when the client instance changes, so a later page cannot land on
  // the replacement. The bump is during render, the same way a save owner
  // changes: a ref write during render is rejected, and this effect only
  // publishes the watch.
  const [clientEpoch, setClientEpoch] = useState({
    client: viewer.client,
    epoch: 0,
  });
  if (clientEpoch.client !== viewer.client) {
    setClientEpoch({ client: viewer.client, epoch: clientEpoch.epoch + 1 });
  }
  const stamp = `${requestKey}\u0000${query.dataUpdatedAt}\u0000${clientEpoch.epoch}`;
  const [extra, setExtra] = useState<ExtraOptionPages>({
    stamp,
    options: [],
    nextCursor: null,
    paged: false,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [laterClosed, setLaterClosed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [closedStamp, setClosedStamp] = useState(stamp);
  const pageWatchRef = useRef<PageWatch>({
    client: viewer.client,
    requestKey,
    stamp,
  });
  const pageGenerationRef = useRef(0);
  const committedPageKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    // A cached first page can restore this stamp. Retire the page that started earlier.
    if (
      committedPageKeyRef.current !== null &&
      committedPageKeyRef.current !== stamp
    ) {
      pageGenerationRef.current += 1;
    }
    committedPageKeyRef.current = stamp;
    pageWatchRef.current = {
      client: viewer.client,
      requestKey,
      stamp,
    };
  });
  if (extra.stamp !== stamp) {
    setExtra({ stamp, options: [], nextCursor: null, paged: false });
    if (loadingMore) setLoadingMore(false);
    setMoreFailed(false);
  }
  if (closedStamp !== stamp) {
    setClosedStamp(stamp);
    if (laterClosed) setLaterClosed(false);
  }
  const pageClosed = laterClosed && closedStamp === stamp;
  const page =
    query.status === "success" ? (query.data.firstPage ?? query.data) : null;
  const extraCurrent =
    extra.stamp === stamp
      ? extra
      : { stamp, options: [], nextCursor: null, paged: false };
  const nextCursor = cursorOf(page, extraCurrent);
  const kind = failureKind(query.error);
  const status = scopeStatus({
    enabled: input.enabled,
    ready: viewer.ready,
    pending: query.isPending,
    kind,
    hasPage: page !== null,
    laterClosed: pageClosed,
  });
  const nextPage = status === "ready" ? nextCursor : null;
  const onPage = (later: ConnectorBindingOptionsResponse): void => {
    setExtra((current) => appendPage(current, stamp, later));
    if (
      input.provider !== "github" ||
      input.scopeKind !== "repo" ||
      page === null ||
      later.nextCursor !== null
    )
      return;
    const cached = queryClient.getQueryState(queryKey);
    if (
      cached === undefined ||
      cached.data !== query.data ||
      cached.dataUpdatedAt !== query.dataUpdatedAt
    )
      return;
    // Publishing the summary isn't a first-page refresh. Keep this menu's
    // pagination stamp so it stays on the last page until it closes.
    queryClient.setQueryData(
      queryKey,
      {
        ...page,
        firstPage: page,
        options: uniqueOptions([
          ...page.options,
          ...extraCurrent.options,
          ...later.options,
        ]),
        nextCursor: null,
      },
      { updatedAt: query.dataUpdatedAt },
    );
  };
  const loadMore = async (): Promise<void> => {
    const cursor = nextPage;
    const origin = liveSignIn(viewer.client, viewer.signIn);
    if (cursor === null || origin === null || loadingMore) return;
    await loadLaterPage({
      viewer,
      origin,
      cursor,
      request: {
        ...input.bot,
        provider: input.provider,
        installKey: input.installKey,
        scopeKind: input.scopeKind,
      },
      watch: { client: viewer.client, requestKey, stamp },
      generationRef: pageGenerationRef,
      watchRef: pageWatchRef,
      onPage,
      setLoadingMore,
      setLaterClosed,
      setMoreFailed,
    });
  };
  return {
    status,
    options: listedOptions(status, page, extraCurrent.options),
    ...lastRead(query.data, extraCurrent),
    retry:
      query.isError && isBotConnectorOutage(query.error)
        ? () => {
            void query.refetch({ cancelRefetch: false });
          }
        : null,
    hasMore: nextPage !== null,
    nextPage,
    loadingMore,
    moreFailed,
    loadMore,
    refresh: () => {
      void query.refetch({ cancelRefetch: false });
    },
    refreshing: query.isFetching && !query.isPending,
  };
}

type ScopeOptionPages = InfiniteData<
  ConnectorBindingOptionsResponse,
  string | null
>;

function everyPageQuery(input: {
  readonly opening?: string;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
  readonly rereads: boolean;
}) {
  const { viewer, bot, provider, installKey, scopeKind, enabled } = input;
  return infiniteQueryOptions<
    ConnectorBindingOptionsResponse,
    Error,
    ScopeOptionPages,
    readonly unknown[],
    string | null
  >({
    queryKey: botConnectorQueryKeys.everyOption(
      viewer,
      bot,
      { provider, installKey, scopeKind },
      input.opening,
    ),
    ...(input.opening === undefined ? {} : { gcTime: 0 }),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ pageParam }) =>
      (
        await sendBotConnectorRead(viewer, {
          op: "options.list",
          query: {
            ...bot,
            provider,
            installKey,
            scopeKind,
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        })
      ).page,
    initialPageParam: null,
    getNextPageParam: (page) => page.nextCursor,
    enabled:
      enabled &&
      isBotKey(bot) &&
      isIdentifier(installKey) &&
      isIdentifier(scopeKind),
    retry: input.opening === undefined ? retryBotConnectorRead : false,
    refetchOnMount: input.rereads ? "always" : true,
    refetchOnWindowFocus: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Unavailable also where reading the pages again failed. */
function wholeStatus(
  enabled: boolean,
  query: UseInfiniteQueryResult<ScopeOptionPages>,
): BotTriggerScopeOptions["status"] {
  if (!enabled) return "closed";
  if (query.isPending) return "loading";
  if (failureKind(query.error) === "not_connected") return "not_connected";
  const unread =
    query.data === undefined || (query.isError && !query.isFetchNextPageError);
  return unread ? "unavailable" : "ready";
}

/** What the pages read so far say. */
function pagesRead(
  status: BotTriggerScopeOptions["status"],
  query: UseInfiniteQueryResult<ScopeOptionPages>,
): Pick<BotTriggerScopeOptions, "options" | "whole" | "manageUrl"> {
  const pages = query.data?.pages ?? [];
  const read = uniqueOptions(pages.flatMap((page) => page.options));
  return {
    options: status === "ready" ? read : [],
    whole: query.data !== undefined && !query.hasNextPage ? read : null,
    manageUrl: pages.at(0)?.manageUrl ?? null,
  };
}

/**
 * A list a surface shows whole, such as the people of a site. The form and
 * every row that names from it share one read of it, a page after another.
 */
export function useBotTriggerWholeOptions(input: {
  /** A pick that can write on its own needs an answer to this opening alone. */
  readonly opening?: string;
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
  /**
   * Reads the list again as the surface opens and when the person comes back,
   * for one they are sent away from to change it in the service.
   */
  readonly rereads: boolean;
}): BotTriggerScopeOptions {
  const viewer = useBotConnectorViewer();
  const enabled = input.enabled && viewer.ready;
  const query = useInfiniteQuery(everyPageQuery({ ...input, viewer, enabled }));
  // A read still running may have been asked before the person's change, so one
  // more follows it, unless the surface is gone by then.
  const owesReadRef = useRef(false);
  const { refetch } = query;
  // Also between two pages: the read of the next one and a read of them all
  // would join each other, and one of the two would be lost.
  const reading = query.isFetching || (query.hasNextPage && !query.isError);
  useReadOnReturn(async (options) => {
    if (reading) owesReadRef.current = true;
    else await refetch(options);
  }, enabled && input.rereads);
  useEffect(() => {
    if (reading || !owesReadRef.current) return;
    owesReadRef.current = false;
    void refetch({ cancelRefetch: false });
  }, [reading, refetch]);
  const status = wholeStatus(enabled, query);
  const refreshing =
    query.isFetching && !query.isPending && !query.isFetchingNextPage;
  // None while the pages are read again, so that it is asked for once that has
  // ended.
  const nextPage =
    status === "ready" && !refreshing
      ? (query.data?.pages.at(-1)?.nextCursor ?? null)
      : null;
  return {
    status,
    ...pagesRead(status, query),
    retry:
      query.isError && isBotConnectorOutage(query.error)
        ? () => {
            void query.refetch({ cancelRefetch: false });
          }
        : null,
    hasMore: nextPage !== null,
    nextPage,
    loadingMore: query.isFetchingNextPage,
    moreFailed: query.isFetchNextPageError,
    loadMore: async () => {
      await query.fetchNextPage({ cancelRefetch: false });
    },
    refresh: () => {
      void query.refetch({ cancelRefetch: false });
    },
    refreshing,
  };
}

/**
 * Reads page after page while `wanted`; one that fails waits for a retry.
 *
 * It follows which page is next, not whether there is one: a page can come
 * before the wait for it is drawn, and then there was one next all along.
 */
export function useNextPages(
  list: BotTriggerScopeOptions,
  wanted: boolean,
): void {
  const next =
    wanted && !list.loadingMore && !list.moreFailed ? list.nextPage : null;
  const readNextPage = useEffectEvent(() => void list.loadMore());
  useEffect(() => {
    if (next !== null) readNextPage();
  }, [next]);
}
