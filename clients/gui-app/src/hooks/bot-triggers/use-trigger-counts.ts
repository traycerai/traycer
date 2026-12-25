import {
  queryOptions,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  CONNECTOR_COUNT_LIMIT,
  type ConnectorBotKey,
  type ConnectorCountsQuery,
  type ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  connectorCountsQueryOptions,
  COUNTS_STALE_MS,
} from "@/hooks/bot-connectors/use-connector-counts-query";

/** The connection whose numbers are asked for, by the bot that asks. */
export type TriggerCountSource = {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
};

type CountsWant = ConnectorCountsQuery["want"];

function known(
  counts: ConnectorScopeCounts | undefined,
  want: CountsWant,
): boolean {
  if (counts === undefined) return false;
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
  results: ReadonlyArray<UseQueryResult<readonly ConnectorScopeCounts[]>>,
): ReadonlyMap<string, ConnectorScopeCounts> {
  return new Map(
    results.flatMap(({ data }) =>
      (data ?? []).map((counts) => [counts.scopeKey, counts] as const),
    ),
  );
}

/**
 * How much a service saw in each of `scopeKeys`. A place whose numbers aren't
 * known, or not yet, is missing. Without a source nothing is asked. Each place
 * asks for itself: a number takes a second or two, and none waits for the
 * slowest.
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
      queryOptions({
        ...connectorCountsQueryOptions(
          viewer,
          bot,
          { ...of, want, scopeKeys: [scopeKey] },
          true,
        ),
        refetchOnWindowFocus: false,
        // A number the service refused is asked for again.
        staleTime: ({ state }) =>
          known(
            state.data?.find((counts) => counts.scopeKey === scopeKey),
            want,
          )
            ? COUNTS_STALE_MS
            : 0,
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
    [...counts].flatMap(([scopeKey, { week, orMore }]) => {
      const text = sumCounts([week], orMore?.includes("week") === true);
      return text === null ? [] : [[scopeKey, text]];
    }),
  );
}

/**
 * What a place created last week in all of `levels`, or null when one of them
 * isn't known.
 */
export function sumLevels(
  counts: ConnectorScopeCounts | undefined,
  levels: readonly string[],
): string | null {
  return sumCounts(
    levels.map((level) => counts?.byLevel?.[level]),
    counts?.orMore?.includes("byLevel") === true,
  );
}

/** `orMore`: the service didn't count to the end, so there may be more. */
function sumCounts(
  counts: ReadonlyArray<number | null | undefined>,
  orMore: boolean,
): string | null {
  let sum = 0;
  let more = false;
  for (const count of counts) {
    if (count === null || count === undefined) return null;
    sum += count;
    more ||= count >= CONNECTOR_COUNT_LIMIT;
  }
  const shown = sum.toLocaleString();
  if (orMore) return `${shown} or more`;
  return more ? `${shown}+` : shown;
}
