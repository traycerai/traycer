import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import type { ArtboardEdit } from "@traycer/protocol/host/epic/artboard-edit";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type {
  CanvasLayoutNode,
  CanvasSiblingLayout,
} from "@/lib/sandbox/canvas-layout-bridge";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import {
  canvasSelectionIsCurrent,
  useCanvasEditAction,
  type CanvasEditResult,
} from "./use-canvas-edit-action";
import {
  CANVAS_LAYOUT_CHANGED_NOTE,
  frameLocator,
  reorderRefusal,
  reorderTarget,
  resizeElement,
  sameLayoutElement,
  sourceLocator,
  type CanvasResizeCorner,
} from "./canvas-structure-geometry";

type Point = { readonly x: number; readonly y: number };
type GestureKind = "move" | CanvasResizeCorner;
interface StructureGesture {
  readonly kind: GestureKind;
  readonly pointerId: number;
  readonly start: Point;
  readonly generation: number;
  readonly selection: CanvasSelection;
  readonly bridge: SandboxBridgeHost;
  readonly frame: HTMLIFrameElement;
  readonly frameBounds: CanvasBox;
  readonly layout: CanvasSiblingLayout;
  readonly node: CanvasLayoutNode;
}
interface StructurePreview {
  readonly box: CanvasBox | null;
  readonly marker: CanvasBox | null;
}
export interface CanvasStructureGesture {
  readonly start: (
    event: PointerEvent<HTMLButtonElement>,
    kind: GestureKind,
  ) => void;
  readonly move: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly end: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly cancel: () => void;
  readonly lostCapture: () => void;
  readonly preview: StructurePreview | null;
  readonly message: string | null;
  readonly pending: boolean;
}

function framePoint(
  frame: HTMLIFrameElement,
  event: { readonly clientX: number; readonly clientY: number },
): Point | null {
  const bounds = frame.getBoundingClientRect();
  if (
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    frame.clientWidth <= 0 ||
    frame.clientHeight <= 0
  )
    return null;
  return {
    x: ((event.clientX - bounds.x) * frame.clientWidth) / bounds.width,
    y: ((event.clientY - bounds.y) * frame.clientHeight) / bounds.height,
  };
}
function currentGesture(
  gesture: StructureGesture,
  registry: CanvasFrameRegistry,
): boolean {
  const entry = registry.get(gesture.selection.boardPath);
  const bounds = gesture.frame.getBoundingClientRect();
  return (
    entry.bridge === gesture.bridge &&
    entry.frame === gesture.frame &&
    entry.sha256 === gesture.selection.servedSha256 &&
    useCanvasSelectionStore.getState().generation === gesture.generation &&
    canvasSelectionIsCurrent(gesture.selection) &&
    bounds.x === gesture.frameBounds.x &&
    bounds.y === gesture.frameBounds.y &&
    bounds.width === gesture.frameBounds.width &&
    bounds.height === gesture.frameBounds.height
  );
}
function gesturePreview(
  gesture: StructureGesture,
  point: Point,
  ratio: boolean,
): StructurePreview {
  if (gesture.kind === "move")
    return {
      box: null,
      marker:
        reorderTarget(gesture.layout, gesture.node, point)?.marker ?? null,
    };
  const result = resizeElement(
    gesture.node,
    gesture.kind,
    { x: point.x - gesture.start.x, y: point.y - gesture.start.y },
    ratio,
  );
  return { box: result?.box ?? null, marker: null };
}
function gestureEdit(
  gesture: StructureGesture,
  point: Point,
  ratio: boolean,
): ArtboardEdit | null {
  if (gesture.kind !== "move") {
    const size = resizeElement(
      gesture.node,
      gesture.kind,
      { x: point.x - gesture.start.x, y: point.y - gesture.start.y },
      ratio,
    );
    return size === null
      ? null
      : { kind: "set-box", width: size.width, height: size.height };
  }
  const target = reorderTarget(gesture.layout, gesture.node, point);
  if (target === null) return null;
  const index = gesture.layout.siblings.findIndex((node) =>
    sameLayoutElement(node, gesture.node),
  );
  const next = gesture.layout.siblings.at(index + 1);
  const currentBefore = next === undefined ? null : sourceLocator(next);
  return JSON.stringify(target.before) === JSON.stringify(currentBefore)
    ? null
    : { kind: "move-element", before: target.before };
}

/** Pointer coordinates stay in the frame's CSS pixels, including at canvas zoom. */
export function useCanvasStructureGesture(props: {
  readonly selection: CanvasSelection;
  readonly registry: CanvasFrameRegistry;
  readonly layout: CanvasSiblingLayout | null;
  readonly node: CanvasLayoutNode | null;
  readonly disabled: boolean;
}): CanvasStructureGesture {
  const { registry } = props;
  const { boardPath } = props.selection;
  const action = useCanvasEditAction(props.selection.artifactId);
  const gesture = useRef<StructureGesture | null>(null);
  /** The change being checked and saved, and whether it was sent yet. */
  const saving = useRef<{ id: string; sent: boolean } | null>(null);
  const active = useRef(true);
  const attempt = useRef(0);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<StructurePreview | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      gesture.current = null;
      // The message about an unanswered change goes with this overlay.
      const { saving: change } = registry.get(boardPath);
      if (change?.unanswered === true)
        registry.clearSaving(boardPath, change.id);
    };
  }, [boardPath, registry]);
  const cancel = (): void => {
    attempt.current += 1;
    gesture.current = null;
    setPreview(null);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        (gesture.current === null && saving.current === null)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      gesture.current = null;
      attempt.current += 1;
      setPreview(null);
      if (saving.current?.sent === false)
        registry.clearSaving(boardPath, saving.current.id);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [boardPath, registry]);
  const start = (
    event: PointerEvent<HTMLButtonElement>,
    kind: GestureKind,
  ): void => {
    event.stopPropagation();
    event.preventDefault();
    const entry = registry.get(boardPath);
    if (
      event.button !== 0 ||
      props.disabled ||
      action.pending ||
      action.computerNeeded ||
      saving.current !== null ||
      props.layout === null ||
      props.node === null ||
      entry.bridge === null ||
      entry.frame === null
    )
      return;
    const point = framePoint(entry.frame, event);
    if (
      point === null ||
      !canvasSelectionIsCurrent(props.selection) ||
      entry.sha256 !== props.selection.servedSha256
    )
      return;
    if (kind === "move" && reorderRefusal(props.layout) !== null) return;
    action.setMessage(null);
    if (entry.saving !== null) registry.clearSaving(boardPath, entry.saving.id);
    attempt.current += 1;
    const bounds = entry.frame.getBoundingClientRect();
    gesture.current = {
      kind,
      pointerId: event.pointerId,
      start: point,
      generation: useCanvasSelectionStore.getState().generation,
      selection: props.selection,
      bridge: entry.bridge,
      frame: entry.frame,
      frameBounds: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
      layout: props.layout,
      node: props.node,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLButtonElement>): void => {
    const current = gesture.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (!currentGesture(current, registry)) {
      cancel();
      action.setMessage(CANVAS_LAYOUT_CHANGED_NOTE);
      return;
    }
    const point = framePoint(current.frame, event);
    if (point !== null)
      setPreview(gesturePreview(current, point, event.shiftKey));
  };
  /**
   * After the save: a saved change stays shown until the board has it. One that
   * brings no new board, because it was not saved or changed nothing, goes.
   */
  const settle = (
    id: string,
    servedSha256: string,
    result: CanvasEditResult,
  ): void => {
    const { saving: change } = registry.get(boardPath);
    if (change?.id !== id) return;
    if (result === "unknown" && active.current)
      registry.update(boardPath, { saving: { ...change, unanswered: true } });
    else if (
      result === null ||
      result === "unknown" ||
      result.sha256After === servedSha256
    )
      registry.clearSaving(boardPath, id);
  };
  /** Shows the change until the board does, and sends it. */
  const commit = async (
    current: StructureGesture,
    point: Point,
    ratio: boolean,
  ): Promise<void> => {
    const locator = frameLocator(current.node);
    if (locator === null) return;
    const edit = gestureEdit(current, point, ratio);
    const { box, marker } = gesturePreview(current, point, ratio);
    const rect = box ?? marker;
    const change = { id: crypto.randomUUID(), sent: false };
    if (edit !== null && rect !== null)
      registry.update(boardPath, {
        saving: {
          id: change.id,
          shape: box === null ? "line" : "box",
          box: rect,
          unanswered: false,
        },
      });
    saving.current = change;
    setChecking(true);
    const sequence = attempt.current;
    let result: CanvasEditResult = null;
    try {
      const fresh = await current.bridge.siblingLayout(locator);
      if (!active.current || sequence !== attempt.current) return;
      if (
        !currentGesture(current, registry) ||
        JSON.stringify(fresh) !== JSON.stringify(current.layout)
      ) {
        action.setMessage(CANVAS_LAYOUT_CHANGED_NOTE);
        return;
      }
      if (
        current.kind === "move" &&
        reorderTarget(current.layout, current.node, point) === null
      ) {
        action.setMessage("Move elements only within their current container.");
        return;
      }
      if (edit === null) return;
      change.sent = true;
      result = await action.attempt(current.selection, edit);
    } catch {
      if (active.current)
        action.setMessage("The layout could not be read. Try again.");
    } finally {
      settle(change.id, current.selection.servedSha256, result);
      saving.current = null;
      if (active.current) setChecking(false);
    }
  };
  const end = (event: PointerEvent<HTMLButtonElement>): void => {
    const current = gesture.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    gesture.current = null;
    setPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    const point = framePoint(current.frame, event);
    if (!currentGesture(current, registry)) {
      action.setMessage(CANVAS_LAYOUT_CHANGED_NOTE);
      return;
    }
    if (
      point === null ||
      Math.hypot(point.x - current.start.x, point.y - current.start.y) < 3
    )
      return;
    void commit(current, point, event.shiftKey);
  };
  const lostCapture = (): void => {
    if (gesture.current !== null) cancel();
  };
  return {
    start,
    move,
    end,
    cancel,
    lostCapture,
    preview,
    message: action.message,
    pending: action.pending || checking,
  };
}
