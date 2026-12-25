import type { ScreenArea } from "@/lib/canvas-page";

/** A part of the screen, in CSS pixels of the app's own page. */
export interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const WHOLE_SCREEN: Edges = {
  left: -Infinity,
  top: -Infinity,
  right: Infinity,
  bottom: Infinity,
};

export function area(edges: Edges): ScreenArea {
  return {
    x: edges.left,
    y: edges.top,
    width: edges.right - edges.left,
    height: edges.bottom - edges.top,
  };
}

/** Where `a` and `b` meet, or null where they do not. */
export function meet(a: Edges, b: Edges): Edges | null {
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
export function inTopLayer(element: Element): boolean {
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
export interface Clips {
  readonly flow: Edges;
  readonly absolute: Edges;
  readonly fixed: Edges;
}

/** Where a walk down from `<body>` starts: CSS hands its overflow to the screen. */
export const UNCLIPPED: Clips = {
  flow: WHOLE_SCREEN,
  absolute: WHOLE_SCREEN,
  fixed: WHOLE_SCREEN,
};

/** The part of the screen a box placed by `position` (its CSS) shows in. */
export function clipFor(position: string, clips: Clips): Edges {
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
 * What shows of the boxes in a box that itself shows in `clip`, where `clips`
 * is what shows around it.
 */
export function clipsInside(
  box: {
    readonly style: CSSStyleDeclaration;
    readonly rect: DOMRect;
    /** See {@link inTopLayer}. */
    readonly lifted: boolean;
    readonly clip: Edges;
  },
  clips: Clips,
): Clips {
  const inside = clipsContent(box.style)
    ? cutByOverflow(box.clip, box.rect, box.style)
    : box.clip;
  // A box in the top layer is positioned whatever its `position` says.
  const positioned = box.lifted || box.style.position !== "static";
  return {
    flow: inside,
    absolute: positioned ? inside : clips.absolute,
    fixed: clips.fixed,
  };
}

/**
 * The part of the window an element shows in: its pane, less whatever a
 * scroller or another box around it hides. `null` when that is nothing. What
 * is drawn over the element is not taken out.
 */
export function shownArea(element: Element): ScreenArea | null {
  const around: Element[] = [];
  const { body } = element.ownerDocument;
  for (
    let box = element.parentElement;
    box !== null && box !== body;
    box = box.parentElement
  )
    around.unshift(box);
  let clips = UNCLIPPED;
  for (const box of around) {
    const style = window.getComputedStyle(box);
    const lifted = inTopLayer(box);
    const clip = lifted ? WHOLE_SCREEN : clipFor(style.position, clips);
    const rect = box.getBoundingClientRect();
    clips = clipsInside({ style, rect, lifted, clip }, clips);
  }
  const { position } = window.getComputedStyle(element);
  const shown = meet(clipFor(position, clips), {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  });
  return shown === null ? null : area(shown);
}
