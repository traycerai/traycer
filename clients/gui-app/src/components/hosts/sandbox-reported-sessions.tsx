import { useRef, useState, type ReactNode, type RefCallback } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  routeNotificationForHost,
  type NotificationPayload,
} from "@/lib/notifications";
import {
  namedHostSessions,
  type NamedHostSession,
} from "@/lib/host/named-host-sessions";
import {
  sandboxAgentSessionName,
  type SandboxSessionPill,
  hostSessionPills,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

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
 * {@link HostReportedSessionsList} for a page: three sessions, then the rest on
 * request, with focus on the first one revealed since the button is gone.
 * `children` places the list and its button; each is `null` with nothing to
 * list.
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
    readonly showAll: ReactNode;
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
    showAll:
      showsAll || listed.length <= SESSIONS_SHOWN ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          className="-ml-px self-start"
          onClick={() => {
            flushSync(() => setShowsAll(true));
            items.current
              ?.querySelector<HTMLElement>(
                `:scope > :nth-child(${SESSIONS_SHOWN + 1})`,
              )
              ?.focus();
          }}
        >
          {`Show all ${listed.length}`}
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
  const navigate = useNavigate();
  const target = useSessionTarget(session, hostId);
  return (
    <li
      ref={itemRef}
      tabIndex={-1}
      className="flex min-w-0 items-center gap-1.5 text-ui-sm wrap-anywhere"
    >
      {target === null ? (
        session.name
      ) : (
        <Button
          type="button"
          variant="link"
          size="inline"
          // Past its own border, so the name stands where one with no link does.
          className="-m-px max-w-full justify-start whitespace-normal text-left wrap-anywhere"
          onClick={() => {
            const routed = routeNotificationForHost(
              navigate,
              target,
              Date.now(),
              { originHostId: hostId, effectiveHostId: hostId },
            );
            if (routed) onNavigate?.();
          }}
        >
          {session.name}
        </Button>
      )}
      <SessionStateMark session={session} />
    </li>
  );
}

/**
 * An agent's state after its name, as a thread's row in the Bots panel marks
 * it: the typing dots in a turn, the chat with a clock for background work
 * only. A terminal has none.
 */
function SessionStateMark(props: {
  readonly session: NamedHostSession;
}): ReactNode {
  if (props.session.kind === "terminal") return null;
  const label = props.session.working ? "Working" : "Waiting";
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="flex shrink-0">
        {props.session.working ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="typing"
            tone="muted"
          />
        ) : (
          <StatusGlyph
            status="background"
            className="size-3.5"
            testId={undefined}
            label={null}
          />
        )}
        <span className="sr-only">{label}</span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * Where a session's link goes, or `null` for one with no link. A terminal's is
 * the exact tile open on it, routed to like a chat: the list also stands on
 * pages outside the task, where focusing the tile alone would show nothing.
 */
function useSessionTarget(
  session: NamedHostSession,
  hostId: string,
): NotificationPayload | null {
  const canvases = useEpicCanvasStore((state) => state.canvasByTabId);
  const tabsById = useEpicCanvasStore((state) => state.tabsById);
  const { taskId, sessionId } = session;
  if (taskId === null || session.kind === "terminal-agent") return null;
  if (session.kind === "chat")
    return { kind: "chat", epicId: taskId, chatId: sessionId };
  for (const [tabId, canvas] of Object.entries(canvases)) {
    if (canvas === undefined || tabsById[tabId]?.epicId !== taskId) continue;
    for (const pane of collectPanes(canvas.root)) {
      const tileInstanceId = pane.tabInstanceIds.find((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        return (
          tile?.type === "terminal" &&
          tile.id === sessionId &&
          tile.hostId === hostId
        );
      });
      if (tileInstanceId !== undefined)
        return {
          kind: "terminal",
          epicId: taskId,
          terminalId: sessionId,
          tabId,
          paneId: pane.id,
          tileInstanceId,
        };
    }
  }
  return null;
}
