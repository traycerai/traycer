import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { useNavigate } from "@tanstack/react-router";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import type { FocusAgentRow } from "@/lib/home-focus/focus-model";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { Button } from "@/components/ui/button";
import { useFocusModel } from "@/hooks/home-focus/use-focus-model";
import { routeNotificationForHost } from "@/lib/notifications";
import {
  getTerminalSessionHandleHostId,
  getTerminalSessionRegistry,
} from "@/lib/registries/terminal-session-registry";
import type { TerminalSessionStoreHandle } from "@/stores/terminals/terminal-session-store";

interface HostRestartSessionsProps {
  readonly hostId: string;
  readonly disabled: boolean;
  readonly onNavigate: () => void;
}

/** Inspection only: the host's cooperative restart remains the busy authority. */
export function HostRestartSessions(
  props: HostRestartSessionsProps,
): ReactNode {
  const sessions = useKnownHostSessions(props.hostId);
  const empty = sessions.agents.length === 0 && sessions.terminals.length === 0;
  return (
    <section
      aria-label="Running sessions"
      className="min-w-0 border-t border-border/60 px-5 py-3"
    >
      <p className="text-ui-sm font-medium">Running sessions</p>
      {empty ? null : <SessionsList {...props} sessions={sessions} />}
      <p className="mt-1 text-ui-xs text-muted-foreground">
        {empty
          ? "None that this window knows of. Sessions open elsewhere may also be interrupted."
          : "Known running agents and Task terminals open in this window. Other sessions may also be interrupted."}
      </p>
    </section>
  );
}

/**
 * The host's running agents and the Task terminals open in this window,
 * each named and a link to it. What this window knows, not the host's whole
 * count: the caption beside it says so.
 */
export function KnownHostSessionsList(
  props: HostRestartSessionsProps,
): ReactNode {
  return (
    <SessionsList {...props} sessions={useKnownHostSessions(props.hostId)} />
  );
}

interface KnownTerminal {
  readonly key: string;
  readonly handle: TerminalSessionStoreHandle;
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
}

interface KnownHostSessions {
  readonly agents: ReadonlyArray<FocusAgentRow & { readonly epicId: string }>;
  readonly terminals: readonly KnownTerminal[];
}

/** The host's running agents, and its running Task terminals with a tile here. */
function useKnownHostSessions(hostId: string): KnownHostSessions {
  const model = useFocusModel();
  const registry = getTerminalSessionRegistry();
  const [handles, setHandles] = useState(() => registry.listHandles());
  useEffect(() => {
    const update = () => setHandles(registry.listHandles());
    const unsubscribe = registry.subscribe(update);
    update();
    return unsubscribe;
  }, [registry]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = handles.map((handle) => handle.store.subscribe(notify));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [handles],
  );
  // One string of states, so any other terminal write renders nothing.
  useSyncExternalStore(subscribe, () =>
    handles.map((handle) => handle.store.getState().status).join(" "),
  );
  const canvases = useEpicCanvasStore((state) => state.canvasByTabId);
  const tabsById = useEpicCanvasStore((state) => state.tabsById);
  const terminals = new Map<string, KnownTerminal>();
  for (const handle of handles) {
    const { scope, sessionId } = handle;
    if (
      scope.kind !== "epic" ||
      getTerminalSessionHandleHostId(handle) !== hostId ||
      handle.store.getState().status !== "running"
    )
      continue;
    const key = JSON.stringify([scope.epicId, sessionId]);
    if (terminals.has(key)) continue;
    const tile = Object.entries(canvases)
      .filter(([tabId]) => tabsById[tabId]?.epicId === scope.epicId)
      .flatMap(([, canvas]) =>
        canvas === undefined ? [] : Object.values(canvas.tilesByInstanceId),
      )
      .find(
        (candidate) =>
          candidate?.type === "terminal" &&
          candidate.id === sessionId &&
          candidate.hostId === hostId,
      );
    if (tile !== undefined)
      terminals.set(key, { key, handle, epicId: scope.epicId, tile });
  }
  return {
    agents: model.tasks.flatMap((task) =>
      task.agents
        .filter((agent) => agent.hostId === hostId)
        .map((agent) => ({ ...agent, epicId: task.epicId })),
    ),
    terminals: [...terminals.values()],
  };
}

function SessionsList(
  props: HostRestartSessionsProps & { readonly sessions: KnownHostSessions },
): ReactNode {
  const { hostId, onNavigate, sessions } = props;
  const navigate = useNavigate();
  const openSession = useCallback(
    (epicId: string, sessionId: string): void => {
      const routed = routeNotificationForHost(
        navigate,
        { kind: "chat", epicId, chatId: sessionId },
        Date.now(),
        { originHostId: hostId, effectiveHostId: hostId },
      );
      if (routed) onNavigate();
    },
    [navigate, hostId, onNavigate],
  );
  return (
    <ul
      className="mt-1 max-h-[30vh] list-none space-y-1 overflow-y-auto p-0"
      data-testid="known-host-sessions"
    >
      {sessions.agents.map((agent) => (
        <li key={`${agent.epicId}:${agent.agentId}`}>
          <Button
            type="button"
            variant="link"
            size="inline"
            className="max-w-full justify-start whitespace-normal text-left wrap-anywhere"
            disabled={props.disabled}
            onClick={() => openSession(agent.epicId, agent.agentId)}
          >
            {agent.title ?? agent.agentId}
          </Button>
        </li>
      ))}
      {sessions.terminals.map((terminal) => (
        <RunningTerminal
          key={terminal.key}
          terminal={terminal}
          disabled={props.disabled}
          onNavigate={onNavigate}
        />
      ))}
    </ul>
  );
}

function RunningTerminal(props: {
  readonly terminal: KnownTerminal;
  readonly disabled: boolean;
  readonly onNavigate: () => void;
}): ReactNode {
  const { handle, epicId, tile } = props.terminal;
  const { openTile } = useEpicTileNavigation();
  const title = useStore(handle.store, (state) => state.title);
  return (
    <li>
      <Button
        type="button"
        variant="link"
        size="inline"
        className="max-w-full justify-start whitespace-normal text-left wrap-anywhere"
        disabled={props.disabled}
        onClick={() => {
          const target = openTile(
            tileIntent(tile, { epicId }, "explicit", "direct_ui"),
            "user",
          );
          if (target !== null) props.onNavigate();
        }}
      >
        {title ?? `Terminal ${handle.sessionId}`}
      </Button>
    </li>
  );
}
