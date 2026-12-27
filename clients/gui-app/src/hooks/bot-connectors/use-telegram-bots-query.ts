import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { TelegramBotsResponse } from "@traycer/protocol/environment/connector-telegram";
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
