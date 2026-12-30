import {
  measureOnLayout,
  selectionMatches,
  selectedCanvasBox,
  sameCanvasBox,
} from "./canvas-selection-refresh";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import type { CanvasBox, CanvasElement } from "@/lib/sandbox/canvas-bridge";
import {
  COMMENT_OPENER,
  COMMENT_OPENER_ATTRIBUTE,
} from "@/lib/comments/comment-opener";
import {
  canvasSelectionCaptureRect,
  clipCanvasBox,
} from "./canvas-selection-geometry";
import {
  useCanvasSelectionStore,
  isCanvasBoardRoot,
  sameCanvasElement,
  type CanvasSelection,
} from "./canvas-selection-store";
import { frameLocator } from "./canvas-element-locator";
import {
  CanvasSelectionAction,
  type CanvasAnnotationScope,
} from "./canvas-annotation-action";
import {
  isBoardOnShow,
  type CanvasFrameRegistry,
} from "./canvas-frame-registry";
import { HoverOutline, SelectionOutline } from "./canvas-outlines";

/** How far a finger may wander between down and up and still pick. */
const TAP_SLOP_PX = 10;

function HoveredElementOutline({
  hovered,
  selected,
  dimensions,
}: {
  readonly hovered: CanvasElement | null;
  readonly selected: CanvasElement | null;
  readonly dimensions: { width: number; height: number };
}) {
  if (
    hovered === null ||
    (selected !== null && sameCanvasElement(selected, hovered))
  )
    return null;
  const box = clipCanvasBox(hovered.box, { x: 0, y: 0, ...dimensions });
  if (box === null) return null;
  return (
    <HoverOutline
      box={box}
      size={hovered.box}
      name={`${hovered.tagName}${hovered.elementId ? `#${hovered.elementId}` : ""}`}
      nameInside={box.y < 24}
      nameMaxWidth={dimensions.width - box.x}
    />
  );
}

function SelectionActionBar(props: {
  readonly frame: HTMLIFrameElement;
  readonly box: CanvasBox;
  /**
   * Painted invisible rather than unmounted: the Send to button inside
   * owns the capture in flight, and unmounting it would drop that mutation's
   * completion on the floor.
   */
  readonly hidden: boolean;
  readonly children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const stage =
    props.frame.closest(".react-flow") ??
    props.frame.closest("[role=dialog]") ??
    props.frame.parentElement;
  useLayoutEffect(() => {
    if (stage === null) return;
    let animation = 0;
    const place = (): void => {
      const node = bar.current;
      if (node === null) return;
      const bounds = props.frame.getBoundingClientRect();
      const viewport = stage.getBoundingClientRect();
      const scaleX = bounds.width / (props.frame.clientWidth || 1);
      const scaleY = bounds.height / (props.frame.clientHeight || 1);
      const top = bounds.top + props.box.y * scaleY - viewport.top;
      const bottom = top + props.box.height * scaleY;
      node.style.maxWidth = `${Math.max(0, viewport.width - 16)}px`;
      const width = node.offsetWidth;
      const height = node.offsetHeight;
      node.style.left = `${Math.max(8, Math.min(bounds.left + props.box.x * scaleX - viewport.left, viewport.width - width - 8))}px`;
      node.style.top = `${top >= height + 8 ? top - height - 8 : bottom + 8}px`;
      animation = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(animation);
  }, [props.frame, props.box, stage]);
  if (stage === null) return null;
  return createPortal(
    <div
      ref={bar}
      data-canvas-selection-action=""
      className={cn(
        "canvas-nopan touch-auto absolute z-20 flex max-w-full items-start gap-1 rounded-md border bg-popover p-1 text-popover-foreground shadow-sm pointer-events-auto",
        props.hidden && "invisible",
      )}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {props.children}
    </div>,
    stage,
  );
}

export function CanvasSelectionOverlay(props: {
  readonly controls?: ReactNode;
  readonly actionControls?: ReactNode;
  readonly hideAction?: boolean;
  /**
   * Paint the action bar invisible but keep it mounted: another surface is
   * offering the same actions for the moment, and the bar's send keeps state
   * worth coming back to (which chat it attached to).
   */
  readonly concealAction?: boolean;
  readonly commenting?: boolean;
  readonly scope: CanvasAnnotationScope;
  readonly boardPath: string;
  readonly registry: CanvasFrameRegistry;
  /**
   * The page takes the pointer itself and reports it (an html page being
   * commented on), so no shield covers it: its wheel, touch, pinch and
   * scrollbars stay native, and its hover and picks come from the bridge. A
   * board has a canvas to pan around it, so a shield catches its presses.
   */
  readonly pointerInPage: boolean;
  readonly onPick: (path: string, point: { x: number; y: number }) => void;
  readonly onRetire: (path: string) => void;
  readonly onEscape: () => void;
  /** Shift+Enter on the shield; `null` where the selection cannot widen. */
  readonly onSelectParent: (() => void) | null;
}) {
  // This board's entry alone: another board's page can come in without a draw
  // here.
  const entry = useSyncExternalStore(props.registry.subscribe, () =>
    props.registry.get(props.boardPath),
  );
  const isOnShow = useSyncExternalStore(props.registry.subscribe, () =>
    isBoardOnShow(props.registry, props.boardPath),
  );
  const selection = useCanvasSelectionStore((state) =>
    state.selection?.artifactId === props.scope.artifactId &&
    state.selection.boardPath === props.boardPath
      ? state.selection
      : null,
  );
  // A tap leaves the bar alone only if a comment draft covers it from down to up.
  // Both ends count: the press itself closes an empty draft, which uncovers the
  // bar with the pointer still down, and a draft can open after the down.
  const [draftAtPress, setDraftAtPress] = useState(false);
  const taps = useTapsFollowed(draftAtPress && Boolean(props.concealAction));
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const capturing = useCanvasSelectionStore((state) => state.capturing);
  const gesture = useRef<{
    x: number;
    y: number;
    start: { x: number; y: number };
    textDrag: boolean;
  } | null>(null);
  const [pointerDown, setPointerDown] = useState(false);
  const [hovered, setHovered] = useState<CanvasElement | null>(null);
  const hoverRequest = useRef<{
    point: { x: number; y: number } | null;
    pending: boolean;
    generation: number;
  }>({ point: null, pending: false, generation: 0 });
  const frame = entry.frame;
  const bridge = entry.bridge;
  const { onRetire, onPick, boardPath, pointerInPage } = props;
  // As the board is taken down, or stays loaded behind another page.
  useEffect(() => {
    if (!isOnShow) return;
    return () => {
      onRetire(boardPath);
    };
  }, [onRetire, boardPath, isOnShow]);
  useEffect(() => {
    if (!pointerInPage || bridge === null) return;
    return bridge.onPageActivity((activity) => {
      if (activity.kind === "hover")
        setHovered(
          activity.element === null || isCanvasBoardRoot(activity.element)
            ? null
            : activity.element,
        );
      else if (activity.kind === "pick")
        onPick(boardPath, { x: activity.x, y: activity.y });
    });
  }, [pointerInPage, bridge, onPick, boardPath]);
  // A page taking the pointer reaches the parent only as the frame element:
  // a press relayed when the frame takes focus, and nothing after that.
  const commenting = props.commenting === true;
  useEffect(() => {
    if (!pointerInPage || !commenting || frame === null) return;
    frame.setAttribute(COMMENT_OPENER_ATTRIBUTE, "");
    return () => frame.removeAttribute(COMMENT_OPENER_ATTRIBUTE);
  }, [pointerInPage, commenting, frame]);
  const root = useRef<HTMLDivElement>(null);
  // A second finger makes it a pinch, which picks nothing, wherever on the
  // canvas it lands. Heard in the page the canvas is drawn in.
  useEffect(() => {
    const page = root.current?.ownerDocument;
    if (page === undefined) return;
    const cancelPick = (event: PointerEvent): void => {
      if (!event.isPrimary) gesture.current = null;
    };
    page.addEventListener("pointerdown", cancelPick, true);
    return () => page.removeEventListener("pointerdown", cancelPick, true);
  }, []);
  const pressBegan = useEffectEvent((): void => {
    setDraftAtPress(Boolean(props.concealAction));
    setPointerDown(true);
  });
  const hasSelection = selection !== null;
  const marker = selection?.element.marker;
  const tid = selection?.element.tid;
  useEffect(() => {
    if (!hasSelection) return;
    const down = (event: PointerEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest(
          "[data-canvas-selection-action],[data-radix-popper-content-wrapper]",
        )
      )
        return;
      pressBegan();
    };
    const up = (): void => setPointerDown(false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
    };
  }, [hasSelection]);
  useEffect(() => {
    if (frame === null) return;
    const resize = (): void =>
      setDimensions({ width: frame.clientWidth, height: frame.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);
  useEffect(() => {
    if (bridge === null || marker === undefined || tid === undefined) return;
    return measureOnLayout(bridge, async (isWanted) => {
      const current = useCanvasSelectionStore.getState().selection;
      if (
        !selectionMatches(current, {
          artifactId: props.scope.artifactId,
          boardPath: props.boardPath,
          marker,
          tid,
        })
      )
        return;
      const box = await selectedCanvasBox(bridge, current.element);
      if (!isWanted() || props.registry.get(props.boardPath).bridge !== bridge)
        return;
      if (box === null) {
        if (tid === null) useCanvasSelectionStore.getState().clear();
        return;
      }
      if (!sameCanvasBox(box, current.element.box))
        useCanvasSelectionStore
          .getState()
          .updateElement(
            current.artifactId,
            current.boardPath,
            current.element.marker,
            { ...current.element, box },
          );
    });
    // Geometry updates must not restart the polling clock.
  }, [
    bridge,
    props.registry,
    props.boardPath,
    props.scope.artifactId,
    marker,
    tid,
  ]);
  const box =
    selection === null
      ? null
      : clipCanvasBox(selection.element.box, { x: 0, y: 0, ...dimensions });
  const pointInFrame = (point: {
    clientX: number;
    clientY: number;
  }): { x: number; y: number } | null => {
    if (frame === null) return null;
    const bounds = frame.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return null;
    return {
      x: ((point.clientX - bounds.x) * frame.clientWidth) / bounds.width,
      y: ((point.clientY - bounds.y) * frame.clientHeight) / bounds.height,
    };
  };
  const hover = (point: { x: number; y: number }): void => {
    if (bridge === null) return;
    const state = hoverRequest.current;
    state.point = point;
    if (state.pending) return;
    state.pending = true;
    const sample = async (): Promise<void> => {
      const latest = state.point;
      state.point = null;
      const generation = state.generation;
      const liveBridge = props.registry.get(boardPath).bridge;
      if (latest !== null && liveBridge !== null) {
        try {
          const element = await liveBridge.hitTest(latest);
          if (
            generation === state.generation &&
            props.registry.get(boardPath).bridge === liveBridge
          )
            setHovered(
              element === null || isCanvasBoardRoot(element) ? null : element,
            );
        } catch {
          // The frame can retire while its hit test is in flight.
        }
      }
      if (hoverRequest.current.point !== null)
        requestAnimationFrame(() => void sample());
      else state.pending = false;
    };
    requestAnimationFrame(() => void sample());
  };
  const captureRect = (): CanvasBox | null =>
    frame === null || box === null
      ? null
      : canvasSelectionCaptureRect(frame, box);
  const authority = (): number | null =>
    canvasSourceAuthority(props.registry.get(props.boardPath).source);
  return (
    <div
      // XYFlow captures Shift-pointerdown before our shields can receive it.
      // Its nokey opt-out leaves element selection with this overlay.
      ref={root}
      className="nokey pointer-events-none absolute inset-0 z-10"
      data-canvas-selection-overlay=""
    >
      {pointerInPage ? null : (
        <div
          role="presentation"
          {...(commenting ? COMMENT_OPENER : {})}
          className={cn(
            "absolute inset-0 touch-auto [&]:pointer-events-auto",
            // Only the board's title drags it, so the node's grab cursor stays there.
            props.commenting ? "cursor-crosshair" : "cursor-default",
          )}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
              // The node wrapper would otherwise deselect the board before the
              // provider can clear just the element on the first Escape.
              event.preventDefault();
              event.stopPropagation();
              props.onEscape();
              return;
            }
            // Shift+Enter widens the selection to the parent element, as design
            // tools do. There is no visible control for it: the hit test picks
            // the deepest element, and this is the quiet way up.
            if (
              event.key === "Enter" &&
              event.shiftKey &&
              selection !== null &&
              props.onSelectParent !== null
            ) {
              event.preventDefault();
              event.stopPropagation();
              props.onSelectParent();
            }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            const start = pointInFrame(event);
            if (start === null) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            if (selection !== null && !props.commenting)
              void bridge?.selectTextRange({ start, end: start });
            setPointerDown(true);
            setHovered(null);
            hoverRequest.current.generation++;
            hoverRequest.current.point = null;
            gesture.current = {
              x: event.clientX,
              y: event.clientY,
              start,
              textDrag:
                !props.commenting &&
                box !== null &&
                start.x >= box.x &&
                start.x <= box.x + box.width &&
                start.y >= box.y &&
                start.y <= box.y + box.height,
            };
          }}
          onPointerMove={(event) => {
            const point = pointInFrame(event);
            if (point === null) return;
            const start = gesture.current;
            if (start === null) hover(point);
            else if (
              start.textDrag &&
              Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4
            )
              void bridge?.selectTextRange({ start: start.start, end: point });
            else if (
              event.pointerType === "touch" &&
              Math.hypot(event.clientX - start.x, event.clientY - start.y) >
                TAP_SLOP_PX
            )
              gesture.current = null;
          }}
          onPointerLeave={() => {
            hoverRequest.current.generation++;
            hoverRequest.current.point = null;
            setHovered(null);
          }}
          onPointerCancel={() => {
            gesture.current = null;
            setPointerDown(false);
          }}
          onLostPointerCapture={() => {
            gesture.current = null;
            setPointerDown(false);
          }}
          onPointerUp={(event) => {
            const start = gesture.current;
            gesture.current = null;
            setPointerDown(false);
            const point = pointInFrame(event);
            if (start === null || point === null) return;
            if (
              Math.hypot(event.clientX - start.x, event.clientY - start.y) >
              (event.pointerType === "touch" ? TAP_SLOP_PX : 4)
            ) {
              if (start.textDrag)
                void bridge?.selectTextRange({
                  start: start.start,
                  end: point,
                });
              return;
            }
            useCanvasSelectionStore.getState().countTap();
            props.onPick(props.boardPath, point);
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const point = pointInFrame(event);
            if (point !== null && !props.commenting)
              void bridge?.retypeAt(point);
          }}
        />
      )}
      {pointerDown || capturing ? null : (
        <HoveredElementOutline
          hovered={hovered}
          selected={selection?.element ?? null}
          dimensions={dimensions}
        />
      )}
      <CanvasSelectionPaint
        selection={selection}
        taps={taps}
        box={box}
        frame={frame}
        hideAction={Boolean(props.hideAction)}
        // Out of the way of a press, and of a view that has the board out of
        // sight: the bar stands over the whole canvas. An element picked in this
        // view is let go of then. One picked in another view, or that an attached
        // comment is on, stays selected, and its bar keeps what it remembers.
        concealAction={Boolean(props.concealAction) || pointerDown || !isOnShow}
        capturing={capturing}
        scope={props.scope}
        actionControls={props.actionControls}
        captureRect={captureRect}
        authority={authority}
      />
      {capturing ? null : props.controls}
    </div>
  );
}

/**
 * The taps on a board, in any view, that start the action bar anew: each one, but
 * for those a comment draft stands in for the bar through, down to up. They are
 * not caught up with either, once the draft has closed.
 */
function useTapsFollowed(draftStandsIn: boolean): number {
  const taps = useCanvasSelectionStore((state) => state.taps);
  const [seen, setSeen] = useState({ taps, followed: taps });
  if (seen.taps !== taps)
    setSeen({ taps, followed: draftStandsIn ? seen.followed : taps });
  return seen.followed;
}

/**
 * For how long the action bar remembers the chat a card went to and what became
 * of Comment. That ends as something else is selected, and as the reader taps a
 * board, also on the same element: a script can have changed what it shows, and
 * its next card has to show that. Any other press leaves the bar as it was. So
 * does what comes with no tap: a pick a page reports by itself, one that is
 * answered or let go of later, and the app selecting the same again.
 */
function memoryKey(
  { servedSha256, element, textRange }: CanvasSelection,
  taps: number,
): string {
  return JSON.stringify([
    taps,
    servedSha256,
    frameLocator(element) ?? { selector: element.selector },
    textRange && [textRange.start, textRange.end, textRange.quote],
  ]);
}

function CanvasSelectionPaint(props: {
  readonly selection: CanvasSelection | null;
  readonly taps: number;
  readonly box: CanvasBox | null;
  readonly frame: HTMLIFrameElement | null;
  readonly hideAction: boolean;
  readonly concealAction: boolean;
  readonly capturing: boolean;
  readonly scope: CanvasAnnotationScope;
  readonly actionControls: ReactNode;
  readonly captureRect: () => CanvasBox | null;
  readonly authority: () => number | null;
}) {
  return props.selection !== null && props.box !== null ? (
    <>
      {props.capturing
        ? null
        : props.selection.textRange?.rects.map((rect) => (
            <div
              key={`${rect.x}:${rect.y}:${rect.width}:${rect.height}`}
              className="absolute bg-primary/20"
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: rect.height,
              }}
            />
          ))}
      {props.capturing ? null : <SelectionOutline box={props.box} />}
      {props.hideAction || props.frame === null ? null : (
        <SelectionActionBar
          key={memoryKey(props.selection, props.taps)}
          frame={props.frame}
          box={props.box}
          hidden={props.capturing || props.concealAction}
        >
          {props.actionControls}
          <CanvasSelectionAction
            scope={props.scope}
            selection={props.selection}
            captureRect={props.captureRect}
            authority={props.authority}
          />
        </SelectionActionBar>
      )}
    </>
  ) : null;
}
