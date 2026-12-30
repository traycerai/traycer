import type { RelayedChatPermission } from "@traycer/protocol/host/agent/gui/subscribe";

export function relayedPermissionPlace({
  agentName,
  epicTitle,
}: RelayedChatPermission["source"]): string {
  const agent = agentName?.trim().replace(/\s+/g, " ") || "an agent";
  const task = epicTitle?.trim().replace(/\s+/g, " ") || "an untitled task";
  return `From ${agent} in ${task}`;
}
