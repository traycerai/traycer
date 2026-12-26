import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { sandboxAgentSessionName } from "@/lib/sandboxes/sandbox-row-lines";

export interface NamedHostSession {
  readonly key: string;
  readonly name: string;
  readonly taskId: string | null;
  readonly sessionId: string;
  readonly kind: "chat" | "terminal-agent" | "terminal";
  /** In a turn now. A terminal is never marked: the host sends no such fact. */
  readonly working: boolean;
}

/**
 * The named sessions in a host's own list. A chat in another member's task has
 * no name and is not one; the count and the pills hold it. A terminal agent
 * not renamed is `Terminal agent`. The agents in a turn come first, so a
 * list cut short still shows them.
 */
export function namedHostSessions(
  sessions: HostStatusSessions,
): readonly NamedHostSession[] {
  return [
    ...[
      ...sessions.agents.filter((agent) => agent.working),
      ...sessions.agents.filter((agent) => !agent.working),
    ].flatMap((agent): NamedHostSession[] => {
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
              working: agent.working,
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
              working: false,
            },
          ],
    ),
  ];
}
