import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotPictureResponse } from "@traycer/protocol/environment/connector-bot-picture";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botPictureQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { userId } = viewer;
  return queryOptions<ConnectorBotPictureResponse>({
    queryKey: botConnectorQueryKeys.picture(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "picture.get", bot })).picture,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * `GET /api/connector-bindings/picture`: the picture the bot's settings
 * name, and the settings version a picture upload is made against.
 */
export function useBotPictureQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ConnectorBotPictureResponse> {
  return useQuery(
    botPictureQueryOptions(useBotConnectorViewer(), bot, enabled),
  );
}
