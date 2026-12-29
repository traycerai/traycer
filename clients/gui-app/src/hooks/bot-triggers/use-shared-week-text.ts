import { useQuery } from "@tanstack/react-query";
import {
  CONNECTOR_COUNT_LIMIT,
  type ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  connectorCountsQueryOptions,
  COUNTS_STALE_MS,
} from "@/hooks/bot-connectors/use-connector-counts-query";
import type { TriggerDraft } from "@/hooks/bot-triggers/bot-trigger-model";
import { sharedValues } from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  placesEmptied,
  triggerServiceForm,
} from "@/hooks/bot-triggers/trigger-form-services";
import type { TriggerCountSource } from "@/hooks/bot-triggers/use-trigger-counts";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";

/** Several ticks in a row ask once. */
const ASK_AFTER_MS = 400;

/**
 * "Last 7 days: 31 incidents, 4 high": what a PagerDuty trigger's filters let
 * through last week. Null while that isn't known.
 */
export function useSharedWeekText(input: {
  readonly source: TriggerCountSource;
  readonly scopeKey: string | null;
  readonly triggers: readonly TriggerDraft[];
}): string | null {
  const { scopeKey, triggers } = input;
  const { bot, ...of } = input.source;
  const viewer = useBotConnectorViewer();
  const { shared } = triggerServiceForm(of.provider);
  const values =
    shared === undefined ||
    scopeKey === null ||
    triggers.length === 0 ||
    placesEmptied(shared, triggers)
      ? null
      : sharedValues(shared, triggers);
  const serviceIds = values?.serviceIds ?? null;
  const priorityIds = values?.priorityIds ?? null;
  const wanted = JSON.stringify([scopeKey, serviceIds, priorityIds]);
  const settled = useDebouncedValue(wanted, ASK_AFTER_MS) === wanted;
  const { data } = useQuery({
    ...connectorCountsQueryOptions(
      viewer,
      bot,
      {
        ...of,
        want: "levels",
        scopeKeys: scopeKey === null ? [] : [scopeKey],
        ...(serviceIds === null ? {} : { serviceIds: [...serviceIds] }),
        ...(priorityIds === null ? {} : { priorityIds: [...priorityIds] }),
      },
      values !== null && settled,
    ),
    refetchOnWindowFocus: false,
    // A number PagerDuty refused is asked for again.
    staleTime: ({ state }) =>
      (state.data?.at(0)?.byLevel ?? null) === null ? 0 : COUNTS_STALE_MS,
  });
  const counts = data?.at(0);
  return values === null || counts === undefined
    ? null
    : weekText(counts, values.urgencies);
}

function weekText(
  { byLevel, orMore }: ConnectorScopeCounts,
  urgencies: readonly string[] | null,
): string | null {
  if (byLevel === null) return null;
  const found = orMore?.includes("byLevel") === true;
  const all = counted(byLevel, urgencies ?? Object.keys(byLevel), found);
  if (all === null) return null;
  const incidents = `Last 7 days: ${countWords(all)} ${all.count === 1 && !all.more ? "incident" : "incidents"}`;
  const high =
    urgencies === null && all.count > 0
      ? counted(byLevel, ["high"], found)
      : null;
  return high === null ? incidents : `${incidents}, ${countWords(high)} high`;
}

/** `more` for a number that is only what was found. */
type Counted = { readonly count: number; readonly more: boolean };

/** Null while one of `urgencies` isn't known, or "0 or more" is all there is. */
function counted(
  byLevel: NonNullable<ConnectorScopeCounts["byLevel"]>,
  urgencies: readonly string[],
  found: boolean,
): Counted | null {
  let count = 0;
  let more = found;
  for (const urgency of urgencies) {
    const one = Object.hasOwn(byLevel, urgency) ? byLevel[urgency] : null;
    if (one === null) return null;
    count += one;
    more ||= one >= CONNECTOR_COUNT_LIMIT;
  }
  return urgencies.length === 0 || (more && count === 0)
    ? null
    : { count, more };
}

function countWords({ count, more }: Counted): string {
  return `${count.toLocaleString()}${more ? " or more" : ""}`;
}
