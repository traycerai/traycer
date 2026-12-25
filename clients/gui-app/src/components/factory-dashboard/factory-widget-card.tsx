import { use, useState, type CSSProperties, type ReactNode } from "react";
import {
  ChartAsTableContext,
  ChartChangesContext,
} from "@/components/factory-dashboard/changes/chart-changes-context";
import { ChartControls } from "@/components/factory-dashboard/changes/chart-menu";
import { PickChart } from "@/components/factory-dashboard/changes/pick-chart";
import { DashboardFigureMore } from "@/components/factory-dashboard/dashboard-figure-more";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { factoryWidgetSpanClass } from "@/lib/factory-dashboard/factory-dashboard-layout";
import { NO_FIGURE } from "@/lib/factory-dashboard/factory-metric-value";
import type {
  FactoryBarRow,
  FactoryTableRow,
} from "@/lib/factory-dashboard/factory-work-figures";
import { cn } from "@/lib/utils";

interface FactoryWidgetFrameProps {
  readonly widgetId: string;
  /** Names the widget to a screen reader and to the agent asked to change it. */
  readonly title: string;
  readonly span: 1 | 2 | 4;
  readonly frame: "card" | "list";
  readonly children: ReactNode;
}

/**
 * A widget's place in its tab. `card` frames a figure or a chart; `list`
 * leaves a table unframed, as wide as the tab.
 */
export function FactoryWidgetFrame(props: FactoryWidgetFrameProps): ReactNode {
  const changes = use(ChartChangesContext);
  const mark = changes?.marks.get(props.widgetId);
  const picking = changes !== null && changes.picking !== null;
  return (
    <section
      className={cn(
        "relative isolate flex min-w-0 grow flex-col gap-1.5",
        props.frame === "card"
          ? "rounded-lg border border-border p-3"
          : "mt-2 rounded-lg",
        // A phone shows what a preview adds first; elsewhere its place counts.
        mark === "new" && "border-foreground @max-md:order-first",
        mark === "hidden" && "opacity-60",
        factoryWidgetSpanClass(props.span),
      )}
      aria-label={props.title}
      data-testid={`factory-widget-${props.widgetId}`}
    >
      <PickChart widgetId={props.widgetId} title={props.title} />
      <div inert={picking} className="contents">
        {props.children}
      </div>
    </section>
  );
}

/** A framed widget: its title, what it draws, and the notes its figures carry. */
export function FactoryWidgetCard(
  props: FactoryWidgetFrameProps & {
    /** A heading that is more than the title's words, drawn in its place. */
    readonly heading?: ReactNode;
    readonly controls: ReactNode;
    /** Scope or coverage the figures carry, shown under them. */
    readonly notes: readonly string[];
  },
): ReactNode {
  const [asTable, setAsTable] = useState(false);
  return (
    <FactoryWidgetFrame
      widgetId={props.widgetId}
      title={props.title}
      span={props.span}
      frame={props.frame}
    >
      <div className="flex min-h-6 min-w-0 items-start justify-between gap-1 text-muted-foreground">
        {props.heading ?? (
          <h3 className="min-w-0 truncate pt-0.5 text-ui-sm font-medium text-foreground">
            {props.title}
          </h3>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <ChartControls
            widgetId={props.widgetId}
            title={props.title}
            asTable={asTable}
            onAsTableChange={setAsTable}
          />
          {props.controls}
        </div>
      </div>
      <ChartAsTableContext value={asTable}>
        {props.children}
      </ChartAsTableContext>
      {props.notes.map((note) => (
        <p key={note} className="text-ui-xs text-muted-foreground">
          {note}
        </p>
      ))}
    </FactoryWidgetFrame>
  );
}

/**
 * One widget whose figures did not arrive, at the height it would have had,
 * while the rest of its tab stays.
 */
export function FactoryWidgetFailed(props: {
  readonly height: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-start justify-center gap-1.5",
        props.height,
      )}
      data-testid="factory-widget-failed"
    >
      <p className="text-ui-sm font-medium">This chart did not load</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** A segmented choice in a widget's header: the dialog's toggle anatomy. */
export function FactoryChoiceToggle<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
  }>;
  readonly onChange: (value: Value) => void;
  readonly testIdPrefix: string;
}): ReactNode {
  return (
    <Tabs
      value={props.value}
      onValueChange={(next) => {
        const option = props.options.find((entry) => entry.value === next);
        if (option !== undefined) props.onChange(option.value);
      }}
    >
      <TabsList aria-label={props.label}>
        {props.options.map((option) => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            className="pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1.5"
            data-testid={`${props.testIdPrefix}-${option.value}`}
          >
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function FactoryStatBody(props: {
  /** The figure, or a control that opens what it counts. */
  readonly value: ReactNode;
  /** What the figure is made of, said on hover, focus or a press. */
  readonly more?: string | null;
  /** What the figure covers, a line each. */
  readonly details: readonly string[];
}): ReactNode {
  const { more = null, value } = props;
  return (
    <div className="@container flex min-w-0 flex-col gap-0.5">
      <span
        className="truncate text-title-lg font-semibold text-foreground"
        style={
          typeof value === "string"
            ? { fontSize: fittedFigureSize(value) }
            : undefined
        }
        data-testid="factory-stat-value"
      >
        {more === null ? (
          value
        ) : (
          <DashboardFigureMore more={more}>{value}</DashboardFigureMore>
        )}
      </span>
      {props.details.map((detail) => (
        <span
          key={detail}
          className="text-pretty text-ui-xs text-muted-foreground"
          data-testid="factory-stat-detail"
        >
          {detail}
        </span>
      ))}
    </div>
  );
}

/** In place of a figure or chart that a work label cannot narrow. */
export function FactoryNotByLabel(): ReactNode {
  return (
    <FactoryStatBody value={NO_FIGURE} details={["Not available by label"]} />
  );
}

/** The most a figure's characters average, in ems. */
const FIGURE_CHARACTER_EM = 0.56;

/** The title size, or as large as fits a narrow card without cutting it. */
function fittedFigureSize(value: string): string {
  const ems = (value.length * FIGURE_CHARACTER_EM).toFixed(2);
  return `min(var(--text-title-lg), calc(100cqi / ${ems}))`;
}

/** Horizontal bars, one row per group, longest first or in reading order. */
export function FactoryBarsBody(props: {
  readonly rows: readonly FactoryBarRow[];
  readonly empty: string;
}): ReactNode {
  const longest = Math.max(0, ...props.rows.map((row) => row.magnitude));
  if (props.rows.length === 0) {
    return <p className="text-ui-sm text-muted-foreground">{props.empty}</p>;
  }
  return (
    <ul
      className="usage-chart-root flex flex-col gap-2"
      data-testid="factory-bars"
    >
      {props.rows.map((row) => (
        <li
          key={row.key}
          className="flex flex-wrap items-center gap-x-3 gap-y-1"
          data-testid={`factory-bar-${row.key}`}
        >
          <span className="w-28 min-w-0 shrink truncate text-ui-sm text-foreground">
            {row.label}
          </span>
          <span
            aria-hidden
            className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-foreground/8"
          >
            <span
              className="block h-full rounded-full bg-[var(--swatch)]"
              style={
                {
                  width: `${String(longest === 0 ? 0 : (row.magnitude / longest) * 100)}%`,
                  "--swatch": row.secondary
                    ? "var(--usage-series-2)"
                    : "var(--usage-series-1)",
                } as CSSProperties
              }
            />
          </span>
          <span className="min-w-12 shrink-0 text-right text-ui-sm font-medium tabular-nums text-foreground">
            {row.value}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function FactoryRowsTable(props: {
  readonly columns: readonly string[];
  readonly rows: readonly FactoryTableRow[];
  readonly empty: string;
}): ReactNode {
  if (props.rows.length === 0) {
    return <p className="text-ui-sm text-muted-foreground">{props.empty}</p>;
  }
  return (
    <div className="max-h-60 overflow-auto">
      <table className="w-full text-left text-ui-sm tabular-nums">
        <thead className="text-ui-xs text-muted-foreground">
          <tr>
            {props.columns.map((column) => (
              <th key={column} scope="col" className="py-1 font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <tr key={row.key} className="border-t border-border/60">
              {row.cells.map((cell) => (
                <td key={cell.column} className="py-1 text-foreground">
                  {cell.value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
