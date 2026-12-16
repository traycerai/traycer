import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { FACTORY_WORK_LABEL_FILTER_MAX } from "@traycer/protocol/host/factory-dashboard";
import type {
  FactoryDashboardConfig,
  FactoryMetricResult,
  FactoryWidget,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { FactoryAttentionQueue } from "@/components/factory-dashboard/factory-attention-queue";
import { FactoryCustomWidget } from "@/components/factory-dashboard/factory-custom-widget";
import { FactoryLabelFilter } from "@/components/factory-dashboard/factory-label-filter";
import { FactoryRecentWork } from "@/components/factory-dashboard/factory-recent-work";
import { FactoryUsageWidget } from "@/components/factory-dashboard/factory-usage-widget";
import { FactoryWorkWidget } from "@/components/factory-dashboard/factory-work-widget";
import { useFactoryDashboardResetMutation } from "@/hooks/factory-dashboard/use-factory-dashboard-reset-mutation";
import { useFactoryMetricsQueries } from "@/hooks/factory-dashboard/use-factory-metrics-queries";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import {
  drawsUsagePanel,
  factoryWidgetSpanClass,
  primaryUsageWidget,
  USAGE_BREAKDOWNS_ID,
  USAGE_SCOPE_NOTE,
} from "@/lib/factory-dashboard/factory-dashboard-layout";
import {
  factoryFreshness,
  freshnessNote,
  indexFactoryMetrics,
  planFactoryMetrics,
  sameWorkLabel,
  type FactoryMetricsPlan,
  type FactoryUsageWidget as FactoryUsageWidgetConfig,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type { MetricsWindow } from "@/lib/factory-dashboard/factory-work-figures";

interface FactoryDashboardProps {
  readonly epicId: string;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly windowDays: number;
  /** `null` while the task's configuration is unread or unreadable. */
  readonly config: FactoryDashboardConfig | null;
  readonly widgets: readonly FactoryWidget[];
  readonly itemsSupported: boolean;
  /** `host.work.items.attention`: the queue of what needs the owners. */
  readonly attentionSupported: boolean;
  /** `host.work.items.read`: work rows open into their history. */
  readonly readSupported: boolean;
  /** `host.factory.metrics.custom`: custom metric widgets draw their figures. */
  readonly customSupported: boolean;
  readonly usageData: UsageSummaryResponse | undefined;
  readonly usageFailed: boolean;
  /**
   * The task's usage panel: drawn as its usage widget when that is the daily
   * chart, else opened below the widget's own figure.
   */
  readonly usagePanel: ReactNode;
  readonly usageBreakdownsOpen: boolean;
  readonly onUsageBreakdownsOpenChange: (open: boolean) => void;
}

/**
 * The Task and Factory dashboard: what needs the owners first, across all
 * dates, then work and message widgets from `host.factory.metrics`, the
 * recent work list, and the task's existing usage panel, in the order and
 * shape the task's bots configured. The label filter narrows work and the
 * queue; usage and messages state that they cover the whole task while it
 * is on.
 */
export function FactoryDashboard(props: FactoryDashboardProps): ReactNode {
  const { widgets } = props;
  const [labelFilter, setLabelFilter] = useState<readonly FactoryWorkLabel[]>(
    [],
  );
  const plan = useMemo(
    () => planFactoryMetrics(widgets, labelFilter),
    [widgets, labelFilter],
  );
  const metrics = useFactoryMetricsQueries({
    client: props.client,
    epicId: props.epicId,
    windowDays: props.windowDays,
    batches: plan.batches,
    enabled: props.open && plan.batches.length > 0,
  });
  const answered = indexFactoryMetrics(metrics.map((query) => query.data));
  const failed = metrics.some((query) => query.error !== null);
  const usageWidget = primaryUsageWidget(widgets);
  const addLabel = (label: FactoryWorkLabel): void => {
    setLabelFilter((current) => {
      if (
        current.length >= FACTORY_WORK_LABEL_FILTER_MAX ||
        current.some((entry) => sameWorkLabel(entry, label))
      )
        return current;
      return [...current, label];
    });
  };
  const retry = (): void => {
    if (showHostUpdateNeededForGesture(props.hostId)) return;
    if (props.hostId !== null) redialHostForRetry(props.hostId);
    for (const query of metrics) void query.refetch();
  };
  return (
    <div className="flex flex-col gap-3" data-testid="factory-dashboard">
      <div className="flex flex-wrap items-center gap-2">
        <FactoryLabelFilter labels={labelFilter} onChange={setLabelFilter} />
        <FreshnessNote
          note={freshnessNote(factoryFreshness(answered.results.values()))}
        />
        <RestoreDefaults
          client={props.client}
          config={props.config}
          hostId={props.hostId}
        />
      </div>
      {props.attentionSupported ? (
        <FactoryAttentionQueue
          key={JSON.stringify([props.hostId, props.epicId, labelFilter])}
          epicId={props.epicId}
          client={props.client}
          open={props.open}
          labelFilter={labelFilter}
          readSupported={props.readSupported}
        />
      ) : null}
      {failed ? <MetricsError onRetry={retry} /> : null}
      <div className="grid grid-cols-4 gap-3">
        {widgets.map((widget) => (
          <DashboardWidget
            // Keyed by the whole configuration, so a bot's edit resets the
            // person's view switches to what the bot chose.
            key={JSON.stringify(widget)}
            {...props}
            widget={widget}
            primaryUsage={widget === usageWidget}
            plan={plan}
            results={answered.results}
            metricsWindow={answered.window}
            metricsFailed={failed}
            labelFilter={labelFilter}
            onAddLabel={
              labelFilter.length >= FACTORY_WORK_LABEL_FILTER_MAX
                ? null
                : addLabel
            }
          />
        ))}
      </div>
    </div>
  );
}

function FreshnessNote(props: { readonly note: string | null }): ReactNode {
  if (props.note === null) return null;
  return (
    <span
      className="text-ui-xs text-muted-foreground"
      data-testid="factory-dashboard-lagging"
    >
      {props.note}
    </span>
  );
}

function MetricsError(props: { readonly onRetry: () => void }): ReactNode {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-ui-sm"
      data-testid="factory-dashboard-error"
    >
      <p className="text-destructive">Couldn't load work counts.</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Retry
      </Button>
    </div>
  );
}

/** One configured widget, drawn by its source. */
function DashboardWidget(
  props: FactoryDashboardProps & {
    readonly widget: FactoryWidget;
    readonly primaryUsage: boolean;
    readonly plan: FactoryMetricsPlan;
    readonly results: ReadonlyMap<string, FactoryMetricResult>;
    readonly metricsWindow: MetricsWindow | null;
    readonly metricsFailed: boolean;
    readonly labelFilter: readonly FactoryWorkLabel[];
    readonly onAddLabel: ((label: FactoryWorkLabel) => void) | null;
  },
): ReactNode {
  const { widget, plan } = props;
  const labelFilterActive = props.labelFilter.length > 0;
  const resultFor = (
    queryId: string | undefined,
  ): FactoryMetricResult | null =>
    queryId === undefined ? null : (props.results.get(queryId) ?? null);
  switch (widget.source) {
    case "work":
      return (
        <FactoryWorkWidget
          widget={widget}
          result={resultFor(plan.primaryQueryIds.get(widget.widgetId))}
          companion={resultFor(plan.companionQueryIds.get(widget.widgetId))}
          window={props.metricsWindow}
          failed={props.metricsFailed}
          tooManyLabels={plan.tooManyLabels.has(widget.widgetId)}
          labelFilterActive={labelFilterActive}
        />
      );
    case "items":
      return (
        <FactoryRecentWork
          widget={widget}
          epicId={props.epicId}
          client={props.client}
          windowDays={props.windowDays}
          open={props.open}
          supported={props.itemsSupported}
          readSupported={props.readSupported}
          labelFilter={props.labelFilter}
          onAddLabel={props.onAddLabel}
        />
      );
    case "custom":
      return (
        <FactoryCustomWidget
          widget={widget}
          epicId={props.epicId}
          client={props.client}
          windowDays={props.windowDays}
          open={props.open}
          supported={props.customSupported}
          labelFilterActive={labelFilterActive}
        />
      );
    case "usage":
      return props.primaryUsage ? (
        <PrimaryUsageWidget
          {...props}
          widget={widget}
          labelFilterActive={labelFilterActive}
        />
      ) : (
        <FactoryUsageWidget
          widget={widget}
          data={props.usageData}
          failed={props.usageFailed}
          labelFilterActive={labelFilterActive}
          breakdowns={null}
        />
      );
  }
}

/**
 * The usage widget that stands for the task's usage panel. Drawn as the daily
 * chart it is the panel itself, in its own container so the panel folds to
 * the widget's width rather than the dialog's. Drawn as anything else, it
 * shows that figure and opens the panel in a full row below.
 */
function PrimaryUsageWidget(
  props: FactoryDashboardProps & {
    readonly widget: FactoryUsageWidgetConfig;
    readonly labelFilterActive: boolean;
  },
): ReactNode {
  const { widget } = props;
  if (drawsUsagePanel(widget)) {
    return (
      <section
        className={cn(
          "@container flex min-w-0 flex-col gap-2",
          factoryWidgetSpanClass(widget.layout.span),
        )}
        aria-label={widget.title ?? "Usage"}
        data-testid={`factory-widget-${widget.widgetId}`}
      >
        {widget.title === null ? null : (
          <h3 className="truncate text-ui-sm font-medium text-foreground">
            {widget.title}
          </h3>
        )}
        {props.labelFilterActive ? (
          <p className="text-ui-xs text-muted-foreground/80">
            {USAGE_SCOPE_NOTE}
          </p>
        ) : null}
        {props.usagePanel}
      </section>
    );
  }
  return (
    <>
      <FactoryUsageWidget
        widget={widget}
        data={props.usageData}
        failed={props.usageFailed}
        labelFilterActive={props.labelFilterActive}
        breakdowns={{
          open: props.usageBreakdownsOpen,
          onOpenChange: props.onUsageBreakdownsOpenChange,
        }}
      />
      {props.usageBreakdownsOpen ? (
        <div
          id={USAGE_BREAKDOWNS_ID}
          className="@container col-span-4 flex min-w-0 flex-col"
          data-testid="factory-usage-breakdowns"
        >
          {props.usagePanel}
        </div>
      ) : null}
    </>
  );
}

/** Offered while the task has local overrides and its host can reset them. */
function RestoreDefaults(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly config: FactoryDashboardConfig | null;
  readonly hostId: string | null;
}): ReactNode {
  const { config } = props;
  const supported = useHostSupportsMethod(
    props.hostId,
    "host.factory.dashboard.reset",
  );
  if (
    config === null ||
    !supported ||
    config.overriddenWidgetIds.length === 0
  ) {
    return null;
  }
  return <RestoreDefaultsButton client={props.client} config={config} />;
}

function RestoreDefaultsButton(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly config: FactoryDashboardConfig;
}): ReactNode {
  const reset = useFactoryDashboardResetMutation(props.client);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="ml-auto"
      disabled={reset.isPending}
      data-testid="factory-dashboard-restore-defaults"
      onClick={() =>
        reset.mutate({
          epicId: props.config.epicId,
          operationId: crypto.randomUUID(),
          expectedVersion: props.config.version,
          widgetIds: null,
        })
      }
    >
      Restore defaults
      {reset.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}
