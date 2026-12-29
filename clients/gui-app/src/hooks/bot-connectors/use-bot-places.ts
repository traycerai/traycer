import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesQuery,
  ConnectorPlacesResponse,
  PlaceLevel,
} from "@traycer/protocol/environment/connector-places";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

export type PlacesProvider = ConnectorPlacesQuery["provider"];
export type BotPlacesPages = InfiniteData<
  ConnectorPlacesResponse,
  string | null
>;

async function readPlaces(
  viewer: BotConnectorViewer,
  query: ConnectorPlacesQuery,
): Promise<ConnectorPlacesResponse | null> {
  return (await sendBotConnectorRead(viewer, { op: "places.list", query }))
    .page;
}

/** An older server refuses the field, so it is left out where it says nothing. */
function sourceOf(
  provider: PlacesProvider,
  installKey: string | null,
): Pick<ConnectorPlacesQuery, "provider" | "installKey"> {
  return installKey === null ? { provider } : { provider, installKey };
}

/**
 * The places and threads of one service whose level somebody set or asked
 * for. Null: this server has no such list. The bot changes levels too, and
 * nothing tells the app, so every opening reads again. `installKey` narrows
 * them to one of the Discord servers a bot is in. Chat history reuses the
 * answer until invalidated so scrolling doesn't repeat the read.
 */
export function useBotSetPlacesQuery(
  bot: ConnectorBotKey,
  provider: PlacesProvider,
  installKey: string | null,
  enabled: boolean | "history",
): UseQueryResult<ConnectorPlacesResponse | null> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<ConnectorPlacesResponse | null>({
      queryKey: botConnectorQueryKeys.places(
        viewer,
        bot,
        { provider, installKey },
        "set",
      ),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () =>
        readPlaces(viewer, {
          ...bot,
          ...sourceOf(provider, installKey),
          view: "set",
        }),
      enabled: enabled && viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: enabled === "history" ? Infinity : 0,
      retryOnMount: enabled !== "history",
    }),
  );
}

function allPlacesRead(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  provider: PlacesProvider,
  installKey: string | null,
) {
  return {
    queryKey: botConnectorQueryKeys.places(
      viewer,
      bot,
      { provider, installKey },
      "all",
    ),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ pageParam }: { pageParam: string | null }) => {
      const page = await readPlaces(viewer, {
        ...bot,
        ...sourceOf(provider, installKey),
        view: "all",
        ...(pageParam === null ? {} : { cursor: pageParam }),
      });
      if (page === null)
        throw new BotConnectorSettingsError({ kind: "not_found" });
      return page;
    },
  };
}

/** Shares the Channels panel's pages. Only the first has places, the rest are threads. */
export function useDiscordChannelPageQuery(
  bot: ConnectorBotKey,
  installKey: string,
): UseInfiniteQueryResult<BotPlacesPages> {
  const viewer = useBotConnectorViewer();
  return useInfiniteQuery<
    ConnectorPlacesResponse,
    Error,
    BotPlacesPages,
    readonly unknown[],
    string | null
  >({
    ...allPlacesRead(viewer, bot, "discord", installKey),
    initialPageParam: null,
    getNextPageParam: (page) => page.nextCursor,
    // A refetch of an infinite query walks every cached page. Only the panel
    // should refresh a list that has already paged into threads.
    enabled: ({ state }) =>
      viewer.ready && (state.data?.pages.length ?? 0) <= 1,
    retry: retryBotConnectorRead,
    staleTime: Infinity,
    retryOnMount: false,
  });
}

/** Every place the bot is in, on the first page, and its threads by page. */
export function useBotAllPlacesQuery(
  bot: ConnectorBotKey,
  provider: PlacesProvider,
  installKey: string | null,
  enabled: boolean,
): UseInfiniteQueryResult<BotPlacesPages> {
  const viewer = useBotConnectorViewer();
  return useInfiniteQuery(
    infiniteQueryOptions<
      ConnectorPlacesResponse,
      Error,
      BotPlacesPages,
      readonly unknown[],
      string | null
    >({
      ...allPlacesRead(viewer, bot, provider, installKey),
      initialPageParam: null,
      getNextPageParam: (page) => page.nextCursor,
      enabled: enabled && viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
}

interface PressedLevel {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly installKey: string | null;
  readonly row: ConnectorPlaceRow;
}

function withRow(
  page: ConnectorPlacesResponse,
  saved: ConnectorPlaceRow,
): ConnectorPlacesResponse {
  const put = (row: ConnectorPlaceRow): ConnectorPlaceRow =>
    row.place === saved.place && row.thread === saved.thread ? saved : row;
  return {
    ...page,
    places: page.places.map(put),
    threads: page.threads.map(put),
  };
}

async function saveLevel(
  level: PlaceLevel,
  { queryClient, viewer, bot, provider, installKey, row }: PressedLevel,
): Promise<ConnectorPlaceRow> {
  try {
    const { place: saved } = await sendBotConnectorRead(viewer, {
      op: "places.update",
      write: {
        ...bot,
        provider,
        place: row.place,
        thread: row.thread,
        level,
        updatedAt: row.updatedAt,
      },
    });
    queryClient.setQueryData<ConnectorPlacesResponse | null>(
      botConnectorQueryKeys.places(
        viewer,
        bot,
        { provider, installKey },
        "set",
      ),
      (page) => (page ? withRow(page, saved) : page),
    );
    queryClient.setQueryData<BotPlacesPages>(
      botConnectorQueryKeys.places(
        viewer,
        bot,
        { provider, installKey },
        "all",
      ),
      (all) =>
        all && {
          ...all,
          pages: all.pages.map((page) => withRow(page, saved)),
        },
    );
    return saved;
  } finally {
    // The service's own row names the places the bot hears everything in, and
    // a save that was refused or lost its answer may have left another level.
    void refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf(viewer, bot),
    );
  }
}

/** `PUT /api/connector-bindings/places`: what the bot hears in `row`. */
export function useBotPlaceLevelSave(
  bot: ConnectorBotKey,
  provider: PlacesProvider,
  installKey: string | null,
  row: ConnectorPlaceRow,
): UseMutationResult<ConnectorPlaceRow, Error, PlaceLevel> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    ConnectorPlaceRow,
    Error,
    PlaceLevel,
    PressedLevel
  >(() => ({ queryClient, viewer, bot, provider, installKey, row }), {
    mutationKey: botConnectorMutationKeys.savePlaceLevel(
      viewer,
      bot,
      provider,
      row,
    ),
    mutationFn: saveLevel,
  });
}

export interface ServicePause {
  readonly paused: boolean;
  readonly pending: boolean;
  readonly failed: boolean;
  /** Null for a viewer who cannot change listening levels. */
  readonly toggle: (() => void) | null;
}

/** One write across all of a bot's installations of this service. */
export function useBotServicePause(
  bot: ConnectorBotKey,
  provider: PlacesProvider,
  page: ConnectorPlacesResponse | null | undefined,
  locked: boolean,
): ServicePause | null {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const mutationKey = botConnectorMutationKeys.pauseService(
    viewer,
    bot,
    provider,
  );
  const pending = useIsMutatingOf({ mutationKey }) > 0;
  const editable =
    viewer.ready &&
    !locked &&
    page?.paused !== undefined &&
    page.canEdit !== false;
  const canWrite = useLiveFlag(editable);
  const save = usePressCapturedMutation<
    void,
    Error,
    boolean,
    BotConnectorViewer
  >(() => viewer, {
    mutationKey,
    mutationFn: async (paused, origin) => {
      if (!canWrite())
        throw new BotConnectorSettingsError({ kind: "forbidden" });
      const prefix = botConnectorQueryKeys.servicePlaces(origin, bot, provider);
      // Scope includes the exact client instance, even across sign-ins.
      const filters = {
        predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
          prefix.every((part, index) => part === queryKey[index]),
      };
      try {
        const saved = await sendBotConnectorRead(origin, {
          op: "places.pause",
          write: { ...bot, provider, paused },
        });
        // A Discord bot can have a separate list for each server.
        await queryClient.cancelQueries(filters);
        queryClient.setQueriesData<
          ConnectorPlacesResponse | BotPlacesPages | null
        >(filters, (data) => {
          if (!data) return data;
          const update = (
            current: ConnectorPlacesResponse,
          ): ConnectorPlacesResponse =>
            current.paused === undefined
              ? current
              : { ...current, paused: saved.paused };
          return "pages" in data
            ? { ...data, pages: data.pages.map(update) }
            : update(data);
        });
      } finally {
        // A lost reply can still mean the service saved the change.
        void refreshBotConnectorReads(queryClient, filters);
      }
    },
  });
  if (page?.paused === undefined) return null;
  const paused = page.paused !== null;
  return {
    paused,
    pending,
    failed: editable && !pending && save.isError && save.variables !== paused,
    toggle: editable
      ? () => {
          if (canWrite() && queryClient.isMutating({ mutationKey }) === 0)
            save.mutate(!paused);
        }
      : null,
  };
}
