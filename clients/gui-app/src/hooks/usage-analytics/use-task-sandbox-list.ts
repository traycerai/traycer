import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SandboxUsagePaging } from "@/components/usage-analytics/sandbox-usage-summary";
import type { TaskSandboxRows } from "@/hooks/sandboxes/use-task-sandbox-rows";
import { useTaskSandboxUsage } from "@/hooks/usage-analytics/use-sandbox-usage-summary-query";
import type { HostRpcRegistry } from "@/lib/host";

/** Whether the task's sandbox charges may be read, and for which hosts. */
export interface SandboxReporting {
  readonly enabled: boolean;
  readonly membershipKey: string | null;
  readonly membershipPending: boolean;
}

/** Charges are read once the task's hosts are known, and again when they change. */
export function taskSandboxReporting(
  taskData: TaskSandboxRows,
): SandboxReporting {
  const { hosts } = taskData;
  const membershipFresh =
    taskData.membershipResolved &&
    !(hosts.kind === "hosts" && hosts.stale === true);
  const hostIds =
    hosts.kind === "hosts" ? hosts.hosts.map((host) => host.hostId).sort() : [];
  return {
    enabled: membershipFresh,
    membershipKey: membershipFresh ? JSON.stringify(hostIds) : null,
    membershipPending: hosts.kind === "none" && hosts.pending === true,
  };
}

/** The task's list of charged sandboxes, as its section draws it. */
export function useTaskSandboxList(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly sortBy: "charge" | "awake";
  readonly pageRows: number;
  readonly enabled: boolean;
  readonly reporting: SandboxReporting;
}): {
  readonly summary: HostSandboxUsageSummaryResponse | null;
  readonly loading: boolean;
  /** Reads the charges again; `null` unless the last read of them failed. */
  readonly retry: (() => Promise<unknown>) | null;
  readonly paging: SandboxUsagePaging;
} {
  const { reporting } = input;
  // Read under a sandbox's detail too, so its row is there to take the focus,
  // and the pages read so far are still listed, when the detail closes.
  const query = useTaskSandboxUsage({
    client: input.client,
    epicId: input.epicId,
    windowDays: input.windowDays,
    sortBy: input.sortBy,
    pageRows: input.pageRows,
    enabled: input.enabled && reporting.enabled,
    membershipKey: reporting.membershipKey,
  });
  const { isEnabled, isFetchingNextPage, isFetchNextPageError } = query;
  const reloading = query.isFetching && !isFetchingNextPage;
  const unread = query.isError && !isFetchNextPageError;
  return {
    summary: isEnabled && !reloading && !unread ? (query.data ?? null) : null,
    loading: reporting.membershipPending || (isEnabled && reloading),
    retry: isEnabled && unread && !reloading ? query.refetch : null,
    paging: {
      hasMore: isEnabled && query.hasNextPage,
      loadingMore: isFetchingNextPage,
      failed: isFetchNextPageError,
      onMore: () => void query.fetchNextPage(),
    },
  };
}

export function taskSandboxOverviewRows(taskData: TaskSandboxRows | null): {
  readonly taskRows?: readonly SandboxSummary[] | null;
  readonly taskHosts?: TaskSandboxRows["hosts"];
  readonly sandboxRows?: readonly SandboxSummary[];
} {
  if (taskData === null) return {};
  const listKnown = taskData.membershipResolved && taskData.listAvailable;
  return {
    taskRows: listKnown ? taskData.taskRows : null,
    taskHosts: taskData.hosts,
    sandboxRows: taskData.listAvailable ? taskData.rows : undefined,
  };
}
