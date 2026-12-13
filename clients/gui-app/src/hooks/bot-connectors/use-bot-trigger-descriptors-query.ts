import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botTriggerDescriptorsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { userId } = viewer;
  return queryOptions<ConnectorTriggerDescriptors>({
    queryKey: botConnectorQueryKeys.descriptors(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "descriptors.list", bot }))
        .descriptors,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * `GET /api/connector-bindings/descriptors`: each provider the deployment
 * serves, with its binding definition and the installs a new binding of
 * this bot may use, for the environment the server resolves from the bot.
 * A provider the answer leaves out is not offered; one listed with no
 * installs is offered with none connected. An install set the server
 * cannot prove fails the read; it is never answered as empty. A server that
 * serves no such route answers `not_found`.
 */
export function useBotTriggerDescriptorsQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ConnectorTriggerDescriptors> {
  return useQuery(
    botTriggerDescriptorsQueryOptions(useBotConnectorViewer(), bot, enabled),
  );
}
