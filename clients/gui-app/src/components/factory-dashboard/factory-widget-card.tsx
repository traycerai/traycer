import { DashboardRequest } from "./dashboard-request";
import type { CSSProperties, ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { factoryWidgetSpanClass } from "@/lib/factory-dashboard/factory-dashboard-layout";
import type {
  FactoryBarRow,
  FactoryTableRow,
} from "@/lib/factory-dashboard/factory-work-figures";
import { cn } from "@/lib/utils";

export function FactoryWidgetCard(props: {
  readonly widgetId: string;
  readonly title: string;
  readonly span: 1 | 2 | 4;
  readonly controls: ReactNode;
  /** Scope or coverage the figures carry, shown under them. */
  readonly notes: readonly string[];
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      className={cn(
        "group/widget flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card/40 p-3",
        factoryWidgetSpanClass(props.span),
      )}
      aria-label={props.title}
      data-testid={`factory-widget-${props.widgetId}`}
    >
      {/* The controls take a second line before they squeeze the title. */}
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <h3 className="min-w-[min(100%,8rem)] flex-1 py-1 text-ui-sm font-medium wrap-anywhere text-pretty text-foreground">
          {props.title}
        </h3>
        <div className="ms-auto flex max-w-full items-center gap-1">
          {props.controls}
          {/* Quiet until the card is pointed at: every card has one. */}
          <span className="opacity-0 transition-opacity group-focus-within/widget:opacity-100 group-hover/widget:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:opacity-100">
            <DashboardRequest
              widget={{ widgetId: props.widgetId, title: props.title }}
            />
          </span>
        </div>
      </div>
      {props.children}
      {props.notes.map((note) => (
        <p key={note} className="text-ui-xs text-muted-foreground">
          {note}
        </p>
      ))}
    </section>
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
  readonly value: string;
  readonly detail: string | null;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span
        className="truncate text-title-lg font-semibold text-foreground"
        data-testid="factory-stat-value"
      >
        {props.value}
      </span>
      {props.detail === null ? null : (
        <span
          className="truncate text-ui-xs text-muted-foreground"
          data-testid="factory-stat-detail"
        >
          {props.detail}
        </span>
      )}
    </div>
  );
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
    <ul className="flex flex-col gap-2" data-testid="factory-bars">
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
