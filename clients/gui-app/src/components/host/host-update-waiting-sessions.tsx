import type { ReactNode } from "react";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { HostReportedSessionsList } from "@/components/hosts/sandbox-reported-sessions";
import { namedHostSessions } from "@/lib/host/named-host-sessions";

/**
 * The sessions a forced update would end, each a link to it: the host's own
 * list cut to the agents mid-turn and the open terminals. Nothing for a host
 * whose list is not known.
 */
export function HostUpdateWaitingSessions(props: {
  readonly hostId: string;
  readonly sessions: HostStatusSessions | null;
  readonly onNavigate: () => void;
}): ReactNode {
  if (props.sessions === null) return null;
  const waiting: HostStatusSessions = {
    agents: props.sessions.agents.filter((agent) => agent.working),
    terminals: props.sessions.terminals,
  };
  if (namedHostSessions(waiting).length === 0) return null;
  return (
    <section
      aria-label="Sessions this update waits for"
      className="min-w-0 border-t border-border/60 px-5 py-3"
    >
      <p className="text-ui-sm font-medium">Waiting for</p>
      <HostReportedSessionsList
        hostId={props.hostId}
        sessions={waiting}
        onNavigate={props.onNavigate}
      />
      <p className="mt-1 text-ui-xs text-muted-foreground">
        Working agents and open terminals. Other sessions may also be
        interrupted.
      </p>
    </section>
  );
}
