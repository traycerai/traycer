import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";

/**
 * The open sessions a Suspend question asks about, which its yes covers.
 * `null` when it can't name all the host has open: a session in another
 * member's task, a background shell, or a host that doesn't say.
 */
export function suspendAskedSessions(
  sessions: HostStatusSessions | null,
  shells: number | null,
): readonly string[] | null {
  if (sessions === null || shells !== 0) return null;
  const open = [...sessions.agents, ...sessions.terminals];
  return open.some(({ taskId, name }) => taskId === null && name === null)
    ? null
    : open.map(({ sessionId }) => sessionId);
}
