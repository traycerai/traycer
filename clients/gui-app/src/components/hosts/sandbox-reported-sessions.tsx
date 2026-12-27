import { useRef, useState, type ReactNode, type RefCallback } from "react";
import { flushSync } from "react-dom";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { LabelledStatusDot } from "@/components/notifications/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  namedHostSessions,
  type NamedHostSession,
} from "@/lib/host/named-host-sessions";
import {
  sandboxAgentSessionName,
  type SandboxSessionPill,
  hostSessionPills,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useOpenHostSession } from "@/hooks/host/use-open-host-session";

/** One session beside the sessions line, with the live dot while it works. */
export function SandboxSessionPillBadge(props: {
  readonly pill: SandboxSessionPill;
  readonly testId: string;
}): ReactNode {
  return (
    <Badge size="xs" variant="muted" data-testid={props.testId}>
      {props.pill.working ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full bg-success"
        />
      ) : null}
      {props.pill.label}
    </Badge>
  );
}

/**
 * The named sessions, each a link to it: a chat opens its task, a terminal the
 * tile open on it in this window. A terminal agent opens nothing. The list
 * scrolls in a box of its own, for a dialog.
 */
export function HostReportedSessionsList(props: {
  readonly hostId: string;
  readonly sessions: HostStatusSessions;
  readonly onNavigate: () => void;
}): ReactNode {
  return (
    <ul
      className="mt-1 max-h-[30vh] list-none space-y-1 overflow-y-auto p-0"
      data-testid="known-host-sessions"
    >
      {namedHostSessions(props.sessions).map((session) => (
        <ReportedSessionItem
          key={session.key}
          session={session}
          hostId={props.hostId}
          onNavigate={props.onNavigate}
          itemRef={null}
        />
      ))}
    </ul>
  );
}

const SESSIONS_SHOWN = 3;

/**
 * The sessions the host sends no name for, each by its kind's pill. The key is
 * its place: another member's session has a new id in each host answer, and an
 * item drawn anew would lose the focus.
 */
function unnamedSessionPills(
  sessions: HostStatusSessions,
): readonly SandboxSessionPill[] {
  return hostSessionPills({
    agents: sessions.agents.filter(
      (agent) => sandboxAgentSessionName(agent) === null,
    ),
    terminals: sessions.terminals.filter((terminal) => terminal.name === null),
  }).map((pill, place) => ({ ...pill, key: `unnamed:${place}` }));
}

/**
 * {@link HostReportedSessionsList} for a row's fold-out: three sessions, then
 * the rest on request, with focus on the first one revealed; the button then
 * folds them again. `children` places the list and its button; each is `null`
 * with nothing to list.
 */
export function HostSessionsPreview(props: {
  readonly hostId: string;
  readonly sessions: HostStatusSessions;
  /** Each session's item, for a page that minds one going by itself. */
  readonly itemRef: RefCallback<HTMLElement> | null;
  /** Lists a session with no name too, by its pill, after the named ones. */
  readonly unnamed: boolean;
  readonly children: (parts: {
    readonly list: ReactNode;
    readonly toggle: ReactNode;
  }) => ReactNode;
}): ReactNode {
  const [showsAll, setShowsAll] = useState(false);
  const items = useRef<HTMLUListElement>(null);
  const listed = [
    ...namedHostSessions(props.sessions).map((session) => (
      <ReportedSessionItem
        key={session.key}
        session={session}
        hostId={props.hostId}
        onNavigate={null}
        itemRef={props.itemRef}
      />
    )),
    ...(props.unnamed ? unnamedSessionPills(props.sessions) : []).map(
      (pill) => (
        <li key={pill.key} ref={props.itemRef} tabIndex={-1}>
          <SandboxSessionPillBadge
            pill={pill}
            testId="host-session-unnamed-pill"
          />
        </li>
      ),
    ),
  ];
  return props.children({
    list:
      listed.length === 0 ? null : (
        <ul ref={items} className="list-none space-y-1 p-0">
          {showsAll ? listed : listed.slice(0, SESSIONS_SHOWN)}
        </ul>
      ),
    toggle:
      listed.length <= SESSIONS_SHOWN ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="-ml-px self-start"
          onClick={() => {
            flushSync(() => setShowsAll(!showsAll));
            if (showsAll) return;
            items.current
              ?.querySelector<HTMLElement>(
                `:scope > :nth-child(${SESSIONS_SHOWN + 1})`,
              )
              ?.focus();
          }}
        >
          {showsAll ? "Show less" : `Show all ${listed.length}`}
        </Button>
      ),
  });
}

function ReportedSessionItem(props: {
  readonly session: NamedHostSession;
  readonly hostId: string;
  readonly onNavigate: (() => void) | null;
  readonly itemRef: RefCallback<HTMLElement> | null;
}): ReactNode {
  const { session, hostId, onNavigate, itemRef } = props;
  const open = useOpenHostSession(session, hostId);
  return (
    <li
      ref={itemRef}
      tabIndex={-1}
      className="flex min-w-0 items-center gap-1.5 text-ui-sm wrap-anywhere"
    >
      {open === null ? (
        <span className="min-w-0">{session.name}</span>
      ) : (
        <Button
          type="button"
          variant="link"
          size="inline"
          // Past its own border, so the name stands where one with no link does.
          className="-m-px max-w-full justify-start whitespace-normal text-left wrap-anywhere"
          onClick={() => {
            if (open()) onNavigate?.();
          }}
        >
          {session.name}
        </Button>
      )}
      <SessionStateDot session={session} />
    </li>
  );
}

/**
 * An agent's state after its name, as the dot the side strip's agent rows
 * end with: filled in a turn, a ring for background work only. A terminal
 * has no dot.
 */
function SessionStateDot(props: {
  readonly session: NamedHostSession;
}): ReactNode {
  if (props.session.kind === "terminal") return null;
  return (
    <span className="ml-auto inline-flex size-3.5 shrink-0 items-center justify-center">
      <LabelledStatusDot
        status={props.session.working ? "running" : "background"}
        label={props.session.working ? "Working" : "Waiting"}
        testId="host-session-state-dot"
      />
    </span>
  );
}
