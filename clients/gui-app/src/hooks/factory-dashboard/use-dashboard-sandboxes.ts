import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useTaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import {
  taskSandboxReporting,
  useTaskSandboxList,
} from "@/hooks/usage-analytics/use-task-sandbox-list";
import {
  readableSummary,
  useTaskSandboxView,
  type TaskSandboxView,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import type { SandboxUsagePaging } from "@/components/usage-analytics/sandbox-usage-summary";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";

const METHOD = "host.usage.sandboxSummary";

export interface DashboardSandboxes {
  /** `null` while nothing is known to be charged. */
  readonly view: TaskSandboxView | null;
  /** Why there is no view to draw. */
  readonly without: "loading" | "unavailable" | "no charges";
  /** The task runs on no sandbox, and never did. */
  readonly hasNone: boolean;
  /** The rows are by charge, though time awake was asked for. */
  readonly byChargeInstead: boolean;
  /** `null` unless the charges could not be read. */
  readonly onRetry: (() => void) | null;
  readonly paging: SandboxUsagePaging;
}

/**
 * The tab's sandbox charges. A computer that orders by charge alone is not
 * asked for another order.
 */
export function useDashboardSandboxes(
  query: DashboardWidgetOf<"sandboxes">["query"],
): DashboardSandboxes {
  const { limit, sortBy } = query;
  const { client, epicId, hostId, open, range } = useDashboardTabScope();
  const version = useHostMethodSchemaVersion(hostId, METHOD);
  const taskData = useTaskSandboxRows(epicId);
  const list = useTaskSandboxList({
    client,
    epicId,
    windowDays: range.windowDays,
    sortBy: version !== null && version.major >= 2 ? sortBy : "charge",
    pageRows: limit,
    enabled: open && version !== null,
    reporting: taskSandboxReporting(taskData),
  });
  const { hosts } = taskData;
  const { retry } = list;
  const known = taskData.membershipResolved && taskData.listAvailable;
  const view = useTaskSandboxView({
    epicId,
    summary: list.summary,
    loading: list.loading,
    hasMore: list.paging.hasMore,
    taskRows: known ? taskData.taskRows : null,
    taskHosts: hosts,
    sandboxes: taskData.rows,
  });
  return {
    view,
    without: withoutView({
      loading: list.loading || taskData.listPending,
      read: known && readableSummary(list.summary) !== null,
    }),
    hasNone:
      known &&
      taskData.taskRows.length === 0 &&
      hosts.kind === "hosts" &&
      hosts.hosts.every((host) => host.sandboxEnd === null),
    byChargeInstead: sortBy === "awake" && list.summary?.sortedBy === "charge",
    onRetry: retry === null ? null : () => retryDashboardRead(hostId, retry),
    paging: list.paging,
  };
}

/** Only charges that were read can say there were none. */
function withoutView(charges: {
  readonly loading: boolean;
  readonly read: boolean;
}): DashboardSandboxes["without"] {
  if (charges.loading) return "loading";
  return charges.read ? "no charges" : "unavailable";
}
