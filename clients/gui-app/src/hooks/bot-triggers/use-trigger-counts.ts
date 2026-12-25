import {
  queryOptions,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  CONNECTOR_COUNT_LIMIT,
  CONNECTOR_COUNT_SCOPES,
  type ConnectorBotKey,
  type ConnectorCountsQuery,
  type ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** The connection whose numbers are asked for, by the bot that asks. */
export type TriggerCountSource = {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
};

/** How long the server keeps a number itself. */
const COUNT_FRESH_MS = 5 * 60_000;

type CountsWant = ConnectorCountsQuery["want"];

type Batch = {
  readonly scopeKeys: string[];
  readonly answer: Promise<ReadonlyArray<ConnectorScopeCounts>>;
};

/** The requests still taking places, by who asks and for what. */
const openBatches = new Map<string, Batch>();

/** One place's numbers, asked together with every place asked for at once. */
async function readScopeCounts(
  viewer: BotConnectorViewer,
  { bot, provider, installKey }: TriggerCountSource,
  want: CountsWant,
  scopeKey: string,
): Promise<ConnectorScopeCounts | null> {
  const of = { provider, installKey, want };
  const id = hashAppQueryKey(
    botConnectorQueryKeys.counts(viewer, bot, { ...of, scopeKey: "" }),
  );
  let batch = openBatches.get(id);
  if (
    batch === undefined ||
    batch.scopeKeys.length === CONNECTOR_COUNT_SCOPES
  ) {
    const scopeKeys: string[] = [];
    const opened: Batch = {
      scopeKeys,
      answer: Promise.resolve().then(async () => {
        if (openBatches.get(id) === opened) openBatches.delete(id);
        const { counts } = await sendBotConnectorRead(viewer, {
          op: "counts.list",
          query: { ...bot, ...of, scopeKeys },
        });
        return counts;
      }),
    };
    openBatches.set(id, opened);
    batch = opened;
  }
  batch.scopeKeys.push(scopeKey);
  const counts = await batch.answer;
  return counts.find((row) => row.scopeKey === scopeKey) ?? null;
}

function known(
  counts: ConnectorScopeCounts | null | undefined,
  want: CountsWant,
): boolean {
  if (counts === null || counts === undefined) return false;
  switch (want) {
    case "week":
      return counts.week !== null;
    case "levels":
      return counts.byLevel !== null;
    case "open":
      return counts.open !== null;
  }
}

function combineCounts(
  results: ReadonlyArray<UseQueryResult<ConnectorScopeCounts | null>>,
): ReadonlyMap<string, ConnectorScopeCounts> {
  return new Map(
    results.flatMap(({ data }) =>
      data === undefined || data === null ? [] : [[data.scopeKey, data]],
    ),
  );
}

/**
 * How much a service saw in each of `scopeKeys`. A place whose numbers aren't
 * known, or not yet, is missing. Without a source nothing is asked.
 */
export function useTriggerCounts(input: {
  readonly source: TriggerCountSource | null;
  readonly want: CountsWant;
  readonly scopeKeys: readonly string[];
}): ReadonlyMap<string, ConnectorScopeCounts> {
  const viewer = useBotConnectorViewer();
  const { source, want, scopeKeys } = input;
  const asked =
    source === null ? [] : scopeKeys.map((scopeKey) => ({ source, scopeKey }));
  return useQueries({
    queries: asked.map(({ source: { bot, ...of }, scopeKey }) =>
      queryOptions<ConnectorScopeCounts | null>({
        queryKey: botConnectorQueryKeys.counts(viewer, bot, {
          ...of,
          want,
          scopeKey,
        }),
        meta: signInReadMeta(viewer.userId, null),
        queryFn: () => readScopeCounts(viewer, { bot, ...of }, want, scopeKey),
        enabled: viewer.ready,
        retry: retryBotConnectorRead,
        refetchOnWindowFocus: false,
        // A number the service refused is asked for again.
        staleTime: ({ state }) =>
          known(state.data, want) ? COUNT_FRESH_MS : 0,
      }),
    ),
    combine: combineCounts,
  });
}

/** What each place created last week, for those where it is known. */
export function useWeekCounts(
  source: TriggerCountSource | null,
  scopeKeys: readonly string[],
): ReadonlyMap<string, string> {
  const counts = useTriggerCounts({ source, want: "week", scopeKeys });
  return new Map(
    [...counts].flatMap(([scopeKey, { week }]) => {
      const text = sumCounts([week]);
      return text === null ? [] : [[scopeKey, text]];
    }),
  );
}

/** The sum of `counts`, or null when one of them isn't known. */
export function sumCounts(
  counts: ReadonlyArray<number | null | undefined>,
): string | null {
  let sum = 0;
  let more = false;
  for (const count of counts) {
    if (count === null || count === undefined) return null;
    sum += count;
    more ||= count >= CONNECTOR_COUNT_LIMIT;
  }
  return `${sum.toLocaleString()}${more ? "+" : ""}`;
}
