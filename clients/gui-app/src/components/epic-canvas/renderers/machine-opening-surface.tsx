import { openingPaneStage } from "@/lib/perf/task-open";
import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Terminal } from "@xterm/xterm";
import { useStore } from "zustand";
import type { SelectedPaneProps } from "@/components/epic-canvas/opening/selected-pane";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TerminalXtermHost } from "@/hooks/agent/use-terminal-tile-bootstrap";
import {
  SnapshotOpeningRead,
  WorkspaceOpeningRead,
  useStageMachineRead,
} from "@/hooks/workspace/use-read-file-query";
import { useTaskHomeDirectory } from "@/hooks/terminal/use-task-home-directory";
import { terminalSessionTitle } from "@/lib/terminals/terminal-title";
import { TerminalQuoteOverlay } from "./terminal-quote/terminal-quote-overlay";
import { consumeTerminalKeyBarModifiers } from "@/lib/terminals/terminal-key-bar-latch";
import { cn } from "@/lib/utils";
import type {
  TerminalDataWriter,
  TerminalSessionStoreHandle,
} from "@/stores/terminals/terminal-session-store";
import type { MachineTile } from "./machine-opening-resource";
import { CommandOutput, TerminalOutput } from "./machine-opening-prepare";
import { ManagedCommandOutputBody } from "./managed-command-output-tile";
import {
  ConfirmedLiveSnapshotDiff,
  ConfirmedSnapshotDiff,
} from "./snapshot-diff-tile-body";
import { AppliedChat } from "./chat-opening-prepare";
import { ReviewOpeningContext } from "@/components/epic-canvas/opening/review-opening-context";
import { WorkspaceFileTile } from "./workspace-file-tile";
import { WorkspaceOpeningAsset } from "./workspace-opening-asset";
import { useCloseCanvasTileWithNestedFocus } from "./use-close-canvas-tile-with-nested-focus";

type Props = SelectedPaneProps<MachineTile>;

function matchesHostAndTask({ node, request, epicId }: Props, hostId: string) {
  return (
    hostId === node.hostId &&
    request.hostId === hostId &&
    epicId === request.epicId
  );
}

function machinePreview({ request, preview }: Props) {
  if (!preview || request.preview !== 1) return null;
  const { resource } = request;
  const { content, cut } = preview;
  if (
    content.kind !== resource.kind ||
    !("text" in content) ||
    cut.empty ||
    cut.window !== 0 ||
    !content.text.length ||
    cut.revision === "current"
  )
    return null;
  return matchesPreview(resource, cut)
    ? { ...content, revision: cut.revision }
    : null;
}

function matchesPreview(
  resource: Props["request"]["resource"],
  cut: NonNullable<Props["cut"]>,
) {
  switch (resource.kind) {
    case "file":
    case "diff":
      if (resource.kind === "diff" && resource.target !== "snapshot")
        return false;
      return (
        (resource.revision === "current" ||
          resource.revision === cut.revision) &&
        cut.anchor === (resource.target ?? "start")
      );
    case "terminal":
      return (
        (resource.incarnation === "current" ||
          resource.incarnation === cut.revision) &&
        cut.anchor === "tail"
      );
    case "managed":
      return cut.anchorOrdinal !== undefined;
    default:
      return false;
  }
}

export function MachineOpeningSurface(props: Props) {
  const { node, signal, authoritative, phase, fail, discard, onPaint } = props;
  const matches = matchesHostAndTask(props, useTabHostId());
  const early = machinePreview(props);
  useStageMachineRead(props);
  useLayoutEffect(() => {
    if (!matches) fail();
    else if (phase === "preview" && !early) discard();
  }, [matches, fail, phase, early, discard]);
  if (!matches || signal.aborted || !props.opening.permits()) return null;
  const saved = early ? (
    <MachineText
      text={early.text}
      revision={early.revision}
      pane={props}
      truncated={early.truncated}
      onPaint={phase === "preview" ? onPaint : null}
    />
  ) : null;
  if (authoritative === null) return saved;
  if (node.type === "terminal" && authoritative instanceof TerminalOutput) {
    return (
      <RunningTerminal
        pane={props}
        handle={authoritative.handle}
        saved={saved}
      />
    );
  }
  if (
    node.type === "managed-command-output" &&
    authoritative instanceof CommandOutput
  ) {
    return <RunningManagedOutput pane={props} output={authoritative} />;
  }
  if (node.type === "workspace-file")
    return <ConfirmedWorkspaceFile {...props} node={node} />;
  if (node.type === "snapshot-diff")
    return <ConfirmedSnapshotPane {...props} node={node} />;
  return null;
}

function ConfirmedSnapshotPane(
  props: SelectedPaneProps<Extract<MachineTile, { type: "snapshot-diff" }>>,
) {
  const {
    node,
    viewTabId,
    authoritative,
    attemptId,
    signal,
    opening,
    onPaint,
  } = props;
  if (authoritative instanceof SnapshotOpeningRead) {
    return (
      <ConfirmedSnapshotDiff
        node={node}
        viewTabId={viewTabId}
        data={authoritative.data}
        onPaint={onPaint}
      />
    );
  }
  if (
    authoritative instanceof AppliedChat &&
    authoritative.handle.chatId === node.diff.chatId
  ) {
    return (
      <ConfirmedLiveSnapshotDiff
        node={node}
        viewTabId={viewTabId}
        handle={authoritative.handle}
        attemptId={attemptId}
        proof={props}
        onPaint={onPaint}
        onPaintWhen={props.onPaintWhen}
        onUnavailable={props.onUnavailable}
        checkAccess={() => {
          signal.throwIfAborted();
          if (!opening.permits()) throw new Error("Snapshot access expired.");
        }}
      />
    );
  }
  return null;
}

function ConfirmedWorkspaceFile(
  props: SelectedPaneProps<Extract<MachineTile, { type: "workspace-file" }>>,
) {
  const {
    authoritative,
    node,
    viewTabId,
    isActive,
    signal,
    opening,
    phase,
    dispatch,
    onPaint,
    retry,
  } = props;
  const canAct = useCallback(
    () => !signal.aborted && opening.canAct(),
    [signal, opening],
  );
  const permits = useCallback(
    () => !signal.aborted && opening.permits(),
    [signal, opening],
  );
  if (
    !(authoritative instanceof WorkspaceOpeningRead) &&
    !(authoritative instanceof WorkspaceOpeningAsset)
  )
    return null;
  const text =
    authoritative instanceof WorkspaceOpeningRead ? authoritative : null;
  const access = { dispatch, canAct, permits, signal, onPaint };
  return (
    <ReviewOpeningContext.Provider value={access}>
      <WorkspaceFileTile
        node={node}
        viewTabId={viewTabId}
        isActive={isActive}
        asset={
          authoritative instanceof WorkspaceOpeningAsset
            ? authoritative
            : undefined
        }
        opening={{
          read: text?.read ?? null,
          data: text?.data,
          live: phase === "live",
          ...access,
          onUnavailable: props.onUnavailable,
          retry,
        }}
      />
    </ReviewOpeningContext.Provider>
  );
}

function RunningManagedOutput({
  pane,
  output,
}: {
  readonly pane: Props;
  readonly output: CommandOutput;
}) {
  const { node, epicId, tileId, viewTabId, phase, opening, onPaint, retry } =
    pane;
  const closeTile = useCloseCanvasTileWithNestedFocus(
    viewTabId,
    tileId,
    node.instanceId,
  );
  return (
    <ManagedCommandOutputBody
      instanceId={node.instanceId}
      epicId={epicId}
      hostId={node.hostId}
      viewTabId={viewTabId}
      session={output.handle}
      onClose={() => closeTile("user")}
      onReopen={retry}
      opening={{
        live: phase === "live",
        canAct: phase === "live" && opening.canAct(),
        onPaint,
      }}
    />
  );
}

function MachineText({
  pane,
  text,
  revision,
  truncated,
  onPaint,
}: {
  readonly pane: Props;
  readonly text: string;
  readonly revision: string;
  readonly truncated: boolean;
  readonly onPaint: (() => void) | null;
}) {
  const { resource } = pane.request;
  const output = resource.kind === "terminal" || resource.kind === "managed";
  const target = resource.kind === "file" ? resource.target : null;
  const container = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const view = container.current;
    if (view && output) view.scrollTop = view.scrollHeight;
  }, [output, text]);
  useLayoutEffect(() => {
    onPaint?.();
  }, [onPaint]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="flex items-center gap-2 border-b border-canvas-border/70 px-3 py-2 text-ui-xs text-muted-foreground">
        {"path" in resource ? (
          <span className="min-w-0 truncate">{resource.path}</span>
        ) : null}
        {target ? <span>Line {target}</span> : null}
        {output ? null : (
          <span className="font-mono" aria-label={revision}>
            {revision.slice(0, 12)}
          </span>
        )}
        <span className="shrink-0">
          {truncated ? "Partial view" : "Preview"}
        </span>
      </div>
      <pre
        ref={container}
        data-pane-read=""
        className="relative min-h-0 flex-1 overflow-auto p-3 font-mono text-sm select-text"
      >
        {text}
      </pre>
    </div>
  );
}

function installTerminalWriter(
  handle: TerminalSessionStoreHandle,
  writer: TerminalDataWriter | null,
  signal: AbortSignal,
  onParsed: () => void,
) {
  // The store flushes the snapshot and its ordered catch-up writes
  // synchronously on registration. Wait for all of those parse callbacks,
  // without making a continuously writing process postpone takeover.
  let installing = true;
  let pending = 0;
  let snapshot = false;
  const paintedInput = () => {
    if (snapshot && !installing && pending === 0 && !signal.aborted) onParsed();
  };
  handle.store.getState().setWriter(
    writer &&
      ((write) => {
        if (signal.aborted) return;
        if (!installing) return writer(write);
        if (write.kind === "snapshot") snapshot = true;
        pending += 1;
        writer({
          ...write,
          onAckable: () => {
            write.onAckable();
            pending -= 1;
            paintedInput();
          },
        });
      }),
  );
  installing = false;
  paintedInput();
}

function RunningTerminal({
  pane,
  handle,
  saved,
}: {
  readonly pane: Props;
  readonly handle: TerminalSessionStoreHandle;
  readonly saved: React.ReactNode;
}) {
  const { node, signal, dispatch, onPaint, phase, epicId, viewTabId } = pane;
  const cols = useStore(handle.store, (state) => state.effectiveCols);
  const rows = useStore(handle.store, (state) => state.effectiveRows);
  const status = useStore(handle.store, (state) => state.status);
  const title = useStore(handle.store, (state) => state.title);
  const activeProcessName = useStore(
    handle.store,
    (state) => state.activeProcessName,
  );
  const currentCwd = useStore(handle.store, (state) => state.currentCwd);
  const taskHome = useTaskHomeDirectory(epicId, node.hostId);
  const paneRef = useRef<HTMLDivElement>(null);
  const [term, setTerm] = useState<Terminal | null>(null);
  const [parsed, setParsed] = useState(false);
  const [rendered, setRendered] = useState(false);
  const grid = useRef<{ cols: number; rows: number } | null>(null);
  const token = useRef<symbol | null>(null);
  const heldKeys = useRef(new Set<string>());
  const interactive =
    rendered &&
    phase === "live" &&
    status === "running" &&
    pane.opening.canAct();
  const focusActivePane = interactive && pane.isActive;

  const registerWriter = useCallback(
    (writer: TerminalDataWriter | null) => {
      installTerminalWriter(handle, writer, signal, () => setParsed(true));
    },
    [handle, signal],
  );

  // xterm may render an initial blank grid before parsing the snapshot. Wait
  // for a full repaint *after* its parse callback, even for an empty screen.
  useLayoutEffect(() => {
    if (!term || !parsed || rendered || signal.aborted) return;
    const listener = term.onRender(({ start, end }) => {
      if (start === 0 && end >= term.rows - 1 && !signal.aborted)
        setRendered(true);
    });
    term.refresh(0, term.rows - 1);
    return () => listener.dispose();
  }, [term, parsed, rendered, signal]);
  useLayoutEffect(() => {
    if (rendered) onPaint();
  }, [rendered, onPaint]);
  useLayoutEffect(() => {
    if (!interactive) return;
    token.current = dispatch.begin();
    if (!dispatch.allows(token.current)) return;
    openingPaneStage({ epicId, viewTabId, node }, "actions");
    if (pane.isActive) consumeTerminalKeyBarModifiers();
    const keys = heldKeys.current;
    if (grid.current) {
      handle.store
        .getState()
        .requestResize(grid.current.cols, grid.current.rows);
      handle.store.getState().restateViewer("presentation");
    }
    return () => {
      token.current = null;
      keys.clear();
    };
  }, [dispatch, handle, interactive, node, pane.isActive, epicId, viewTabId]);

  const resize = useCallback(
    (width: number, height: number) => {
      grid.current = { cols: width, rows: height };
      if (!dispatch.allows(token.current)) return;
      const state = handle.store.getState();
      state.requestResize(width, height);
      state.restateViewer("presentation");
    },
    [dispatch, handle],
  );
  const input = useCallback(
    (data: string) => {
      if (dispatch.allows(token.current))
        handle.store.getState().writeInput(data);
    },
    [dispatch, handle],
  );

  return (
    <div ref={paneRef} className="relative h-full min-h-0 bg-canvas">
      {rendered ? null : saved}
      <div
        className={cn("absolute inset-0", !rendered && "opacity-0")}
        inert={!interactive}
        aria-hidden={!rendered}
        onKeyDownCapture={(event) => {
          if (
            !dispatch.allows(token.current) ||
            (event.repeat && !heldKeys.current.has(event.code))
          ) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          heldKeys.current.add(event.code);
        }}
        onKeyUpCapture={(event) => heldKeys.current.delete(event.code)}
        onBlurCapture={() => {
          heldKeys.current.clear();
        }}
      >
        <Suspense fallback={null}>
          <TerminalXtermHost
            sessionId={handle.sessionId}
            hostId={node.hostId}
            tileKind="terminal"
            chrome="padded"
            openingId={pane.attemptId}
            instanceId={node.instanceId}
            effectiveCols={cols}
            effectiveRows={rows}
            onUserInput={input}
            onContainerResize={resize}
            onWriterReady={registerWriter}
            shouldFocusOnActivePane={focusActivePane}
            registerImperativeFocus={interactive}
            findTargetId={
              focusActivePane
                ? `terminal:${pane.viewTabId}:${pane.tileId}:${handle.sessionId}`
                : null
            }
            keepAlive={false}
            onTerminalReady={setTerm}
          />
        </Suspense>
        {interactive ? (
          <TerminalQuoteOverlay
            epicId={epicId}
            viewTabId={viewTabId}
            terminalId={handle.sessionId}
            terminalHostId={node.hostId}
            terminalTitle={terminalSessionTitle({
              title,
              activeProcessName,
              currentCwd,
              taskHome,
            })}
            terminalCwd={currentCwd}
            term={term}
            paneRef={paneRef}
          />
        ) : null}
      </div>
    </div>
  );
}
