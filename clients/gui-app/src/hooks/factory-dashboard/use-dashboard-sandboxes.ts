import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useTaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import {
  taskSandboxOverviewRows,
  taskSandboxReporting,
  useTaskSandboxList,
} from "@/hooks/usage-analytics/use-task-sandbox-list";

const METHOD = "host.usage.sandboxSummary";

/**
 * The tab's sandbox charges. A computer that orders by charge alone is not
 * asked for another order.
 */
export function useDashboardSandboxes(sortBy: "charge" | "awake") {
  const { client, epicId, hostId, open, range } = useDashboardTabScope();
  const version = useHostMethodSchemaVersion(hostId, METHOD);
  const taskData = useTaskSandboxRows(epicId);
  const list = useTaskSandboxList({
    client,
    epicId,
    windowDays: range.windowDays,
    sortBy: version !== null && version.major >= 2 ? sortBy : "charge",
    enabled: open && version !== null,
    reporting: taskSandboxReporting(taskData),
  });
  const roster = taskSandboxOverviewRows(taskData);
  const { hosts } = taskData;
  return {
    list,
    roster,
    /** The task runs on no sandbox, and never did. */
    hasNone:
      roster.taskRows?.length === 0 &&
      hosts.kind === "hosts" &&
      hosts.hosts.every((host) => host.sandboxEnd === null),
  };
}
