import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import type { CanvasFlowNode } from "./canvas-node-context";
import { nextPresentedFrame } from "./canvas-annotation-attach";
import {
  applyWheelStep,
  CANVAS_STRETCHED_ATTRIBUTE,
  CANVAS_UNSTRETCH_CLASS,
  viewportLayerTransform,
  type CanvasWheelStep,
} from "./canvas-wheel";
import type { CanvasPoint } from "./canvas-model";

/** How long a zoom gesture stays quiet before the canvas redraws at its scale. */
const ZOOM_COMMIT_QUIET_MS = 120;
/** How long any gesture here stays quiet before the live boards are picked again. */
const SETTLE_QUIET_MS = 200;

export interface CanvasWheelCamera {
  /** Takes one wheel event's move; the next animation frame applies it. */
  readonly push: (step: CanvasWheelStep) => void;
  /**
   * Offers a move from a gesture React Flow recognises itself, a finger
   * pinch. A move that changes the zoom, or joins a zoom still on the layer,
   * is taken and drawn like a wheel zoom; the answer is whether it was. A
   * move left alone is a pan, the caller's to hand React Flow.
   */
  readonly follow: (viewport: Viewport) => boolean;
  /**
   * Another camera move takes over: hand React Flow the zoom the reader has
   * been shown, then forget where the wheel left the camera and stop the
   * settle it was waiting for.
   */
  readonly cancel: () => void;
  /** Whether a gesture here has yet to settle the live board set. */
  readonly settling: () => boolean;
  /**
   * React Flow reports each viewport it puts on screen, from the commit that
   * puts it there.
   */
  readonly onShown: (viewport: Viewport) => void;
  /**
   * The canvas point the reader sees where React Flow finds `drawn`. The two
   * differ while a zoom gesture shows a viewport React Flow has not drawn.
   */
  readonly seenPoint: (drawn: CanvasPoint) => CanvasPoint;
}

/**
 * Wheel-driven camera moves, at most one per animation frame.
 *
 * A wheel or trackpad delivers events faster than the canvas can redraw.
 * Applying each event as it came left a gesture's events still being worked
 * through seconds after the fingers stopped. Here an event only joins a
 * queue, and one frame moves the camera once by everything queued.
 *
 * A zoom costs far more than a pan: every board is drawn again at the new
 * scale, and the canvas re-renders around it. So while a zoom gesture runs,
 * React Flow is not told at all. The frame only transforms the zoom layers,
 * which scales the pixels already drawn, and React Flow gets the final
 * viewport once the gesture has been quiet for {@link ZOOM_COMMIT_QUIET_MS}.
 * The layers let go in the commit that draws the next viewport, so nothing
 * jumps.
 *
 * A finger pinch never arrives as wheel events: React Flow follows the
 * fingers and reports each viewport. Left to draw them itself it redraws the
 * canvas, and every board at a new scale, on every one, which a phone runs
 * out of memory doing. Those viewports are taken here instead and end the
 * same way.
 *
 * What keeps its size on screen, such as a board's title or a comment pin,
 * divides the stretch back out (`CANVAS_UNSTRETCH_CLASS`). What is drawn
 * outside the layers, such as the dots behind the canvas and the zoom
 * readout, follows `onSeen`.
 */
export function useCanvasWheelCamera({
  flow,
  stageRef,
  zoomLayers,
  suspended,
  viewport: asked,
  onMove,
  onSettle,
  onSeen,
}: {
  readonly flow: ReactFlowInstance<CanvasFlowNode> | null;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  /**
   * Everything drawn in canvas coordinates, each with its origin at the
   * stage's. None may contain the box React Flow measures pointers against,
   * or each finger is measured against a box the last move shifted, and the
   * canvas jumps back and forth under a pinch.
   */
  readonly zoomLayers: () => readonly HTMLElement[];
  /** Something else owns the viewport: queued moves are dropped unapplied. */
  readonly suspended: boolean;
  /** The viewport React Flow has been asked to draw. */
  readonly viewport: Viewport;
  readonly onMove: (viewport: Viewport) => void;
  /** The gesture has been quiet long enough to pick the live boards again. */
  readonly onSettle: (viewport: Viewport) => void;
  /**
   * Each viewport the reader is shown: every frame of a zoom gesture, and
   * every viewport React Flow draws.
   */
  readonly onSeen: (viewport: Viewport) => void;
}): CanvasWheelCamera {
  const steps = useRef<CanvasWheelStep[]>([]);
  const frame = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  const commitTimer = useRef<number | null>(null);
  // What React Flow has drawn. It trails the wheel by however long React
  // takes to render a viewport, which on a busy canvas is several frames.
  const shown = useRef<Viewport | null>(null);
  // Where the wheel has put the camera. A move computed from `shown` instead
  // would undo the moves still on their way to the screen.
  const camera = useRef<Viewport | null>(null);
  // A zoom gesture React Flow has not been told about yet.
  const zooming = useRef(false);
  // The viewport the layer is showing ahead of React Flow.
  const held = useRef<Viewport | null>(null);
  // The wait for the newest picture without a stretch to be on the screen.
  const unstretching = useRef<Promise<void> | null>(null);

  const paintLayer = useCallback((): void => {
    if (shown.current === null || held.current === null) return;
    unstretching.current = null;
    const transform = viewportLayerTransform(shown.current, held.current);
    const unstretch = String(shown.current.zoom / held.current.zoom);
    for (const layer of zoomLayers()) {
      layer.style.transformOrigin = "0 0";
      // Keeps the layer's own pixels while it scales, instead of drawing
      // them again at every step.
      layer.style.willChange = "transform";
      layer.style.transform = transform;
      layer.setAttribute(CANVAS_STRETCHED_ATTRIBUTE, "");
      for (const unstretched of unstretchedIn(layer))
        unstretched.style.setProperty("--canvas-unstretch", unstretch);
    }
    onSeen(held.current);
  }, [zoomLayers, onSeen]);
  const releaseLayer = useCallback((): void => {
    held.current = null;
    for (const layer of zoomLayers()) {
      layer.style.transform = "";
      layer.style.willChange = "";
      layer.style.transformOrigin = "";
      for (const unstretched of unstretchedIn(layer))
        unstretched.style.removeProperty("--canvas-unstretch");
    }
    if (shown.current !== null) onSeen(shown.current);
    // The stretched pixels stay on the screen until the next picture is there.
    const presented = nextPresentedFrame();
    unstretching.current = presented;
    void presented.then(() => {
      if (unstretching.current !== presented) return;
      for (const layer of zoomLayers())
        layer.removeAttribute(CANVAS_STRETCHED_ATTRIBUTE);
    });
  }, [zoomLayers, onSeen]);

  const applyQueued = useCallback((): void => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
    const queued = steps.current;
    steps.current = [];
    const stage = stageRef.current;
    const from = camera.current ?? shown.current;
    if (queued.length === 0 || stage === null || from === null) return;
    const bounds = stage.getBoundingClientRect();
    const stageOrigin = { x: bounds.left, y: bounds.top };
    camera.current = queued.reduce(
      (viewport, step) => applyWheelStep(viewport, step, stageOrigin),
      from,
    );
    if (queued.some((step) => step.kind === "zoom")) zooming.current = true;
  }, [stageRef]);
  const commit = useCallback((): void => {
    if (flow === null || camera.current === null) return;
    void flow.setViewport(camera.current);
    onMove(camera.current);
  }, [flow, onMove]);
  const commitZoom = useCallback((): void => {
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    commitTimer.current = null;
    if (!zooming.current) return;
    zooming.current = false;
    held.current = camera.current;
    paintLayer();
    commit();
    // React Flow redraws only a viewport that changed. A gesture that ends
    // where it began, such as a pinch that carries on at a zoom limit, has
    // no redraw to wait for; any other waits for `onShown`.
    if (
      shown.current !== null &&
      held.current !== null &&
      sameViewport(shown.current, held.current)
    )
      releaseLayer();
  }, [commit, paintLayer, releaseLayer]);

  const onFrame = useCallback((): void => {
    frame.current = null;
    applyQueued();
    // Pans that join a zoom gesture ride the layer with it and are drawn in
    // the same commit; on their own they go straight to React Flow.
    if (!zooming.current) commit();
    if (zooming.current || held.current !== null) {
      held.current = camera.current;
      paintLayer();
    }
  }, [applyQueued, commit, paintLayer]);
  // A quiet timer can fire before the frame it was behind when no frame comes
  // while the main thread is free: a hidden window, or a compositor waiting
  // on the GPU. It does that frame's work first, or a pan a playing board
  // handed back would be settled without React Flow ever drawing it.
  const runOwedFrame = useCallback((): void => {
    if (frame.current === null) return;
    window.cancelAnimationFrame(frame.current);
    onFrame();
  }, [onFrame]);

  const dropQueued = useCallback((): void => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
    steps.current = [];
  }, []);
  const stopTimers = useCallback((): void => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = null;
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    commitTimer.current = null;
  }, []);

  const cancel = useCallback((): void => {
    if (zooming.current) {
      applyQueued();
      commitZoom();
    }
    dropQueued();
    stopTimers();
    camera.current = null;
  }, [applyQueued, commitZoom, dropQueued, stopTimers]);

  // Unmounting has no viewport left to hand over, and takes the layer along.
  useEffect(
    () => () => {
      dropQueued();
      stopTimers();
    },
    [dropQueued, stopTimers],
  );
  // A layout effect: the layer must let go in the commit that hands the
  // viewport to a fullscreen board, or that board is drawn through it.
  useLayoutEffect(() => {
    if (!suspended) return;
    dropQueued();
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current);
    commitTimer.current = null;
    // The zoom the reader saw is where the canvas returns to afterwards.
    if (zooming.current && camera.current !== null) onMove(camera.current);
    zooming.current = false;
    releaseLayer();
  }, [suspended, dropQueued, onMove, releaseLayer]);

  // A move that took over can ask for the very viewport React Flow has drawn,
  // such as a new page at the view the canvas opened with. Nothing is drawn
  // again then, so there is no `onShown` for the layer to let go at.
  useLayoutEffect(() => {
    if (zooming.current || held.current === null || shown.current === null)
      return;
    if (sameViewport(asked, shown.current)) releaseLayer();
  }, [asked, releaseLayer]);

  const awaitQuiet = useCallback(
    (zoom: boolean): void => {
      if (settleTimer.current !== null)
        window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => {
        settleTimer.current = null;
        runOwedFrame();
        commitZoom();
        const settled = camera.current ?? shown.current;
        if (settled !== null) onSettle(settled);
      }, SETTLE_QUIET_MS);
      if (zooming.current || zoom) {
        if (commitTimer.current !== null)
          window.clearTimeout(commitTimer.current);
        commitTimer.current = window.setTimeout(() => {
          commitTimer.current = null;
          runOwedFrame();
          commitZoom();
        }, ZOOM_COMMIT_QUIET_MS);
      }
      frame.current ??= window.requestAnimationFrame(onFrame);
    },
    [runOwedFrame, commitZoom, onFrame, onSettle],
  );
  const push = useCallback(
    (step: CanvasWheelStep): void => {
      if (flow === null) return;
      steps.current.push(step);
      awaitQuiet(step.kind === "zoom");
    },
    [flow, awaitQuiet],
  );
  const follow = useCallback(
    (viewport: Viewport): boolean => {
      const from = camera.current ?? shown.current;
      if (flow === null || from === null) return false;
      if (!zooming.current && viewport.zoom === from.zoom) {
        // A settle still waiting reads the camera, so a pan handed back
        // moves it too: the live boards are picked where the pan ended.
        if (camera.current !== null) camera.current = viewport;
        return false;
      }
      // Each report is the whole viewport, so the latest one is the camera
      // and the next frame draws only that.
      camera.current = viewport;
      zooming.current = true;
      awaitQuiet(true);
      return true;
    },
    [flow, awaitQuiet],
  );
  const settling = useCallback((): boolean => settleTimer.current !== null, []);
  const onShown = useCallback(
    (viewport: Viewport): void => {
      shown.current = viewport;
      // Once a gesture has settled, a viewport React Flow draws is no longer
      // the wheel's own move catching up: something else moved the camera.
      if (settleTimer.current === null && !zooming.current)
        camera.current = null;
      if (held.current === null) {
        onSeen(viewport);
        return;
      }
      // A zoom still in progress keeps its picture over the new drawing.
      // Once React Flow has been handed the viewport, whatever it draws next
      // is the picture, even if it is not the viewport the layer held: a
      // layer kept over a drawing it does not match shows the canvas twice
      // transformed.
      if (zooming.current) paintLayer();
      else releaseLayer();
    },
    [paintLayer, releaseLayer, onSeen],
  );
  const seenPoint = useCallback((drawn: CanvasPoint): CanvasPoint => {
    if (shown.current === null || held.current === null) return drawn;
    const { x, y, zoom } = held.current;
    return {
      x: (drawn.x * shown.current.zoom + shown.current.x - x) / zoom,
      y: (drawn.y * shown.current.zoom + shown.current.y - y) / zoom,
    };
  }, []);
  return { push, follow, cancel, settling, onShown, seenPoint };
}

function unstretchedIn(layer: HTMLElement): NodeListOf<HTMLElement> {
  return layer.querySelectorAll<HTMLElement>(`.${CANVAS_UNSTRETCH_CLASS}`);
}

function sameViewport(a: Viewport, b: Viewport): boolean {
  return (
    Math.abs(a.zoom - b.zoom) <= 1e-9 &&
    Math.abs(a.x - b.x) <= 1e-6 &&
    Math.abs(a.y - b.y) <= 1e-6
  );
}
