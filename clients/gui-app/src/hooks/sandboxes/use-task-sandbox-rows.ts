import {
  useSandboxList,
  useSandboxReadsEnabled,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useTaskHostsView,
  type TaskHostsView,
} from "@/hooks/epic/use-task-hosts-view";
import {
  pressedSandboxRows,
  useSandboxPresses,
  type SandboxPresses,
} from "@/hooks/sandboxes/use-sandbox-presses";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";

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
  const presses = useSandboxPresses();
  const rows =
    !enabled || userId === null || list.isError
      ? []
      : pressedListRows(list.data, presses);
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

function pressedListRows(
  list: SandboxListResponse | null | undefined,
  presses: SandboxPresses,
): readonly SandboxSummary[] {
  return pressedSandboxRows(list?.sandboxes ?? null, presses) ?? [];
}
