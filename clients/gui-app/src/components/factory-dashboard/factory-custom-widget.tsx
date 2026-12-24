import { useId, useMemo, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import type {
  FactoryCustomMetricDefinition,
  FactoryCustomMetricWidget,
  HostFactoryMetricsCustomResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardBarChart } from "@/components/factory-dashboard/dashboard-bar-chart";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  FactoryNotByLabel,
  FactoryStatBody,
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import {
  dashboardChartHeight,
  STAT_HEIGHT,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import { useFactoryCustomMetricQuery } from "@/hooks/factory-dashboard/use-factory-custom-metric-query";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import {
  buildCustomChart,
  customDefinitionFacts,
  customIsEmpty,
  customLastObserved,
  customRefusalCopy,
  customStatFigure,
  customTargetView,
  customTotalValue,
  customWidgetNotes,
} from "@/lib/factory-dashboard/factory-custom-metrics";
import {
  factoryWidgetTitle,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";

type CustomMetricQuery =
  SingleHostQueryResult<HostFactoryMetricsCustomResponse>;

/**
 * A metric a bot defined and its monitors publish, drawn as the widget's
 * configuration asks: the period's figure, or one value a day. It always says
 * that agents report it, and its "About" region shows the definition version it
 * is pinned to and when it was last reported.
 */
export function FactoryCustomWidget(props: {
  readonly widget: FactoryCustomMetricWidget;
}): ReactNode {
  const { widget } = props;
  const { client, epicId, hostId, labelFilter, open, range } =
    useDashboardTabScope();
  const supported = useHostSupportsMethod(
    hostId,
    "host.factory.metrics.custom",
  );
  const weekly = range.weekly && widget.visualization === "timeseries";
  const title = factoryWidgetTitle(widget, "all");
  const aboutId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const query = useFactoryCustomMetricQuery({
    client,
    epicId,
    windowDays: range.windowDays,
    query: widget.query,
    enabled: open && supported,
  });
  const filtered = labelFilter.length > 0;
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={weekly ? perWeekTitle(title) : title}
      span={widget.layout.span}
      frame="card"
      controls={
        <AboutToggle
          offered={query.data !== undefined && !filtered}
          open={aboutOpen}
          onOpenChange={setAboutOpen}
          controlsId={aboutId}
        />
      }
      notes={filtered ? [] : customWidgetNotes(widget, query.data)}
    >
      {filtered ? (
        <FactoryNotByLabel />
      ) : (
        <CustomWidgetState
          widget={widget}
          supported={supported}
          weekly={weekly}
          query={query}
        />
      )}
      {aboutOpen && !filtered && query.data !== undefined ? (
        <CustomDefinitionDetails response={query.data} regionId={aboutId} />
      ) : null}
    </FactoryWidgetCard>
  );
}

function AboutToggle(props: {
  readonly offered: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly controlsId: string;
}): ReactNode {
  if (!props.offered) return null;
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-expanded={props.open}
      aria-controls={props.controlsId}
      data-testid="factory-custom-about-toggle"
      onClick={() => props.onOpenChange(!props.open)}
    >
      <Info data-icon="inline-start" aria-hidden />
      About
    </Button>
  );
}

/** The pinned definition: what the figure is and how it is combined. */
function CustomDefinitionDetails(props: {
  readonly response: HostFactoryMetricsCustomResponse;
  readonly regionId: string;
}): ReactNode {
  const { response } = props;
  const { definition } = response;
  return (
    <div
      id={props.regionId}
      role="region"
      aria-label={`About ${definition.name}`}
      className="flex min-w-0 flex-col gap-1 rounded-md border border-border/60 bg-background/40 p-2 text-ui-xs"
      data-testid="factory-custom-definition"
    >
      <ul className="flex flex-col gap-0.5 text-muted-foreground">
        {customDefinitionFacts(definition).map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
        <li>{customLastObserved(response)}</li>
      </ul>
    </div>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

function customFigureHeight(widget: FactoryCustomMetricWidget): string {
  return widget.visualization === "stat"
    ? STAT_HEIGHT
    : dashboardChartHeight("wide");
}

/** What the widget can show right now: a refusal, a wait, or its figure. */
function CustomWidgetState(props: {
  readonly widget: FactoryCustomMetricWidget;
  readonly supported: boolean;
  readonly weekly: boolean;
  readonly query: CustomMetricQuery;
}): ReactNode {
  const { query } = props;
  if (!props.supported) {
    return <p className={MUTED_TEXT}>Not available here yet.</p>;
  }
  if (query.data === undefined && query.error !== null) {
    return (
      <CustomWidgetError
        widget={props.widget}
        query={query}
        error={query.error}
      />
    );
  }
  if (query.data === undefined) {
    return <Skeleton className={customFigureHeight(props.widget)} />;
  }
  if (customIsEmpty(query.data)) {
    return <NothingReported widget={props.widget} response={query.data} />;
  }
  if (props.widget.visualization === "stat") {
    return <CustomStat response={query.data} />;
  }
  return (
    <CustomChart
      widget={props.widget}
      weekly={props.weekly}
      response={query.data}
    />
  );
}

/** A period no agent reported in, and the way to have one report. */
function NothingReported(props: {
  readonly widget: FactoryCustomMetricWidget;
  readonly response: HostFactoryMetricsCustomResponse;
}): ReactNode {
  const { onAskAgent } = useDashboardTabScope();
  const figure = customStatFigure(props.response);
  const title = factoryWidgetTitle(props.widget, "all");
  return (
    <>
      <FactoryStatBody value={figure.value} details={[figure.detail]} />
      {onAskAgent === null ? null : (
        <span className="flex" data-usage-export-exclude="">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="factory-custom-ask"
            onClick={() => onAskAgent(`Report ${title}.`)}
          >
            Ask an agent to report this
          </Button>
        </span>
      )}
    </>
  );
}

function CustomWidgetError(props: {
  readonly widget: FactoryCustomMetricWidget;
  readonly query: CustomMetricQuery;
  readonly error: NonNullable<CustomMetricQuery["error"]>;
}): ReactNode {
  const refusal = customRefusalCopy(props.error, props.widget);
  if (refusal !== null) return <p className={MUTED_TEXT}>{refusal}</p>;
  return (
    <FactoryWidgetFailed
      height={customFigureHeight(props.widget)}
      onRetry={() => void props.query.refetch()}
    />
  );
}

function CustomStat(props: {
  readonly response: HostFactoryMetricsCustomResponse;
}): ReactNode {
  const figure = customStatFigure(props.response);
  return (
    <>
      <FactoryStatBody value={figure.value} details={[figure.detail]} />
      <CustomTarget
        definition={props.response.definition}
        value={customTotalValue(props.response)}
      />
    </>
  );
}

/** The target, and for the period's figure whether it was met. */
function CustomTarget(props: {
  readonly definition: FactoryCustomMetricDefinition;
  readonly value: number | null;
}): ReactNode {
  const target = customTargetView(props.definition, props.value);
  if (target === null) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground"
      data-testid="factory-custom-target"
    >
      <span>{target.label}</span>
      <TargetBadge met={target.met} />
    </div>
  );
}

function TargetBadge(props: { readonly met: boolean | null }): ReactNode {
  if (props.met === null) return null;
  if (props.met) return <Badge variant="success">Met</Badge>;
  return <Badge variant="destructive">Missed</Badge>;
}

function CustomChart(props: {
  readonly widget: FactoryCustomMetricWidget;
  readonly weekly: boolean;
  readonly response: HostFactoryMetricsCustomResponse;
}): ReactNode {
  const { widget, response, weekly } = props;
  const chart = useMemo(
    () => buildCustomChart({ widget, response, weekly }),
    [widget, response, weekly],
  );
  return (
    <>
      <DashboardBarChart
        columns={chart.columns}
        scale={chart.scale}
        weekly={weekly}
        formatValue={chart.formatValue}
        caption={factoryWidgetTitle(widget, "all")}
        totals={null}
        size="wide"
      />
      <CustomTarget definition={response.definition} value={null} />
    </>
  );
}
