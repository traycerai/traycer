import type {
  HostControllerStatus,
  OlderHostActivity,
} from "@traycer-clients/shared/platform/runner-host";

export function olderHostBusy(status: HostControllerStatus | undefined) {
  const update = status?.olderHostUpdate;
  return update?.kind === "host-busy" ? update : null;
}

/** Terminal agents are separate from plain terminals in the host's count. */
export function olderHostWork(activity: OlderHostActivity | null | undefined) {
  if (!activity)
    return {
      status:
        "Couldn't check what's running. This computer updates when it's free.",
      button: "Stop work and update",
    };
  const agents = activity.workingAgents.length + activity.activeTerminalAgents;
  const terminals = activity.busyTerminals;
  const single = agents + terminals === 1;
  const parts = [];
  if (agents) parts.push(agents === 1 ? "1 agent" : `${agents} agents`);
  if (terminals)
    parts.push(terminals === 1 ? "1 terminal" : `${terminals} terminals`);
  let work = `${parts.join(" and ")} are still working.`;
  if (single) {
    work =
      agents === 1
        ? "1 agent is still working."
        : "A command is still running in a terminal.";
  }
  const update = single
    ? "This computer updates when it finishes."
    : "This computer updates when they finish.";
  let waiting = "";
  if (agents > 0) {
    waiting =
      agents === 1
        ? " If it's waiting for your answer, stop it to update."
        : " If one is waiting for your answer, stop it to update.";
  }
  return {
    status: `${work} ${update}${waiting}`,
    button: single ? "Stop it and update" : "Stop them and update",
  };
}
