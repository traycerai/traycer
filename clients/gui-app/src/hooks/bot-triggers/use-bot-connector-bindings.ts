import type { BotConnectorSettingsAnswer } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Keys the read a bot without an owner never sends. */
export const UNKEYED_BOT: ConnectorBotKey = {
  taskId: "unkeyed",
  botOwnerKey: "unkeyed",
  botChatId: "unkeyed",
};

export type BotBindingsList = Extract<
  BotConnectorSettingsAnswer,
  { op: "bindings.list" }
>;

export function botBindingsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  return queryOptions<BotBindingsList>({
    queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: () => sendBotConnectorRead(viewer, { op: "bindings.list", bot }),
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
): UseQueryResult<BotBindingsList> {
  const keyed = bot ?? UNKEYED_BOT;
  return useQuery(
    botBindingsQueryOptions(
      useBotConnectorViewer(),
      keyed,
      bot !== null && isBotKey(bot),
    ),
  );
}
