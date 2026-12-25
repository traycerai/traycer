import { useMemo } from "react";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  useSandboxList,
  useSandboxReadsEnabled,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useTaskHostsView,
  type TaskHostsView,
} from "@/hooks/epic/use-task-hosts-view";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

const NO_ROWS: readonly SandboxSummary[] = [];

export interface TaskSandboxRows {
  readonly hosts: TaskHostsView;
  readonly rows: readonly SandboxSummary[];
  readonly taskRows: readonly SandboxSummary[];
  readonly listResolved: boolean;
  readonly listError: boolean;
  /** The first read of the list has not answered yet. */
  readonly listPending: boolean;
  readonly listAvailable: boolean;
  readonly membershipResolved: boolean;
}

/** Current task-host bindings intersected with the viewer's sandbox list. */
export function useTaskSandboxRows(epicId: string): TaskSandboxRows {
  const list = useSandboxList();
  const hosts = useTaskHostsView(epicId);
  const enabled = useSandboxReadsEnabled();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const data = list.data;
  const listed = useMemo(
    () =>
      data === undefined || data === null ? NO_ROWS : listedSandboxRows(data),
    [data],
  );
  const answered = data !== undefined && data !== null;
  const rows = !enabled || userId === null || list.isError ? NO_ROWS : listed;
  const hostIds = new Set(
    hosts.kind === "hosts"
      ? hosts.hosts
          .filter((host) => host.sandboxEnd === null)
          .map((host) => host.hostId)
      : [],
  );
  const seen = new Set<string>();
  const taskRows = rows.filter((row) => {
    if (!hostIds.has(row.hostId) || seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  return {
    hosts,
    rows,
    taskRows,
    listResolved: !list.isFetching && !list.isError && answered,
    listError: list.isError,
    listPending: enabled && !list.isError && list.isFetching && !answered,
    listAvailable: enabled && userId !== null && !list.isError && answered,
    membershipResolved:
      hosts.kind === "hosts" ||
      (hosts.kind === "none" && hosts.resolved === true),
  };
}
