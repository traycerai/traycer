import { queryOptions, useQuery } from "@tanstack/react-query";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type ConnectorUsageRead = ConnectorUsageResponse | "loading" | undefined;

export interface ConnectorUsageReads {
  readonly usage: ConnectorUsageRead;
  /** What the last read answered: `usage`, or what stood before a reread. */
  readonly lastUsage: ConnectorUsageResponse | undefined;
}

export function useConnectorUsageQuery(
  environmentId: string | null,
  servicesFetching: boolean,
): ConnectorUsageRead {
  return useConnectorUsageReads(environmentId, servicesFetching).usage;
}

export function useConnectorUsageReads(
  environmentId: string | null,
  servicesFetching: boolean,
): ConnectorUsageReads {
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
  if (!viewer.ready) return { usage: undefined, lastUsage: undefined };
  const lastUsage =
    environmentId === null || query.isPlaceholderData ? undefined : query.data;
  if (servicesFetching || query.isFetching)
    return { usage: "loading", lastUsage };
  return {
    usage:
      query.isSuccess && query.fetchStatus === "idle" ? lastUsage : undefined,
    lastUsage,
  };
}
