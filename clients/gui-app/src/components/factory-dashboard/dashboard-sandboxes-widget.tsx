import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { DashboardListLoading } from "@/components/factory-dashboard/dashboard-list-loading";
import { DashboardSandboxList } from "@/components/factory-dashboard/dashboard-sandbox-list";
import { ChartControls } from "@/components/factory-dashboard/changes/chart-menu";
import {
  FactoryWidgetCard,
  FactoryWidgetFrame,
} from "@/components/factory-dashboard/factory-widget-card";
import {
  useDashboardSandboxes,
  type DashboardSandboxes,
} from "@/hooks/factory-dashboard/use-dashboard-sandboxes";
import type { TaskSandboxView } from "@/hooks/usage-analytics/use-task-sandbox-view";
import {
  SANDBOX_USAGE_UNAVAILABLE,
  sandboxCharge,
  sandboxTotalNote,
} from "@/lib/factory-dashboard/dashboard-sandbox-figures";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type SandboxesWidget = DashboardWidgetOf<"sandboxes">;

/** The task's charged sandboxes: one line that opens the list, or the list. */
export function DashboardSandboxesWidget(props: {
  readonly widget: SandboxesWidget;
}): ReactNode {
  const { widget } = props;
  const sandboxes = useDashboardSandboxes(widget.query);
  if (widget.visualization === "table")
    return <SandboxesTable widget={widget} sandboxes={sandboxes} />;
  return sandboxes.view === null ? null : (
    <SandboxesLine
      widget={widget}
      view={sandboxes.view}
      sandboxes={sandboxes}
    />
  );
}

/** The charge of all of them; `null` where there is none to name. */
function totalCharge(view: TaskSandboxView): string | null {
  if (view.loading) return "Loading…";
  return view.empty ? null : sandboxCharge(view.chargedMc);
}

function orderNote(sandboxes: DashboardSandboxes): readonly string[] {
  return sandboxes.byChargeInstead ? ["Largest charge first."] : [];
}

/** A line with the total, for a task that was charged for a sandbox. */
function SandboxesLine(props: {
  readonly widget: SandboxesWidget;
  readonly view: TaskSandboxView;
  readonly sandboxes: DashboardSandboxes;
}): ReactNode {
  const { widget, view, sandboxes } = props;
  const title = factoryWidgetTitle(widget, "all");
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  // The open list says it itself.
  const totalNote = expanded ? null : sandboxTotalNote(view);
  return (
    <FactoryWidgetFrame
      widgetId={widget.widgetId}
      title={title}
      span={widget.layout.span}
      frame="list"
    >
      <div
        className={cn(
          "flex items-center gap-1 border-t border-border",
          // The open list rules itself off.
          !expanded && "border-b",
        )}
      >
        <h3 className="min-w-0 flex-1 text-ui-sm">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            className="flex min-h-11 w-full items-center gap-2 rounded-sm py-2.5 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            data-testid="dashboard-sandboxes-toggle"
            onClick={() => setExpanded(!expanded)}
          >
            <span className="min-w-0 flex-1">
              <span className="font-medium">{title}</span>{" "}
              <span className="text-ui-xs text-muted-foreground">
                charged separately; a sandbox shared with other tasks shows its
                full charge
              </span>
              {totalNote === null ? null : (
                <span className="block text-ui-xs text-muted-foreground">
                  {totalNote}
                </span>
              )}
            </span>
            <span className="font-medium tabular-nums">
              {totalCharge(view)}
            </span>
            <ChevronRight
              aria-hidden
              data-usage-export-exclude=""
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                expanded && "rotate-90",
              )}
            />
          </button>
        </h3>
        <ChartControls
          widgetId={widget.widgetId}
          title={title}
          asTable={false}
          onAsTableChange={null}
        />
      </div>
      <div id={listId} hidden={!expanded}>
        <DashboardSandboxList view={view} paging={sandboxes.paging} />
        <RetrySandboxes onRetry={sandboxes.onRetry} />
        {orderNote(sandboxes).map((note) => (
          <p key={note} className="text-ui-xs text-muted-foreground">
            {note}
          </p>
        ))}
      </div>
    </FactoryWidgetFrame>
  );
}

function SandboxesTable(props: {
  readonly widget: SandboxesWidget;
  readonly sandboxes: DashboardSandboxes;
}): ReactNode {
  const { widget, sandboxes } = props;
  const { view } = sandboxes;
  const total = view === null ? null : totalCharge(view);
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame="list"
      controls={
        total === null ? null : (
          <span className="shrink-0 pt-0.5 text-ui-sm font-medium tabular-nums">
            {total}
          </span>
        )
      }
      notes={[
        ...orderNote(sandboxes),
        "Charged separately. A sandbox shared with other tasks shows its full charge.",
      ]}
    >
      {view === null ? (
        <WithoutSandboxes without={sandboxes.without} />
      ) : (
        <DashboardSandboxList view={view} paging={sandboxes.paging} />
      )}
      <RetrySandboxes onRetry={sandboxes.onRetry} />
    </FactoryWidgetCard>
  );
}

function RetrySandboxes(props: {
  readonly onRetry: DashboardSandboxes["onRetry"];
}): ReactNode {
  if (props.onRetry === null) return null;
  return (
    <div className="pt-1.5">
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

function WithoutSandboxes(props: {
  readonly without: DashboardSandboxes["without"];
}): ReactNode {
  if (props.without === "loading") return <DashboardListLoading lines="two" />;
  return (
    <p className="text-ui-sm text-muted-foreground">
      {props.without === "unavailable"
        ? SANDBOX_USAGE_UNAVAILABLE
        : "No sandbox charges in this period."}
    </p>
  );
}
