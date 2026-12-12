import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotKey,
  SlackBotChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  const { client, userId } = viewer;
  return queryOptions<ReadonlyArray<SlackBotChannel>>({
    queryKey: botConnectorQueryKeys.channels(client, userId, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorCall(client, { op: "channels.list", bot }, null))
        .channels,
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * `GET /api/connector-bindings/channels`: the conversational services the
 * server offers this bot. An empty list means none is offered; the server
 * answers an outage as one, never as a guessed state.
 */
export function useBotChannelsQuery(
  bot: ConnectorBotKey,
): UseQueryResult<ReadonlyArray<SlackBotChannel>> {
  return useQuery(botChannelsQueryOptions(useBotConnectorViewer(), bot));
}
