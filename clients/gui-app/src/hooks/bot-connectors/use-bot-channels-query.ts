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
    // Someone else may connect or remove a service meanwhile.
    staleTime: 0,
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
  const viewer = useBotConnectorViewer();
  const query = useQuery(botChannelsQueryOptions(viewer, bot));
  useReadOnReturn(query.refetch, viewer.ready);
  return query;
}
