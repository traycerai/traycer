import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBindingRead,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function botBindingsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { client, userId } = viewer;
  return queryOptions<ReadonlyArray<ConnectorBindingRead>>({
    queryKey: botConnectorQueryKeys.bindings(client, userId, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorCall(client, { op: "bindings.list", bot }, null))
        .bindings,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * The bot's Slack channel bindings on one install. The query holds the bot's
 * whole binding list under the key Triggers shares, so a write on either
 * section refreshes both; this view selects only its own install's rows.
 */
export function useSlackChannelBindingsQuery(
  bot: ConnectorBotKey,
  installKey: string | null,
): UseQueryResult<ReadonlyArray<ConnectorBindingRead>> {
  return useQuery({
    ...botBindingsQueryOptions(
      useBotConnectorViewer(),
      bot,
      installKey !== null,
    ),
    select: (bindings) =>
      bindings.filter(
        (binding) =>
          binding.provider === "slack" && binding.installKey === installKey,
      ),
  });
}
