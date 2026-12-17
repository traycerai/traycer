import { useMemo } from "react";
import {
  labelSandboxSummary,
  useSandboxPressLabels,
  useStableSandboxRead,
} from "@/hooks/sandboxes/sandbox-press-labels";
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

export interface TaskSandboxRows {
  readonly hosts: TaskHostsView;
  readonly rows: readonly SandboxSummary[];
  readonly taskRows: readonly SandboxSummary[];
  readonly listResolved: boolean;
  readonly listError: boolean;
  readonly listAvailable: boolean;
  readonly membershipResolved: boolean;
}

/** Current task-host bindings intersected with the viewer's sandbox list. */
export function useTaskSandboxRows(epicId: string): TaskSandboxRows {
  const list = useSandboxList();
  const hosts = useTaskHostsView(epicId);
  const enabled = useSandboxReadsEnabled();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const rows = useStableSandboxRead(
    !enabled || userId === null || list.isError
      ? []
      : (list.data?.sandboxes ?? []),
  );
  const taskRows = useMemo(() => {
    if (hosts.kind !== "hosts") return [];
    const hostIds = new Set(
      hosts.hosts
        .filter((host) => host.sandboxEnd === null)
        .map((host) => host.hostId),
    );
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (!hostIds.has(row.hostId) || seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
  }, [hosts, rows]);
  return {
    hosts,
    rows,
    taskRows: useSandboxPressLabels(taskRows, labelSandboxSummary),
    listResolved:
      !list.isFetching &&
      !list.isError &&
      list.data !== null &&
      list.data !== undefined,
    listError: list.isError,
    listAvailable:
      enabled &&
      userId !== null &&
      !list.isError &&
      list.data !== null &&
      list.data !== undefined,
    membershipResolved:
      hosts.kind === "hosts" ||
      (hosts.kind === "none" && hosts.resolved === true),
  };
}
