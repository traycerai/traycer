import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotKey,
  ConnectorReceivedEvent,
  ConnectorReceivedQuery,
  ConnectorReceivedResponse,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** The connection that sent it. */
export type ConnectorReceivedFrom = Pick<
  ConnectorReceivedQuery,
  "environmentId" | "provider" | "installKey"
>;

/** Cleared deliveries leave empty pages; walk past this many in one read. */
const EMPTY_PAGE_LIMIT = 10;

/**
 * What one connection sent a bot, newest first, a page at a time. It reads
 * whenever it is mounted, so a caller mounts it only while its list is shown.
 */
export function useConnectorReceived(
  bot: ConnectorBotKey,
  from: ConnectorReceivedFrom,
): UseInfiniteQueryResult<readonly ConnectorReceivedEvent[]> {
  const viewer = useBotConnectorViewer();
  return useInfiniteQuery(
    infiniteQueryOptions<
      ConnectorReceivedResponse,
      Error,
      readonly ConnectorReceivedEvent[],
      readonly unknown[],
      string | null
    >({
      queryKey: botConnectorQueryKeys.received(viewer, bot, from),
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      // The next opening asks again: more may have come.
      gcTime: 0,
      initialPageParam: null,
      queryFn: async ({ pageParam, signal }) => {
        const read = async (before: string | null) => {
          const { page } = await sendBotConnectorRead(viewer, {
            op: "received.list",
            query: {
              ...bot,
              ...from,
              ...(before === null ? {} : { before }),
            },
          });
          return page;
        };
        let page = await read(pageParam);
        for (
          let step = 1;
          step < EMPTY_PAGE_LIMIT &&
          page.received.length === 0 &&
          page.next !== null &&
          !signal.aborted;
          step += 1
        )
          page = await read(page.next);
        return page;
      },
      getNextPageParam: ({ next }) => next,
      select: ({ pages }: InfiniteData<ConnectorReceivedResponse>) =>
        pages.flatMap(({ received }) => received),
    }),
  );
}
