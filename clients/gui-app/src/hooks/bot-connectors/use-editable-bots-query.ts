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

/** `GET /api/connector-bindings/bots`: the environment's bots this person may change. */
export function useEditableBotsQuery(
  environmentId: string,
  enabled: boolean,
): UseQueryResult<readonly ConnectorEditableBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly ConnectorEditableBot[]>({
      queryKey: botConnectorQueryKeys.editableBots(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (
          await sendBotConnectorRead(viewer, {
            op: "bots.list",
            query: { environmentId },
          })
        ).bots,
      enabled: viewer.ready && enabled,
      retry: retryBotConnectorRead,
      // Bots are made and renamed elsewhere.
      staleTime: 0,
    }),
  );
}
