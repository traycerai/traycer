import { isSandboxFrozenInEffect } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  useTaskSandboxHost,
  type TaskSandboxHost,
} from "@/hooks/epic/use-task-sandbox-end";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  pressedSandboxRow,
  useSandboxPresses,
} from "@/hooks/sandboxes/use-sandbox-presses";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";

/**
 * Sandbox state precedes generic transport reachability on every chat copy:
 * the task's end record, then the listed state with this window's lifecycle
 * press applied, then any evidence that the host is a sandbox.
 */
export function useChatSandboxState(
  epicId: string,
  hostId: string | null,
  reachable: boolean,
): ChatSandboxState {
  const task = useTaskSandboxHost(epicId, hostId);
  const list = useSandboxList();
  const presses = useSandboxPresses();
  const configurations = useSandboxConfigurations();
  const entry = useHostDirectoryEntry(hostId);
  if (hostId === null) return { kind: "none" };
  if (task.kind === "ended") return { kind: "destroyed", ended: task.ended };
  const listed = list.data?.sandboxes.find((row) => row.hostId === hostId);
  if (listed === undefined) return unlistedHostState(task, entry);
  const sandbox = pressedSandboxRow(listed, list.data, presses.get(listed.id));
  if (
    sandbox.state === "suspended" ||
    sandbox.state === "stopped" ||
    isSandboxFrozenInEffect(sandbox.state, sandbox.frozen)
  ) {
    // The state is known without the configuration; only its bill waits.
    const configuration = sandboxConfigurationOf(sandbox, configurations);
    return {
      kind: "resting",
      sandbox,
      configuration,
    };
  }
  if (sandbox.state === "awake") {
    return reachable
      ? { kind: "none" }
      : {
          kind: "unreachable",
          sandbox,
          lastSeenAt: lastSeenAt(entry),
        };
  }
  return unsettledSandboxState(sandbox, sandbox.state);
}

/** A listed sandbox neither resting nor awake. */
function unsettledSandboxState(
  sandbox: SandboxSummary,
  state: Exclude<HostSandboxState, "awake" | "suspended" | "stopped">,
): ChatSandboxState {
  switch (state) {
    case "failed":
      return { kind: "failed", sandbox };
    case "released":
      return { kind: "released", sandbox };
    case "destroyed":
    case "creating":
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
    case "destroying":
      return { kind: "moving", sandbox, state };
  }
}

/**
 * A host the viewer's sandbox list does not hold, or a surface that cannot
 * read the list (a sidebar row): a sandbox, its state not known here, when
 * the task or the directory names one; otherwise not a sandbox.
 */
export function unlistedHostState(
  task: TaskSandboxHost,
  entry: HostDirectoryEntry | null,
): ChatSandboxState {
  if (task.kind === "sandbox") return { kind: "pending", name: task.name };
  return entry !== null &&
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null
    ? { kind: "pending", name: entry.label }
    : { kind: "none" };
}

function lastSeenAt(entry: HostDirectoryEntry | null): number | null {
  const seen =
    entry !== null && isRemoteHostDirectoryEntry(entry)
      ? entry.remoteStatus.lastSeenAt
      : null;
  if (seen === null) return null;
  const at = Date.parse(seen);
  return Number.isFinite(at) ? at : null;
}
