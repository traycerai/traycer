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
  useSandboxPress,
  useStableSandboxRead,
  withSandboxDisplayState,
} from "@/hooks/sandboxes/sandbox-press-labels";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";

/**
 * Sandbox state precedes generic transport reachability on every chat copy:
 * the task's end record, then a listed row's state, then a sandbox something
 * names. A host nothing names as a sandbox is not one: the surface takes its
 * own path.
 */
export function useChatSandboxState(
  epicId: string,
  hostId: string | null,
  reachable: boolean,
): ChatSandboxState {
  const task = useTaskSandboxHost(epicId, hostId);
  const list = useSandboxList();
  const configurations = useSandboxConfigurations();
  const entry = useHostDirectoryEntry(hostId);
  const sandbox = list.data?.sandboxes.find((row) => row.hostId === hostId);
  let listed: ChatSandboxState;
  if (hostId === null) listed = { kind: "none" };
  else if (task.kind === "ended")
    listed = { kind: "destroyed", ended: task.ended };
  else if (sandbox === undefined) listed = unlistedHostState(task, entry);
  else
    listed = listedChatSandboxState(sandbox, configurations, entry, reachable);
  const state = useStableSandboxRead(listed);
  const press = useSandboxPress(
    "sandbox" in state ? state.sandbox.id : undefined,
  );
  return "sandbox" in state
    ? withSandboxDisplayState(state, state.sandbox.state, press)
    : state;
}

function listedChatSandboxState(
  sandbox: SandboxSummary,
  configurations: SandboxConfigurations,
  entry: HostDirectoryEntry | null,
  reachable: boolean,
): ChatSandboxState {
  if (
    sandbox.state === "suspended" ||
    sandbox.state === "stopped" ||
    sandbox.frozen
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
