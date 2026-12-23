import { queryOptions, useQuery } from "@tanstack/react-query";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type ConnectorUsageRead = ConnectorUsageResponse | "loading" | undefined;

export function useConnectorUsageQuery(
  environmentId: string | null,
  servicesFetching: boolean,
): ConnectorUsageRead {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.usage(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready && environmentId !== null,
      retry: false,
      staleTime: 0,
      queryFn: async () => {
        if (environmentId === null) throw new Error("No environment");
        const { usage } = await sendBotConnectorRead(viewer, {
          op: "usage.list",
          environmentId,
        });
        if (usage.environmentId !== environmentId)
          throw new Error("Wrong environment");
        return usage;
      },
    }),
  );
  if (!viewer.ready) return undefined;
  if (servicesFetching || query.isFetching) return "loading";
  if (environmentId === null) return undefined;
  return query.isSuccess &&
    query.fetchStatus === "idle" &&
    !query.isPlaceholderData
    ? query.data
    : undefined;
}
