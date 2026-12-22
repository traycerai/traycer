import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";

export type AgentHostProjection =
  | { readonly kind: "host"; readonly sandbox: SandboxSummary }
  | { readonly kind: "task"; readonly host: TaskHostRow };

/** A task row is never promoted to host authority by reachability. */
export function useAgentHostProjection(
  epicId: string,
  hostId: string | null,
): AgentHostProjection | null {
  const taskHosts = useTaskHostsView(epicId);
  const ended =
    hostId !== null && taskHosts.kind === "hosts"
      ? taskHosts.hosts.find(
          (row) => row.hostId === hostId && row.sandboxEnd !== null,
        )
      : undefined;
  const sandbox = useSandboxRow(
    "hostId",
    ended === undefined ? hostId : null,
    true,
  );
  if (hostId === null) return null;
  if (ended !== undefined) return { kind: "task", host: ended };
  if (sandbox !== undefined) return { kind: "host", sandbox };
  if (taskHosts.kind !== "hosts") return null;
  const host = taskHosts.hosts.find((row) => row.hostId === hostId);
  // The task summary's label is non-null only for sandbox hosts. A computer
  // has no sandbox projection, even if its owner principal is another team.
  return host !== undefined && host.label !== null
    ? { kind: "task", host }
    : null;
}
