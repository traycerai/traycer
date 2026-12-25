import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramTicketResponse } from "@traycer/protocol/environment/connector-telegram";
import { sendRecordedPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import {
  botConnectorReadsOf,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** `GET /api/connector-bindings/telegram/ticket/:ticket`; a 404 once it ended. */
export function useTelegramTicketQuery(
  ticket: string,
): UseQueryResult<TelegramTicketResponse> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<TelegramTicketResponse>({
      queryKey: botConnectorQueryKeys.telegramTicket(viewer, ticket),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (await sendBotConnectorRead(viewer, { op: "telegram.ticket", ticket }))
          .choice,
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
}

/**
 * `POST /api/connector-bindings/channels/telegram/attach`: the bot the ticket's
 * Telegram bot is for. Answers the link to Start in Traycer's own Telegram bot.
 */
export function useTelegramAttachMutation(
  ticket: string,
): UseMutationResult<string, Error, ConnectorBotKey> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    string,
    Error,
    ConnectorBotKey,
    { readonly attach: () => Promise<string> }
  >(
    (bot) => ({
      attach: () =>
        sendRecordedPicture({
          viewer,
          bot,
          wanted: () => true,
          listedLook: undefined,
        })
          .then(() =>
            sendBotConnectorRead(viewer, {
              op: "telegram.attach",
              write: { ...bot, ticket },
            }),
          )
          .then(({ url }) => url)
          .finally(() => {
            void refreshBotConnectorReads(
              queryClient,
              botConnectorReadsOf(viewer, bot),
            );
          }),
    }),
    {
      mutationKey: botConnectorMutationKeys.attachTelegram(viewer, ticket),
      mutationFn: (_bot, pressed) => pressed.attach(),
    },
  );
}
