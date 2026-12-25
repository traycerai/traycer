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
import "./canvas-moving-layer.css";

interface CanvasMovingLayerProps {
  readonly className: string;
  readonly style: CSSProperties;
  /** The scale the content is drawn at: React Flow's zoom. */
  readonly zoom: number;
  /**
   * Told whether the content is drawn in the canvas page. Each canvas says it
   * for itself: one whose page could not be opened stays in the app's page
   * even while another canvas has opened one.
   */
  readonly onDrawnInCanvasPage: (drawn: boolean) => void;
  readonly children: ReactNode;
}

/**
 * Everything of a canvas that pans and zooms with it: React Flow and the
 * layer placed in canvas coordinates beside it. Where the device draws
 * canvases in a canvas page (`lib/canvas-page.ts`) it is drawn there, under
 * the app's page, and painted as finely as its zoom needs; everywhere else
 * it is the same box, in place.
 *
 * In the app's page it leaves a see-through box of its own size (the hole),
 * and the canvas page shows the same content in the same place on screen.
 * The controls drawn over the canvas stay in the app's page, above it.
 *
 * Two things about the installed app are relied on, and a change to either
 * needs work here first. Its canvases are view-only, so nothing in the moving
 * layer takes text: the checks around the canvas that ask whether a key, a
 * press or a paste belongs to a field compare with this page's `Element`, and
 * do not know a field of the canvas page. And it has no Expand control, so no
 * canvas is raised over another: a canvas behind a raised dialog keeps its
 * whole stage for the app's page (`unreachable`), which would take the touches
 * of a canvas raised over it, and every box holding a hole stops painting its
 * fill, the raised panel's header included.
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
 * At 80% and below a canvas is painted with this share of the pixels it is
 * shown with, in each direction. What it holds in memory falls with the
 * square of it, about two-thirds here, and text stays readable, a little
 * softer. From 80% to 100% the share is the zoom itself, so the sharpness
 * rises to full at 100% without a step.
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
  // The hole reaching the app's page opens the canvas page and places the
  // content there. Until then the content is not built at all: built in the
  // app's page and moved, every board's frame would load twice. A page that
  // cannot be opened leaves the canvas in the app's page, as elsewhere. Both
  // ways return a cleanup: a ref that returns none is called again with null
  // as the hole goes, which would lease the page for a hole that is gone.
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
  // Before the content first paints: the commit that mounts it runs this.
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
 * Marks a box of the app's page that changes on every frame of a gesture
 * without moving over the canvas, the zoom readout. Its changes wait for the
 * touch map's clock: taken at once, each frame of a pinch would walk the
 * whole app's page again.
 */
const ON_CLOCK_ATTRIBUTE = "data-touch-map-on-clock";

function changedOnClock(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    element !== null && element.closest(`[${ON_CLOCK_ATTRIBUTE}]`) !== null
  );
}

/**
 * Marks every box of the app's page that holds a hole on show, so that each
 * stops painting a fill (`canvas-moving-layer.css`) and the canvas page shows
 * through. The boxes are marked here rather than matched with `:has()`: on
 * every element, that is weighed again across the document whenever anything
 * in it changes. Marks that already stand are not written again, so a
 * measurement that changes nothing wakes no observer.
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
 * Keeps a box in the canvas page over the hole, and tells the page where its
 * touches are and how finely to paint.
 *
 * Measured again on a clock, at least every `MAP_CLOCK_MS`, because a box of
 * the app's page can move over the canvas with nothing to say so: a font
 * swapping in, an image loading, a style taken on a press, an animation. A
 * change to the app's DOM (a menu opening, a drawer raised) and a change of
 * the canvas's own size are taken at once, in the next frame. A pan or pinch
 * moves only the content inside the box, in the canvas page, and the zoom
 * changes only how finely the page is painted, so neither measures anything.
 *
 * Only while the canvas is shown. A canvas in a tab that is not in front
 * keeps its boards, as everywhere, but watches nothing, measures nothing and
 * claims nothing of the screen.
 *
 * The box is the stage as the canvas page shows it, scrolling included. A
 * fullscreen board filling the width is taller than its stage, which then
 * scrolls; the finger scrolls the box in the canvas page, the canvas moves
 * the stage in the app's page, and each follows the other.
 */
function placeInCanvasPage(
  hole: HTMLElement,
  lease: CanvasPageLease,
): Placement {
  const page = lease.page.document;
  // The stage as the canvas page shows it: the box the hole is cut off in.
  // It carries what the canvas inherits in the app's page: the canvas's
  // background and text colour, and the canvas palette where the shared
  // tokens are remapped to it (the dot grid takes `--border`).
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
      // Where the hole sits in its stage's content, which scrolls with it.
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
    // Taken at once: the canvas's own size, and any change to the app's DOM,
    // which is how a menu, a toast, a sheet or the drawer's scrim comes and
    // goes, so the map has them before the next touch. A box marked with
    // `ON_CLOCK_ATTRIBUTE` waits for the clock.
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
    // from a listener on its stage in the app's page, and the wheel happens
    // here, so it is handed on to the hole. A wheel over a board in play
    // stays in the board's own document and never reaches this box. A wheel
    // the app's page takes goes no further here, as in one page it goes no
    // further than the stage: React Flow, in this page, would zoom by it a
    // second time.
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

/** A part of the screen, in CSS pixels of the app's own page. */
interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const WHOLE_SCREEN: Edges = {
  left: -Infinity,
  top: -Infinity,
  right: Infinity,
  bottom: Infinity,
};

function area(edges: Edges): ScreenArea {
  return {
    x: edges.left,
    y: edges.top,
    width: edges.right - edges.left,
    height: edges.bottom - edges.top,
  };
}

/** Where `a` and `b` meet, or null where they do not. */
function meet(a: Edges, b: Edges): Edges | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

/**
 * Whether a box is in the top layer, which lifts it out of every box that
 * would clip it, whatever its `position`: a popover shown with
 * `showPopover()` (an MCP App's full screen), or a raised dialog, which says
 * it is modal (an expanded artifact, the app's one `showModal()`).
 */
function inTopLayer(element: Element): boolean {
  if (element.localName === "dialog")
    return (
      element.hasAttribute("open") &&
      element.getAttribute("aria-modal") === "true"
    );
  // `:popover-open` throws where popovers do not exist (Safari before 17,
  // below the phone's WebView floor in `clients/mobile/platform-floor.json`).
  return (
    POPOVERS_SHOW &&
    element.hasAttribute("popover") &&
    element.matches(":popover-open")
  );
}

const POPOVERS_SHOW = "showPopover" in HTMLElement.prototype;

/**
 * The part of the screen a box can show in, left by the boxes around it that
 * clip what they hold (overflow other than `visible`). Which of those count
 * depends on how the box is placed: one in the flow is cut by every clipping
 * box it is in, one placed absolutely only by those that also hold the
 * positioned box it is placed in, and a fixed one by none.
 */
interface Clips {
  readonly flow: Edges;
  readonly absolute: Edges;
  readonly fixed: Edges;
}

/**
 * Where the app's page keeps the touches over a canvas whose stage is `box`.
 *
 * All of it while the app's page lets no touch reach the canvas (see
 * `unreachable`): the browser itself keeps every touch from the canvas then,
 * so the map says the same without measuring a box.
 *
 * Otherwise every box of the app's page that is drawn over the canvas and
 * takes touches, wherever it comes from: the canvas's own controls, a menu, a
 * toast, a drawer's scrim. The canvas page is under the whole of the app's
 * page, so any box of it other than the ones the canvas sits in is above the
 * canvas. A box counts where it shows: content a clipping box hides (a long
 * code line in a chat's scroller, a list's rows scrolled away) takes no
 * touch, and leaves the canvas under it alone.
 *
 * A box counts no further than it shows. A touch the app's page gets just
 * beside a control, where nothing of the app's takes it, is pressed on the
 * nearest control by WebKit's own tap adjustment, so a margin around the
 * app's boxes would turn a pan started there into a press on the control.
 * The cost is the other way round and small: what a control takes past its
 * own box through a pseudo-element (a toast's close button, 4 points above
 * its card) goes to the canvas.
 *
 * Where this is coarser than the browser's own hit test, it gives the touch to
 * the app's page: a box's rounded corners count, and so does what is cut in
 * ways not followed here (a fixed box inside a transformed one, which the
 * browser cuts like an absolutely placed one; `contain: paint`; a clip path).
 */
function appTouchAreas(hole: HTMLElement, box: DOMRect): ScreenArea[] {
  if (unreachable(hole)) return [area(box)];
  const found: ScreenArea[] = [];
  const visit = (element: Element, clips: Clips): void => {
    // Nothing in an inert box takes a touch.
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
    const inside = clipsContent(style)
      ? cutByOverflow(clip, rect, style)
      : clip;
    // A box in the top layer is positioned whatever its `position` says.
    const positioned = lifted || style.position !== "static";
    const next: Clips = {
      flow: inside,
      absolute: positioned ? inside : clips.absolute,
      fixed: clips.fixed,
    };
    for (const child of element.children) visit(child, next);
  };
  // `<body>` itself is not measured: it holds the canvas, and CSS hands its
  // overflow to the screen, where the walk starts.
  const screen = {
    flow: WHOLE_SCREEN,
    absolute: WHOLE_SCREEN,
    fixed: WHOLE_SCREEN,
  };
  for (const child of document.body.children) visit(child, screen);
  return found;
}

/** What of the canvas `box` a box at `rect`, cut to `clip`, shows over. */
function claimOver(rect: DOMRect, clip: Edges, box: Edges): Edges | null {
  const shown = meet(rect, clip);
  return shown === null ? null : meet(shown, box);
}

/** The part of the screen a box placed by `position` (its CSS) shows in. */
function clipFor(position: string, clips: Clips): Edges {
  if (position === "fixed") return clips.fixed;
  if (position === "absolute") return clips.absolute;
  return clips.flow;
}

/**
 * Whether a box cuts what it holds to itself. Only a box with content of its
 * own can: one that is `display: contents` or inline keeps the overflow it
 * computes to and clips nothing.
 */
function clipsContent(style: CSSStyleDeclaration): boolean {
  return (
    style.display !== "contents" &&
    style.display !== "inline" &&
    (style.overflowX !== "visible" || style.overflowY !== "visible")
  );
}

/** `clip`, cut to `rect` in each direction its box clips what it holds. */
function cutByOverflow(
  clip: Edges,
  rect: DOMRect,
  style: CSSStyleDeclaration,
): Edges {
  const across = style.overflowX !== "visible";
  const down = style.overflowY !== "visible";
  return {
    left: across ? Math.max(clip.left, rect.left) : clip.left,
    right: across ? Math.min(clip.right, rect.right) : clip.right,
    top: down ? Math.max(clip.top, rect.top) : clip.top,
    bottom: down ? Math.min(clip.bottom, rect.bottom) : clip.bottom,
  };
}

/**
 * Whether the app's page lets no touch reach the canvas. Each kind of modal
 * layer the app has does that in a way the page can read: a modal menu or
 * dialog turns pointer events off around itself, a modal surface (the
 * navigation drawer) makes the rest of the page inert, and a raised dialog
 * (an expanded artifact) says it is modal. A raised dialog is known by what
 * it says of itself rather than by `:modal`, which older Safari lacks.
 *
 * A non-modal layer that closes on any outside touch (the notification
 * center) lets touches through, but asks for the same with
 * `KEEPS_CANVAS_TOUCHES_ATTRIBUTE`: a touch the canvas page took would never
 * reach its outside-press handling, and it would stay open over the canvas.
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
