import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import {
  describeCostHeadline,
  servedByScopeNote,
  usageCostTooltip,
} from "@/lib/usage-analytics/cost-format";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import {
  buildUsageChartColumns,
  buildUsageSeriesScaleForBuckets,
  type UsageChartGroupBy,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import { buildUsageHarnessSplitRows } from "@/lib/usage-analytics/usage-harness-split";
import {
  buildUsageStatTiles,
  usageCompletenessAbsentNote,
} from "@/lib/usage-analytics/usage-stat-tiles";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import {
  DailyChart,
  HarnessSplit,
  StatTiles,
} from "../../settings/account/usageCharts";
import type { UsageSummary } from "../../settings/account/usage";
import { sampleSummary } from "../../settings/account/usageSample";
import { useBar } from "../../shell/bar";
import { AppText, EmptyState, Segmented } from "../../shell/controls";
import { Group, SkeletonRows } from "../../shell/rows";
import { AgentUsage } from "./AgentUsage";
import { SandboxUsage } from "./SandboxUsage";

const WINDOWS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const;
type Window = (typeof WINDOWS)[number]["value"];

function read(
  { remote }: ComputerClient,
  taskId: string,
  windowDays: number,
): Promise<UsageSummary> {
  return remote === null
    ? Promise.resolve(sampleSummary(windowDays))
    : request(remote, "host.usage.summary", {
        epicId: taskId,
        timezone: getViewerTimeZone(),
        windowDays,
        owner: null,
      });
}

/** What the task's agents and sandboxes used. */
export function TaskUsage({
  computer,
  taskId,
}: {
  computer: ComputerClient;
  taskId: string;
}) {
  const [window, setWindow] = useState<Window>("7");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [answers, setAnswers] = useState<ReadonlyMap<Window, UsageSummary>>(
    new Map(),
  );
  const [failed, setFailed] = useState<Window | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    setFailed(null);
    try {
      const next = await read(computer, taskId, Number(window));
      setAnswers((held) => new Map(held).set(window, next));
    } catch {
      setFailed(window);
    }
  }, [computer, taskId, window]);
  useEffect(() => void load(), [load]);
  useBar({
    title: "Usage",
    right: [
      {
        label: "Measure",
        symbol: "line.3.horizontal.decrease",
        menu: [
          {
            title: "Cost",
            selected: metric === "cost",
            onPress: () => setMetric("cost"),
          },
          {
            title: "Tokens",
            selected: metric === "tokens",
            onPress: () => setMetric("tokens"),
          },
        ],
      },
    ],
  });
  const answer = answers.get(window);
  const used = answer !== undefined && answer.summary.totals.factCount > 0;
  const wider = window === "7" ? "30" : window === "30" ? "90" : null;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: 40 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
        <Segmented
          label="Window"
          options={WINDOWS}
          value={window}
          onChange={setWindow}
        />
      </View>
      {answer === undefined ? (
        failed === window ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Couldn’t load usage"
            action={{ label: "Try again", onPress: () => void load() }}
          />
        ) : (
          <Group>
            <SkeletonRows count={6} />
          </Group>
        )
      ) : used ? (
        <Models
          computer={computer}
          taskId={taskId}
          metric={metric}
          usage={answer}
        />
      ) : (
        <EmptyState
          symbol="chart.bar"
          title={`No model usage in the last ${window} days`}
          action={
            wider === null
              ? undefined
              : { label: `Show ${wider} days`, onPress: () => setWindow(wider) }
          }
        />
      )}
      <SandboxUsage
        key={window}
        computer={computer}
        taskId={taskId}
        windowDays={Number(window)}
      />
    </ScrollView>
  );
}

function Models({
  computer,
  taskId,
  metric,
  usage,
}: {
  computer: ComputerClient;
  taskId: string;
  metric: UsageMetric;
  usage: UsageSummary;
}) {
  const [by, setBy] = useState<UsageChartGroupBy>("harness");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const { summary, coverage, servedBy } = usage;
  const { totals, buckets } = summary;
  const { windowDays, timezone, endAtExclusive } = summary.window;
  const days = lastNCalendarDays(windowDays, timezone, endAtExclusive - 1);
  const headline = describeCostHeadline(totals, coverage);
  const harnesses = buildUsageSeriesScaleForBuckets(buckets, "harness");
  const scale =
    by === "harness"
      ? harnesses
      : buildUsageSeriesScaleForBuckets(buckets, "model");
  const notes = [
    formatDateRangeLabel(days),
    headline.footnote,
    servedByScopeNote(servedBy, null),
    usageCompletenessAbsentNote(summary.usageCompletenessBreakdown),
  ];
  return (
    <>
      <Group footer={usageCostTooltip(totals, coverage)}>
        <View style={{ padding: 16, gap: 4 }}>
          <AppText kind="largeTitle" selectable>
            {headline.amount}
          </AppText>
          {notes.map(
            (line) =>
              line && (
                <AppText key={line} kind="footnote" tone="muted">
                  {line}
                </AppText>
              ),
          )}
        </View>
        <HarnessSplit
          rows={buildUsageHarnessSplitRows(buckets)}
          scale={harnesses}
        />
      </Group>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <StatTiles tiles={buildUsageStatTiles(totals, buckets)} />
      </View>
      <Group title="By day">
        <View style={{ padding: 16, gap: 12 }}>
          <Segmented
            label="Group the chart by"
            options={[
              { value: "harness", label: "Harness" },
              { value: "model", label: "Model" },
            ]}
            value={by}
            onChange={(next) => {
              setBy(next);
              setHidden(new Set());
            }}
          />
          <DailyChart
            key={by}
            metric={metric}
            scale={scale}
            hidden={hidden}
            onHide={setHidden}
            still={null}
            columns={buildUsageChartColumns({
              days,
              buckets,
              metric,
              groupBy: by,
              scale,
            })}
          />
        </View>
      </Group>
      <AgentUsage
        computer={computer}
        taskId={taskId}
        rows={summary.chatBuckets}
      />
    </>
  );
}
