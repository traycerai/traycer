import type { ReactNode } from "react";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard";
import { DashboardAgentsWidget } from "@/components/factory-dashboard/dashboard-agents-widget";
import { DashboardSandboxesWidget } from "@/components/factory-dashboard/dashboard-sandboxes-widget";
import { DashboardSummaryWidget } from "@/components/factory-dashboard/dashboard-summary-widget";
import { DashboardUsageWidget } from "@/components/factory-dashboard/dashboard-usage-widget";
import { FactoryCustomWidget } from "@/components/factory-dashboard/factory-custom-widget";
import { FactoryItemsWidget } from "@/components/factory-dashboard/factory-recent-work";
import { FactoryWorkWidget } from "@/components/factory-dashboard/factory-work-widget";

/**
 * One widget, drawn by where its figures come from, on whatever tab it is.
 * Each component takes the widget alone and reads the tab from its scope.
 */
export function DashboardWidget(props: {
  readonly widget: FactoryWidgetV2;
}): ReactNode {
  const { widget } = props;
  switch (widget.source) {
    case "work":
      return <FactoryWorkWidget widget={widget} />;
    case "usage":
      return <DashboardUsageWidget widget={widget} />;
    case "items":
      return <FactoryItemsWidget widget={widget} />;
    case "custom":
      return <FactoryCustomWidget widget={widget} />;
    case "agents":
      return <DashboardAgentsWidget widget={widget} />;
    case "sandboxes":
      return <DashboardSandboxesWidget widget={widget} />;
    case "summary":
      return <DashboardSummaryWidget widget={widget} />;
    default: {
      const _exhaustive: never = widget;
      return _exhaustive;
    }
  }
}
