import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  BotChannel,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** What the server answers of a bot's channels, as every reader holds it. */
export interface BotChannelsRead {
  readonly channels: ReadonlyArray<BotChannel>;
  /** The server takes this person's changes, as far as it has said. */
  readonly mayChange: boolean;
}

function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  return queryOptions<BotChannelsRead>({
    queryKey: botConnectorQueryKeys.channels(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () => {
      const { channels, mayChange } = await sendBotConnectorRead(viewer, {
        op: "channels.list",
        bot,
      });
      return { channels, mayChange: mayChange ?? true };
    },
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    // Someone else may connect or remove a service meanwhile.
    staleTime: 0,
  });
}

function channelsOf({ channels }: BotChannelsRead): ReadonlyArray<BotChannel> {
  return channels;
}

/**
 * Whether the server takes this person's changes to the bot's channels. It
 * reads nothing itself: `useBotChannelsQuery` does, and until that answers,
 * or where the server doesn't say, this is true.
 */
export function useMayChangeBotChannels(bot: ConnectorBotKey): boolean {
  const { data } = useQuery({
    ...botChannelsQueryOptions(useBotConnectorViewer(), bot),
    enabled: false,
    select: ({ mayChange }) => mayChange,
  });
  return data ?? true;
}

/**
 * `GET /api/connector-bindings/channels`: the chat platforms the server
 * offers this bot, at most one entry each. An empty list means none is
 * offered; the server answers an outage as one, never as a guessed state.
 */
export function useBotChannelsQuery(
  bot: ConnectorBotKey,
): UseQueryResult<ReadonlyArray<BotChannel>> {
  const viewer = useBotConnectorViewer();
  const query = useQuery({
    ...botChannelsQueryOptions(viewer, bot),
    select: channelsOf,
  });
  useReadOnReturn(query.refetch, viewer.ready);
  return query;
}
