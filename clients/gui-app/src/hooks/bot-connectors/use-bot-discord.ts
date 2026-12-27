import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  DiscordBotAdd,
  DiscordBotAddResponse,
  DiscordBotRemove,
  DiscordServersQuery,
  DiscordServersResponse,
} from "@traycer/protocol/environment/connector-discord-bots";
import {
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  useReadOnFocus,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendRecordedPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
  isDiscordServersRead,
} from "@/lib/query-keys";

const STALE_MS = 60_000;
/** Discord's answer to an add or a removal is seconds away. */
const MOVING_POLL_MS = 3_000;
/** Traycer notices once a minute that Discord is back. */
const RECONNECTING_POLL_MS = 60_000;
/** A server's admin gets to it when they get to it. */
const ADMIN_POLL_MS = 15 * 60_000;

/** Null: this server puts no bots into Discord servers. */
export type DiscordRead = DiscordServersResponse | null;

/** The bot's live servers in Discord's order, with their own names and channels. */
export function discordMemberships(read: DiscordRead | undefined) {
  return (read?.servers ?? []).flatMap(
    ({ bots, openUrl, serverId, install }) => {
      const live = bots.find(({ state }) => state === "live");
      return live === undefined
        ? []
        : [
            {
              serverId,
              name: live.name,
              url: openUrl,
              installKey: install.installKey,
            },
          ];
    },
  );
}

/** How soon Discord or somebody there can change what was read. */
function pollMs(read: DiscordRead | undefined): number | null {
  if (!read) return null;
  const bots = read.servers.flatMap((server) => server.bots);
  const moving = bots.some(
    ({ state, refusal }) =>
      state === "removing" || (state === "adding" && refusal === null),
  );
  if (moving) return MOVING_POLL_MS;
  if (read.servers.some((server) => server.reconnectingSince !== null))
    return RECONNECTING_POLL_MS;
  return read.waiting.length > 0 ? ADMIN_POLL_MS : null;
}

async function readDiscord(
  viewer: BotConnectorViewer,
  query: DiscordServersQuery,
): Promise<DiscordRead> {
  return (await sendBotConnectorRead(viewer, { op: "discord.servers", query }))
    .discord;
}

type DiscordReadOptions = UseQueryOptions<DiscordRead>;

/**
 * Much of it changes outside the app: an admin approves, or somebody at Discord
 * takes a role or Traycer away. So every return to the window reads again.
 */
const FOLLOWS_DISCORD: Pick<
  DiscordReadOptions,
  "retry" | "staleTime" | "refetchOnWindowFocus" | "refetchInterval"
> = {
  retry: retryBotConnectorRead,
  staleTime: STALE_MS,
  refetchOnWindowFocus: ({ state }) => (state.data === null ? false : "always"),
  refetchInterval: ({ state }) => pollMs(state.data) ?? false,
};

function botDiscordOptions(viewer: BotConnectorViewer, bot: ConnectorBotKey) {
  return queryOptions<DiscordRead>({
    queryKey: botConnectorQueryKeys.discord(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: () => readDiscord(viewer, bot),
    enabled: viewer.ready,
  });
}

/** A closed card shares the server list without polling or rereading on scroll. */
export function useBotDiscordHistoryQuery(
  bot: ConnectorBotKey,
): UseQueryResult<DiscordRead> {
  const viewer = useBotConnectorViewer();
  return useQuery({
    ...botDiscordOptions(viewer, bot),
    retry: retryBotConnectorRead,
    staleTime: Infinity,
    retryOnMount: false,
  });
}

/** The Discord servers of the bot's environment, with this bot only. */
export function useBotDiscordQuery(
  bot: ConnectorBotKey,
): UseQueryResult<DiscordRead> {
  const viewer = useBotConnectorViewer();
  const query = useQuery({
    ...botDiscordOptions(viewer, bot),
    ...FOLLOWS_DISCORD,
  });
  useReadOnFocus(query, query.data !== null);
  return query;
}

/** Check the current membership even if the answer changed between render and Confirm. */
export function useMayRemoveDiscordBot(
  bot: ConnectorBotKey,
): (id: string) => boolean {
  const client = useQueryClient();
  const key = botConnectorQueryKeys.discord(useBotConnectorViewer(), bot);
  return (id) => {
    const read = client.getQueryState<DiscordRead>(key);
    return (
      read?.status === "success" &&
      read.fetchStatus === "idle" &&
      read.data?.servers.some((server) =>
        server.bots.some((member) => member.id === id && member.canEdit),
      ) === true
    );
  };
}

/** An environment's Discord servers, with every bot the person may see. */
export function useDiscordServersQuery(
  environmentId: string | null,
  choosingServer: boolean,
): UseQueryResult<DiscordRead> {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    queryOptions<DiscordRead>({
      queryKey: botConnectorQueryKeys.discordServers(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () =>
        environmentId === null ? null : readDiscord(viewer, { environmentId }),
      enabled: viewer.ready && environmentId !== null,
      ...FOLLOWS_DISCORD,
      ...(choosingServer && { refetchInterval: MOVING_POLL_MS }),
    }),
  );
  useReadOnFocus(query, query.data !== null);
  return query;
}

interface PressedDiscord {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
}

/** Asks all the bot's reads again, and settles with those of its servers. */
function refreshAfter(
  { queryClient, viewer }: PressedDiscord,
  bot: ConnectorBotKey,
): Promise<void> {
  const refresh = (servers: boolean): Promise<void> =>
    refreshBotConnectorReads(queryClient, {
      predicate: ({ queryKey }) =>
        isBotConnectorRead(queryKey, viewer, bot) &&
        isDiscordServersRead(queryKey) === servers,
    });
  void refresh(false);
  return refresh(true);
}

function botOf(write: ConnectorBotKey): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = write;
  return { taskId, botOwnerKey, botChatId };
}

/** An add, with the look its picture is drawn from if its task is not open. */
interface DiscordAddCall {
  readonly write: DiscordBotAdd;
  readonly listed: ChatAppearance | null | undefined;
}

/**
 * `POST add`, after the bot's picture, so its first post carries it. Settles
 * once the lists show the bot in its server.
 */
export function useDiscordAdd(
  environmentId: string | null,
): UseMutationResult<DiscordBotAddResponse, Error, DiscordAddCall> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    DiscordBotAddResponse,
    Error,
    DiscordAddCall,
    PressedDiscord
  >(() => ({ queryClient, viewer }), {
    mutationKey: botConnectorMutationKeys.writeDiscord(viewer, environmentId),
    mutationFn: async ({ write, listed }, pressed) => {
      const refresh = (): Promise<void> => refreshAfter(pressed, botOf(write));
      await sendRecordedPicture({
        viewer: pressed.viewer,
        bot: botOf(write),
        listedLook: listed,
        wanted: () => true,
      });
      const added = await sendBotConnectorRead(pressed.viewer, {
        op: "discord.add",
        write,
      }).then(
        (answer) => answer.added,
        async (error: unknown) => {
          // A lost answer may have added the bot all the same.
          await refresh();
          throw error;
        },
      );
      const refreshed = refresh();
      // Discord's page opens without waiting for the list.
      if (added.kind !== "install_needed") await refreshed;
      return added;
    },
  });
}

/** `POST remove`: out of one server, or the end of a wait. */
export function useDiscordRemove(
  environmentId: string | null,
): UseMutationResult<void, Error, DiscordBotRemove> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    void,
    Error,
    DiscordBotRemove,
    PressedDiscord
  >(() => ({ queryClient, viewer }), {
    mutationKey: botConnectorMutationKeys.writeDiscord(viewer, environmentId),
    mutationFn: async (write, pressed) => {
      const sent = sendBotConnectorRead(pressed.viewer, {
        op: "discord.remove",
        write,
      });
      // A lost answer may have removed the bot all the same.
      await sent.catch(() => undefined);
      await refreshAfter(pressed, botOf(write));
      await sent;
    },
  });
}
