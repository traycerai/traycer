import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { sandboxAgentSessionName } from "@/lib/sandboxes/sandbox-row-lines";

export interface NamedHostSession {
  readonly key: string;
  readonly name: string;
  readonly taskId: string | null;
  readonly sessionId: string;
  readonly kind: "chat" | "terminal-agent" | "terminal";
}

/**
 * The named sessions in a host's own list. A chat in another member's task has
 * no name and is not one; the count and the pills hold it. A terminal agent
 * not renamed is `Terminal agent`.
 */
export function namedHostSessions(
  sessions: HostStatusSessions,
): readonly NamedHostSession[] {
  return [
    ...sessions.agents.flatMap((agent): NamedHostSession[] => {
      const name = sandboxAgentSessionName(agent);
      return name === null
        ? []
        : [
            {
              key: `agent:${agent.sessionId}`,
              name,
              taskId: agent.taskId,
              sessionId: agent.sessionId,
              kind: agent.kind,
            },
          ];
    }),
    ...sessions.terminals.flatMap((terminal): NamedHostSession[] =>
      terminal.name === null
        ? []
        : [
            {
              key: `terminal:${terminal.sessionId}`,
              name: terminal.name,
              taskId: terminal.taskId,
              sessionId: terminal.sessionId,
              kind: "terminal",
            },
          ],
    ),
  ];
}
