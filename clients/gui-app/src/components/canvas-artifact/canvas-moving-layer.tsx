import {
  useCallback,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  canvasPageAvailable,
  handOnWheel,
  KEEPS_CANVAS_TOUCHES_ATTRIBUTE,
  leaseCanvasPage,
  standInForCanvasPageBox,
  type CanvasOnScreen,
  type CanvasPageLease,
  type ScreenArea,
} from "@/lib/canvas-page";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { inHiddenChatRecord } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { cn } from "@/lib/utils";
import {
  area,
  clipFor,
  clipsInside,
  inTopLayer,
  meet,
  UNCLIPPED,
  WHOLE_SCREEN,
  type Clips,
  type Edges,
} from "./shown-area";
import "./canvas-moving-layer.css";

interface CanvasMovingLayerProps {
  readonly className: string;
  readonly style: CSSProperties;
  /** The scale the content is drawn at: React Flow's zoom. */
  readonly zoom: number;
  /**
   * Each canvas reports its own placement. A failed lease keeps this
   * canvas in the app even if another canvas has a separate page.
   */
  readonly onDrawnInCanvasPage: (drawn: boolean) => void;
  readonly children: ReactNode;
}

/**
 * React Flow and its overlays move together. When drawn in a separate
 * page beneath the app, they align with a transparent hole. Controls
 * stay above them in the app.
 *
 * This layer assumes view-only canvases in the installed app. Key,
 * press and paste checks use the app's Element constructor and miss
 * fields from another document. Expand also needs work first. A canvas
 * behind a dialog claims its stage for the app and could intercept
 * touches meant for a raised canvas. Ancestors of holes lose their
 * background fill, including a raised panel's header.
 */
export function CanvasMovingLayer({
  className,
  style,
  zoom,
  onDrawnInCanvasPage,
  children,
}: CanvasMovingLayerProps) {
  return canvasPageAvailable() ? (
    <InCanvasPage
      className={className}
      style={style}
      zoom={zoom}
      onDrawnInCanvasPage={onDrawnInCanvasPage}
    >
      {children}
    </InCanvasPage>
  ) : (
    <div className={className} style={style}>
      {children}
    </div>
  );
}

/**
 * At up to 80% zoom, aim for 80% per axis subject to WebKit’s minimum.
 * That share uses about two-thirds of the pixel memory and keeps text
 * readable. Sharpness rises continuously to full resolution at 100%.
 */
const ZOOMED_OUT_SHARE = 0.8;
/** The least WebKit paints a page with. */
const MIN_SHARPNESS = 0.1;

/**
 * The longest the touch map goes unmeasured while its canvas is shown. Each
 * measurement walks what the app's page shows. On the simulator, with a
 * chat's worth of elements on screen, measuring every frame took about a
 * fifth of the page process's time; every 250 ms, nothing measurable.
 */
const MAP_CLOCK_MS = 250;

/**
 * How finely a canvas shown at `zoom` is painted. Never above the screen's
 * own: a page WebKit thinks is zoomed in lays its text out anew.
 */
function canvasSharpness(zoom: number): number {
  if (zoom >= 1) return 1;
  return Math.max(MIN_SHARPNESS, zoom * Math.max(ZOOMED_OUT_SHARE, zoom));
}

interface Placement {
  readonly content: HTMLDivElement;
  readonly setZoom: (zoom: number) => void;
  /** Whether the canvas is on screen: its tab in front, in a visible pane. */
  readonly setShown: (shown: boolean) => void;
  readonly remove: () => void;
}

function InCanvasPage({
  className,
  style,
  zoom,
  onDrawnInCanvasPage,
  children,
}: CanvasMovingLayerProps) {
  const [placement, setPlacement] = useState<Placement | "app-page" | null>(
    null,
  );
  const shown = useTileBodyVisible();
  // Wait for the hole before building content. Moving existing frames
  // between pages would load them twice. Both paths return cleanup so
  // React cannot call the ref with null and lease a page on removal.
  const holeRef = useCallback((hole: HTMLDivElement) => {
    const lease = leaseCanvasPage();
    if (lease === null) {
      setPlacement("app-page");
      return () => setPlacement(null);
    }
    const placed = placeInCanvasPage(hole, lease);
    setPlacement(placed);
    return () => {
      placed.remove();
      lease.release();
      setPlacement(null);
    };
  }, []);
  // Set the initial zoom before the first paint.
  useLayoutEffect(() => {
    if (placement !== null && placement !== "app-page") placement.setZoom(zoom);
  }, [placement, zoom]);
  useLayoutEffect(() => {
    if (placement !== null && placement !== "app-page")
      placement.setShown(shown);
  }, [placement, shown]);
  useLayoutEffect(() => {
    onDrawnInCanvasPage(placement !== null && placement !== "app-page");
  }, [placement, onDrawnInCanvasPage]);
  return (
    <>
      <div ref={holeRef} className={className} style={style}>
        {placement === "app-page" ? children : null}
      </div>
      {placement === null || placement === "app-page"
        ? null
        : createPortal(
            <div className={className} style={style}>
              {children}
            </div>,
            placement.content,
          )}
    </>
  );
}

const HOLE_ATTRIBUTE = "data-canvas-hole";
const HOLDS_HOLE_ATTRIBUTE = "data-holds-canvas-hole";
/**
 * Defer measuring the zoom readout until the next map tick. Its box stays
 * put and measuring each pinch frame would traverse the whole app document.
 */
const ON_CLOCK_ATTRIBUTE = "data-touch-map-on-clock";

function changedOnClock(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    element !== null && element.closest(`[${ON_CLOCK_ATTRIBUTE}]`) !== null
  );
}

/**
 * Mark ancestors so canvas-moving-layer.css clears their fills. A global
 * :has() would be reevaluated on each DOM change. Write only changed
 * attributes to avoid waking our own observer on unchanged measurements.
 */
function markBoxesHoldingHoles(): void {
  const holding = new Set<Element>();
  for (const hole of document.querySelectorAll(`[${HOLE_ATTRIBUTE}]`))
    for (let box = hole.parentElement; box !== null; box = box.parentElement)
      holding.add(box);
  for (const marked of document.querySelectorAll(`[${HOLDS_HOLE_ATTRIBUTE}]`))
    if (!holding.has(marked)) marked.removeAttribute(HOLDS_HOLE_ATTRIBUTE);
  for (const box of holding)
    if (!box.hasAttribute(HOLDS_HOLE_ATTRIBUTE))
      box.setAttribute(HOLDS_HOLE_ATTRIBUTE, "");
}

/**
 * Align the canvas with its hole and update paint resolution and touches.
 * While visible, check every `MAP_CLOCK_MS` for silent layout shifts from
 * fonts, images, press styles or animations. Resizes and ordinary DOM
 * changes schedule the next frame. Pans and pinches move content inside
 * the box without requiring a measurement. Hidden tabs keep their boards
 * but stop watching and claiming touches.
 *
 * A full-width fullscreen board can exceed the stage height. Mirror scroll
 * both ways since fingers scroll the canvas page and the app moves its stage.
 */
function placeInCanvasPage(
  hole: HTMLElement,
  lease: CanvasPageLease,
): Placement {
  const page = lease.page.document;
  // Recreate the stage's inherited background, text and palette tokens
  // in this document. The dot grid uses the remapped --border.
  const clip = page.createElement("div");
  clip.className = cn(
    "bg-canvas text-foreground",
    hole.closest(".canvas-token-scope") !== null && "canvas-token-scope",
  );
  // It takes the keyboard in its page for the canvas (`focusCanvasPageBox`).
  clip.style.cssText = "position:fixed;display:none;outline:none";
  clip.tabIndex = -1;
  const content = page.createElement("div");
  content.style.cssText = "position:absolute;left:0;top:0";
  clip.append(content);
  page.body.append(clip);
  const unregister = standInForCanvasPageBox(clip, hole);
  const stage = hole.parentElement ?? hole;
  let zoom = 1;
  let shown = false;
  let frame: number | null = null;
  // Where the canvas takes touches, as last measured; null while it is not
  // on screen.
  let touches: Omit<CanvasOnScreen, "sharpness"> | null = null;
  let published = JSON.stringify(null);
  const publish = (): void => {
    const onScreen =
      touches === null
        ? null
        : { ...touches, sharpness: canvasSharpness(zoom) };
    const next = JSON.stringify(onScreen);
    if (next === published) return;
    published = next;
    lease.show(onScreen);
  };
  const measure = (): void => {
    const box = stage.getBoundingClientRect();
    const own = hole.getBoundingClientRect();
    const visible = shown && box.width > 0 && box.height > 0;
    hole.toggleAttribute(HOLE_ATTRIBUTE, visible);
    markBoxesHoldingHoles();
    clip.style.display = visible ? "block" : "none";
    if (visible) {
      const overflow = window.getComputedStyle(stage);
      Object.assign(clip.style, {
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        overflowX: overflow.overflowX,
        overflowY: overflow.overflowY,
      });
      Object.assign(content.style, {
        left: `${own.left - box.left + stage.scrollLeft}px`,
        top: `${own.top - box.top + stage.scrollTop}px`,
        width: `${own.width}px`,
        height: `${own.height}px`,
      });
    }
    touches = visible
      ? { areas: [area(box)], exclusions: appTouchAreas(hole, box) }
      : null;
    publish();
  };
  // One frame at most is ever queued, and measuring now takes its place, so
  // nothing measures after the box is removed or hidden.
  const schedule = (): void => {
    frame ??= window.requestAnimationFrame(() => {
      frame = null;
      measure();
    });
  };
  const place = (): void => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    measure();
  };
  const watch = (): (() => void) => {
    const clock = window.setInterval(schedule, MAP_CLOCK_MS);
    // Schedule a frame for resizes and DOM changes so new controls can take
    // the next touch. Mutations under ON_CLOCK_ATTRIBUTE alone need no
    // extra frame. The periodic refresh will pick them up.
    const resized = new ResizeObserver(schedule);
    resized.observe(hole);
    resized.observe(stage);
    window.addEventListener("resize", schedule);
    const changed = new MutationObserver((records) => {
      if (records.some((record) => !changedOnClock(record.target))) schedule();
    });
    changed.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    // The last scroll each side made itself, so the other side's echo of it
    // is not taken for a new one: during a fling the box is ahead of it.
    let echo = { left: 0, top: 0 };
    const stageScrolled = (): void => {
      if (stage.scrollLeft === echo.left && stage.scrollTop === echo.top)
        return;
      followScroll(stage, clip);
    };
    const clipScrolled = (): void => {
      echo = { left: clip.scrollLeft, top: clip.scrollTop };
      followScroll(clip, stage);
    };
    stage.addEventListener("scroll", stageScrolled, { passive: true });
    clip.addEventListener("scroll", clipScrolled, { passive: true });
    // The canvas pans and zooms by wheel (a trackpad or mouse on an iPad)
    // through the app stage, so forward to the hole. A board in play
    // handles wheels in its own document. Stop handled events here to
    // prevent React Flow from zooming a second time.
    const wheelToHole = (event: WheelEvent): void => {
      if (!handOnWheel(event, hole)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const wheelOptions = { capture: true, passive: false };
    clip.addEventListener("wheel", wheelToHole, wheelOptions);
    return () => {
      window.clearInterval(clock);
      resized.disconnect();
      changed.disconnect();
      window.removeEventListener("resize", schedule);
      stage.removeEventListener("scroll", stageScrolled);
      clip.removeEventListener("scroll", clipScrolled);
      clip.removeEventListener("wheel", wheelToHole, wheelOptions);
    };
  };
  let unwatch: (() => void) | null = null;
  return {
    content,
    setZoom: (next) => {
      zoom = next;
      publish();
    },
    setShown: (next) => {
      if (next === shown) return;
      shown = next;
      unwatch?.();
      unwatch = shown ? watch() : null;
      place();
    },
    remove: () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      unwatch?.();
      unwatch = null;
      hole.removeAttribute(HOLE_ATTRIBUTE);
      markBoxesHoldingHoles();
      lease.show(null);
      unregister();
      clip.remove();
    },
  };
}

function followScroll(from: HTMLElement, to: HTMLElement): void {
  if (to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
  if (to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop;
}

/**
 * Reserve the whole stage when the canvas is unreachable. Otherwise
 * the app page sits above the canvas page, so reserve visible, touchable
 * boxes outside the canvas ancestry. Exclude clipped or scrolled-away
 * content so it cannot steal a gesture.
 *
 * Use no margin. WebKit can redirect taps just outside a control to that
 * control and turn a pan into a press. The tradeoff is that a pseudo-element
 * beyond the box (such as the 4-point overhang of a toast close button)
 * yields those touches to the canvas.
 *
 * Favor the app where the approximation is coarse. Count rounded corners
 * and ignore clipping from transformed ancestors of fixed boxes,
 * `contain: paint` and clip paths.
 */
function appTouchAreas(hole: HTMLElement, box: DOMRect): ScreenArea[] {
  if (unreachable(hole)) return [area(box)];
  const found: ScreenArea[] = [];
  const visit = (element: Element, clips: Clips): void => {
    if (element === hole || element.hasAttribute("inert")) return;
    const style = window.getComputedStyle(element);
    const holdsCanvas = element.contains(hole);
    // Nothing in a box that is not drawn is on screen: a tab kept alive
    // behind the one in front is hidden one way or another, and not walked.
    if (style.display === "none") return;
    if (
      !holdsCanvas &&
      (style.visibility === "hidden" || inHiddenChatRecord(element))
    )
      return;
    const lifted = inTopLayer(element);
    const clip = lifted ? WHOLE_SCREEN : clipFor(style.position, clips);
    const rect = element.getBoundingClientRect();
    if (!holdsCanvas && style.pointerEvents !== "none") {
      const claim = claimOver(rect, clip, box);
      if (claim !== null) {
        found.push(area(claim));
        return;
      }
    }
    // A box that takes no touches, lies off the canvas or is hidden may still
    // hold one that shows over it.
    const inside = clipsInside({ style, rect, lifted, clip }, clips);
    for (const child of element.children) visit(child, inside);
  };
  // `<body>` itself is not measured: it holds the canvas.
  for (const child of document.body.children) visit(child, UNCLIPPED);
  return found;
}

function claimOver(rect: DOMRect, clip: Edges, box: Edges): Edges | null {
  const shown = meet(rect, clip);
  return shown === null ? null : meet(shown, box);
}

/**
 * Respect pointer suppression, inert ancestors and modal dialogs outside
 * the canvas. Check the dialog's own attributes because older Safari
 * lacks `:modal`.
 *
 * Non-modal layers such as the notification center can also request all
 * touches via `KEEPS_CANVAS_TOUCHES_ATTRIBUTE`. A tap in the canvas page
 * would bypass their outside-press handler and leave them open.
 */
function unreachable(hole: HTMLElement): boolean {
  return (
    window.getComputedStyle(hole).pointerEvents === "none" ||
    hole.closest("[inert]") !== null ||
    document.querySelector(`[${KEEPS_CANVAS_TOUCHES_ATTRIBUTE}]`) !== null ||
    [...document.querySelectorAll('dialog[open][aria-modal="true"]')].some(
      (dialog) => !dialog.contains(hole),
    )
  );
}
