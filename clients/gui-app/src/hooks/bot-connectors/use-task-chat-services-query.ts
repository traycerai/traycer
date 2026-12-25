import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ChatServicesOfBot } from "@traycer/protocol/environment/connector-chat-services";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { PAUSED_POLL_MS } from "@/hooks/bot-connectors/use-bot-chat-services";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/**
 * `GET /api/connector-bindings/chat-services` for a whole task: what the chat
 * services say of each of its bots the person can see. Null: this server has
 * no such answer. A service changes these facts and nothing tells the app, so
 * it reads again when the person comes back to the window, and each minute
 * while a service holds messages back, to hear that it has stopped. Asks
 * nothing while no task is named.
 */
export function useTaskChatServicesQuery(
  taskId: string | null,
): UseQueryResult<ReadonlyArray<ChatServicesOfBot> | null> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<ReadonlyArray<ChatServicesOfBot> | null>({
      queryKey: botConnectorQueryKeys.taskChatServices(viewer, taskId ?? ""),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () => {
        if (taskId === null) throw new Error("No task");
        const { bots } = await sendBotConnectorRead(viewer, {
          op: "chat-services.task",
          taskId,
        });
        return bots;
      },
      enabled: viewer.ready && taskId !== null,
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
