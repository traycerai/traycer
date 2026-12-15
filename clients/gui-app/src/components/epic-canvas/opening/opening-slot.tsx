import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EndedSignInTerminal,
  RestartPlainTerminal,
} from "../renderers/terminal-tile";
import { FrameOpenChat } from "../renderers/frame-opening-surface";
import { ChatTilePreContent } from "../renderers/chat-tile-runtime-gate";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { useRouter } from "@tanstack/react-router";
import { goBack } from "@/lib/commands/actions/history-navigation";
import { useHistoryNavState } from "@/lib/history-navigation/use-history-nav-state";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { systemModalsShowAsModals } from "@/lib/tab-navigation";
import { Button } from "@/components/ui/button";
import { TabHostContext } from "../hooks/use-tab-host-id";
import {
  PaneDispatchContext,
  type PanePreparation,
  type SelectedPaneProps,
} from "./selected-pane";
import {
  openPaneAttempt,
  type PaneInputs,
  type PaneSnapshot,
  type PaneStatus,
} from "./pane-attempt";

const CHECKING: PaneSnapshot = { status: "checking", surface: null };

function waitingText(kind: PaneInputs["node"]["type"] | null): string {
  switch (kind) {
    case "chat":
    case "published-chat":
      return "Waiting for the conversation…";
    case "browser-session":
      return "Reconnecting to the browser…";
    case "simulator":
      return "Reconnecting to the simulator…";
    case "terminal":
    case "managed-command-output":
      return "Waiting for output…";
    default:
      return "Waiting for content…";
  }
}

function progressText(
  status: PaneStatus,
  kind: PaneInputs["node"]["type"] | null,
  hasContent: boolean,
) {
  switch (status) {
    case "terminalEnded":
      return "This terminal has ended.";
    case "unsupported":
      return "This view isn’t supported here.";
    case "checking":
      return "Checking access…";
    case "granted":
      return hasContent ? "Still connecting…" : waitingText(kind);
    default:
      return "This view is unavailable.";
  }
}

export function OpeningProgress(props: {
  readonly recoveryAction?: ReactNode;
  readonly startedAt: number;
  readonly status: PaneStatus;
  readonly kind: PaneInputs["node"]["type"] | null;
  readonly hasContent: boolean;
  readonly retry: () => void;
}) {
  const { startedAt } = props;
  const [progress, setProgress] = useState<{
    readonly startedAt: number;
    readonly delay: "checking" | "delayed";
  } | null>(null);
  const delay = progress?.startedAt === startedAt ? progress.delay : "short";
  useLayoutEffect(() => {
    const elapsed = performance.now() - startedAt;
    const checking = setTimeout(
      () => setProgress({ startedAt, delay: "checking" }),
      Math.max(0, 300 - elapsed),
    );
    const recovery = setTimeout(
      () => setProgress({ startedAt, delay: "delayed" }),
      Math.max(0, 2000 - elapsed),
    );
    return () => {
      clearTimeout(checking);
      clearTimeout(recovery);
    };
  }, [startedAt]);
  const failed = props.status !== "checking" && props.status !== "granted";
  if (
    !failed &&
    (delay === "short" || (props.hasContent && delay !== "delayed"))
  )
    return null;
  const message = progressText(props.status, props.kind, props.hasContent);
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
      <span role="status">{message}</span>
      {failed || delay === "delayed" ? <Recovery retry={props.retry} /> : null}
      {failed ? props.recoveryAction : null}
    </div>
  );
}

function PaneRecoveryAction({
  input,
  status,
  hostId,
  retry,
}: {
  readonly input: PaneInputs;
  readonly status: PaneStatus;
  readonly hostId: string;
  readonly retry: () => void;
}) {
  const { node, viewTabId } = input;
  if (status === "terminalEnded" && node.type === "terminal") {
    return (
      <TabHostContext value={hostId}>
        <RestartPlainTerminal node={node} epicId={input.epicId} retry={retry} />
      </TabHostContext>
    );
  }
  if (status !== "unsupported" && status !== "unavailable") return null;
  if (
    !(
      (node.type === "html" && node.htmlVersion) ||
      (node.type === "file" && node.fileVersion)
    )
  )
    return null;
  const latest = () => {
    const store = useEpicCanvasStore.getState();
    if (node.type === "html")
      store.updateHtmlArtifactVersionInTab(viewTabId, node.instanceId, null);
    else store.updateFileArtifactVersionInTab(viewTabId, node.instanceId, null);
  };
  return (
    <Button size="sm" variant="outline" onClick={latest}>
      Show latest
    </Button>
  );
}

function Recovery(props: { readonly retry: () => void }) {
  const router = useRouter();
  const { canGoBack } = useHistoryNavState();
  const { openHistory } = useSystemTabModalActions();
  return (
    <>
      <Button size="sm" variant="outline" onClick={props.retry}>
        Retry
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          // With nothing to go back to, History: on a wide window the modal
          // over this page (no history entry); on a phone the plain History
          // page, without the remembered search.
          if (canGoBack) goBack(router);
          else if (systemModalsShowAsModals()) openHistory();
          else void router.navigate({ to: "/epics" });
        }}
      >
        Back
      </Button>
    </>
  );
}

interface OpeningSlotProps {
  readonly startedAt: number;
  readonly journey: number;
  readonly input: PaneInputs;
  readonly hostId: string;
  readonly prepare: (props: PanePreparation) => void;
  readonly render: (props: SelectedPaneProps) => ReactNode;
  readonly retry: () => void;
}

function chatHostUpdate(
  snapshot: PaneSnapshot,
  input: PaneInputs,
  props: OpeningSlotProps,
) {
  if (
    !snapshot.hostUpdate ||
    input.node.type !== "chat" ||
    input.request.hostId !== input.node.hostId ||
    input.node.hostId !== props.hostId
  )
    return null;
  return (
    <ChatHostUpdate
      hostId={props.hostId}
      chatId={input.node.id}
      fatalClose={snapshot.hostUpdate}
      retry={props.retry}
    />
  );
}

function ChatHostUpdate(props: {
  readonly hostId: string;
  readonly chatId: string;
  readonly fatalClose: NonNullable<PaneSnapshot["hostUpdate"]>;
  readonly retry: () => void;
}) {
  const reachability = useHostReachability(props.hostId);
  return (
    <TabHostContext value={props.hostId}>
      <ChatTilePreContent
        chatId={props.chatId}
        testId={`chat-tile-pre-content-${props.chatId}`}
        frame={{
          reachability,
          hasReadySession: false,
          sandboxFooter: false,
          // Retry creates a new keyed opening with its own wait.
          wait: null,
          restartWait: () => undefined,
        }}
        session={{
          fatalClose: props.fatalClose,
          connectionStatus: "closed",
          retries: null,
          onRetry: props.retry,
        }}
      />
    </TabHostContext>
  );
}

/** Keyed by the selection's full destination and generation, never by readiness. */
export function OpeningSlot(props: OpeningSlotProps) {
  const [snapshot, setSnapshot] = useState(CHECKING);
  const [initial] = useState(() => props.input);
  const { prepare } = props;
  const [client, setClient] = useState(initial.client);
  if (client !== props.input.client) {
    setClient(props.input.client);
    setSnapshot(CHECKING);
  }
  useLayoutEffect(() => {
    try {
      return openPaneAttempt({ ...initial, client }, prepare, setSnapshot);
    } catch {
      const report = setTimeout(() => {
        setSnapshot({ status: "unavailable", surface: null });
      }, 0);
      return () => clearTimeout(report);
    }
  }, [initial, prepare, client]);
  const surface = snapshot.surface;
  const update = chatHostUpdate(snapshot, initial, props);
  if (update) return update;
  if (
    snapshot.status === "terminalEnded" &&
    initial.node.type === "terminal" &&
    initial.node.origin === "provider-login"
  ) {
    return (
      <TabHostContext value={props.hostId}>
        <EndedSignInTerminal
          node={initial.node}
          epicId={initial.epicId}
          viewTabId={initial.viewTabId}
          tileId={initial.tileId}
        />
      </TabHostContext>
    );
  }
  const canNavigate =
    (initial.node.type === "browser-session" ||
      initial.node.type === "simulator") &&
    (snapshot.status === "unavailable" || snapshot.status === "unsupported");
  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {surface === null ? null : (
        <TabHostContext value={props.hostId}>
          <PaneDispatchContext value={surface.dispatch}>
            <PresentedPane
              surface={surface}
              node={props.input.node}
              isActive={props.input.isActive}
              render={props.render}
              retry={props.retry}
            />
          </PaneDispatchContext>
        </TabHostContext>
      )}
      {surface?.phase === "live" ? null : (
        <OpeningProgress
          startedAt={props.startedAt}
          status={snapshot.status}
          recoveryAction={
            <PaneRecoveryAction
              input={initial}
              status={snapshot.status}
              hostId={props.hostId}
              retry={props.retry}
            />
          }
          kind={initial.node.type}
          hasContent={surface !== null && surface.phase !== "waiting"}
          retry={props.retry}
        />
      )}
      {canNavigate ? (
        <TabHostContext value={props.hostId}>
          <FrameOpenChat
            epicId={initial.epicId}
            viewTabId={initial.viewTabId}
          />
        </TabHostContext>
      ) : null}
    </div>
  );
}

function readingEvent(event: SyntheticEvent, live: boolean) {
  const native = event.nativeEvent;
  if (native instanceof KeyboardEvent) {
    if (
      [
        "Tab",
        "Escape",
        "PageDown",
        "PageUp",
        "Home",
        "End",
        "ArrowDown",
        "ArrowUp",
        "ArrowLeft",
        "ArrowRight",
      ].includes(native.key)
    )
      return true;
    if ((native.metaKey || native.ctrlKey) && native.key.toLowerCase() === "c")
      return true;
  }
  return (
    live &&
    event.type === "click" &&
    event.target instanceof Element &&
    !!event.target.closest("a[href]")
  );
}

function PresentedPane(
  props: Pick<OpeningSlotProps, "render" | "retry"> & {
    readonly surface: NonNullable<PaneSnapshot["surface"]>;
    readonly node: PaneInputs["node"];
    readonly isActive: boolean;
  },
) {
  const { surface, render: RenderSurface } = props;
  const { signal, dispatch, onPaint, onUnavailable } = surface;
  const element = useRef<HTMLDivElement>(null);
  const frame = useRef<number | null>(null);
  const pointer = useRef<symbol | null>(null);
  const drag = useRef<{ gesture: symbol | null; depth: number } | null>(null);
  const keyboard = useRef<symbol | null | undefined>(undefined);
  const touch = useRef<symbol | null>(null);
  const cancel = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  useLayoutEffect(() => {
    const root = element.current;
    if (root === null) return;
    const hide = () => {
      cancel();
      root.style.display = "none";
      root.inert = true;
      root.hidden = true;
      root.setAttribute("aria-hidden", "true");
    };
    if (signal.aborted) hide();
    else signal.addEventListener("abort", hide);
    return () => {
      signal.removeEventListener("abort", hide);
      cancel();
    };
  }, [cancel, signal]);
  const schedulePaint = useCallback(
    (target: (() => HTMLElement | null) | null, acknowledge: () => void) => {
      cancel();
      if (signal.aborted) return cancel;
      let previous: HTMLElement | null = null;
      const sample = () => {
        frame.current = null;
        const root = element.current;
        if (root === null || !root.isConnected || signal.aborted) return;
        const current = target === null ? root : target();
        if (
          current !== null &&
          current === previous &&
          root.contains(current) &&
          !document.hidden &&
          !root.closest('[inert],[aria-hidden="true"]') &&
          root.getClientRects().length > 0 &&
          getComputedStyle(root).visibility === "visible"
        ) {
          acknowledge();
          return;
        }
        // Only a guarded handoff can still be waiting for layout or a recycled
        // row. Ordinary surfaces retain their single two-frame opportunity.
        if (target === null && previous !== null) return;
        previous = current;
        frame.current = requestAnimationFrame(sample);
      };
      frame.current = requestAnimationFrame(sample);
      return cancel;
    },
    [cancel, signal],
  );
  const paintWhen = useCallback(
    (target: (() => HTMLElement | null) | null) =>
      schedulePaint(target, onPaint),
    [schedulePaint, onPaint],
  );
  const painted = useCallback(() => {
    paintWhen(null);
  }, [paintWhen]);
  const unavailable = useCallback(() => {
    // A failed row cannot cancel another row's pending content receipt.
    if (frame.current === null && onUnavailable)
      schedulePaint(null, onUnavailable);
  }, [onUnavailable, schedulePaint]);

  function keyboardGesture(event: SyntheticEvent, gesture: symbol | null) {
    switch (event.type) {
      case "keydown":
        if ("repeat" in event && event.repeat) return keyboard.current ?? null;
        keyboard.current = gesture;
        return gesture;
      case "keyup":
        return keyboard.current ?? null;
      case "click":
        if ("detail" in event && event.detail !== 0) return pointer.current;
        break;
      case "paste":
      case "submit":
        break;
      default:
        return gesture;
    }
    return keyboard.current === undefined ? gesture : keyboard.current;
  }

  function captured(event: SyntheticEvent) {
    const gesture = dispatch.begin();
    switch (event.type) {
      case "pointerdown":
        pointer.current = gesture;
        break;
      case "pointerup":
      case "auxclick":
      case "contextmenu":
      case "dragstart":
        return pointer.current;
      case "pointermove":
        if ("buttons" in event && event.buttons !== 0) return pointer.current;
        break;
      case "touchstart":
        touch.current = gesture;
        break;
      case "touchmove":
      case "touchend":
        return touch.current;
      default:
        return keyboardGesture(event, gesture);
    }
    return gesture;
  }

  // An external file drag has no pointerdown in this document. Keep even a
  // refused first entry while the drag crosses children or the preview promotes.
  function enterDrag() {
    if (drag.current === null) {
      drag.current = {
        gesture: surface.phase === "live" ? dispatch.begin() : null,
        depth: 1,
      };
    } else drag.current.depth++;
  }

  function clearDrag() {
    drag.current = null;
  }

  function leaveDrag(event: DragEvent<HTMLDivElement>) {
    if (!drag.current) return;
    drag.current.depth--;
    if (
      drag.current.depth === 0 ||
      (event.relatedTarget instanceof Node &&
        !event.currentTarget.contains(event.relatedTarget))
    )
      clearDrag();
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    const gesture = drag.current?.gesture ?? null;
    clearDrag();
    if (surface.phase === "live" && dispatch.allows(gesture)) return;
    event.stopPropagation();
    event.preventDefault();
  }

  function guard(event: SyntheticEvent) {
    const gesture = captured(event);
    const local =
      event.target instanceof Element &&
      event.target.closest(
        "[data-pane-navigation],[data-pane-read],[data-pane-draft]",
      );
    if (
      !signal.aborted &&
      surface.opening.permits() &&
      (local ||
        dispatch.allows(gesture) ||
        readingEvent(event, surface.phase === "live"))
    )
      return;
    event.stopPropagation();
    if (!event.type.startsWith("pointer") && !event.type.startsWith("touch"))
      event.preventDefault();
  }

  return (
    <div
      ref={element}
      className="relative min-h-0 min-w-0 flex-1"
      data-open-confirmed={surface.cut === null ? undefined : ""}
      onPointerDownCapture={guard}
      onPointerUpCapture={guard}
      onPointerMoveCapture={guard}
      onTouchStartCapture={guard}
      onTouchMoveCapture={guard}
      onTouchEndCapture={guard}
      onKeyDownCapture={guard}
      onKeyUpCapture={guard}
      onClickCapture={guard}
      onAuxClickCapture={guard}
      onContextMenuCapture={guard}
      onBeforeInputCapture={guard}
      onDragStartCapture={guard}
      onDragEnterCapture={enterDrag}
      onDragLeaveCapture={leaveDrag}
      onDragEndCapture={clearDrag}
      onDropCapture={drop}
      onPasteCapture={guard}
      onSubmitCapture={guard}
    >
      <RenderSurface
        {...surface}
        node={props.node}
        isActive={props.isActive}
        onPaint={painted}
        onUnavailable={unavailable}
        onPaintWhen={paintWhen}
        retry={props.retry}
      />
    </div>
  );
}
