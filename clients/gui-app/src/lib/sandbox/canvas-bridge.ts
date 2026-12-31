/** Data-only answers from a canvas document; no DOM references cross the frame. */
export interface CanvasBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface CanvasElement {
  /** The node itself, by a name that only its document knows. */
  readonly node: string;
  readonly marker: number | null;
  readonly tid: string | null;
  readonly tagName: string;
  readonly selector: string;
  readonly elementId: string | null;
  readonly classNames: readonly string[];
  readonly textPreview: string;
  /** Complete live text for retyping; null when the bounded snapshot cannot fit. */
  readonly textSnapshot?: CanvasTextSnapshot | null;
  readonly ariaRole: string | null;
  readonly accessibleName: string | null;
  readonly box: CanvasBox;
  readonly computedStyles: readonly {
    readonly property: string;
    readonly value: string;
  }[];
  readonly generated: boolean;
}
export interface CanvasTextSnapshot {
  readonly content: string;
  readonly nodes: readonly string[];
  readonly textOnly: boolean;
}
export interface CanvasTextSelection {
  readonly element: CanvasElement;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly rects: readonly CanvasBox[];
}
export interface CanvasPageError {
  readonly message: string;
  readonly stack: string | null;
}
/** What names one element, wherever the page's own scripts put it. */
export type CanvasElementName =
  | { readonly marker: number }
  | { readonly tid: string };
export type CanvasElementLocator =
  | CanvasElementName
  | { readonly selector: string };
/** What the app asks an element's page for it by, once it was picked. */
export interface CanvasPick {
  /** The only thing that counts in the document that it was picked in. */
  readonly node: string;
  /**
   * What names it in its page's file, for the page loaded anew. `null` where
   * that can be another element by now, as a selector always can.
   */
  readonly inFile: CanvasElementName | null;
  readonly tagName: string;
}
export type CanvasMode = "edit" | "play";

/**
 * What an html page reports while its reader comments on it. Nothing covers
 * that page, so its wheel, touch and pinch stay its own; it reports instead
 * the element under the pointer, the point a click picked, and that its
 * layout moved (a scroll, a resize or a zoom), so outlines and pins can be
 * measured again. Points are the frame's own CSS pixels.
 */
export type CanvasPageActivity =
  | { readonly kind: "hover"; readonly element: CanvasElement | null }
  | { readonly kind: "pick"; readonly x: number; readonly y: number }
  | { readonly kind: "layout" }
  /** Whether any of the element whose sight it watches is to be seen. */
  | { readonly kind: "sight" };

/** The browser annotation's curated set plus border, padding and margin shorthand (cap 48). */
export const CANVAS_STYLE_PROPERTIES = [
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "width",
  "height",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "box-sizing",
  "color",
  "background-color",
  "background-image",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "text-align",
  "flex-direction",
  "justify-content",
  "align-items",
  "gap",
  "grid-template-columns",
  "grid-template-rows",
  "z-index",
  "opacity",
  "visibility",
  "overflow-x",
  "overflow-y",
  "border-top-width",
  "border-width",
  "border-color",
  "padding",
  "margin",
  "border-style",
  "border-radius",
  "box-shadow",
  "transform",
  "cursor",
] as const;

/** How a page draws the picture of an element that a person sends to a bot. */
export const CANVAS_PICTURE = {
  /** The page around the element that is in its picture. */
  margin: 20,
  scale: 2,
  /**
   * The most a message's picture may be, across and in its base64: past either
   * the app would have to make it anew (`PREPARED_IMAGE_POLICY`).
   */
  longestEdge: 2000,
  maxChars: 5_000_000,
  /** The page's text and files in it: more could not be drawn in time. */
  mostBytes: 1_500_000,
  /**
   * In all of its canvases, whose files are made while the page waits. A chart
   * of 1200 by 600 on a screen of two pixels to one has as many.
   */
  mostCanvasPixels: 2400 * 1200,
  /** How long the page works on it, and the app waits for it. */
  timeoutMs: 500,
  /** A page of more elements could not be done in time, and is not begun. */
  mostParts: 5_000,
} as const;

export function canvasRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit;
}
function nullableText(value: unknown, limit: number): value is string | null {
  return value === null || text(value, limit);
}
function offset(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function coordinate(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= 10_000_000
  );
}
export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}
export function parseCanvasPoint(value: unknown): CanvasPoint | null {
  return canvasRecord(value) && coordinate(value.x) && coordinate(value.y)
    ? { x: value.x, y: value.y }
    : null;
}
/** How far a list inside the page is scrolled, and the selector to find it by. */
export interface CanvasListScroll extends CanvasPoint {
  readonly selector: string;
}
/** How far the page is scrolled, and every list inside it that is. */
export interface CanvasScroll extends CanvasPoint {
  readonly lists: readonly CanvasListScroll[];
}
export const CANVAS_SCROLLED_LISTS_MAX = 50;
export const CANVAS_LIST_SELECTOR_MAX_CHARS = 4000;
/** All lists together, as UTF-8 JSON. The bridge drops a whole answer over
 * its own limit, and the page's position with it. */
export const CANVAS_SCROLLED_LISTS_MAX_BYTES = 128 * 1024;
export function parseCanvasScroll(value: unknown): CanvasScroll | null {
  const position = parseCanvasPoint(value);
  if (position === null || !canvasRecord(value)) return null;
  const lists = Array.isArray(value.lists) ? value.lists : [];
  return {
    ...position,
    lists: lists
      .slice(0, CANVAS_SCROLLED_LISTS_MAX)
      .flatMap((list: unknown) => {
        const scrolled = parseCanvasPoint(list);
        return scrolled !== null &&
          canvasRecord(list) &&
          text(list.selector, CANVAS_LIST_SELECTOR_MAX_CHARS)
          ? [{ ...scrolled, selector: list.selector }]
          : [];
      }),
  };
}
export interface CanvasElementBox extends CanvasBox {
  /**
   * Drawn there, with none of it to see, as in a list scrolled past it. Said only
   * of an element whose sight the page watches, once its browser has seen it.
   */
  readonly isCutOff: boolean;
}

/** Where a page has an element, or that it does not draw it, or has none. */
export type CanvasElementPlace = CanvasElementBox | "not-drawn" | "not-there";

export function parseCanvasBox(value: unknown): CanvasBox | null {
  if (!canvasRecord(value)) return null;
  const { x, y, width, height } = value;
  return coordinate(x) &&
    coordinate(y) &&
    coordinate(width) &&
    coordinate(height) &&
    width >= 0 &&
    height >= 0
    ? { x, y, width, height }
    : null;
}
function classList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 30 &&
    value.every((name: unknown) => text(name, 120))
  );
}
function parseStyles(value: unknown): CanvasElement["computedStyles"] | null {
  if (!Array.isArray(value) || value.length > 48) return null;
  const styles: { property: string; value: string }[] = [];
  for (const style of value) {
    if (
      !canvasRecord(style) ||
      !text(style.property, 64) ||
      !text(style.value, 300) ||
      !CANVAS_STYLE_PROPERTIES.some((property) => property === style.property)
    )
      return null;
    styles.push({ property: style.property, value: style.value });
  }
  return styles;
}
function optionalTextSnapshot(
  value: unknown,
): value is CanvasTextSnapshot | null | undefined {
  if (value === undefined || value === null) return true;
  if (
    !canvasRecord(value) ||
    !text(value.content, 65_536) ||
    typeof value.textOnly !== "boolean" ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > 1024
  )
    return false;
  let bytes = new TextEncoder().encode(value.content).length;
  for (const node of value.nodes) {
    if (!text(node, 65_536)) return false;
    bytes += new TextEncoder().encode(node).length;
    if (bytes > 65_536) return false;
  }
  return bytes <= 65_536;
}
function snapshotFields(
  value: CanvasTextSnapshot | null | undefined,
): Pick<CanvasElement, "textSnapshot"> {
  if (value === undefined) return {};
  return {
    textSnapshot:
      value === null
        ? null
        : {
            content: value.content,
            nodes: [...value.nodes],
            textOnly: value.textOnly,
          },
  };
}
function parseCanvasMarkup(
  value: Record<string, unknown>,
): Pick<CanvasElement, "textPreview" | "textSnapshot"> | null {
  const { textPreview, textSnapshot } = value;
  if (!text(textPreview, 200) || !optionalTextSnapshot(textSnapshot))
    return null;
  return { textPreview, ...snapshotFields(textSnapshot) };
}
export function parseCanvasElement(value: unknown): CanvasElement | null {
  if (!canvasRecord(value)) return null;
  const {
    node,
    marker,
    tid,
    tagName,
    selector,
    elementId,
    classNames,
    ariaRole,
    accessibleName,
    computedStyles,
    generated,
  } = value;
  const markup = parseCanvasMarkup(value);
  const box = parseCanvasBox(value.box);
  const styles = parseStyles(computedStyles);
  if (
    !text(node, 100) ||
    (marker !== null && !offset(marker)) ||
    !nullableText(tid, 300) ||
    !text(tagName, 40) ||
    !text(selector, 1000) ||
    !nullableText(elementId, 300) ||
    !classList(classNames) ||
    markup === null ||
    !nullableText(ariaRole, 64) ||
    !nullableText(accessibleName, 300) ||
    box === null ||
    generated !== (marker === null) ||
    styles === null
  )
    return null;
  return {
    node,
    marker,
    tid,
    tagName,
    selector,
    elementId,
    classNames,
    ariaRole,
    accessibleName,
    box,
    computedStyles: styles,
    ...markup,
    generated,
  };
}
export function parseCanvasTextSelection(
  value: unknown,
): CanvasTextSelection | null {
  if (!canvasRecord(value)) return null;
  const element = parseCanvasElement(value.element);
  const { start, end, quote, rects } = value;
  if (
    element === null ||
    !offset(start) ||
    !offset(end) ||
    end < start ||
    !text(quote, 16_000) ||
    !Array.isArray(rects) ||
    rects.length > 256
  )
    return null;
  const boxes: CanvasBox[] = [];
  for (const rect of rects) {
    const box = parseCanvasBox(rect);
    if (box === null) return null;
    boxes.push(box);
  }
  return { element, start, end, quote, rects: boxes };
}
export function parseCanvasPageError(value: unknown): CanvasPageError | null {
  if (
    !canvasRecord(value) ||
    !text(value.message, 2000) ||
    !nullableText(value.stack, 8000)
  )
    return null;
  return { message: value.message, stack: value.stack };
}
export function parseCanvasPageActivity(
  method: string,
  params: Record<string, unknown>,
): CanvasPageActivity | null {
  if (method === "traycer/canvas/layout") return { kind: "layout" };
  if (method === "traycer/canvas/sight") return { kind: "sight" };
  if (method === "traycer/canvas/pick")
    return coordinate(params.x) && coordinate(params.y)
      ? { kind: "pick", x: params.x, y: params.y }
      : null;
  if (method !== "traycer/canvas/hover") return null;
  if (params.element === null) return { kind: "hover", element: null };
  const element = parseCanvasElement(params.element);
  return element === null ? null : { kind: "hover", element };
}
/** What a board's page does about a picture it could not load. */
export interface CanvasImageState {
  readonly src: string;
  readonly words: string;
  /** Load it again. The words are for a picture that can't be drawn then. */
  readonly isThere: boolean;
}
export function parseCanvasRelativeLink(value: unknown): string | null {
  return canvasRecord(value) && text(value.href, 8192) ? value.href : null;
}

export interface CanvasZoomGesture {
  readonly delta: number;
  readonly x: number;
  readonly y: number;
}

/** A wheel gesture a playing board could not scroll by, handed to the canvas
 * as a pan. Deltas are the event's own units, already deltaMode-scaled. */
export interface CanvasPanGesture {
  readonly dx: number;
  readonly dy: number;
}

export function parseCanvasPanGesture(value: unknown): CanvasPanGesture | null {
  if (!canvasRecord(value) || !coordinate(value.dx) || !coordinate(value.dy))
    return null;
  return {
    dx: Math.max(-600, Math.min(600, value.dx)),
    dy: Math.max(-600, Math.min(600, value.dy)),
  };
}

export function parseCanvasZoomGesture(
  value: unknown,
): CanvasZoomGesture | null {
  if (
    !canvasRecord(value) ||
    !coordinate(value.delta) ||
    !coordinate(value.x) ||
    !coordinate(value.y)
  )
    return null;
  return {
    delta: Math.max(-240, Math.min(240, value.delta)),
    x: value.x,
    y: value.y,
  };
}
