import { use, useEffect, useRef } from "react";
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
import { RunnerHostContext } from "@/providers/runner-host-context";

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

/** What the server answers of a bot's channels, as every reader holds it. */
export interface BotChannelsRead {
  readonly channels: ReadonlyArray<BotChannel>;
  /** The server takes this person's changes, as far as it has said. */
  readonly mayChange: boolean;
}

function botChannelsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  telegramPressed: boolean,
) {
  const { userId } = viewer;
  return queryOptions<BotChannelsRead>({
    queryKey: botConnectorQueryKeys.channels(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () => {
      const { channels, mayChange } = await sendBotConnectorRead(viewer, {
        op: "channels.list",
        bot,
      });
      return { channels, mayChange: mayChange ?? true };
    },
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    staleTime: (query) =>
      awaitsTelegram(query.state.data?.channels) ? 0 : 60 * 1_000,
    // Telegram's Connect is confirmed in Telegram, outside this window: keep
    // polling while the person is in Telegram or on their phone, and read
    // again when the window or mobile shell comes back.
    refetchOnWindowFocus: (query) =>
      awaitsTelegram(query.state.data?.channels) ? "always" : false,
    refetchInterval: (query) =>
      telegramPressed && awaitsTelegram(query.state.data?.channels)
        ? TELEGRAM_CLAIM_POLL_MS
        : false,
    refetchIntervalInBackground: true,
  });
}

function channelsOf({ channels }: BotChannelsRead): ReadonlyArray<BotChannel> {
  return channels;
}

/**
 * Whether the server takes this person's changes to the bot's channels. It
 * reads nothing itself: `useBotChannelsQuery` does, and until that answers,
 * or where the server doesn't say, this is true.
 */
export function useMayChangeBotChannels(bot: ConnectorBotKey): boolean {
  const { data } = useQuery({
    ...botChannelsQueryOptions(useBotConnectorViewer(), bot, false),
    enabled: false,
    select: ({ mayChange }) => mayChange,
  });
  return data ?? true;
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
  const viewer = useBotConnectorViewer();
  const runner = use(RunnerHostContext);
  const result = useQuery({
    ...botChannelsQueryOptions(viewer, bot, telegramPressed),
    select: channelsOf,
  });
  const waiting = viewer.ready && awaitsTelegram(result.data);
  const { refetch } = result;

  useEffect(() => {
    if (!waiting) return;
    const refresh = (): void => {
      void refetch();
    };
    window.addEventListener("focus", refresh);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) refresh();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", refresh);
    };
  }, [waiting, runner, refetch]);

  const identity = `${viewer.userId ?? ""}:${bot.taskId}:${bot.botOwnerKey}:${bot.botChatId}`;
  const activeClaim = useRef<{
    readonly client: BotConnectorViewer["client"];
    readonly identity: string;
  } | null>(null);
  useEffect(() => {
    if (telegramPressed && waiting) {
      activeClaim.current = { client: viewer.client, identity };
      return;
    }
    const prior = activeClaim.current;
    activeClaim.current = null;
    if (
      !telegramPressed &&
      waiting &&
      prior !== null &&
      prior.client === viewer.client &&
      prior.identity === identity
    ) {
      void refetch();
    }
  }, [telegramPressed, waiting, viewer.client, identity, refetch]);

  return result;
}
