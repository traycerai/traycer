import { queryOptions, useQuery } from "@tanstack/react-query";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  BotConnectorSettingsError,
  botConnectorRefusal,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type ConnectorUsageRead = ConnectorUsageResponse | "loading" | undefined;

export function useConnectorUsageQuery(
  environmentId: string | null,
  servicesFetching: boolean,
  part: "github" | "others",
): ConnectorUsageRead | null {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.usagePart(viewer, environmentId, part),
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready && environmentId !== null,
      retry: false,
      staleTime: 0,
      queryFn: async () => {
        if (environmentId === null) throw new Error("No environment");
        try {
          const { usage } = await sendBotConnectorRead(viewer, {
            op: "usage.list",
            environmentId,
            part,
          });
          if (usage.environmentId !== environmentId)
            throw new Error("Wrong environment");
          return usage;
        } catch (error) {
          if (botConnectorRefusal(error) !== null) return null;
          throw error;
        }
      },
    }),
  );
  if (!viewer.ready) return undefined;
  // A refusal stands through rereads and outages. Keep a 401 as an error
  // so a change of sign-in asks again.
  if (
    query.data === null ||
    (query.error instanceof BotConnectorSettingsError &&
      query.error.failure.kind === "unauthorized")
  )
    return null;
  if (servicesFetching || query.isFetching) return "loading";
  if (environmentId === null) return undefined;
  return query.isSuccess &&
    query.fetchStatus === "idle" &&
    !query.isPlaceholderData
    ? query.data
    : undefined;
}

export function useConnectorPageUsage(
  environmentId: string | null,
  servicesFetching: boolean,
): {
  readonly others: ConnectorUsageRead;
  readonly github: ConnectorUsageRead;
  readonly refused: boolean;
} {
  const others = useConnectorUsageQuery(
    environmentId,
    servicesFetching,
    "others",
  );
  const github = useConnectorUsageQuery(
    environmentId,
    environmentId !== null && servicesFetching,
    "github",
  );
  return others === null || github === null
    ? { others: undefined, github: undefined, refused: true }
    : { others, github, refused: false };
}
