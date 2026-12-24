import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { sandboxAgentSessionName } from "@/lib/sandboxes/sandbox-row-lines";

/**
 * The open sessions a Suspend question asks about, which its yes covers.
 * `null` when its list doesn't show all the host has open: an agent with no
 * name, a background shell, or a host that doesn't say.
 *
 * Every terminal counts, named or not: the question shows one without a name
 * as "Terminal", as a terminal opened outside a task is. Another member's
 * terminal has a fresh id in each host answer, so the read after a refusal
 * never finds it among these and the refusal stays.
 */
export function suspendAskedSessions(
  sessions: HostStatusSessions | null,
  shells: number | null,
): readonly string[] | null {
  if (sessions === null || shells !== 0) return null;
  if (sessions.agents.some((agent) => sandboxAgentSessionName(agent) === null))
    return null;
  return [
    ...sessions.agents.map(({ sessionId }) => sessionId),
    ...sessions.terminals.map(({ sessionId }) => sessionId),
  ];
}
