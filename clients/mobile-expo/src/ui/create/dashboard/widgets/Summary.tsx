import { useMemo, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { chartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import { DELIVERIES_WIDGET } from "@/lib/factory-dashboard/dashboard-summary";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  buildUsageBars,
  formatUsageMetric,
  usageCostFigure,
  usageCostGaps,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";
import {
  buildFactoryChart,
  factoryWindowDays,
} from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryWidgetTitle,
  freshnessNote,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatCount } from "@/lib/factory-dashboard/factory-metric-value";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { BarChart, CHART_HEIGHT } from "../BarChart";
import { Card, Failed, Ghost, Link, Muted } from "../Card";
import { useWorkSummary, type Deliveries, type WorkSummary } from "../metrics";
import { useUsage, type Answer } from "../reads";
import { useSandboxes } from "../sandboxes";
import { useTabScope } from "../scope";

type Widget = DashboardWidgetOf<"summary">;
type Usage = Answer<"host.usage.summary">;

/** One of Overview's two cards: the period's work, or its usage. */
export function SummaryWidget({ widget }: { widget: Widget }) {
  return widget.query.of === "work" ? (
    <WorkCard widget={widget} />
  ) : (
    <UsageCard widget={widget} />
  );
}

/** The way to the tab a card sums up; nothing while that tab is removed. */
function OpenTab({ tabId }: { tabId: "work" | "usage" }) {
  const open = useTabScope().openerFor(tabId);
  if (open === null) return null;
  return (
    <Link
      label={tabId === "work" ? "Open Work" : "Open Usage"}
      onPress={open}
    />
  );
}

/** A card's own figure, with the period before beside it. */
function Hero({ value, before }: { value: string; before: string | null }) {
  return (
    <View style={styles.hero}>
      <AppText kind="title" style={styles.number}>
        {value}
      </AppText>
      {before !== null && (
        <AppText kind="caption" tone="muted" style={styles.number}>
          {before}
        </AppText>
      )}
    </View>
  );
}

function Waiting() {
  return (
    <>
      <Ghost height={30} />
      <Ghost height={CHART_HEIGHT.half} />
    </>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return (
    <AppText kind="caption" tone="muted">
      {children}
    </AppText>
  );
}

function WorkCard({ widget }: { widget: Widget }) {
  const { range, labelFilter } = useTabScope();
  const work = useWorkSummary(range, labelFilter);
  const delivered = work.deliveries?.result.total.count ?? null;
  const nothingYet = delivered === 0 && range.coversTask;
  return (
    <Card
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      heading={null}
      controls={
        delivered === null || nothingYet ? null : <OpenTab tabId="work" />
      }
      draws={range.firstDay || nothingYet ? "other" : "bars"}
      notes={[
        range.workCapped && delivered !== null ? "Last 366 days" : null,
        freshnessNote(work.freshness),
      ].filter((note) => note !== null)}
    >
      <WorkState work={work} nothingYet={nothingYet} />
    </Card>
  );
}

function WorkState({
  work,
  nothingYet,
}: {
  work: WorkSummary;
  nothingYet: boolean;
}) {
  const { range, labelFilter } = useTabScope();
  if (work.failed) return <Failed onRetry={work.retry} />;
  if (work.deliveries === null) return <Waiting />;
  if (nothingYet)
    return labelFilter.length > 0 ? (
      <Muted>No work with this label.</Muted>
    ) : (
      <View style={styles.nothing}>
        <AppText kind="subhead" weight="600">
          Nothing delivered yet
        </AppText>
        <Caption>
          Pull requests, reviews, artifacts and answers show here once an agent
          delivers one.
        </Caption>
      </View>
    );
  const { count } = work.deliveries.result.total;
  return (
    <>
      <Hero
        value={`${formatCount(count)} delivered`}
        before={
          work.before === null
            ? null
            : `${formatCount(work.before)} ${range.priorLabel ?? ""}`
        }
      />
      <WorkChanges revised={work.revised} openDefects={work.openDefects} />
      <DeliveriesChart deliveries={work.deliveries} />
    </>
  );
}

/** What was revised, and the defects still open, each a way into Work. */
function WorkChanges({
  revised,
  openDefects,
}: {
  revised: number | null;
  openDefects: number | null;
}) {
  const { colors } = useAppearance();
  const { openWork } = useTabScope();
  if (revised === null || openDefects === null) return null;
  const open = (state: "revised" | "open_defect") =>
    openWork?.({ title: null, state, kinds: null, labels: null });
  const revisedText = `${formatCount(revised)} revised`;
  const defectsText = `${formatCount(openDefects)} open ${openDefects === 1 ? "defect" : "defects"}`;
  return (
    <View style={styles.changes}>
      {openWork === null || revised === 0 ? (
        <Caption>{revisedText}</Caption>
      ) : (
        <Link label={revisedText} onPress={() => open("revised")} />
      )}
      {openDefects > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={defectsText}
          disabled={openWork === null}
          hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
          onPress={() => open("open_defect")}
          style={[styles.pill, { backgroundColor: colors.fill }]}
        >
          <AppText kind="caption" weight="600" style={{ color: colors.notice }}>
            {defectsText}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

function FirstDay() {
  return <Caption>Daily bars start tomorrow.</Caption>;
}

function DeliveriesChart({ deliveries }: { deliveries: Deliveries }) {
  const { result, window } = deliveries;
  const { weekly, firstDay } = useTabScope().range;
  const chart = useMemo(
    () =>
      buildFactoryChart({
        widget: DELIVERIES_WIDGET,
        result,
        days: chartDays(factoryWindowDays(window), weekly),
        traffic: "all",
      }),
    [result, weekly, window],
  );
  if (firstDay) return <FirstDay />;
  const title = factoryWidgetTitle(DELIVERIES_WIDGET, "all");
  return (
    <BarChart
      columns={chart.columns}
      scale={chart.scale}
      weekly={weekly}
      formatValue={chart.formatValue}
      caption={weekly ? perWeekTitle(title) : title}
      totals={chart.totals}
      size="half"
      hides={false}
    />
  );
}

function UsageCard({ widget }: { widget: Widget }) {
  const { range, labelFilter } = useTabScope();
  const byLabel = labelFilter.length > 0;
  const usage = useUsage(range, { withPrior: false, enabled: !byLabel });
  const compared = range.priorLabel !== null;
  const both = useUsage(range, {
    withPrior: true,
    enabled: compared && !byLabel,
  });
  const body = (): ReactNode => {
    if (byLabel) return <Muted>Not available by label</Muted>;
    if (usage.data !== null)
      return (
        <UsageFigures
          usage={usage.data}
          withPrior={compared ? both.data : null}
        />
      );
    if (usage.error !== null && !usage.loading)
      return <Failed onRetry={() => void usage.refresh()} />;
    return <Waiting />;
  };
  return (
    <Card
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      heading={null}
      controls={
        usage.data === null || range.firstDay ? null : <OpenTab tabId="usage" />
      }
      draws={range.firstDay || byLabel ? "other" : "bars"}
      notes={[]}
    >
      {body()}
      {!byLabel && <SandboxesLine />}
    </Card>
  );
}

/** What the period before cost, out of an answer that covers both. */
function costBefore(withPrior: Usage, firstDay: string): number {
  return withPrior.summary.buckets.reduce(
    (sum, bucket) => (bucket.day < firstDay ? sum + bucket.knownCostUsd : sum),
    0,
  );
}

function formatCost(value: number): string {
  return formatUsageMetric(value, "usage.cost");
}

function UsageFigures({
  usage,
  withPrior,
}: {
  usage: Usage;
  withPrior: Usage | null;
}) {
  const { range } = useTabScope();
  const { weekly, firstDay } = range;
  const days = useMemo(() => usageWindowDays(usage.summary.window), [usage]);
  const bars = useMemo(
    () =>
      buildUsageBars({
        buckets: usage.summary.buckets,
        days: chartDays(days, weekly),
        metric: "usage.cost",
        groupBy: "harness",
      }),
    [days, usage, weekly],
  );
  return (
    <>
      <Hero
        value={usageCostFigure(usage)}
        before={
          withPrior === null
            ? null
            : `${formatCost(costBefore(withPrior, days[0]))} ${range.priorLabel ?? ""}`
        }
      />
      <Caption>* Estimated model cost, if billed at full API rate</Caption>
      {usageCostGaps(usage).map((note) => (
        <Caption key={note}>{note}</Caption>
      ))}
      {firstDay ? (
        <FirstDay />
      ) : (
        <BarChart
          {...bars}
          weekly={weekly}
          formatValue={formatCost}
          caption={
            weekly
              ? "Est. model cost per week by harness"
              : "Est. model cost per day by harness"
          }
          size="half"
          hides={false}
        />
      )}
    </>
  );
}

const DEAREST = { sortBy: "charge", limit: 10 } as const;

/** Sandboxes are charged for real, so they never join the estimate. */
function SandboxesLine() {
  const { openerFor, range } = useTabScope();
  const { view } = useSandboxes(DEAREST, range);
  const charged = view?.chargedMc ?? 0;
  if (charged === 0) return null;
  const amount = formatSandboxMillicredits(charged);
  const open = openerFor("usage");
  return (
    <View style={styles.sandboxes}>
      <Caption>Sandboxes</Caption>
      {open === null ? (
        <Caption>{amount}</Caption>
      ) : (
        <Link label={amount} onPress={open} />
      )}
      <Caption>charged separately</Caption>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 8,
  },
  number: { fontVariant: ["tabular-nums"] },
  nothing: { gap: 6, paddingVertical: 16 },
  changes: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    rowGap: 4,
  },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  sandboxes: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
});
