import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import {
  botConnectorRefusal,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** The bots of an environment this person may change. An older server has no list, which reads as empty. */
export function useEditableBots(
  environmentId: string,
  enabled: boolean,
): UseQueryResult<readonly ConnectorEditableBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly ConnectorEditableBot[]>({
      queryKey: botConnectorQueryKeys.editableBots(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      enabled: enabled && viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 0,
      queryFn: async () => {
        try {
          const { bots } = await sendBotConnectorRead(viewer, {
            op: "bots.list",
            query: { environmentId },
          });
          return bots;
        } catch (error) {
          if (botConnectorRefusal(error) === "not_found") return [];
          throw error;
        }
      },
    }),
  );
}
