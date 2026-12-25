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
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  return queryOptions<ReadonlyArray<BotChannel>>({
    queryKey: botConnectorQueryKeys.channels(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "channels.list", bot }))
        .channels,
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    staleTime: 60 * 1_000,
    refetchOnWindowFocus: false,
  });
}

/**
 * `GET /api/connector-bindings/channels`: the chat platforms the server
 * offers this bot, at most one entry each. An empty list means none is
 * offered; the server answers an outage as one, never as a guessed state.
 */
export function useBotChannelsQuery(
  bot: ConnectorBotKey,
): UseQueryResult<ReadonlyArray<BotChannel>> {
  return useQuery(botChannelsQueryOptions(useBotConnectorViewer(), bot));
}
