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
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

const UNKEYED_BOT: ConnectorBotKey = {
  taskId: "unkeyed",
  botOwnerKey: "unkeyed",
  botChatId: "unkeyed",
};

function botBindingsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  return queryOptions<ReadonlyArray<ConnectorBindingRead>>({
    queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "bindings.list", bot }))
        .bindings,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * The bot's whole binding list, under the key Channels shares. A view filters
 * with its own `select`; this one keeps every row.
 */
export function useBotConnectorBindings(
  bot: ConnectorBotKey | null,
): UseQueryResult<ReadonlyArray<ConnectorBindingRead>> {
  const keyed = bot ?? UNKEYED_BOT;
  return useQuery(
    botBindingsQueryOptions(
      useBotConnectorViewer(),
      keyed,
      bot !== null && isBotKey(bot),
    ),
  );
}
