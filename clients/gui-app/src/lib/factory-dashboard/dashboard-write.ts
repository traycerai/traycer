import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  FACTORY_DASHBOARD_TABS_MAX,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  type FactoryDashboardRefusal,
  type HostFactoryDashboardWriteResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const REFUSAL_COPY: Readonly<Record<FactoryDashboardRefusal["rule"], string>> =
  {
    too_many_tabs: `A dashboard can have ${String(FACTORY_DASHBOARD_TABS_MAX)} tabs. Remove one first.`,
    too_many_widgets: `A tab can have ${String(FACTORY_DASHBOARD_WIDGETS_MAX)} charts. Remove one first.`,
    last_tab: "A dashboard keeps at least one tab.",
    title_taken: "Another tab has this name.",
    tab_missing: "This tab was removed.",
    tab_exists: "This tab is already there.",
    preview_waiting: "Keep or discard the waiting preview first.",
    not_built_in: "Only Overview, Work and Usage have a default.",
  };

function dashboardKey(hostId: string | null, epicId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "host.factory.dashboard.get">(
    hostId,
    "host.factory.dashboard.get",
    { epicId },
  );
}

/**
 * Every answer to a write carries the dashboard in force, which is drawn at
 * once. A stale or refused write changed nothing, and says so.
 */
export function drawDashboardWriteAnswer(
  queryClient: QueryClient,
  hostId: string | null,
  epicId: string,
  response: HostFactoryDashboardWriteResponse,
): void {
  queryClient.setQueriesData(
    { queryKey: dashboardKey(hostId, epicId) },
    response.dashboard,
  );
  if (response.outcome === "stale") {
    toast("The dashboard changed in the meantime. Check it, then try again.");
  }
  if (response.refusal !== null) toast(REFUSAL_COPY[response.refusal.rule]);
}

export function refetchDashboard(
  queryClient: QueryClient,
  hostId: string | null,
  epicId: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: dashboardKey(hostId, epicId),
  });
}
