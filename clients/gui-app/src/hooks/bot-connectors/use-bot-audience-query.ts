import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotAudienceResponse } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botAudienceQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { client, userId } = viewer;
  return queryOptions<ConnectorBotAudienceResponse>({
    queryKey: botConnectorQueryKeys.audience(client, userId, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorCall(client, { op: "audience.get", bot }, null))
        .audience,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/** `GET /api/connector-bindings/audience`: who may start the bot, and the version read. */
export function useBotAudienceQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ConnectorBotAudienceResponse> {
  return useQuery(
    botAudienceQueryOptions(useBotConnectorViewer(), bot, enabled),
  );
}
