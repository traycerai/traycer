import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { namedHostSessions } from "@/lib/host/named-host-sessions";

/**
 * The open sessions a Suspend question asks about, which its yes covers.
 * `null` when its list doesn't name all the host has open: a session with no
 * name, a background shell, or a host that doesn't say.
 */
export function suspendAskedSessions(
  sessions: HostStatusSessions | null,
  shells: number | null,
): readonly string[] | null {
  if (sessions === null || shells !== 0) return null;
  const named = namedHostSessions(sessions);
  return named.length === sessions.agents.length + sessions.terminals.length
    ? named.map(({ sessionId }) => sessionId)
    : null;
}
