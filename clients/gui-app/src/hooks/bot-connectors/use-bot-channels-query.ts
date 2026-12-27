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
import { mergeServices } from "@/hooks/bot-connectors/service-unread";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** What the server answers of a bot's channels, as every reader holds it. */
export interface BotChannelsRead {
  readonly failed?: readonly string[] | undefined;
  readonly channels: ReadonlyArray<BotChannel>;
  /** The server takes this person's changes, as far as it has said. */
  readonly mayChange: boolean;
}

export function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  return queryOptions<BotChannelsRead>({
    queryKey: botConnectorQueryKeys.channels(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ client, queryKey }) => {
      const answer = await sendBotConnectorRead(viewer, {
        op: "channels.list",
        bot,
      });
      const previous = client.getQueryData<BotChannelsRead>(queryKey);
      return {
        failed: answer.failed,
        channels: mergeServices(answer, answer.channels, previous?.channels),
        mayChange: answer.mayChange ?? true,
      };
    },
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    // Someone else may connect or remove a service meanwhile.
    staleTime: 0,
  });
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
 * offers this bot and the ones it could not answer for.
 */
export function useBotChannelsQuery(
  bot: ConnectorBotKey,
): UseQueryResult<BotChannelsRead> {
  const viewer = useBotConnectorViewer();
  const query = useQuery(botChannelsQueryOptions(viewer, bot));
  useReadOnReturn(query.refetch, viewer.ready);
  return query;
}
