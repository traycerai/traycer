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
import { mergeServices } from "@/hooks/bot-connectors/service-unread";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export function botTriggerDescriptorsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { userId } = viewer;
  return queryOptions<ConnectorTriggerDescriptors>({
    queryKey: botConnectorQueryKeys.descriptors(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async ({ client, queryKey }) => {
      const { descriptors } = await sendBotConnectorRead(viewer, {
        op: "descriptors.list",
        bot,
      });
      const previous =
        client.getQueryData<ConnectorTriggerDescriptors>(queryKey);
      return {
        ...descriptors,
        providers: mergeServices(
          descriptors,
          descriptors.providers,
          previous?.providers,
        ),
      };
    },
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * `GET /api/connector-bindings/descriptors`: each provider the deployment
 * serves, with its binding definition and the installs a new binding of
 * this bot may use, for the environment the server resolves from the bot.
 * A failed provider keeps its last known installs for display only.
 */
export function useBotTriggerDescriptorsQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ConnectorTriggerDescriptors> {
  return useQuery(
    botTriggerDescriptorsQueryOptions(useBotConnectorViewer(), bot, enabled),
  );
}
