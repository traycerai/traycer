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
import { serverSandboxRow } from "@/hooks/sandboxes/sandbox-optimistic-press";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import type {
  ChatSandboxState,
  SandboxMovingState,
} from "@/lib/sandboxes/chat-sandbox-state";

function isMovingState(state: HostSandboxState): state is SandboxMovingState {
  return (
    state === "creating" ||
    state === "resuming" ||
    state === "starting" ||
    state === "suspending" ||
    state === "stopping" ||
    state === "destroying" ||
    state === "destroyed"
  );
}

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
  if (hostId === null) return { kind: "none" };
  if (task.kind === "ended") return { kind: "destroyed", ended: task.ended };
  const sandbox = list.data?.sandboxes.find((row) => row.hostId === hostId);
  if (sandbox === undefined) return unlistedHostState(task, entry);
  const server = serverSandboxRow(sandbox);
  const state = listedChatSandbox(server, { configurations, reachable, entry });
  if (server !== sandbox && isMovingState(sandbox.state))
    return {
      kind: "optimistic",
      moving: { kind: "moving", sandbox, state: sandbox.state },
      server: state,
    };
  return state;
}

function listedChatSandbox(
  sandbox: SandboxSummary,
  {
    configurations,
    reachable,
    entry,
  }: {
    readonly configurations: SandboxConfigurations;
    readonly reachable: boolean;
    readonly entry: HostDirectoryEntry | null;
  },
): Exclude<ChatSandboxState, { readonly kind: "optimistic" }> {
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
): Exclude<ChatSandboxState, { readonly kind: "optimistic" }> {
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
