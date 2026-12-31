import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useTaskDashboard } from "@/hooks/factory-dashboard/use-task-dashboard";
import { dashboardRowTabs } from "@/lib/factory-dashboard/dashboard-preview";
import {
  shownDashboardTab,
  visibleDashboardWidgets,
} from "@/lib/factory-dashboard/dashboard-tabs";
import type { HostRpcRegistry } from "@/lib/host";

/** Whether the open tab lists the task's sandboxes, whose charges open in it. */
export function useTabListsSandboxes(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  /** The tab asked for; `null` is the first. */
  readonly tabId: string | null;
  readonly enabled: boolean;
}): boolean {
  const { dashboard } = useTaskDashboard(input);
  return (
    dashboard !== null &&
    visibleDashboardWidgets(
      shownDashboardTab(
        dashboardRowTabs(dashboard).map(({ tab }) => tab),
        input.tabId,
      ),
    ).some((widget) => widget.source === "sandboxes")
  );
}
