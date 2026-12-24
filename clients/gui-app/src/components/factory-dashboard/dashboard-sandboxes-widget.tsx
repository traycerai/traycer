import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { SandboxUsageSummary } from "@/components/usage-analytics/sandbox-usage-summary";
import { Button } from "@/components/ui/button";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { FactoryWidgetCard } from "@/components/factory-dashboard/factory-widget-card";
import { useDashboardSandboxes } from "@/hooks/factory-dashboard/use-dashboard-sandboxes";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { openSandboxUsage } from "@/stores/sandboxes/sandbox-usage-navigation";
import { cn } from "@/lib/utils";

/**
 * The task's charged sandboxes: one line with their total that opens the
 * list, or the list itself. Nothing for a task no sandbox was charged to.
 */
export function DashboardSandboxesWidget(props: {
  readonly widget: DashboardWidgetOf<"sandboxes">;
}): ReactNode {
  const { widget } = props;
  const { epicId } = useDashboardTabScope();
  const { list, roster } = useDashboardSandboxes(widget.query.sortBy);
  const listId = useId();
  const collapsible = widget.visualization === "stat";
  const [expanded, setExpanded] = useState(!collapsible);
  const charged = list.summary?.totals?.settledAmountMc ?? null;
  if (charged === null && collapsible) return null;
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      span={widget.layout.span}
      frame="list"
      controls={
        collapsible && charged !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={`Sandboxes, ${formatSandboxMillicredits(charged)}`}
            data-testid="dashboard-sandboxes-toggle"
            onClick={() => setExpanded(!expanded)}
          >
            {formatSandboxMillicredits(charged)}
            <ChevronRight
              data-icon="inline-end"
              aria-hidden
              data-usage-export-exclude=""
              className={cn("transition-transform", expanded && "rotate-90")}
            />
          </Button>
        ) : null
      }
      notes={
        collapsible
          ? [
              "Charged separately. A sandbox shared with other tasks shows its full charge.",
            ]
          : []
      }
    >
      <div id={listId} hidden={!expanded}>
        <SandboxUsageSummary
          scope="task"
          {...list}
          {...roster}
          onSelect={(sandboxId, name) =>
            openSandboxUsage(epicId, sandboxId, name)
          }
        />
      </div>
    </FactoryWidgetCard>
  );
}
