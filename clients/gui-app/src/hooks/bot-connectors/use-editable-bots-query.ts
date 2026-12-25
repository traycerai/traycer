import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** The bots of an environment this person may change. */
export function useEditableBots(
  environmentId: string,
): UseQueryResult<readonly ConnectorEditableBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly ConnectorEditableBot[]>({
      queryKey: botConnectorQueryKeys.editableBots(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 0,
      queryFn: async () => {
        const { bots } = await sendBotConnectorRead(viewer, {
          op: "bots.list",
          query: { environmentId },
        });
        return bots;
      },
    }),
  );
}
