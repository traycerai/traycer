import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  chatServicesEntryOf,
  type ChatServicesOfBot,
} from "@traycer/protocol/environment/connector-chat-services";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { PAUSED_POLL_MS } from "@/hooks/bot-connectors/use-bot-chat-services";
import { mergeServices } from "@/hooks/bot-connectors/service-unread";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/**
 * `GET /api/connector-bindings/chat-services` for a whole task: what the chat
 * services say of each of its bots the person can see. Null: this server has
 * no such answer. A service changes these facts and nothing tells the app, so
 * it reads again when the person comes back to the window, and each minute
 * while a service holds messages back, to hear that it has stopped.
 */
export function useTaskChatServicesQuery(
  taskId: string,
): UseQueryResult<ReadonlyArray<ChatServicesOfBot> | null> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<ReadonlyArray<ChatServicesOfBot> | null>({
      queryKey: botConnectorQueryKeys.taskChatServices(viewer, taskId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async ({ client, queryKey }) => {
        const { bots } = await sendBotConnectorRead(viewer, {
          op: "chat-services.task",
          taskId,
        });
        if (bots === null) return null;
        const previous = client.getQueryData<
          readonly ChatServicesOfBot[] | null
        >(queryKey);
        return bots.map((bot) => {
          if (!bot.failed?.length) return bot;
          const old = chatServicesEntryOf(previous ?? [], { ...bot, taskId });
          return {
            ...bot,
            services: mergeServices(bot, bot.services, old?.services),
          };
        });
      },
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 60 * 1_000,
      refetchOnWindowFocus: true,
      refetchInterval: ({ state: { data } }) =>
        data?.some(({ services }) =>
          services.some(({ pausedSince }) => pausedSince !== null),
        )
          ? PAUSED_POLL_MS
          : false,
    }),
  );
}
