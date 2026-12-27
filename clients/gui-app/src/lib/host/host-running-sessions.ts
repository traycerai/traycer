import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import {
  namedHostSessions,
  type NamedHostSession,
} from "@/lib/host/named-host-sessions";
import { sandboxAgentSessionName } from "@/lib/sandboxes/sandbox-row-lines";

export interface HostRunningEntry {
  readonly key: string;
  readonly name: string;
  /** `null` for one the host sends no name for: it is counted, never a link. */
  readonly session: NamedHostSession | null;
}

export interface HostRunningGroups {
  readonly working: readonly HostRunningEntry[];
  readonly waiting: readonly HostRunningEntry[];
  /** The host sends no fact about a terminal's work, so they stand apart. */
  readonly terminals: readonly HostRunningEntry[];
}

function namedEntries(
  sessions: readonly NamedHostSession[],
): readonly HostRunningEntry[] {
  return sessions.map((session) => ({
    key: session.key,
    name: session.name,
    session,
  }));
}

/** Keyed by place: such a session has a new id in each answer. */
function unnamedEntries(count: number, name: string): HostRunningEntry[] {
  return Array.from({ length: count }, (_, place) => ({
    key: `unnamed:${name}:${place}`,
    name,
    session: null,
  }));
}

/** Everything open on a host, by whether it is at work now. */
export function hostRunningGroups(
  sessions: HostStatusSessions,
): HostRunningGroups {
  const named = namedHostSessions(sessions);
  const agents = named.filter((session) => session.kind !== "terminal");
  const unnamedAgents = sessions.agents.filter(
    (agent) => sandboxAgentSessionName(agent) === null,
  );
  const unnamedWorking = unnamedAgents.filter((agent) => agent.working).length;
  return {
    working: [
      ...namedEntries(agents.filter((session) => session.working)),
      ...unnamedEntries(unnamedWorking, "Agent"),
    ],
    waiting: [
      ...namedEntries(agents.filter((session) => !session.working)),
      ...unnamedEntries(unnamedAgents.length - unnamedWorking, "Agent"),
    ],
    terminals: [
      ...namedEntries(named.filter((session) => session.kind === "terminal")),
      ...unnamedEntries(
        sessions.terminals.filter((terminal) => terminal.name === null).length,
        "Terminal",
      ),
    ],
  };
}

export function hostRunningCount(sessions: HostStatusSessions): number {
  return sessions.agents.length + sessions.terminals.length;
}

/** `19 working · 5 waiting · 2 terminals`, each part only while it has any. */
export function hostRunningSummary(sessions: HostStatusSessions): string {
  const working = sessions.agents.filter((agent) => agent.working).length;
  const waiting = sessions.agents.length - working;
  const terminals = sessions.terminals.length;
  const parts = [
    working > 0 ? `${working} working` : null,
    waiting > 0 ? `${waiting} waiting` : null,
    terminals > 0
      ? `${terminals} ${terminals === 1 ? "terminal" : "terminals"}`
      : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "Nothing right now" : parts.join(" · ");
}
