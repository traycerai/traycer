import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotKey,
  ConnectorCountsQuery,
  ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  isBotConnectorNotFound,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Which scopes of one install to count, and what of them. */
export type ConnectorCountsAsked = Omit<
  ConnectorCountsQuery,
  keyof ConnectorBotKey
>;

/** The server keeps an answer this long too. */
const COUNTS_STALE_MS = 5 * 60_000;

/**
 * How much a service saw in each scope, in the order asked. A number is null
 * where it isn't known. An older server has no counts, which reads the same.
 */
export function useConnectorCounts(
  bot: ConnectorBotKey,
  asked: ConnectorCountsAsked,
  enabled: boolean,
): UseQueryResult<readonly ConnectorScopeCounts[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly ConnectorScopeCounts[]>({
      queryKey: botConnectorQueryKeys.counts(viewer, bot, asked),
      meta: signInReadMeta(viewer.userId, null),
      enabled: enabled && viewer.ready && asked.scopeKeys.length > 0,
      retry: retryBotConnectorRead,
      staleTime: COUNTS_STALE_MS,
      queryFn: async () => {
        try {
          const { counts } = await sendBotConnectorRead(viewer, {
            op: "counts.list",
            query: { ...bot, ...asked },
          });
          return counts;
        } catch (error) {
          if (isBotConnectorNotFound(error)) return [];
          throw error;
        }
      },
    }),
  );
}
