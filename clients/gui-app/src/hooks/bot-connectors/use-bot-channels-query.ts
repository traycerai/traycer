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

/** How often the read is sent again while a pressed Telegram Connect waits. */
const TELEGRAM_CLAIM_POLL_MS = 3_000;

/** Telegram is offered but this bot has no Telegram bot yet. */
function awaitsTelegram(
  channels: ReadonlyArray<BotChannel> | undefined,
): boolean {
  return (channels ?? []).some(
    (channel) =>
      channel.provider === "telegram" && channel.state === "not_connected",
  );
}

function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  telegramPressed: boolean,
) {
  const { userId } = viewer;
  return queryOptions<ReadonlyArray<BotChannel>>({
    queryKey: botConnectorQueryKeys.channels(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "channels.list", bot }))
        .channels,
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    // Telegram's Connect is confirmed in Telegram, outside this window: the
    // read is sent again when the window comes back and, after a Connect
    // pressed here, every few seconds until Telegram reads connected.
    refetchOnWindowFocus: (query) =>
      awaitsTelegram(query.state.data) ? "always" : false,
    refetchInterval: (query) =>
      telegramPressed && awaitsTelegram(query.state.data)
        ? TELEGRAM_CLAIM_POLL_MS
        : false,
  });
}

/**
 * `GET /api/connector-bindings/channels`: the chat platforms the server
 * offers this bot, at most one entry each. An empty list means none is
 * offered; the server answers an outage as one, never as a guessed state.
 */
export function useBotChannelsQuery(
  bot: ConnectorBotKey,
  /** A Telegram Connect was pressed in this window for this bot. */
  telegramPressed: boolean,
): UseQueryResult<ReadonlyArray<BotChannel>> {
  return useQuery(
    botChannelsQueryOptions(useBotConnectorViewer(), bot, telegramPressed),
  );
}
