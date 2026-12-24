import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { DashboardRequestContext } from "./dashboard-request-context";
import { DashboardRequest } from "./dashboard-request";
import { use, useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { FACTORY_WORK_LABEL_FILTER_MAX } from "@traycer/protocol/host/factory-dashboard";
import type {
  FactoryDashboardConfig,
  FactoryMetricResult,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { FactoryCustomWidget } from "@/components/factory-dashboard/factory-custom-widget";
import { FactoryLabelFilter } from "@/components/factory-dashboard/factory-label-filter";
import { FactoryRecentWork } from "@/components/factory-dashboard/factory-recent-work";
import { FactoryWorkWidget } from "@/components/factory-dashboard/factory-work-widget";
import { useFactoryDashboardResetMutation } from "@/hooks/factory-dashboard/use-factory-dashboard-reset-mutation";
import { useFactoryMetricsQueries } from "@/hooks/factory-dashboard/use-factory-metrics-queries";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { HostRpcRegistry } from "@/lib/host";
import {
  factoryFreshness,
  freshnessNote,
  indexFactoryMetrics,
  planFactoryMetrics,
  sameWorkLabel,
  type FactoryMetricsPlan,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type { MetricsWindow } from "@/lib/factory-dashboard/factory-work-figures";

import {
  factoryWidgetSpanClass,
  type DashboardWidgetConfig,
} from "@/lib/factory-dashboard/factory-dashboard-layout";
import { cn } from "@/lib/utils";
import { MessageSquarePlus } from "lucide-react";

interface FactoryDashboardProps {
  readonly epicId: string;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly windowDays: number;
  /** `null` while the task's configuration is unread or unreadable. */
  readonly config: FactoryDashboardConfig | null;
  readonly widgets: readonly DashboardWidgetConfig[];
  /** The button that toggles widget selection, drawn beside the filter. */
  readonly requestTool: ReactNode;
  readonly itemsSupported: boolean;
  /** `host.work.items.read`: work rows open into their history. */
  readonly readSupported: boolean;
  /** `host.factory.metrics.custom`: custom metric widgets draw their figures. */
  readonly customSupported: boolean;
}

export function FactoryDashboard(props: FactoryDashboardProps): ReactNode {
  const target = use(DashboardRequestContext);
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
        {target !== null ? (
          <div
            className={
              target.selecting
                ? "flex min-w-0 flex-1 flex-wrap items-center gap-2"
                : "hidden"
            }
          >
            <span role="status" className="flex-1 text-ui-sm text-primary">
              Select a widget or the whole dashboard.
            </span>
            <DashboardRequest widget={null} />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={target.cancelSelection}
            >
              Cancel
            </Button>
          </div>
        ) : null}
        <div
          className={
            target?.selecting
              ? "hidden"
              : "flex min-w-0 flex-1 flex-wrap items-center gap-2"
          }
        >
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
        {props.requestTool}
      </div>
      {widgets.length === 0 ? (
        <p className="text-muted-foreground">
          No dashboard widgets are visible.
        </p>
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
        {target === null || target.selecting ? null : (
          <section
            className={cn(
              "flex min-w-0 flex-col items-start gap-2 rounded-lg border border-dashed border-border/60 p-3",
              factoryWidgetSpanClass(4),
            )}
            aria-label="Change this dashboard"
            data-testid="factory-dashboard-ask-slot"
          >
            <h3 className="text-ui-sm font-medium text-foreground">
              Want a different chart?
            </h3>
            <p className="text-ui-xs text-muted-foreground">
              A bot can add, change, resize or remove any chart here.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={target.startSelection}
            >
              <MessageSquarePlus />
              Ask a bot
            </Button>
          </section>
        )}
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
    readonly widget: DashboardWidgetConfig;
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
          hiddenByLabels={plan.hiddenByLabels.has(widget.widgetId)}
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
  }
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
