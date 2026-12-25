import type {
  FactoryMetricQuery,
  FactoryMetricResult,
  FactoryWidgetV2,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import {
  countBefore,
  deliveriesQuery,
} from "@/lib/factory-dashboard/dashboard-summary";
import { factoryWindowDays } from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryFreshness,
  indexFactoryMetrics,
  planFactoryMetrics,
  type FactoryFreshness,
  type FactoryMetricsOkResult,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  factoryOkResult,
  type MetricsWindow,
} from "@/lib/factory-dashboard/factory-work-figures";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { whileForeground } from "../../../live/directory/foreground";
import { HostRead } from "../read";
import { factoryMetrics, useWorkItems, type Answer } from "./reads";
import { useTaskScope } from "./scope";

/** How soon counts that are catching up are read again. */
const LAGGING_REREAD_MS = 30_000;
/** Another visit to a tab reads again once its figures are this old. */
const FRESH_MS = 10_000;

type Batch = readonly FactoryMetricQuery[];

/** One request for each batch, all over the same period. */
function useMetricBatches(windowDays: number, batches: readonly Batch[]) {
  const { remote, task, hub } = useTaskScope();
  const revision = useSyncExternalStore(
    factoryMetrics.subscribe,
    factoryMetrics.revision,
  );
  const questions = useMemo(
    () =>
      batches.map((queries) => ({
        epicId: task.id,
        timezone: getViewerTimeZone(),
        windowDays,
        queries: [...queries],
      })),
    [batches, task.id, windowDays],
  );
  const refresh = useCallback(
    () =>
      Promise.all(
        questions.map((question) => factoryMetrics.load(remote, question)),
      ).then(() => undefined),
    [questions, remote],
  );
  useEffect(() => {
    for (const question of questions) {
      const held = factoryMetrics.read(HostRead.key(remote, question));
      if (held.data === null || Date.now() - held.readAt > FRESH_MS)
        void factoryMetrics.load(remote, question);
    }
    return questions.length === 0 ? undefined : hub.join(refresh);
  }, [hub, questions, refresh, remote]);
  const entries = useMemo(
    () =>
      questions.map((question) =>
        factoryMetrics.read(HostRead.key(remote, question)),
      ),
    // `revision` stands for the answers.
    [questions, remote, revision],
  );
  return { entries, refresh };
}

function useLaggingReread(lagging: boolean, reread: () => Promise<void>) {
  const { active } = useTaskScope();
  const latest = useRef(reread);
  useLayoutEffect(() => {
    latest.current = reread;
  });
  useEffect(
    () =>
      lagging && active
        ? whileForeground(() => void latest.current(), LAGGING_REREAD_MS)
        : undefined,
    [active, lagging],
  );
}

/** What one `work` widget draws from. */
export interface WorkMetrics {
  /** `null` while its request is on its way, and after it failed. */
  readonly result: FactoryMetricResult | null;
  readonly companion: FactoryMetricResult | null;
  /** The window `result` covers: requests can be answered on two days. */
  readonly window: MetricsWindow | null;
  /** A request it needs failed and left no answer to draw. */
  readonly failed: boolean;
  readonly retry: () => void;
  readonly tooManyLabels: boolean;
  readonly hiddenByLabels: boolean;
}

export interface TabMetrics {
  readonly forWidget: (widgetId: string) => WorkMetrics;
  readonly freshness: FactoryFreshness;
}

/**
 * Asks for a tab's `work` widgets together, in as few requests as the
 * computer's limit allows. A request that fails fails its own widgets only.
 */
export function useTabMetrics(
  windowDays: number,
  widgets: readonly FactoryWidgetV2[],
  labelFilter: readonly FactoryWorkLabel[],
): TabMetrics {
  const plan = useMemo(
    () => planFactoryMetrics(widgets, labelFilter),
    [widgets, labelFilter],
  );
  const { entries, refresh } = useMetricBatches(windowDays, plan.batches);
  const read = useMemo(() => {
    const answered = indexFactoryMetrics(
      entries.map((entry) => entry.data ?? undefined),
    );
    const entryOf = (queryId: string | undefined) =>
      entries[
        plan.batches.findIndex((batch) =>
          batch.some((query) => query.queryId === queryId),
        )
      ];
    const resultOf = (queryId: string | undefined) =>
      queryId === undefined ? null : (answered.get(queryId) ?? null);
    return {
      freshness: factoryFreshness(answered.values()),
      forWidget: (widgetId: string): WorkMetrics => {
        const queryId = plan.primaryQueryIds.get(widgetId);
        const companionId = plan.companionQueryIds.get(widgetId);
        return {
          result: resultOf(queryId),
          companion: resultOf(companionId),
          window: entryOf(queryId)?.data?.window ?? null,
          failed: [queryId, companionId].some((id) => {
            const entry = entryOf(id);
            return (
              resultOf(id) === null &&
              entry !== undefined &&
              entry.error !== null &&
              !entry.loading
            );
          }),
          retry: () => void refresh(),
          tooManyLabels: plan.tooManyLabels.has(widgetId),
          hiddenByLabels: plan.hiddenByLabels.has(widgetId),
        };
      },
    };
  }, [entries, plan, refresh]);
  useLaggingReread(read.freshness.lagging, refresh);
  return read;
}

export interface Deliveries {
  readonly result: FactoryMetricsOkResult;
  readonly window: MetricsWindow;
}

function deliveriesOf(
  response: Answer<"host.factory.metrics"> | null | undefined,
): Deliveries | null {
  if (!response) return null;
  const result = factoryOkResult(response.results.at(0) ?? null);
  return result === null ? null : { result, window: response.window };
}

/**
 * Its days before the period are the period before, while both answers end on
 * the same day: they are two requests, and midnight can fall between them.
 */
function deliveredBefore(
  withPrior: Deliveries | null,
  deliveries: Deliveries | null,
): number | null {
  if (withPrior === null || deliveries === null) return null;
  const days = factoryWindowDays(deliveries.window);
  if (factoryWindowDays(withPrior.window).at(-1) !== days.at(-1)) return null;
  return countBefore(withPrior.result, days[0]);
}

export interface WorkSummary {
  readonly deliveries: Deliveries | null;
  readonly freshness: FactoryFreshness;
  readonly failed: boolean;
  readonly retry: () => void;
  /** Delivered in the period before; `null` while unread or not compared. */
  readonly before: number | null;
  /** `null` while unread, and from a computer that does not count them. */
  readonly revised: number | null;
  readonly openDefects: number | null;
}

/** As many items as Overview's recent work, to share its answer. */
const LISTED_ITEMS = 5;
const NO_BATCHES: readonly Batch[] = [];

/** What Overview's work card shows: deliveries, what changed, and defects. */
export function useWorkSummary(
  range: DashboardPeriodRange,
  labelFilter: readonly FactoryWorkLabel[],
): WorkSummary {
  const batches = useMemo(
    () => [[deliveriesQuery(labelFilter)]],
    [labelFilter],
  );
  const current = useMetricBatches(range.windowDays, batches);
  const compared = range.priorLabel !== null;
  const both = useMetricBatches(
    range.windowDays * 2,
    compared ? batches : NO_BATCHES,
  );
  const items = useWorkItems({
    windowDays: range.windowDays,
    basis: "delivered",
    state: null,
    kinds: null,
    labels: labelFilter.length === 0 ? null : labelFilter,
    limit: LISTED_ITEMS,
    enabled: true,
  });
  const entry = current.entries.at(0);
  const deliveries = deliveriesOf(entry?.data);
  const freshness = useMemo(
    () => factoryFreshness(entry?.data?.results ?? []),
    [entry],
  );
  useLaggingReread(freshness.lagging, () =>
    Promise.all([current.refresh(), both.refresh()]).then(() => undefined),
  );
  const read = entry?.data ?? null;
  return {
    deliveries,
    freshness,
    failed:
      (read === null && entry !== undefined && failedNow(entry)) ||
      (items.data === null && failedNow(items)) ||
      (read !== null && deliveries === null),
    retry: () => {
      void current.refresh();
      void both.refresh();
      void items.refresh();
    },
    before: deliveredBefore(deliveriesOf(both.entries.at(0)?.data), deliveries),
    revised: items.data?.counts?.revised ?? null,
    openDefects: items.data?.counts?.openDefects ?? null,
  };
}

/** A refusal still counts while no later answer is on its way. */
function failedNow(entry: { error: Error | null; loading: boolean }): boolean {
  return entry.error !== null && !entry.loading;
}
