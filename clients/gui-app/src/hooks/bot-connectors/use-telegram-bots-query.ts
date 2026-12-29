import { useState } from "react";
import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotActivity } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramBotsResponse } from "@traycer/protocol/environment/connector-telegram";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import {
  botConnectorRefusal,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

const WAITING_POLL_MS = 3_000;

/**
 * An environment's bots in Telegram: how many are there, which wait for a
 * press of Create, and which of this person's are there. The press happens in
 * Telegram, so a waiting bot is asked about again until it is there.
 */
export function useTelegramBotsQuery(
  environmentId: string | null,
): UseQueryResult<TelegramBotsResponse> {
  const viewer = useBotConnectorViewer();
  const enabled = viewer.ready && environmentId !== null;
  const query = useQuery(
    queryOptions<TelegramBotsResponse>({
      queryKey: botConnectorQueryKeys.telegramBots(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      enabled,
      retry: retryBotConnectorRead,
      staleTime: 0,
      refetchInterval: (current) =>
        (current.state.data?.waiting.length ?? 0) > 0 ? WAITING_POLL_MS : false,
      refetchIntervalInBackground: true,
      queryFn: async () => {
        if (environmentId === null) throw new Error("No environment");
        const { telegram } = await sendBotConnectorRead(viewer, {
          op: "bots.telegram",
          environmentId,
          activity: false,
        });
        return telegram;
      },
    }),
  );
  useReadOnReturn(
    query.refetch,
    enabled &&
      !(query.isError && botConnectorRefusal(query.error) === "not_found"),
  );
  return query;
}

function activityByBot({
  taken,
}: TelegramBotsResponse): ReadonlyMap<string, ConnectorBotActivity> {
  return new Map(
    taken.flatMap((bot) =>
      bot.activity === undefined ? [] : [[usageBotKey(bot), bot.activity]],
    ),
  );
}

/**
 * When these bots were last active in Telegram. Apart from the list, which is
 * read every few seconds while a bot waits: this goes through each bot's
 * history. Bots that leave need no new read, and one that comes back does. A
 * failed read leaves no times, since bots are removed by them.
 */
export function useTelegramActivityQuery(
  environmentId: string,
  inTelegram: readonly ConnectorBotKey[] | undefined,
): ReadonlyMap<string, ConnectorBotActivity> | undefined {
  const viewer = useBotConnectorViewer();
  const bots = (inTelegram ?? []).map(usageBotKey);
  const [covered, setCovered] = useState({ bots, turn: 0 });
  const came = bots.some((bot) => !covered.bots.includes(bot));
  if (came || bots.length < covered.bots.length)
    setCovered({ bots, turn: covered.turn + (came ? 1 : 0) });
  const enabled = viewer.ready && bots.length > 0;
  const { data, isError, refetch } = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.telegramActivity(
        viewer,
        environmentId,
        covered.turn,
      ),
      meta: signInReadMeta(viewer.userId, null),
      enabled,
      retry: false,
      staleTime: 0,
      // Opened again, the row reads again, and never joins a read from before:
      // a bot may have left, come back and been active since.
      gcTime: 0,
      queryFn: async ({ signal }) => {
        const { telegram } = await sendBotConnectorRead(viewer, {
          op: "bots.telegram",
          environmentId,
          activity: true,
        });
        signal.throwIfAborted();
        return telegram;
      },
      select: activityByBot,
    }),
  );
  useReadOnReturn(refetch, enabled);
  return isError ? undefined : data;
}
