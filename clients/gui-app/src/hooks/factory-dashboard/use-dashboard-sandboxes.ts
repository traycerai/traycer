import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useSandboxReadsEnabled } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useTaskSandboxRows,
  type TaskSandboxRows,
} from "@/hooks/sandboxes/use-task-sandbox-rows";
import {
  taskSandboxReporting,
  useTaskSandboxList,
} from "@/hooks/usage-analytics/use-task-sandbox-list";
import {
  useTaskSandboxView,
  type TaskSandboxView,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import type { SandboxUsagePaging } from "@/components/usage-analytics/sandbox-usage-summary";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";

const METHOD = "host.usage.sandboxSummary";

export interface DashboardSandboxes {
  /** `null` while nothing is known to be charged. */
  readonly view: TaskSandboxView | null;
  /** Why there is no view to draw. */
  readonly without: "loading" | "unavailable" | "no charges";
  /** The rows are by charge, though time awake was asked for. */
  readonly byChargeInstead: boolean;
  readonly paging: SandboxUsagePaging;
  /** The task runs on no sandbox, and never did. */
  readonly hasNone: boolean;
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
  const readable = useSandboxReadsEnabled();
  const list = useTaskSandboxList({
    client,
    epicId,
    windowDays: range.windowDays,
    sortBy: version !== null && version.major >= 2 ? sortBy : "charge",
    pageRows: limit,
    enabled: open && version !== null,
    reporting: taskSandboxReporting(taskData),
  });
  const known = taskData.membershipResolved && taskData.listAvailable;
  const view = useTaskSandboxView({
    summary: list.summary,
    loading: list.loading,
    hasMore: list.paging.hasMore,
    taskRows: known ? taskData.taskRows : null,
    taskHosts: taskData.hosts,
    sandboxes: taskData.rows,
  });
  return {
    view,
    without: withoutView(taskData, readable, list.loading),
    byChargeInstead: sortBy === "awake" && list.summary?.sortedBy === "charge",
    paging: list.paging,
    hasNone: neverOnSandbox(taskData),
  };
}

function withoutView(
  taskData: TaskSandboxRows,
  readable: boolean,
  loading: boolean,
): DashboardSandboxes["without"] {
  if (loading) return "loading";
  if (taskData.membershipResolved && taskData.listAvailable)
    return "no charges";
  return !readable || taskData.listError || taskData.hosts.kind === "error"
    ? "unavailable"
    : "loading";
}

function neverOnSandbox(taskData: TaskSandboxRows): boolean {
  const { hosts, listAvailable, membershipResolved, taskRows } = taskData;
  return (
    membershipResolved &&
    listAvailable &&
    taskRows.length === 0 &&
    hosts.kind === "hosts" &&
    hosts.hosts.every((host) => host.sandboxEnd === null)
  );
}
