import { z } from "zod";
import {
  BROWSER_CLIPBOARD_TEXT_MAX_LENGTH,
  type BrowserTouchMenuAction,
  type BrowserTouchMenuOutcome,
} from "@traycer/protocol/host/browser/contracts";
import {
  connectorGuestAction,
  guestVisibleUrl,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import { resolveClosedRoot } from "@traycer/protocol/host/browser/cdp-dispatch";
import { browserFieldRectSchema } from "@traycer/protocol/host/browser/field-reader";
import type { NativeCaptureTouchGestureReport } from "@traycer/protocol/host/browser/native-capture";
import {
  boxOutOfFrame,
  frameViewSchema,
  intoFrame,
  isCutByFrame,
  outOfFrame,
  viewThrough,
  wholeBoxOutOfFrame,
  type FrameView,
} from "@traycer/protocol/host/browser/touch-frame-view";
import { config } from "../../../config";
import { recordValue } from "../guards";
import {
  mapTouchPointsForDispatch,
  type DesktopTouchInput,
  type DesktopTouchPlan,
  type DesktopTouchPoint,
} from "./desktop-touch-frames";

const TOUCH_GESTURE_WORLD = "traycerTouchGesture";
const TOUCH_GESTURE_BINDING = "traycerTouchGestureReport";
const MAX_URL_LENGTH = 65_536;
const MAX_LINK_TEXT_LENGTH = 4_096;
/**
 * Outside any picture: the viewer draws no handle for an end there, and cuts
 * the box its bar stands at to the picture.
 */
const BESIDE_PICTURE = 10_000;
const TOUCH_SELECTION_FRAME_MS = 16;
const OPEN_LINK_AIMS = 2;
export const LONG_PRESS_DELAY_MS = 500;
export const LONG_PRESS_SLOP_DIP = 12;
/** A finger down this long is likely held: well before the long press. */
const HELD_FINGER_MS = 250;
/** A finger this soon after a lift may end a double tap. */
const DOUBLE_TAP_MS = 500;
/** The viewer lets a held finger go this far before it counts as moving. */
const HELD_TEXT_SLOP_DIP = 8;
/** How far beside the box of the marked text its finger can have landed. */
const HELD_TEXT_ROOM_DIP = 8;
/**
 * What a finger held in an embed has to come out this close to it. Farther off,
 * it is not known where the page shows that embed.
 */
const HELD_PLACE_DIP = 24;
/** An embed's menu whose place takes longer to find is not shown any more. */
const EMBED_PLACE_MS = 1_000;
const MAX_EMBED_DEPTH = 8;
/** How often a link in an embed is looked for: another process scrolls late. */
const EMBEDDED_LINK_TRIES = 4;
/** How long an embed scrolled back into view has to draw itself there. */
const SCROLLED_INTO_VIEW_MS = 300;

export type DesktopTouchHandlePhase = "start" | "move" | "end";

export interface DesktopTouchHandleScope {
  readonly armEpoch: number;
  readonly viewportEpoch: number;
}

type TouchMenuReport = NonNullable<
  Extract<
    NativeCaptureTouchGestureReport,
    { readonly kind: "touchContextMenu" }
  >["menu"]
>;

type TouchSelectionReport = Extract<
  NativeCaptureTouchGestureReport,
  { readonly kind: "touchSelection" }
>["selection"];

export interface DesktopTouchGesturesObserverSink {
  readonly touchGesture: (report: NativeCaptureTouchGestureReport) => void;
  readonly touchGlide: (active: boolean) => void;
}

export interface DesktopTouchGesturesPort {
  readonly isReady: () => boolean;
  readonly isTouchApplied: () => boolean;
  readonly sendCommand: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
  readonly readPageScale: () => Promise<number>;
  readonly readDensityScale: () => number;
  readonly pictureWidth: () => number;
  /** What one px of an embedded page of another process takes in the tab's own. */
  readonly embedZoom: () => number;
  readonly triggerContextMenuClick: (
    clientX: number,
    clientY: number,
    issuedAt: number,
    refusal: () => string | null,
  ) => Promise<void>;
  readonly onBindingCalled: (
    listener: (
      params: Record<string, unknown>,
      sessionId: string | undefined,
    ) => void,
  ) => () => void;
  /** The document of a context has ended, or with null all of the session. */
  readonly onDocumentsGone: (
    listener: (sessionId: string | undefined, contextId: number | null) => void,
  ) => () => void;
  readonly onRenewed: (listener: (attached: boolean) => void) => () => void;
  readonly now: () => number;
}

/** A first finger as it reached this computer, however late the page hears of it. */
interface TouchContact {
  /** Only a single finger sent to the same embedded page can finish a tap. */
  tapFrame: string | undefined;
  readonly start: DesktopTouchInput;
  readonly startMs: number;
  readonly startX: number;
  readonly startY: number;
  /** The furthest it has been from its start, in the finger's coordinates. */
  travel: number;
  /** When it lifted, moved away or was joined by another. */
  endMs: number | null;
}

interface ActiveLongPressHold {
  readonly token: number;
  readonly contact: TouchContact;
  /** The input reset count the finger's own touch was issued under. */
  readonly issuedAt: number;
  /** Tile pixels per unit of the finger's coordinates. */
  readonly tileScale: number;
  readonly startTileX: number;
  readonly startTileY: number;
  lastTileX: number;
  lastTileY: number;
  timer: NodeJS.Timeout | null;
}

/** A document by its world: each process counts its contexts from 1. */
interface TouchedDocument {
  readonly sessionId: string | undefined;
  readonly contextId: number;
}

/** An embed of another origin, in the document that shows it. */
interface ShownEmbed {
  readonly document: TouchedDocument;
  /** That document's number for it. */
  readonly number: number;
  /** What one px of the embedded page takes there, beside its box's own scale. */
  readonly zoom: number;
  view: FrameView | null;
}

/** The document of an embed that raised the last menu, in place of the page's. */
interface EmbedSpeaker {
  readonly document: TouchedDocument;
  /** The embeds it is in, the outermost first. */
  within: readonly ShownEmbed[];
  /** Its selection as last told, in its own px. */
  told: ToldSelection;
}

/** Where the first finger went. */
interface TouchLanding {
  readonly plan: Pick<
    DesktopTouchPlan,
    "sessionId" | "rootFrameId" | "outerFrames"
  >;
  readonly at: TilePoint;
  readonly heard: PromiseWithResolvers<void>;
  /**
   * The document there, once it says so. A busy page can first tell of the
   * finger before, so the last one to say it counts.
   */
  document: TouchedDocument | null;
  /** The embeds around it, asked for once it has a menu. */
  within: Promise<readonly ShownEmbed[] | null> | null;
}

/** The tap that a menu's "Open" makes. */
interface LinkTap {
  readonly touchPoints: readonly DesktopTouchPoint[];
  readonly sessionId: string | undefined;
}

interface TilePoint {
  readonly x: number;
  readonly y: number;
}

/** A finger that marks on from the text it was held on. */
interface HeldTextDrag {
  readonly contact: TouchContact;
  readonly which: "start" | "end";
  readonly dropGeneration: number;
  /** Where the finger is, until the page is told. */
  owed: TilePoint | null;
  last: TilePoint;
  lifted: boolean;
  isSending: boolean;
}

function desktopTouchGestureSource(): string {
  return String.raw`(() => {
  if (globalThis.traycerTouchGesture) return;
  const report = globalThis.${TOUCH_GESTURE_BINDING};
  if (typeof report !== "function") return;
  // What an embed tells is in its own px: only the documents around it know
  // where it is shown.
  const isEmbed = window !== window.top;
  const post = (message) => {
    if (isEmbed && ["ready", "glide"].includes(message.type)) return;
    try { report(JSON.stringify(message)); } catch {}
  };
  const view = () => {
    const viewport = window.visualViewport;
    return viewport ? { scale: viewport.scale || 1, x: viewport.offsetLeft, y: viewport.offsetTop } : { scale: 1, x: 0, y: 0 };
  };
  const toTile = (box) => {
    const { scale, x, y } = view();
    return { x: (box.left - x) * scale, y: (box.top - y) * scale, width: box.width * scale, height: box.height * scale };
  };
  const fromTile = (x, y) => {
    const viewport = view();
    return { x: x / viewport.scale + viewport.x, y: y / viewport.scale + viewport.y };
  };
  // What a frame shows, in the px of the document it stands in: its corner, its
  // size, and how many of them one of its own takes. Null for one that is
  // turned, squeezed or not drawn. Its offset sizes are whole px. The host's
  // script for its own tabs has the same.
  const frameBox = (frame) => {
    const { left, top, width, height } = frame.getBoundingClientRect(), { offsetWidth, offsetHeight } = frame;
    const scale = width / offsetWidth;
    if (!(scale > 0 && Math.abs(height / offsetHeight / scale - 1) <= 0.02 + 0.5 / offsetWidth + 0.5 / offsetHeight)) return null;
    const style = getComputedStyle(frame);
    const [padLeft, padTop, padRight, padBottom] = [style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map((side) => parseFloat(side) || 0);
    return {
      x: left + (frame.clientLeft + padLeft) * scale,
      y: top + (frame.clientTop + padTop) * scale,
      width: (frame.clientWidth - padLeft - padRight) * scale,
      height: (frame.clientHeight - padTop - padBottom) * scale,
      scale,
    };
  };
  // How the px of \`win\`'s document are shown, or those of \`frame\` in it:
  // through each frame around them that this script can reach, out to the tile
  // for the page's own origin. The app knows the frames around the last one.
  const viewOf = (win, frame) => {
    let x = 0, y = 0, scale = 1, clip = null;
    const show = (left, top, by) => {
      x = left + x * by;
      y = top + y * by;
      scale *= by;
      if (clip) clip = { left: left + clip.left * by, top: top + clip.top * by, right: left + clip.right * by, bottom: top + clip.bottom * by };
    };
    for (let element = frame ?? win.frameElement; element; element = win.frameElement) {
      const box = frameBox(element);
      if (!box) return null;
      show(box.x, box.y, box.scale);
      const around = shownAround(element, null);
      clip = {
        left: Math.max(clip?.left ?? -Infinity, box.x, around.left),
        top: Math.max(clip?.top ?? -Infinity, box.y, around.top),
        right: Math.min(clip?.right ?? Infinity, box.x + box.width, around.right),
        bottom: Math.min(clip?.bottom ?? Infinity, box.y + box.height, around.bottom),
      };
      win = element.ownerDocument.defaultView;
    }
    const { scale: zoom, offsetLeft, offsetTop } = win.visualViewport;
    show(-offsetLeft * zoom, -offsetTop * zoom, zoom);
    return { x, y, scale, zoom, clip };
  };
  // The shadow roots a finger has been in, the closed ones once they were
  // opened to this script. Chrome tells where a selection in one of them is
  // only to who names it.
  const knownRoots = new Set();
  const learnRoots = (nodes) => { for (const node of nodes) if (node.nodeType === 11 && node.host) knownRoots.add(node); };
  const connectedRoots = () => {
    for (const root of knownRoots) if (!root.isConnected) knownRoots.delete(root);
    return [...knownRoots];
  };
  const rootOf = (element) => element.shadowRoot || connectedRoots().find((root) => root.host === element) || null;
  const deepActive = () => {
    let element = document.activeElement;
    for (let root; element && (root = rootOf(element)) && root.activeElement; ) element = root.activeElement;
    return element;
  };
  // The page's selection, also one inside a component. One with its ends in two
  // of them is told as the page tells it.
  const marked = () => {
    const selection = getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const roots = connectedRoots();
    const told = roots.length > 0 ? selection.getComposedRanges({ shadowRoots: roots })[0] : null;
    const root = told && told.startContainer.getRootNode();
    if (!told || root === document || root !== told.endContainer.getRootNode()) {
      const range = selection.getRangeAt(0);
      return {
        range,
        collapsed: selection.isCollapsed,
        start: { node: range.startContainer, offset: range.startOffset },
        end: { node: range.endContainer, offset: range.endOffset },
        anchor: { node: selection.anchorNode, offset: selection.anchorOffset },
        focus: { node: selection.focusNode, offset: selection.focusOffset },
      };
    }
    const start = { node: told.startContainer, offset: told.startOffset }, end = { node: told.endContainer, offset: told.endOffset };
    const range = document.createRange(), backward = selection.direction === "backward";
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return {
      range,
      collapsed: told.collapsed,
      start,
      end,
      anchor: backward ? end : start,
      focus: backward ? start : end,
    };
  };
  const samePlace = (one, other) => one.node === other.node && one.offset === other.offset;
  const sameMarks = (one, other) => samePlace(one.start, other.start) && samePlace(one.end, other.end);
  const TEXT_TYPES = new Set(["text", "search", "url", "tel", "email", "password"]);
  const MAX_CLIPBOARD = ${BROWSER_CLIPBOARD_TEXT_MAX_LENGTH};
  const textControl = (element) => !!element && element.nodeType === 1 && (element.localName === "textarea" || (element.localName === "input" && TEXT_TYPES.has(element.type)));
  const writableControl = (element) => textControl(element) && !element.disabled && !element.readOnly && element.isConnected;
  const editableElement = (node) => {
    for (let current = node; current; current = current.parentNode || current.host || null) {
      if (current.nodeType === 1 && (writableControl(current) || (current.isContentEditable && current.isConnected))) return current;
    }
    return null;
  };
  // An editor has the focus as a whole, not the paragraph under the finger.
  const hasFocus = (field) => {
    const active = deepActive();
    if (textControl(field)) return field === active;
    let node = field;
    while (node && node !== active && node.isContentEditable) node = node.parentNode;
    return !!node && node === active && node.isContentEditable;
  };
  const captureEditableSnapshot = (requireNonCollapsed) => {
    const current = deepActive();
    if (textControl(current)) {
      if (!writableControl(current)) return null;
      const start = current.selectionStart, end = current.selectionEnd;
      if (requireNonCollapsed && (start === null || end === null || start === end)) return null;
      return {
        kind: "control",
        target: current,
        control: current,
        value: current.value,
        start,
        end,
        direction: current.selectionDirection,
      };
    }
    const marks = marked();
    if (!marks) {
      if (requireNonCollapsed) return null;
      if (current && current !== document.body && current.isContentEditable && current.isConnected) {
        const host = editableElement(current);
        if (!host) return null;
        return { kind: "element", target: current, host, active: current, html: host.innerHTML };
      }
      if (document.body && document.body.isContentEditable && document.body.isConnected) {
        return { kind: "element", target: document.body, host: document.body, active: current, html: document.body.innerHTML };
      }
      if (document.designMode === "on" && document.body) {
        const target = current || document.body;
        return { kind: "element", target, host: document.body, active: current, html: document.body.innerHTML };
      }
      return null;
    }
    if (requireNonCollapsed && marks.collapsed) return null;
    const anchorHost = editableElement(marks.anchor.node);
    const focusHost = editableElement(marks.focus.node);
    const ancestorHost = editableElement(marks.range.commonAncestorContainer);
    const designHost = document.designMode === "on" ? document.body : null;
    const host = (anchorHost && focusHost && ancestorHost) ? ancestorHost : designHost;
    if (!host) return null;
    const { node } = marks.anchor;
    const target = (node.nodeType === 1 ? node : node.parentElement) || host;
    return {
      kind: "range",
      target,
      host,
      anchorHost,
      focusHost,
      active: current,
      marks,
      text: String(getSelection()),
    };
  };
  const matchesEditableSnapshot = (snap) => {
    if (!snap) return false;
    const current = deepActive();
    if (snap.kind === "control") {
      const c = snap.control;
      return (
        current === c &&
        writableControl(c) &&
        c.value === snap.value &&
        c.selectionStart === snap.start &&
        c.selectionEnd === snap.end &&
        c.selectionDirection === snap.direction
      );
    }
    if (snap.kind === "element") {
      const sel = getSelection();
      if (sel && sel.rangeCount > 0) return false;
      const stillEditable = document.designMode === "on" || (snap.host.isConnected && snap.host.isContentEditable);
      return current === snap.active && stillEditable && snap.host.innerHTML === snap.html;
    }
    const stillEditable =
      document.designMode === "on" ||
      (snap.host.isConnected && !!editableElement(snap.host) && (!snap.anchorHost || (snap.anchorHost.isConnected && !!editableElement(snap.anchorHost))) && (!snap.focusHost || (snap.focusHost.isConnected && !!editableElement(snap.focusHost))));
    if (!stillEditable || current !== snap.active) return false;
    const marks = marked();
    return (
      !!marks &&
      marks.collapsed === snap.marks.collapsed &&
      sameMarks(marks, snap.marks) &&
      marks.start.node.isConnected &&
      marks.end.node.isConnected &&
      String(getSelection()) === snap.text
    );
  };
  const deepElementFromPoint = (x, y) => {
    let root = document;
    let hit = root.elementFromPoint(x, y);
    for (let inside; hit && (inside = rootOf(hit)) && inside !== root; ) {
      root = inside;
      const inner = root.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const pathFrom = (element) => {
    const path = [];
    for (let node = element; node; node = node.assignedSlot || node.parentNode || node.host || null) path.push(node);
    return path;
  };
  // What may hold a closed shadow root, which only the debugger can open. Around
  // the finger's own element, only a custom element is worth the question.
  const mayHoldRoot = (node, innermost) => node.nodeType === 1 && !node.shadowRoot
    && (node.localName.includes("-") || innermost && /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(node.localName));
  // What the event is on, also inside the closed components that were opened to
  // this script: the event itself ends at the outermost of them.
  const pathOf = (event) => {
    const path = event.composedPath();
    return path[0].shadowRoot || !rootOf(path[0]) ? path : pathFrom(deepElementFromPoint(event.clientX, event.clientY));
  };
  const openShadowRootsAt = (x, y, extraNode) => {
    const roots = [];
    const seen = new Set();
    const push = (root) => { if (root && root.nodeType === 11 && !seen.has(root)) { seen.add(root); roots.push(root); } };
    for (let root = document, hit = root.elementFromPoint(x, y); hit && hit.shadowRoot && hit.shadowRoot !== root; ) {
      root = hit.shadowRoot;
      push(root);
      const inner = root.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    for (let current = extraNode; current; ) {
      const root = current.getRootNode ? current.getRootNode() : null;
      if (root && root !== document && root.nodeType === 11) { push(root); current = root.host || null; }
      else break;
    }
    return roots;
  };
  let context = null;
  const measure = (style, text) => {
    context = context || new OffscreenCanvas(1, 1).getContext("2d");
    if (!context) return 0;
    context.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    return context.measureText(text).width;
  };
  // Right-to-left letters, and the marks that turn text right to left.
  const RIGHT_TO_LEFT = /[\u0590-\u08FF\u200F\u202B\u202E\u2067\uD802\uD803\uD83A\uD83B\uFB1D-\uFDFF\uFE70-\uFEFC]/;
  // The row of a wrapped textarea that has the caret, as the page drew it, from
  // the first offset of each: Chromium alone knows where the text broke. Null
  // when something covers the rows. A caret at a break is on the lower row for
  // the start of a selection and on the upper one for its end.
  const drawnRow = (element, bounds, scale, box, offset, atStart) => {
    const shadowRoots = openShadowRootsAt(bounds.left, bounds.top, element);
    const caretAt = (x, y) => {
      const left = bounds.left + x * scale, top = bounds.top + y * scale;
      const position = shadowRoots.length > 0
        ? document.caretPositionFromPoint(left, top, { shadowRoots })
        : document.caretPositionFromPoint(left, top);
      if (!position || position.offsetNode !== element) throw new Error("The row is covered.");
      return position.offset;
    };
    const base = Math.max(box.top, -bounds.top / scale);
    const visible = Math.min(box.bottom, (innerHeight - bounds.top) / scale);
    const rowStart = (step) => caretAt(box.left + 0.5, base + step);
    const reaches = (step) => (atStart ? rowStart(step) <= offset : rowStart(step) < offset);
    const last = Math.ceil(visible - base) - 1;
    if (last < 0) return null;
    try {
      if (!reaches(0)) return { hidden: "above" };
      let from = 0, to = last;
      while (from < to) {
        const step = Math.ceil((from + to) / 2);
        if (reaches(step)) from = step;
        else to = step - 1;
      }
      const bottom = from, first = rowStart(bottom);
      if (bottom === last && visible < box.contentBottom - 1) {
        const end = caretAt(box.right - 0.5, base + bottom);
        const rest = element.value.slice(end, offset);
        // The end is on this row with only spaces, then at most one line break, before it.
        if (atStart ? end < offset || (end === offset && element.value[offset] !== "\n") : !/^[^\S\n]*\n?$/.test(rest)) return { hidden: "below" };
      }
      from = 0;
      to = bottom;
      while (from < to) {
        const step = Math.floor((from + to) / 2);
        if (rowStart(step) < first) from = step + 1;
        else to = step;
      }
      const cut = from === 0 && base > box.contentTop && bottom < last;
      return { first, top: cut ? base + bottom + 1 - box.line : base + from };
    } catch {
      return null;
    }
  };
  // A box's height before any transform. offsetHeight rounds it to a whole pixel.
  const layoutHeight = (control, style) => {
    const around = style.boxSizing === "border-box" ? [] : [style.borderTopWidth, style.paddingTop, style.paddingBottom, style.borderBottomWidth];
    const height = around.reduce((sum, side) => sum + (parseFloat(side) || 0), parseFloat(style.height));
    return Math.abs(height - control.offsetHeight) <= 1 ? height : control.offsetHeight;
  };
  const controlCaret = (element, offset, atStart) => {
    if (element.type === "password") return null;
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    const height = layoutHeight(element, style), scale = height > 0 ? bounds.height / height : 0;
    if (!(scale > 0) || !Number.isFinite(scale)) return null;
    const padLeft = parseFloat(style.paddingLeft) || 0, padTop = parseFloat(style.paddingTop) || 0;
    const padRight = parseFloat(style.paddingRight) || 0, padBottom = parseFloat(style.paddingBottom) || 0;
    const line = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 16) * 1.2;
    const before = element.value.slice(0, offset);
    let x, top, covered = false, hidden = false;
    if (element.localName === "input") {
      // Not clientLeft: it is rounded, and in Chrome 159 a one-line field's holds the padding too.
      const [borderTop, borderBottom, borderLeft] = [style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth].map((side) => parseFloat(side) || 0);
      x = borderLeft + padLeft + measure(style, before) - element.scrollLeft;
      // The text is in the middle even of less room than its line takes.
      top = borderTop + padTop + (height - borderTop - borderBottom - padTop - padBottom - line) / 2;
    } else {
      const width = element.clientWidth - padLeft - padRight;
      if (!(width > 0)) return null;
      const wraps = !/^(pre|nowrap)$/.test(style.whiteSpace);
      const left = element.clientLeft + padLeft - element.scrollLeft;
      const contentTop = element.clientTop + padTop - element.scrollTop;
      // The drawn rows are read only where each starts at its left edge.
      const drawn = wraps && style.direction === "ltr" && !RIGHT_TO_LEFT.test(element.value);
      const row = drawn
        ? drawnRow(element, bounds, scale, {
            left,
            right: left + width,
            top: Math.max(contentTop, element.clientTop),
            bottom: element.clientTop + element.clientHeight,
            contentTop,
            contentBottom: element.clientTop + element.scrollHeight - element.scrollTop,
            line,
          }, offset, atStart)
        : null;
      covered = drawn && !row;
      hidden = !!row && !!row.hidden;
      let lines = 0, used = 0;
      if (row && !row.hidden) used = measure(style, element.value.slice(row.first, offset));
      else before.split("\n").forEach((paragraph, index) => {
        if (index > 0) { lines += 1; used = 0; }
        for (const word of paragraph.split(/(?<=\s)/)) {
          if (wraps && used > 0 && used + measure(style, word.trimEnd()) > width) { lines += 1; used = 0; }
          used += measure(style, word);
        }
      });
      x = left + used;
      top = contentTop + lines * line;
      if (row && !row.hidden) {
        // The rows are found to the pixel: the computed place is finer.
        const computed = contentTop + Math.round((row.top - contentTop) / line) * line;
        top = Math.abs(computed - row.top) <= 1 ? computed : row.top;
      } else if (row) {
        // The count above can be off, and must not bring it back into view.
        top = row.hidden === "above" ? Math.min(top, -line) : Math.max(top, element.offsetHeight);
      }
    }
    return { left: bounds.left + x * scale, top: bounds.top + top * scale, width: 0, height: line * scale, covered, hidden };
  };
  // Which way a sign runs, where Unicode's table is sure of it. Numbers run from
  // left to right too, but don't decide the direction of a paragraph.
  const NUMBER = /[\d\xB2\xB3\xB9\u0660-\u0669\u066B\u066C\u06F0-\u06F9\u2070-\u2079\u2080-\u2089\u2488-\u249B\uFF10-\uFF19\u{1D7CE}-\u{1D7FF}\u{1F100}-\u{1F10A}]/u;
  const LEFTWARD = /[\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u061B-\u061F\u066D\u06D4\u07C0-\u07C9\u{1E950}-\u{1E959}]|(?=\p{L})[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
  const RIGHTWARD = /(?![\u02B9-\u02FF\u0374\u2E2F\uA67F\uA717-\uA71F\uA788])[\p{L}\p{Nd}\p{Mc}]|[\u0CBF\u0CC6\u2160-\u2188\u2336-\u237A\u2395\u249C-\u24E9\u26AC\u2800-\u28FF\u3190-\u319F]|(?![\u321D\u321E\u3250-\u325F\u327C-\u327E\u32B1-\u32BF\u32CC-\u32CF\u3377-\u337A\u33DE\u33DF])[\u3200-\u33FE]|(?![\u{1F12F}\u{1F16A}-\u{1F16F}\u{1F1AD}])[\u{1F110}-\u{1F251}]/u;
  // Signs, fractions and circled numbers run as the text beside them.
  const AS_BESIDE = /[\u0609\u060A\u060C\u066A\xBC-\xBE\u2150-\u215F\u2189\u2460-\u2487\u24EA-\u24FF\u2776-\u2793\u3220-\u33FF\u{1F10B}-\u{1F10F}]|(?=[\p{P}\p{S}\p{Zs}])[ -\xF7\u2000-\u214D\u2190-\u2BFF\u2E00-\u33FF\uFE10-\uFFEE\u{1F000}-\u{1FAFF}]/u;
  const wayOf = (sign) => LEFTWARD.test(sign) ? "left" : NUMBER.test(sign) || RIGHTWARD.test(sign) ? "right" : AS_BESIDE.test(sign) ? "beside" : null;
  const PARAGRAPH_SIDE = new RegExp("(?!" + NUMBER.source + ")(?:" + LEFTWARD.source + "|" + RIGHTWARD.source + "|[\\n\\u061C\\u200E\\u200F]|(?!" + AS_BESIDE.source + "|[\\p{Z}\\p{C}\\p{Mn}\\p{Me}])[^])", "u");
  // One end of a selection in a text box, as drawn: at the outer edge of the
  // first or last letter selected that shows. Null when the browser cannot say.
  const drawnCaret = (control, start, end, atStart, isMixed) => {
    const style = getComputedStyle(control), bounds = control.getBoundingClientRect(), value = control.value;
    const height = layoutHeight(control, style), scale = bounds.height / height;
    // This runs in every frame: a long run of signs that show nothing ends it.
    const MOST_ASKS = 12;
    let asks = 0;
    const letterAt = (at) => {
      if (!(at >= 0 && at < value.length) || value[at] === "\n") return null;
      asks += 1;
      // It would follow the text for as long as it is held.
      const range = control.createValueRange(at, at + 1);
      const drawn = [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0);
      range.disconnect();
      return drawn || null;
    };
    // Where text without a letter begins. With dir="auto" it runs from left to right.
    const fromRight = style.direction === "rtl" && style.unicodeBidi !== "plaintext";
    // The room above a row's letters. Chrome rounds it down to a pixel of its
    // screen, whose size the page isn't told, so it is read off a row whose
    // place the box gives: a field's only one, a text area's first with text.
    const roomAbove = (letter, line) => {
      const room = (line - letter.height / scale) / 2;
      const above = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0);
      let known = letter, down = above;
      if (control.localName === "input") {
        // A field's row is in the middle of the room inside its padding.
        const below = (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.paddingBottom) || 0);
        down += (height - above - below - line) / 2;
      } else {
        const from = /^\n*/.exec(value)[0].length;
        down += from * line - control.scrollTop;
        // With a normal line height the rows are not \`line\` high. Two signs at
        // most are asked for: this runs in every frame.
        known = parseFloat(style.lineHeight) > 0 ? letterAt(from) || letterAt(from + 1) : null;
      }
      const read = known ? (known.top - bounds.top) / scale - down : NaN;
      return Math.abs(read - room) <= 1 ? read : Math.floor(room);
    };
    // Whether a sign runs from right to left, or null when that isn't sure. Most
    // signs run as the letters beside them show: first one that the sign
    // touches, then one further along its row.
    const runsLeft = (at, letter) => {
      // Dots have no direction of their own, whatever letters they stand for.
      if (style.webkitTextSecurity !== "none") return fromRight;
      if (!isMixed) return false;
      // A mark drawn over its sign, and the second half of a pair, run as the sign they belong to.
      let of = at;
      while (of > 0 && at - of < 100 && /[\uDC00-\uDFFF]|(?![\u0CBF\u0CC6])[\p{Mn}\p{Me}]/u.test(value[of])) of -= 1;
      const way = wayOf(String.fromCodePoint(value.codePointAt(of)));
      if (way !== "beside") return way && way === "left";
      const beside = [1, -1].map((step) => {
        // An emoji is several units with one place.
        let to = at + step, rect = letterAt(to);
        while (rect && rect.left === letter.left && rect.top === letter.top && asks <= MOST_ASKS) rect = letterAt(to += step);
        return { step, rect };
      }).filter(({ rect }) => rect && rect.left !== letter.left && Math.abs(rect.top - letter.top) < letter.height / 2);
      const nearest = beside.find(({ rect }) => Math.min(Math.abs(rect.right - letter.left), Math.abs(rect.left - letter.right)) < 0.5) || beside[0];
      if (nearest) return nearest.rect.left < letter.left === nearest.step > 0;
      if (style.unicodeBidi !== "plaintext") return style.direction === "rtl";
      // With dir="auto" the first letter or direction mark of its paragraph
      // decides, looked for in 10,000 units at most: this runs in every frame.
      const from = value.lastIndexOf("\n", at) + 1, first = PARAGRAPH_SIDE.exec(value.slice(from, from + 10_000));
      if (!first) return value.length > from + 10_000 ? null : false;
      const side = /[\n\u200E]/.test(first[0]) ? "right" : /[\u061C\u200F]/.test(first[0]) ? "left" : wayOf(first[0]);
      return side && side === "left";
    };
    try {
      let at = atStart ? start : end - 1, letter = letterAt(at);
      while (!letter && value[at] !== "\n") {
        at += atStart ? 1 : -1;
        if (at < start || at >= end || asks > MOST_ASKS) return null;
        letter = letterAt(at);
      }
      // A line break is at the end of the text before it, or on an empty row.
      const onBreak = !letter;
      let rowsBelow = 0;
      while (!letter) {
        at -= 1;
        if (at < 0 || asks > MOST_ASKS) return null;
        if (value[at] === "\n") rowsBelow += 1;
        letter = letterAt(at);
      }
      // With a normal line height a row is as high as its letters.
      const line = parseFloat(style.lineHeight) || letter.height / scale;
      let left;
      if (rowsBelow > 0) {
        const share = { left: 0, center: 0.5, right: 1, end: fromRight ? 0 : 1 }[style.textAlign] ?? (fromRight ? 1 : 0);
        const inset = parseFloat(style.paddingLeft) || 0, room = control.clientWidth - inset - (parseFloat(style.paddingRight) || 0);
        left = bounds.left + (control.clientLeft + inset + room * share - control.scrollLeft) * scale;
      } else {
        const isLeftward = runsLeft(at, letter);
        if (isLeftward === null) return null;
        left = isLeftward === (atStart && !onBreak) ? letter.right : letter.left;
      }
      const leftEdge = bounds.left + control.clientLeft * scale, rightEdge = leftEdge + control.clientWidth * scale;
      // Chrome paints a selected break as wide as a space, up to the box's edge.
      if (onBreak && !atStart && !isMixed) left = Math.max(left, Math.min(left + (measure(style, " ") + (parseFloat(style.letterSpacing) || 0)) * scale, rightEdge));
      // In Chrome 159 the spaces where a row wraps go on past the box's edge, unseen.
      if (/\s/.test(value[at]) && control.localName === "textarea" && !/^(pre|nowrap)$/.test(style.whiteSpace)) left = Math.min(Math.max(left, leftEdge), rightEdge);
      return { left, top: letter.top + (rowsBelow * line - roomAbove(letter, line)) * scale, width: 0, height: line * scale };
    } catch {
      return null;
    }
  };
  // An inline link or a bold word can share a line with its neighbours.
  // Stop at the first box that lays out its own text.
  const textBlock = (node) => {
    if (node.nodeType !== 3 || node.assignedSlot) return null;
    for (let el = node.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (el.isContentEditable || style.userSelect === "none" || /^(button|input|select|textarea)$/.test(el.localName)) return null;
      if (style.display !== "inline") return style.display === "block" || style.display === "list-item" ? el : null;
      if (el.assignedSlot || style.position !== "static" || style.transform !== "none" ||
          style.translate !== "none" || style.rotate !== "none" || style.scale !== "none") return null;
    }
    return null;
  };
  // In the white space just off a line Chrome can report its opposite end
  // or a different paragraph. Keep a direct hit, including on another row.
  const handlePosition = (anchor, { x, y }, shadowRoots) => {
    const at = (left, top) => shadowRoots.length > 0
      ? document.caretPositionFromPoint(left, top, { shadowRoots })
      : document.caretPositionFromPoint(left, top);
    const hit = at(x, y);
    if (!hit || anchor.control) return hit;
    const box = hit.getClientRect?.();
    if (!box) return hit;
    // Just outside the text Chrome can give the body at offset zero with
    // an empty rectangle. Its origin isn't a caret to measure against.
    const empty = box.width === 0 && box.height === 0 && hit.offsetNode === document.body && hit.offset === 0;
    if (!empty && (!box.height || (y >= box.top && y <= box.bottom))) return hit;
    const marks = marked();
    if (!marks || marks.collapsed) return hit;
    const moveStart = samePlace(anchor, marks.end);
    if (!moveStart && !samePlace(anchor, marks.start)) return hit;
    const { node } = moveStart ? marks.start : marks.end;
    const parent = node.parentElement;
    if (node.nodeType !== 3 || !parent || parent.isContentEditable) return hit;
    const root = node.getRootNode();
    if (hit.offsetNode.getRootNode() !== root) return hit;
    const over = root.elementFromPoint(x, y);
    if (!over) return hit;
    // Follow the moving end after a crossing or scroll. A wrap can give
    // a collapsed range two possible rows.
    const point = marks.range.cloneRange();
    point.collapse(moveStart);
    const rows = point.getClientRects();
    if (rows.length !== 1) return hit;
    const row = rows[0], middle = row.top + row.height / 2;
    if (!row.height || Math.abs(y - middle) > row.height) return hit;
    const block = textBlock(node);
    const bounds = (block || parent).getBoundingClientRect();
    const inside = Math.max(bounds.left + 0.5, Math.min(x, bounds.right - 0.5));
    const near = at(inside, middle);
    if (!near || !over.contains(near.offsetNode)) return hit;
    if (near.offsetNode !== node) {
      if (!block || near.offsetNode.getRootNode() !== root || textBlock(near.offsetNode) !== block) return hit;
      if (!root.elementFromPoint(inside, middle)?.contains(near.offsetNode)) return hit;
      point.setStart(near.offsetNode, near.offset);
      point.collapse(true);
      if (point.getClientRects().length !== 1) return hit;
    }
    const candidate = near.getClientRect();
    if (!candidate || candidate.top !== row.top || candidate.bottom !== row.bottom) return hit;
    const gap = (rect) => Math.max(0, rect.top - y, y - rect.bottom);
    const distance = (rect) => Math.hypot(rect.left - x, gap(rect));
    const away = distance(candidate);
    if (away > row.height) return hit;
    return empty || (gap(candidate) <= gap(box) && away < distance(box)) ? near : hit;
  };
  const caretBox = (range, atStart) => {
    const point = range.cloneRange();
    point.collapse(atStart);
    const box = [...point.getClientRects()].find((rect) => rect.height > 0);
    if (box) return { left: box.left, top: box.top, width: 0, height: box.height };
    const rects = [...range.getClientRects()].filter((rect) => rect.height > 0);
    const edge = atStart ? rects[0] : rects[rects.length - 1];
    return edge ? { left: atStart ? edge.left : edge.right, top: edge.top, width: 0, height: edge.height } : null;
  };
  let controlSelection = null;
  const readControlSelection = (control, start, end) => {
    const style = getComputedStyle(control), bounds = control.getBoundingClientRect();
    // All that controlCaret, measure and drawn read, besides the text.
    const key = [
      start, end, control.type, innerHeight, bounds.left, bounds.top, bounds.width, bounds.height,
      control.offsetHeight, control.clientLeft, control.clientTop, control.clientWidth, control.clientHeight,
      control.scrollLeft, control.scrollTop, control.scrollHeight,
      style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom, style.borderLeftWidth,
      style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily, style.lineHeight, style.whiteSpace, style.direction,
      style.unicodeBidi, style.webkitTextSecurity,
    ].join("|");
    if (!controlSelection || controlSelection.control !== control || controlSelection.key !== key || controlSelection.value !== control.value) {
      const { value } = control;
      const isMixed = style.direction === "rtl" || RIGHT_TO_LEFT.test(value);
      // Only the drawn letters tell where text stands that is centered, spaced out, behind tabs or shown as dots, and
      // where a row far down is. Of mixed text, a box or a text that sets its direction in part keeps the places above.
      const drawn = !!control.createValueRange && control.type !== "password" && (style.webkitTextSecurity !== "none" || !isMixed ||
        (!/override/.test(style.unicodeBidi) && !/[\x1C-\x1E\x85\u2029\u202A-\u202E\u2066-\u2069]/.test(value)));
      controlSelection = {
        control, key, value, isMixed,
        first: controlCaret(control, start, true), last: controlCaret(control, end, false),
        isFirstDrawn: drawn, isLastDrawn: drawn,
      };
    }
    const answer = controlSelection;
    // What covers the rows can go without any of that changing.
    if ((answer.first && answer.first.covered) || (answer.last && answer.last.covered)) controlSelection = null;
    if (!answer.first || !answer.last) return answer;
    // The drawn letters can move without any of that changing too. An end the
    // browser can't tell isn't asked for again in every frame.
    const { isMixed } = answer;
    const first = answer.isFirstDrawn ? drawnCaret(control, start, end, true, isMixed) : null, last = answer.isLastDrawn ? drawnCaret(control, start, end, false, isMixed) : null;
    answer.isFirstDrawn = !!first;
    answer.isLastDrawn = !!last;
    return { first: first || answer.first, last: last || answer.last };
  };
  // An end's parent as the page is drawn: through slots and out of shadow roots.
  const drawnParent = (node) => {
    const parent = node.assignedSlot || node.parentNode;
    const element = parent && parent.nodeType === 11 ? parent.host : parent;
    return element && element.nodeType === 1 ? element : null;
  };
  // Whether an element's box holds what stands \`leaving\` (absolute or fixed) in it.
  const holds = (style, leaving) => {
    if (leaving === "absolute" && style.position !== "static") return true;
    if (style.display === "inline") return false;
    return [style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter].some((value) => value && value !== "none") ||
      /paint|layout|strict|content/.test(style.contain) || /transform|translate|rotate|scale|perspective|filter/.test(style.willChange);
  };
  // Which of its axes an element cuts its content off on, or null.
  const cutsOff = (element, style, control, { body, documentElement }) => {
    if (element === control) return { element, x: true, y: true };
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || /^(inline|ruby.*|table|inline-table|table-(row|column|header|footer).*)$/.test(style.display)) return null;
    if (element === body) {
      // Its overflow is the window's while the root element has none of its own.
      const root = getComputedStyle(documentElement);
      if (root.overflowX === "visible" && root.overflowY === "visible") return null;
    }
    const paint = /paint|strict|content/.test(style.contain);
    const cuts = (overflow) => paint || (overflow !== "visible" && (overflow !== "clip" || /^(0px)?$/.test(style.overflowClipMargin || "")));
    const x = cuts(style.overflowX), y = cuts(style.overflowY);
    return x || y ? { element, x, y } : null;
  };
  // What cuts off a node, up to the root element. The window does too: the
  // viewer sees to that itself.
  const cutsAround = (node, control) => {
    const cuts = [];
    const page = node.ownerDocument;
    let leaving = null;
    for (let element = node.nodeType === 1 ? node : drawnParent(node); element && element !== page.documentElement; element = drawnParent(element)) {
      const style = getComputedStyle(element), isOnTop = element.matches(":modal, :popover-open");
      if (style.display !== "contents" && (!leaving || holds(style, leaving))) {
        const cut = cutsOff(element, style, control, page);
        if (cut) cuts.push(cut);
        leaving = style.position === "absolute" || style.position === "fixed" ? style.position : null;
      }
      if (isOnTop) break;
    }
    return cuts;
  };
  // An element's box inside its borders and scrollbars, as drawn. One that is
  // turned or squeezed cuts off no less than what is outside its whole box.
  const insideOf = (element) => {
    const box = element.getBoundingClientRect(), { offsetWidth, offsetHeight } = element;
    const scale = box.width / offsetWidth;
    if (!(scale > 0 && Math.abs(box.height / offsetHeight / scale - 1) <= 0.02 + 0.5 / offsetWidth + 0.5 / offsetHeight)) return box;
    const left = box.left + element.clientLeft * scale, top = box.top + element.clientTop * scale;
    return { left, top, right: left + element.clientWidth * scale, bottom: top + element.clientHeight * scale };
  };
  // The walk up reads styles, and the ends are read in every frame.
  const CUTS_KEPT_MS = 500;
  const keptCuts = new WeakMap();
  // The part of its document that the boxes around a node leave to see.
  const shownAround = (node, control) => {
    const now = performance.now();
    let kept = keptCuts.get(node);
    if (!kept || now - kept.at >= CUTS_KEPT_MS) keptCuts.set(node, kept = { at: now, cuts: cutsAround(node, control) });
    const shown = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    for (const { element, x, y } of kept.cuts) {
      const inside = insideOf(element);
      if (x) { shown.left = Math.max(shown.left, inside.left); shown.right = Math.min(shown.right, inside.right); }
      if (y) { shown.top = Math.max(shown.top, inside.top); shown.bottom = Math.min(shown.bottom, inside.bottom); }
    }
    return shown;
  };
  const isCutOff = ({ caret, node, offset, control }) => {
    if (caret.hidden) return true;
    const shown = shownAround(node, control);
    // One that stands on an edge shows: whole px of the sizes are 1 px off at most.
    const isBeside = (box) => box.left < shown.left - 1 || box.left > shown.right + 1;
    const isOutOfRows = (box) => box.top + box.height < shown.top - 1 || box.top > shown.bottom + 1;
    if (isOutOfRows(caret)) return true;
    if (!isBeside(caret)) return false;
    // The spaces where a row wraps go on past the box's edge, unseen.
    if (node.nodeType !== 3) return true;
    let at = offset;
    while (at > 0 && /\s/.test(node.data[at - 1])) at -= 1;
    if (at === 0 || at === offset) return true;
    const range = document.createRange();
    range.setStart(node, at);
    const box = [...range.getClientRects()].find((rect) => rect.height > 0);
    return !box || Math.abs(box.top - caret.top) > 1 || isBeside(box);
  };
  const selectedEnds = () => {
    const active = deepActive();
    if (textControl(active)) {
      const start = active.selectionStart, end = active.selectionEnd;
      if (start === null || end === null || start === end) return null;
      const { first, last } = readControlSelection(active, start, end);
      if (!first || !last) return null;
      return {
        first: { caret: first, node: active, offset: start, control: active },
        last: { caret: last, node: active, offset: end, control: active },
        editable: writableControl(active),
      };
    }
    const marks = marked();
    if (!marks || marks.collapsed) return null;
    const { range } = marks;
    const first = caretBox(range, true), last = caretBox(range, false);
    if (!first || !last) return null;
    return {
      first: { caret: first, node: range.startContainer, offset: range.startOffset, control: null },
      last: { caret: last, node: range.endContainer, offset: range.endOffset, control: null },
      editable: !!editableElement(range.commonAncestorContainer),
    };
  };
  const boxesOf = ({ first, last, editable }) => ({ start: toTile(first.caret), end: toTile(last.caret), editable });
  const selectionBoxes = () => {
    const ends = selectedEnds();
    return ends && boxesOf(ends);
  };
  const ownSelection = () => {
    const ends = selectedEnds();
    if (!ends) return null;
    const start = isCutOff(ends.first), end = isCutOff(ends.last);
    // Whether the frame cuts one off, only the app knows.
    if (!start && !end && !(isEmbed && drag)) return boxesOf(ends);
    const { anchor } = drag || {}, { first } = ends;
    const moving = !anchor ? null : first.node === (anchor.control || anchor.node) && first.offset === anchor.offset ? "end" : "start";
    return { ...boxesOf(ends), cut: { start, end, moving } };
  };
  // An embed's comes with how it is shown, and not at all if that is unknown.
  const readSelection = () => {
    const selection = ownSelection();
    if (!selection || !isEmbed) return selection;
    const view = viewOf(window, null);
    return view && { ...selection, view };
  };
  let reported = "null";
  const reportSelection = () => {
    const selection = readSelection();
    if (!selection) drag = null;
    const json = JSON.stringify(selection);
    if (json === reported) return;
    reported = json;
    post({ type: "selection", selection });
  };
  const trusted = (listener) => (event) => { if (event.isTrusted) listener(event); };
  // The frames of another origin the app was told of, by number.
  const embeds = new Map();
  let lastEmbed = 0;
  const numberOf = (embed) => {
    for (const [number, known] of embeds) {
      if (known === embed) return number;
      if (!known.isConnected) embeds.delete(number);
    }
    embeds.set(++lastEmbed, embed);
    return lastEmbed;
  };
  let watching = false;
  // The one of them whose own document has the selection, and how it was last
  // told to be shown.
  let watchedEmbed = null;
  let toldView = null;
  const embedView = (number) => {
    const embed = embeds.get(number);
    return embed?.isConnected ? viewOf(window, embed) : null;
  };
  const reportEmbed = () => {
    const view = embedView(watchedEmbed), json = JSON.stringify(view);
    if (json === toldView) return;
    toldView = json;
    post({ type: "frameMoved", frame: watchedEmbed, view });
  };
  let frame = 0;
  const watched = () => {
    if (watching) reportSelection();
    if (watchedEmbed !== null) reportEmbed();
  };
  const tick = () => {
    frame = 0;
    if (!watching && watchedEmbed === null) return;
    watched();
    frame = requestAnimationFrame(tick);
  };
  document.addEventListener("selectionchange", trusted(watched), true);
  addEventListener("scroll", trusted(watched), true);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("scroll", trusted(watched));
    window.visualViewport.addEventListener("resize", trusted(watched));
  }
  addEventListener("blur", trusted(() => { if (watching) post({ type: "unfocused" }); }));
  // A font that arrives late changes the widths measured and nothing in the key.
  if (document.fonts) document.fonts.addEventListener("loadingdone", trusted(() => { controlSelection = null; }));
  let touching = false;
  let fingerAt = { x: 0, y: 0 };
  const noteFinger = ({ clientX, clientY }) => { fingerAt = { x: clientX, y: clientY }; };
  let singleTouchPrevented = false;
  // What was asked about a closed root in this contact, and how that began.
  let asked = { contact: 0, nodes: new Set(), event: null };
  let liftedAt = -Infinity;
  let openGuard = null;
  // From here a click is a person's again, also in the documents around.
  const endOpenGuard = () => {
    if (!openGuard) return;
    openGuard.over = true;
    if (openGuard.around) openGuard.around.over = true;
    openGuard = null;
  };
  // Nobody can reach the guards around it once this document is gone.
  addEventListener("pagehide", endOpenGuard);
  let motion = "idle";
  let expiry = null;
  const resetMotion = () => {
    if (expiry !== null) clearTimeout(expiry);
    expiry = null;
    if (motion === "gliding") post({ type: "glide", active: false });
    motion = "idle";
  };
  const expireIfStill = () => {
    if (expiry !== null) clearTimeout(expiry);
    expiry = setTimeout(resetMotion, 200);
  };
  document.addEventListener("scroll", trusted(() => {
    if (motion === "released") motion = "coasting";
    else if (motion === "coasting") {
      motion = "gliding";
      post({ type: "glide", active: true });
    } else if (motion !== "gliding") return;
    expireIfStill();
  }));
  document.addEventListener("scrollend", trusted(resetMotion));
  addEventListener("pagehide", trusted(resetMotion));
  addEventListener("touchmove", trusted((event) => {
    if (motion === "single") motion = "moving";
    if (event.touches.length === 1) {
      noteFinger(event.touches[0]);
      setTimeout(() => {
        if (event.defaultPrevented) singleTouchPrevented = true;
      }, 0);
    }
  }), { capture: true, passive: true });
  let contact = 0;
  // Else a busy page has to answer before a lift lets it glide on.
  const passive = { capture: true, passive: true };
  // The end of a touch goes to the element it began on, and no further once
  // the page has removed that element.
  const fingersLifted = trusted((event) => { if (event.touches.length === 0) touching = false; });
  addEventListener("touchstart", trusted((event) => {
    const start = event.composedPath()[0];
    start.addEventListener("touchend", fingersLifted, passive);
    start.addEventListener("touchcancel", fingersLifted, passive);
    resetMotion();
    if (!touching && event.touches.length === 1) {
      motion = "single";
      noteFinger(event.touches[0]);
      singleTouchPrevented = false;
      setTimeout(() => {
        if (event.defaultPrevented) singleTouchPrevented = true;
      }, 0);
    }
    touching = true;
    const held = ++contact;
    post({ type: "contact" });
    learnRoots(event.composedPath());
    // What a hold or a double tap marks in a closed component is only known
    // once that is open to this script. A tap or a flick doesn't wait for it.
    if (event.touches.length === 1 && event.composedPath().some((node, index) => mayHoldRoot(node, index === 0))) {
      asked = { contact: held, nodes: new Set(), event };
      setTimeout(() => { if (contact === held && touching) post({ type: "held" }); }, Date.now() - liftedAt < ${DOUBLE_TAP_MS} ? 0 : ${HELD_FINGER_MS});
    }
    if (openGuard && ++openGuard.touches > 1) endOpenGuard();
  }), true);
  for (const type of ["touchend", "touchcancel"]) addEventListener(type, trusted((event) => {
    if (event.touches.length !== 0) return;
    touching = false;
    liftedAt = Date.now();
    if (type === "touchend" && motion === "moving") {
      motion = "released";
      expireIfStill();
    } else resetMotion();
  }), passive);
  const url = (value) => typeof value === "string" && value !== "" && value.length <= ${MAX_URL_LENGTH} ? value : null;
  let menuId = 0;
  const menuLinks = new Map();
  // The menu at what the event pressed, once the page's own handlers have run,
  // unless they cancelled it or wanted() says no by then.
  const raiseMenu = (event, link, image, wanted) => {
    const pressedContact = contact;
    const path = pathOf(event);
    const element = path.find((node) => node.nodeType === 1);
    const field = editableElement(path[0]);
    setTimeout(() => {
      if (link || image) restoreSelectionBeforeLinkPress();
      else selectionBeforeLinkPress = null;
      if (pressedContact !== contact || event.defaultPrevented || !wanted()) return;
      const id = ++menuId;
      if (link) {
        menuLinks.set(id, link);
        for (const old of menuLinks.keys()) if (menuLinks.size > 4) menuLinks.delete(old);
      }
      const view = isEmbed ? viewOf(window, null) : null;
      if (isEmbed && !view) return;
      const target = image ? "image" : link ? "link" : field ? "editable" : "text";
      const pressed = image || link || field || element || document.documentElement;
      let box = pressed.getBoundingClientRect();
      const marks = target === "text" ? marked() : null;
      if (marks && !marks.collapsed) box = marks.range.getBoundingClientRect();
      post({
        type: "menu",
        id,
        target,
        href: link ? url(typeof link.href === "string" ? link.href : link.getAttribute("href")) : null,
        linkText: link ? (link.innerText || link.textContent || "").trim().slice(0, ${MAX_LINK_TEXT_LENGTH}) : null,
        src: image ? url(image.currentSrc || image.src) : null,
        rect: toTile(box),
        ...(isEmbed ? { view, at: { x: event.clientX, y: event.clientY } } : {}),
      });
      // The reader may have dropped the last report since, so an unchanged
      // selection is reported again for a new menu.
      reported = null;
      reportSelection();
    }, 0);
  };
  // The second press of a double tap, and what was selected before it.
  let secondPress = null;
  addEventListener("contextmenu", trusted((event) => {
    if (!touching) {
      if (secondPress) secondPress.menu = event;
      return;
    }
    const elements = pathOf(event).filter((node) => node.nodeType === 1);
    const link = elements.find((element) => (element.localName === "a" || element.localName === "area") && element.hasAttribute("href"));
    const image = elements.find((element) => element.localName === "img");
    raiseMenu(event, link, image, () => true);
  }), true);
  // A double tap selects a word once the finger has lifted, so the second click
  // raises its menu. The page can cancel that press, or Chrome's own
  // contextmenu for it, which comes before the click. A selection the press did
  // not change was there before, or the page kept Chrome from making one.
  addEventListener("mousedown", trusted((event) => {
    secondPress = event.detail === 2 ? { event, menu: null, before: JSON.stringify(selectionBoxes()) } : null;
  }), true);
  addEventListener("click", trusted((event) => {
    const press = secondPress;
    if (!press || event.detail !== 2 || event.pointerType !== "touch") return;
    raiseMenu(event, null, null, () => {
      if (press.event.defaultPrevented || press.menu?.defaultPrevented) return false;
      const selection = selectionBoxes();
      return selection !== null && JSON.stringify(selection) !== press.before;
    });
  }), true);
  const selectedText = () => {
    const active = deepActive();
    if (textControl(active)) return active.type === "password" ? "" : active.value.slice(active.selectionStart || 0, active.selectionEnd || 0);
    return String(getSelection() || "");
  };
  let drag = null;
  // A finger near the edge of what scrolls the text has it scroll on, and marks
  // with it, for as long as it rests there.
  const EDGE = 40, EDGE_SPEED = 900, EDGE_TRAVEL = 8;
  let edgeFrame = 0;
  const parentOf = (node) => node.assignedSlot || node.parentNode || node.host || null;
  const visiblePart = (box) => {
    const viewport = window.visualViewport;
    const top = viewport ? viewport.offsetTop : 0, height = viewport ? viewport.height : innerHeight;
    return box ? { top: Math.max(top, box.top), bottom: Math.min(top + height, box.bottom) } : { top, bottom: top + height };
  };
  // What a scroll brings more of the text with, from the inside out. \`stays\`:
  // a sticky box around the text, which can stand still while that scrolls.
  const scrollersAround = (inside) => {
    const root = document.scrollingElement, found = [];
    let stays = null;
    for (let node = inside; node; node = parentOf(node)) {
      if (node.nodeType !== 1 || node === root) continue;
      const { overflowY, overscrollBehaviorY, position } = getComputedStyle(node);
      const scrolls = node.localName === "textarea" || /auto|scroll/.test(overflowY);
      if (scrolls) found.push({ scroller: node, stays });
      // Nothing around a fixed box moves it, and some pages keep a scroll inside.
      if (position === "fixed" || (scrolls && /contain|none/.test(overscrollBehaviorY))) return found;
      if (position === "sticky") stays = node;
    }
    if (!root) return found;
    // The page's own scroll is locked by the root's overflow, or by the body's.
    const own = getComputedStyle(document.documentElement).overflowY;
    const locks = own === "visible" && document.body ? getComputedStyle(document.body).overflowY : own;
    if (!/hidden|clip/.test(locks)) found.push({ scroller: root, stays });
    return found;
  };
  const scrolledTo = (scroller) => scroller === document.scrollingElement && window.visualViewport ? window.visualViewport.pageTop : scroller.scrollTop;
  // The edge of its scroller that a sticky box stands at. Anywhere else it
  // scrolls along, as any text.
  const stuckAt = (node, style) => {
    const around = scrollersAround(node.parentNode)[0], inner = around && around.scroller !== document.scrollingElement ? around.scroller : null;
    const box = inner ? inner.getBoundingClientRect() : { top: 0, bottom: document.documentElement.clientHeight };
    const own = inner ? getComputedStyle(inner) : null, bar = node.getBoundingClientRect();
    const inset = (side) => own ? parseFloat(own["border" + side + "Width"]) + parseFloat(own["padding" + side]) : 0;
    if (bar.top <= box.top + inset("Top") + parseFloat(style.top) + 1) return "top";
    return bar.bottom >= box.bottom - inset("Bottom") - parseFloat(style.bottom) - 1 ? "bottom" : null;
  };
  // A bar that stays in place over the text is not what the finger marks: the
  // height beside it, or the finger's own.
  const besideBar = (point, inside) => {
    const around = new Set();
    for (let node = inside; node; node = parentOf(node)) around.add(node);
    for (let node = deepElementFromPoint(point.x, point.y); node; node = parentOf(node)) {
      if (around.has(node)) return point.y;
      if (node.nodeType !== 1) continue;
      const style = getComputedStyle(node), bar = node.getBoundingClientRect(), screen = visiblePart(null);
      const edge = style.position === "sticky" ? stuckAt(node, style)
        : style.position !== "fixed" ? null
        : bar.top + bar.bottom > screen.top + screen.bottom ? "bottom" : "top";
      if (edge) return edge === "top" ? bar.bottom + 1 : bar.top - 1;
    }
    return point.y;
  };
  const within = (node, root) => {
    for (let cur = node; cur; cur = parentOf(cur)) if (cur === root) return true;
    return false;
  };
  // Returns 1 when the mark moved, -1 when it left its component, 0 otherwise.
  const markTo = (current, target) => {
    const { anchor } = current;
    target.y = besideBar(target, anchor.control || anchor.node);
    const shadowRoots = openShadowRootsAt(target.x, target.y, anchor.control || anchor.node);
    learnRoots(shadowRoots);
    const position = handlePosition(anchor, target, shadowRoots);
    if (!position) return !anchor.control && anchor.node.getRootNode().host ? -1 : 0;
    if (anchor.control) {
      const control = anchor.control;
      if (position.offsetNode !== control || deepActive() !== control) return 0;
      const fixed = anchor.offset, moved = position.offset;
      if (moved === fixed) return 0;
      control.setSelectionRange(Math.min(fixed, moved), Math.max(fixed, moved), moved < fixed ? "backward" : "forward");
      return 1;
    }
    if (!anchor.node.isConnected) return 0;
    // Of text marked in two components, Chrome would copy only what is in one.
    const root = anchor.node.getRootNode();
    if (root.host && position.offsetNode.getRootNode() !== root) return within(position.offsetNode, root) ? 0 : -1;
    if (position.offsetNode === anchor.node && position.offset === anchor.offset) return 0;
    getSelection().setBaseAndExtent(anchor.node, anchor.offset, position.offsetNode, position.offset);
    return 1;
  };
  const boxOf = (scroller) => visiblePart(scroller === document.scrollingElement ? null : scroller.getBoundingClientRect());
  // Where a finger marks that can lie outside of what it scrolls.
  const targetIn = (current, box) => {
    const target = fromTile(current.x - current.dx, current.y - current.dy);
    if (box) target.y = Math.max(box.top + 1, Math.min(box.bottom - 1, target.y));
    return target;
  };
  const markAtEdge = (now) => {
    edgeFrame = 0;
    const current = drag;
    if (!current) return;
    const elapsed = current.at === null ? 0 : Math.min(now - current.at, 50);
    current.at = now;
    // Only toward the edge the finger went to: it can have landed at one.
    if (Math.abs(current.y - current.from) < EDGE_TRAVEL) return;
    const down = current.y > current.from, inside = current.anchor.control || current.anchor.node;
    const root = !current.anchor.control && inside.getRootNode();
    const finger = fromTile(current.x, current.y), edge = EDGE / view().scale;
    if (current.scrollers === null) current.scrollers = scrollersAround(inside);
    for (const around of current.scrollers) {
      const { scroller, stays } = around;
      const box = boxOf(scroller);
      const room = Math.min(edge, (box.bottom - box.top) / 4);
      const depth = Math.min(1, (down ? finger.y - box.bottom + room : box.top + room - finger.y) / room);
      if (!(room > 0) || !(depth > 0)) continue;
      const owed = current.owed + (depth * EDGE_SPEED * elapsed) / 1000 / view().scale, step = Math.trunc(owed);
      if (step > 0) {
        const before = scrolledTo(scroller), stood = stays && stays.getBoundingClientRect().top;
        scroller.scrollBy({ top: down ? step : -step, behavior: "instant" });
        // At its end, what is around it scrolls on.
        if (scrolledTo(scroller) === before) continue;
        if (stays && stays.getBoundingClientRect().top === stood) {
          scroller.scrollBy({ top: before - scrolledTo(scroller), behavior: "instant" });
          current.scrollers = current.scrollers.filter((other) => other !== around);
          continue;
        }
        // Once the scroll leaves the component, stop instead of scrolling on with nothing marked.
        if (markTo(current, targetIn(current, box)) < 0 && root && root.host && !within(scroller, root)) {
          scroller.scrollBy({ top: before - scrolledTo(scroller), behavior: "instant" });
          current.at = current.scrolling = null;
          return;
        }
      }
      current.scrolling = scroller;
      current.owed = owed - step;
      edgeFrame = requestAnimationFrame(markAtEdge);
      return;
    }
    current.at = current.scrolling = null;
  };
  const linkPoint = (menuLink) => {
    const viewport = window.visualViewport;
    const left = viewport ? viewport.offsetLeft : 0, top = viewport ? viewport.offsetTop : 0;
    const width = viewport ? viewport.width : innerWidth, height = viewport ? viewport.height : innerHeight;
    for (const rect of menuLink.getClientRects()) {
      if (!(rect.width > 0 && rect.height > 0)) continue;
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (x < left || y < top || x >= left + width || y >= top + height) continue;
      const hit = deepElementFromPoint(x, y);
      if (hit && (hit === menuLink || menuLink.contains(hit))) return { x: x - left, y: y - top };
    }
    return null;
  };
  // The documents around a link in an embed share a guard with no link: any
  // click there is wrong. They hear nothing of a tap that lands right: the
  // link's own guard ends theirs, and the app ends those in other processes.
  addEventListener("click", trusted((event) => {
    const guard = openGuard;
    if (!guard || guard.over || event.pointerType !== "touch") return;
    endOpenGuard();
    const [target] = pathOf(event);
    if (guard.link && target && target.nodeType === 1 && (target === guard.link || guard.link.contains(target))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    post({ type: "openMissed", id: guard.id, ...(guard.link ? {} : { around: true }) });
  }), true);
  // Guards \`win\`'s document and each around it that this script can reach.
  const guardAround = (win, id) => {
    const guard = { id, link: null, touches: 0, over: false };
    for (; win; win = win.frameElement && win.parent) win.traycerTouchGesture?.guardWith(guard);
    return guard;
  };
  const outermost = () => {
    let win = window;
    while (win.frameElement) win = win.parent;
    return win;
  };
  // What is drawn there, also in the frames this script can reach.
  const elementAt = (x, y) => {
    const hit = deepElementFromPoint(x, y);
    const box = hit?.localName === "iframe" ? frameBox(hit) : null;
    let inner = null;
    try { inner = box && hit.contentWindow.traycerTouchGesture; } catch {}
    return inner ? inner.elementAt((x - box.x) / box.scale, (y - box.y) / box.scale) : hit;
  };

  const findLinkOrImage = (node) => {
    for (let cur = node; cur; cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null) {
      if (cur.nodeType !== 1) continue;
      if (cur.localName === "img") return cur;
      if ((cur.localName === "a" || cur.localName === "area") && cur.hasAttribute("href")) return cur;
    }
    return null;
  };

  // A context click selects the link it lands on where the desktop's own
  // editing does that (macOS). A long press on a link opens its menu and
  // leaves the selection as it was.
  let selectionBeforeLinkPress = null;
  const restoreSelectionBeforeLinkPress = () => {
    const before = selectionBeforeLinkPress;
    selectionBeforeLinkPress = null;
    if (!before) return;
    const { marks } = before, now = marked();
    if (marks && now && samePlace(now.anchor, marks.anchor) && samePlace(now.focus, marks.focus)) return;
    const sel = getSelection();
    if (marks && marks.anchor.node.isConnected && marks.focus.node.isConnected) {
      try {
        sel.setBaseAndExtent(marks.anchor.node, marks.anchor.offset, marks.focus.node, marks.focus.offset);
        return;
      } catch {}
    }
    sel.removeAllRanges();
  };

  const selectWordInControl = (control, clientX, clientY) => {
    if (!textControl(control)) return;
    if (deepActive() !== control) {
      try { control.focus({ preventScroll: true }); } catch {}
    }
    const val = control.value || "";
    if (val.length === 0 || control.type === "password") {
      try { control.setSelectionRange(val.length, val.length); } catch {}
      return;
    }
    const style = getComputedStyle(control);
    const bounds = control.getBoundingClientRect();
    const scale = control.offsetHeight > 0 ? bounds.height / control.offsetHeight : 1;
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const edge = control.localName === "input" ? parseFloat(style.borderLeftWidth) || 0 : control.clientLeft;
    const localX = (clientX - bounds.left) / (scale || 1) - edge - padLeft + control.scrollLeft;
    // The caret under the finger names the line as well as the column; the
    // measured column alone is right for one line only.
    let idx = -1;
    try {
      const shadowRoots = openShadowRootsAt(clientX, clientY, control);
      const pos = shadowRoots.length > 0
        ? document.caretPositionFromPoint(clientX, clientY, { shadowRoots })
        : document.caretPositionFromPoint(clientX, clientY);
      if (pos && pos.offsetNode === control) idx = Math.max(0, Math.min(val.length, pos.offset));
    } catch {}
    if (idx < 0) {
      idx = 0;
      for (let i = 1; i <= val.length; i += 1) {
        if (measure(style, val.slice(0, i)) >= localX) { idx = i - 1; break; }
        idx = i;
      }
    }
    const curStart = control.selectionStart, curEnd = control.selectionEnd;
    if (curStart !== null && curEnd !== null && curStart !== curEnd && idx >= curStart && idx <= curEnd) return;
    let wStart = idx, wEnd = idx;
    while (wStart > 0 && !/\s/.test(val[wStart - 1])) wStart -= 1;
    while (wEnd < val.length && !/\s/.test(val[wEnd])) wEnd += 1;
    try { control.setSelectionRange(wStart, wEnd); } catch {}
  };

  globalThis.traycerTouchGesture = {
    prepareLongPress: (tileX, tileY) => {
      if (!touching || singleTouchPrevented) return { allowed: false, clientX: 0, clientY: 0, hadFocus: false };
      const v = view();
      const visualX = tileX / v.scale;
      const visualY = tileY / v.scale;
      const pt = isEmbed ? fingerAt : fromTile(tileX, tileY);
      const hit = deepElementFromPoint(pt.x, pt.y) || document.documentElement;
      selectionBeforeLinkPress = null;
      if (findLinkOrImage(hit)) {
        selectionBeforeLinkPress = { marks: marked() };
        return { allowed: true, clientX: visualX, clientY: visualY, hadFocus: false };
      }
      const editable = editableElement(hit);
      const field = textControl(hit) ? hit : editable;
      const hadFocus = hasFocus(field);
      if (textControl(hit)) {
        selectWordInControl(hit, pt.x, pt.y);
        return { allowed: true, clientX: visualX, clientY: visualY, hadFocus };
      }
      if (editable && deepActive() !== editable && editable.focus) {
        try { editable.focus({ preventScroll: true }); } catch {}
      }
      const userSelect = (getComputedStyle(hit).userSelect || "auto").toLowerCase();
      if (userSelect !== "none" || editable) {
        const sel = getSelection();
        learnRoots(openShadowRootsAt(pt.x, pt.y, hit));
        const shadowRoots = connectedRoots(), marks = marked();
        const pos = shadowRoots.length > 0
          ? document.caretPositionFromPoint(pt.x, pt.y, { shadowRoots })
          : document.caretPositionFromPoint(pt.x, pt.y);
        let alreadyCovers = false;
        if (pos && marks && !marks.collapsed) {
          const { range } = marks, rect = range.getBoundingClientRect();
          // The box around a selection of more rows than one has other text too.
          alreadyCovers =
            pt.x >= rect.left - 8 && pt.x <= rect.right + 8 && pt.y >= rect.top - 8 && pt.y <= rect.bottom + 8 &&
            range.isPointInRange(pos.offsetNode, pos.offset);
        }
        if (!alreadyCovers && sel) {
          if (pos) {
            sel.setBaseAndExtent(pos.offsetNode, pos.offset, pos.offsetNode, pos.offset);
            if (pos.offsetNode.nodeType === 3 && (pos.offsetNode.nodeValue || "").trim().length > 0) {
              try {
                // From right before a word, the move would reach the one before it.
                const next = pos.offsetNode.nodeValue.slice(pos.offset);
                if (/^[\p{L}\p{N}\p{M}_]/u.test(next)) sel.modify("move", "forward", "character");
                sel.modify("move", "backward", "word");
                sel.modify("extend", "forward", "word");
              } catch {}
            }
          }
        }
      }
      return { allowed: true, clientX: visualX, clientY: visualY, hadFocus };
    },
    // Each is asked about once in a contact, from the inside out.
    closedHost: () => {
      if (asked.contact !== contact) return null;
      const { clientX, clientY } = asked.event.touches[0];
      const host = pathFrom(deepElementFromPoint(clientX, clientY)).find((node, index) => !asked.nodes.has(node) && mayHoldRoot(node, index === 0));
      asked.nodes.add(host);
      return host ?? null;
    },
    enterClosedRoot: (root) => {
      learnRoots([root]);
      watched();
    },
    read: readSelection,
    watch: (on) => {
      watching = on;
      if (!on) { drag = null; return; }
      reportSelection();
      if (!frame) frame = requestAnimationFrame(tick);
    },
    openLinkPoint: (id) => {
      const menuLink = menuLinks.get(id);
      if (!menuLink || !menuLink.isConnected) { menuLinks.delete(id); return null; }
      let point = linkPoint(menuLink);
      if (!point) {
        menuLink.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        point = linkPoint(menuLink);
      }
      if (point) openGuard = { id, link: menuLink, touches: 0, over: false };
      return point;
    },
    // The same in an embed, in its own px and with how it is shown. Null too
    // when a document around it shows something else there: \`scrolls\` brings
    // it into view in all of them, which another process does a little later.
    embeddedLinkPoint: (id, scrolls) => {
      const menuLink = menuLinks.get(id);
      if (!menuLink?.isConnected) { menuLinks.delete(id); return null; }
      if (scrolls) menuLink.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const point = linkPoint(menuLink), view = viewOf(window, null);
      if (!point || !view) return null;
      const outer = outermost();
      let around = null;
      if (outer !== window) {
        const { offsetLeft, offsetTop } = outer.visualViewport;
        const x = (view.x + point.x * view.scale) / view.zoom + offsetLeft, y = (view.y + point.y * view.scale) / view.zoom + offsetTop;
        if (!pathFrom(outer.traycerTouchGesture?.elementAt(x, y)).includes(menuLink)) return null;
        around = guardAround(window.parent, id);
      }
      openGuard = { id, link: menuLink, touches: 0, over: false, around };
      return { ...point, view };
    },
    dropOpenGuard: (id) => {
      if (openGuard && openGuard.id === id) endOpenGuard();
    },
    guardWith: (guard) => { openGuard = guard; },
    elementAt,
    // Of the outermost document this script can reach; null when that is the page.
    outermostElement: () => {
      const outer = outermost();
      return outer === window.top ? null : outer.document.documentElement;
    },
    embedOf: (element) => {
      const number = numberOf(element);
      return { number, view: embedView(number) };
    },
    embedView,
    watchEmbed: (number) => {
      watchedEmbed = number;
      toldView = null;
      if (number === null) return;
      reportEmbed();
      if (!frame) frame = requestAnimationFrame(tick);
    },
    // Whether a tap at this point of the tile lands in that frame, for the
    // "Open" of menu \`id\` in it.
    facesEmbed: (number, x, y, id) => {
      const embed = embeds.get(number), at = fromTile(x, y);
      if (!embed || elementAt(at.x, at.y) !== embed) return false;
      guardAround(embed.ownerDocument.defaultView, id);
      return true;
    },
    selectAll: () => {
      document.execCommand("selectAll");
      return readSelection();
    },
    moveHandle: (which, phase, x, y) => {
      if (phase === "start") {
        drag = null;
        const selection = selectionBoxes();
        if (!selection) return false;
        const box = selection[which];
        const active = deepActive();
        let anchor;
        if (textControl(active)) anchor = { control: active, offset: which === "start" ? active.selectionEnd : active.selectionStart };
        else {
          const marks = marked();
          anchor = which === "start" ? marks.end : marks.start;
        }
        drag = { which, dx: x - box.x, dy: y - (box.y + box.height / 2), anchor, from: y, x, y, at: null, owed: 0, scrollers: null, scrolling: null };
        return false;
      }
      const current = drag;
      if (!current || current.which !== which) return false;
      current.x = x;
      current.y = y;
      if (phase === "end") drag = null;
      else if (!edgeFrame) edgeFrame = requestAnimationFrame(markAtEdge);
      return markTo(current, targetIn(current, current.scrolling && boxOf(current.scrolling))) > 0;
    },
    dropHandle: () => { drag = null; },
    edit: (action) => {
      const active = deepActive();
      const collapseToFocus = () => {
        if (textControl(active)) {
          const focus = active.selectionDirection === "backward" ? active.selectionStart : active.selectionEnd;
          if (focus !== null) try { active.setSelectionRange(focus, focus); } catch {}
          return;
        }
        const marks = marked();
        if (marks && marks.focus.node) getSelection().collapse(marks.focus.node, marks.focus.offset);
      };
      if (action === "clearSelection") { drag = null; collapseToFocus(); return null; }
      const dispatchClipboard = (type, target, initialText) => {
        let clipboardData = null;
        try {
          clipboardData = new DataTransfer();
          if (initialText !== null) clipboardData.setData("text/plain", initialText);
        } catch {}
        let event;
        try {
          event = new ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true, clipboardData });
        } catch {
          event = new Event(type, { bubbles: true, cancelable: true, composed: true });
        }
        const notPrevented = target.dispatchEvent(event);
        return { prevented: !notPrevented, clipboardData: event.clipboardData || clipboardData };
      };
      if (action === "copy") {
        const current = deepActive();
        const inControl = textControl(current);
        const marks = inControl ? null : marked();
        const copySnap = inControl
          ? {
              kind: "control",
              control: current,
              value: current.value,
              start: current.selectionStart,
              end: current.selectionEnd,
            }
          : { kind: marks ? "range" : "none", active: current };
        const before = selectedText();
        const node = marks && marks.anchor.node;
        const target = inControl
          ? current
          : ((node && node.nodeType === 1 ? node : node && node.parentElement) || current || document.body || document.documentElement);
        if (!target) return null;
        const result = dispatchClipboard("copy", target, null);
        if (result.prevented) {
          const custom = result.clipboardData ? result.clipboardData.getData("text/plain") : "";
          return typeof custom === "string" && custom !== "" && custom.length <= MAX_CLIPBOARD ? custom : null;
        }
        if (before === "" || before.length > MAX_CLIPBOARD) return null;
        if (copySnap.kind === "control") {
          const c = copySnap.control;
          if (deepActive() !== c || !c.isConnected || c.value !== copySnap.value || c.selectionStart !== copySnap.start || c.selectionEnd !== copySnap.end) return null;
        } else if (copySnap.kind === "range") {
          const after = marked();
          if (!after || textControl(deepActive()) || !sameMarks(after, marks) || String(getSelection()) !== before) return null;
        } else {
          return null;
        }
        return before;
      }
      const snap = captureEditableSnapshot(true);
      if (!snap) return null;
      if (snap.kind === "control" && snap.control.type === "password") return null;
      const before = selectedText();
      if (before === "") return null;
      const result = dispatchClipboard("cut", snap.target, null);
      if (result.prevented) {
        const custom = result.clipboardData ? result.clipboardData.getData("text/plain") : "";
        return typeof custom === "string" && custom !== "" && custom.length <= MAX_CLIPBOARD ? custom : null;
      }
      if (before.length > MAX_CLIPBOARD) return null;
      if (!matchesEditableSnapshot(snap)) return null;
      if (!document.execCommand("delete")) return null;
      if (snap.kind === "control") {
        const c = snap.control;
        if (c.value === snap.value && c.selectionStart === snap.start && c.selectionEnd === snap.end) return null;
      } else {
        const after = marked();
        if (after && !after.collapsed && selectedText() === before) return null;
      }
      return before;
    },
    paste: (text) => {
      if (typeof text !== "string" || text.length === 0 || text.length > MAX_CLIPBOARD) return "not-editable";
      const snap = captureEditableSnapshot(false);
      if (!snap) return "not-editable";
      let clipboardData = null;
      try {
        clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
      } catch {}
      let event;
      try {
        event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData });
      } catch {
        event = new Event("paste", { bubbles: true, cancelable: true, composed: true });
      }
      const notPrevented = snap.target.dispatchEvent(event);
      if (!notPrevented) return "handled";
      if (!matchesEditableSnapshot(snap)) return "not-editable";
      return document.execCommand("insertText", false, text) ? "insert" : "not-editable";
    },
  };
  post({ type: "ready" });
})();`;
}

const pointSchema = z.object({ x: z.number(), y: z.number() }).strict();

// `view`: an embed's report is in its own px, and says how the embed is shown.
const selectionSchema = z
  .object({
    start: browserFieldRectSchema,
    end: browserFieldRectSchema,
    editable: z.boolean(),
    view: frameViewSchema.optional(),
    cut: z
      .object({
        start: z.boolean(),
        end: z.boolean(),
        moving: z.enum(["start", "end"]).nullable(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .nullable();
type ToldSelection = z.infer<typeof selectionSchema>;
/** Both ends at their true places, even when a field, panel or frame clips one. */
type TouchSelectionRead =
  | (Omit<NonNullable<ToldSelection>, "view"> & { readonly frame?: FrameView })
  | null;

const reportSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }).strict(),
  z.object({ type: z.literal("contact") }).strict(),
  // The finger rests on what may be a closed component, or may end a double tap there.
  z.object({ type: z.literal("held") }).strict(),
  z.object({ type: z.literal("glide"), active: z.boolean() }).strict(),
  z
    .object({
      type: z.literal("menu"),
      id: z.number().int().positive(),
      target: z.enum(["link", "image", "text", "editable"]),
      href: z.string().max(MAX_URL_LENGTH).nullable(),
      linkText: z.string().max(MAX_LINK_TEXT_LENGTH).nullable(),
      src: z.string().max(MAX_URL_LENGTH).nullable(),
      rect: browserFieldRectSchema,
      view: frameViewSchema.optional(),
      // Where an embed's was pressed.
      at: pointSchema.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("selection"), selection: selectionSchema })
    .strict(),
  // `around`: in a document around the embed whose menu it is.
  z
    .object({
      type: z.literal("openMissed"),
      id: z.number().int().positive(),
      around: z.literal(true).optional(),
    })
    .strict(),
  // The focus left a document whose selection is watched.
  z.object({ type: z.literal("unfocused") }).strict(),
  // A watched embed is shown in another way, or no longer.
  z
    .object({
      type: z.literal("frameMoved"),
      frame: z.number().int().positive(),
      view: frameViewSchema.nullable(),
    })
    .strict(),
]);
type TouchReport = z.infer<typeof reportSchema>;

const prepareLongPressResultSchema = z.object({
  result: z.object({
    value: z
      .object({
        allowed: z.boolean(),
        clientX: z.number(),
        clientY: z.number(),
        /** The field under the finger had the focus before the press. */
        hadFocus: z.boolean(),
      })
      .strict(),
  }),
});

const objectResultSchema = z.object({
  result: z.object({ objectId: z.string() }),
});

type PreparedLongPress = z.infer<
  typeof prepareLongPressResultSchema
>["result"]["value"];

const booleanResultSchema = z.object({
  result: z.object({ value: z.boolean() }),
});

const pointResultSchema = z.object({
  result: z.object({ value: pointSchema.nullable() }),
});

const embeddedPointResultSchema = z.object({
  result: z.object({
    value: z.object({ ...pointSchema.shape, view: frameViewSchema }).strict(),
  }),
});

const viewResultSchema = z.object({
  result: z.object({ value: frameViewSchema.nullable() }),
});

const embedResultSchema = z.object({
  result: z.object({
    value: z
      .object({
        number: z.number().int().positive(),
        view: frameViewSchema.nullable(),
      })
      .strict(),
  }),
});

const nullResultSchema = z.object({
  result: z.object({ value: z.null() }),
});

const frameNodeSchema = z.object({ node: z.object({ frameId: z.string() }) });

const frameOwnerSchema = z.object({ backendNodeId: z.number().int() });

const resolvedNodeSchema = z.object({
  object: z.object({ objectId: z.string() }),
});

const worldSchema = z.object({ executionContextId: z.number().int() });

const selectionResultSchema = z.object({
  result: z.object({ value: selectionSchema }),
});

const textResultSchema = z.object({
  result: z.object({ value: z.string().nullable() }),
});

function clipboardOutcome(text: string | null): BrowserTouchMenuOutcome | null {
  return text === null ||
    text === "" ||
    text.length > BROWSER_CLIPBOARD_TEXT_MAX_LENGTH
    ? null
    : { kind: "clipboard", text };
}

/** The documents around an embed's, from the outside in, and its own. */
function documentsOf({
  document,
  within,
}: EmbedSpeaker): readonly TouchedDocument[] {
  return [...within.map((embed) => embed.document), document];
}

function zoomedView(view: FrameView | null, zoom: number): FrameView | null {
  return view && { ...view, scale: view.scale * zoom };
}

function isSameDocument(
  one: TouchedDocument | null,
  other: TouchedDocument | null,
): boolean {
  return (
    one !== null &&
    one.sessionId === other?.sessionId &&
    one.contextId === other?.contextId
  );
}

function safeGuestUrl(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  if (connectorGuestAction(raw, config) === "deny") return null;
  return guestVisibleUrl(raw, config);
}

/** Whether the finger's own times say it was held too briefly for a long press. */
function endedEarly(contact: TouchContact): boolean {
  return (
    contact.endMs !== null &&
    contact.endMs - contact.startMs < LONG_PRESS_DELAY_MS
  );
}

export class DesktopTouchGestures {
  private readonly port: DesktopTouchGesturesPort;
  private readonly sinks = new Set<DesktopTouchGesturesObserverSink>();
  private unlistenBinding: (() => void) | null = null;
  private unlistenRenewed: (() => void) | null = null;
  private unlistenDocumentsGone: (() => void) | null = null;
  private contextId: number | null = null;
  /** The closed components under a finger that rests are open to the script. */
  private closedRootsOpen: Promise<void> = Promise.resolve();
  /**
   * Whose glide reports count. The page glides on until the next one
   * commits, while everything asked of its world ends at the start.
   */
  private glideContextId: number | null = null;
  private scriptId: string | null = null;
  private installing: Promise<void> | null = null;
  private awaitingContact = false;
  private gliding = false;
  private selection: TouchSelectionRead = null;
  private menu: {
    readonly report: TouchMenuReport;
    readonly id: number;
  } | null = null;
  private handlesShown = false;
  private watching = false;
  private handleDrag: {
    readonly which: "start" | "end";
    readonly armEpoch: number;
    readonly viewportEpoch: number;
  } | null = null;
  private handleDropGeneration = 0;
  private documentGeneration = 0;
  /** Raised at hand-back: what was waiting to act on the page is void. */
  private resetGeneration = 0;
  private viewGeneration = 0;
  private selectionViewGeneration = 0;
  private opening: {
    readonly menuId: number;
    /** Whose menu it was; null for the page's own. */
    readonly speaker: EmbedSpeaker | null;
    aims: number;
    readonly stillValid: () => boolean;
  } | null = null;
  private lastSelectionAt: number | null = null;
  private selectionGeneration = 0;
  private owedTimerId = 0;
  private owedSelection: {
    readonly selection: TouchSelectionReport;
    readonly generation: number;
  } | null = null;
  private owedTimer: NodeJS.Timeout | null = null;
  /** The embedded pages of other processes that have the script. */
  private readonly embeds = new Set<string>();
  private landing: TouchLanding | null = null;
  /**
   * The embed whose menu was raised last: what the viewer sends of its menu and
   * its handles goes there. Null is the page's own document.
   */
  private speaker: EmbedSpeaker | null = null;
  private holdToken = 0;
  private contact: TouchContact | null = null;
  private activeHold: ActiveLongPressHold | null = null;
  private longPressConsumedHold = false;
  /** The scale of the page under the finger that made the long press. */
  private heldScale = 1;
  /** The finger that rested until a link's or picture's menu opened for it. */
  private menuContact: TouchContact | null = null;
  /** The finger that rested until its long press marked the text under it. */
  private textContact: TouchContact | null = null;
  private heldTextDrag: HeldTextDrag | null = null;
  /** Whether the long press was in a field that already had the focus. */
  private heldFocusedField = false;
  /** The finger that moved on: the page lost it and hears nothing more of it. */
  private takenContact: TouchContact | null = null;
  /** Whose step each input is: another finger can land before its turn comes. */
  private readonly contacts = new WeakMap<DesktopTouchInput, TouchContact>();
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(port: DesktopTouchGesturesPort) {
    this.port = port;
    this.unlistenBinding = port.onBindingCalled((params, sessionId) => {
      this.handleBindingCalled(params, sessionId);
    });
    this.unlistenDocumentsGone = port.onDocumentsGone(
      (sessionId, contextId) => {
        this.documentsGone(sessionId, contextId);
      },
    );
    this.unlistenRenewed = port.onRenewed((attached) => {
      this.resetAttachment();
      if (attached && this.sinks.size > 0) {
        void this.ensureInstalled();
      }
    });
  }

  subscribe(sink: DesktopTouchGesturesObserverSink): () => void {
    if (this.disposed) return () => undefined;
    this.sinks.add(sink);
    if (this.port.isReady()) {
      void this.ensureInstalled();
    }
    return () => {
      this.sinks.delete(sink);
      // Nobody is left to be shown the menu.
      if (this.sinks.size === 0) this.cancelLongPressHold();
    };
  }

  navigationStarted(): void {
    // While the page it drags in can still be told.
    this.dropHandleDrag();
    this.documentGeneration += 1;
    this.contextId = null;
    this.installing = null;
    this.cancelLongPressHold();
    this.contact = null;
    this.longPressConsumedHold = false;
    this.dismissMenu();
    this.endOpening();
    this.invalidatePendingSelection();
    this.hideHandles();
    this.leaveEmbed();
  }

  private leaveEmbed(): void {
    this.speaker = null;
    this.landing = null;
  }

  /** The page that could still glide is gone. */
  documentCommitted(): void {
    this.embeds.clear();
    this.glideContextId = null;
    this.setGliding(false);
  }

  navigationSettled(): void {
    if (!this.disposed && this.port.isReady() && this.contextId === null) {
      void this.ensureInstalled();
    }
  }

  reset(): void {
    this.resetGeneration += 1;
    // A menu the page still reports is for whoever had the tab.
    this.awaitingContact = true;
    this.cancelLongPressHold();
    this.contact = null;
    this.longPressConsumedHold = false;
    this.setGliding(false);
    this.dismissMenu();
    this.endOpening();
    this.dropHandleDrag();
    this.invalidatePendingSelection();
    this.hideHandles();
    this.leaveEmbed();
  }

  dispose(): void {
    if (this.disposed) return;
    this.dropHandleDrag();
    this.endOpening();
    this.disposed = true;
    this.cancelLongPressHold();
    this.clearOwedSelection();
    this.sinks.clear();
    this.unlistenBinding?.();
    this.unlistenBinding = null;
    this.unlistenRenewed?.();
    this.unlistenRenewed = null;
    this.unlistenDocumentsGone?.();
    this.unlistenDocumentsGone = null;
    if (this.scriptId !== null && this.port.isReady()) {
      const id = this.scriptId;
      this.scriptId = null;
      void this.port
        .sendCommand(
          "Page.removeScriptToEvaluateOnNewDocument",
          { identifier: id },
          undefined,
        )
        .catch(() => undefined);
    }
  }

  async ensureInstalled(): Promise<number | null> {
    if (this.disposed || !this.port.isReady()) return null;
    if (this.contextId !== null) return this.contextId;
    if (this.installing !== null) {
      await this.installing;
      return this.contextId;
    }
    const work = this.installWorld();
    this.installing = work;
    try {
      await work;
    } finally {
      if (this.installing === work) this.installing = null;
    }
    return this.contextId;
  }

  /**
   * A touch step on its way to the page, before anything waits on the page.
   * A busy page can answer later than the long press is due, so a finger that
   * lifted, moved away or was joined by another ends the hold here. One whose
   * long press has fired is left alone, unless it was too short to be one.
   */
  touchArrived(
    input: DesktopTouchInput,
    timestampSeconds: number | null,
  ): void {
    const atMs =
      timestampSeconds === null ? this.port.now() : timestampSeconds * 1_000;
    const pt =
      input.touchPoints.length === 1 ? input.touchPoints[0] : undefined;
    const hold = this.activeHold;
    if (input.type === "touchStart" && pt !== undefined) {
      if (hold !== null) this.cancelLongPressHold();
      this.contact = {
        tapFrame: undefined,
        start: input,
        startMs: atMs,
        startX: pt.x,
        startY: pt.y,
        travel: 0,
        endMs: null,
      };
      this.contacts.set(input, this.contact);
      return;
    }
    const contact = this.contact;
    if (contact === null) return;
    this.contacts.set(input, contact);
    if (input.type === "touchMove" && pt !== undefined) {
      contact.travel = Math.max(
        contact.travel,
        Math.hypot(pt.x - contact.startX, pt.y - contact.startY),
      );
      // Without a hold the page's scale is not known yet: arming one checks.
      if (
        hold === null ||
        contact.travel * hold.tileScale <= LONG_PRESS_SLOP_DIP
      ) {
        return;
      }
    }
    contact.endMs ??= atMs;
    if (hold !== null) this.cancelLongPressHold();
  }

  /** Called only for steps going to Chromium, before a lift can open a window. */
  takeFrameTap(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): (() => boolean) | undefined {
    const contact = this.contacts.get(input);
    if (
      contact === undefined ||
      contact !== this.contact ||
      plan.isPlain ||
      plan.sessionId === undefined
    )
      return undefined;
    if (
      input.type === "touchStart" &&
      plan.previousContactCount === 0 &&
      plan.nextContactCount === 1
    ) {
      contact.tapFrame = plan.sessionId;
      return undefined;
    }
    const first = contact.start.touchPoints[0];
    if (
      input.type === "touchMove" &&
      input.touchPoints.length === 1 &&
      input.touchPoints[0]?.id === first?.id
    )
      return undefined;
    const frame = contact.tapFrame;
    contact.tapFrame = undefined;
    const { recipient } = plan;
    if (
      recipient.kind === "oopif" &&
      input.type === "touchEnd" &&
      frame === plan.sessionId &&
      plan.previousContactCount === 1 &&
      plan.nextContactCount === 0 &&
      first !== undefined &&
      plan.numbers.has(first.id) &&
      endedEarly(contact) &&
      contact.travel * plan.pageScale <= LONG_PRESS_SLOP_DIP
    ) {
      // Hand-back and navigation retire the contact. The frame can also
      // disappear independently, even after its lift has answered.
      return () => this.contact === contact && recipient.session.isLive();
    }
    return undefined;
  }

  /** Whether the page has lost the finger of `input` to a menu. */
  hasTakenFinger(input: DesktopTouchInput): boolean {
    const { takenContact } = this;
    return takenContact !== null && this.contactOf(input) === takenContact;
  }

  /** Whether a finger that rested until its menu opened now moves on under it. */
  private leavesMenu(
    input: DesktopTouchInput,
    contact: TouchContact,
    timestampSeconds: number | null,
  ): boolean {
    const isOnText = contact === this.textContact;
    if (
      !this.longPressConsumedHold ||
      (contact !== this.menuContact && !isOnText)
    )
      return false;
    if (!this.cameLate(contact, timestampSeconds))
      return !isOnText || this.marksHeldText(input, contact);
    // As far as a finger on time can go before its hold is over.
    const slop = isOnText ? HELD_TEXT_SLOP_DIP : LONG_PRESS_SLOP_DIP;
    const point = input.touchPoints[0];
    if (
      point !== undefined &&
      Math.hypot(point.x - contact.startX, point.y - contact.startY) *
        this.heldScale >
        slop
    ) {
      if (!isOnText) this.dismissMenu();
      // The page has it to the end, with a lift that lets it glide on.
      this.longPressConsumedHold = false;
    }
    return false;
  }

  /**
   * `input`, or its finger where it landed: the page takes no step of a finger
   * whose late slip was too short to be more than a tremble. On a zoomed page
   * even one of 10 DIP scrolls, and what was held is not tapped any more.
   */
  private withoutLateTremble(
    input: DesktopTouchInput,
    contact: TouchContact | null,
    timestampSeconds: number | null,
  ): DesktopTouchInput {
    const point = input.touchPoints[0];
    return input.type === "touchMove" &&
      point !== undefined &&
      contact !== null &&
      (contact === this.menuContact || contact === this.textContact) &&
      this.longPressConsumedHold &&
      this.cameLate(contact, timestampSeconds)
      ? {
          type: "touchMove",
          touchPoints: [{ ...point, x: contact.startX, y: contact.startY }],
        }
      : input;
  }

  /**
   * Whether a step is, by the finger's own times, from before its long press
   * was due: it came late, and the long press was made without it.
   */
  private cameLate(
    contact: TouchContact,
    timestampSeconds: number | null,
  ): boolean {
    const atMs =
      timestampSeconds === null ? this.port.now() : timestampSeconds * 1_000;
    return atMs - contact.startMs < LONG_PRESS_DELAY_MS;
  }

  /**
   * The viewer hears of the marked text only after a trip to it and back, and
   * by then its finger can have moved on. From here the page stands still in
   * time, and the finger marks more of the text, as in a phone's own browser.
   * One that moves after the viewer heard of it never gets here: the viewer
   * takes it from the page and drags a handle with it.
   */
  private marksHeldText(
    input: DesktopTouchInput,
    contact: TouchContact,
  ): boolean {
    const point = input.touchPoints[0];
    if (input.touchPoints.length !== 1 || point === undefined) return false;
    const from = {
      x: contact.startX * this.heldScale,
      y: contact.startY * this.heldScale,
    };
    const to = { x: point.x * this.heldScale, y: point.y * this.heldScale };
    if (Math.hypot(to.x - from.x, to.y - from.y) <= HELD_TEXT_SLOP_DIP)
      return false;
    if (this.heldTextDrag?.contact === contact) {
      this.takenFingerMoved(input);
      return true;
    }
    const which = this.heldTextHandle(from, to);
    if (which === null) {
      this.textContact = null;
      return false;
    }
    const drag: HeldTextDrag = {
      contact,
      which,
      dropGeneration: this.handleDropGeneration,
      owed: to,
      last: to,
      lifted: false,
      isSending: true,
    };
    this.heldTextDrag = drag;
    // The viewer's menu is away while the finger marks.
    this.emitGesture({ kind: "touchContextMenu", menu: null });
    void this.run(async () => {
      if (this.isDragging(drag))
        await this.evaluateMoveHandle(which, "start", from.x, from.y);
    }).then(() => this.sendHeldText(drag));
    return true;
  }

  /** The end of the marked text that a finger drags on from where it was held. */
  private heldTextHandle(
    from: TilePoint,
    to: TilePoint,
  ): "start" | "end" | null {
    const { menu, selection } = this;
    if (menu === null || selection === null) return null;
    const { rect } = menu.report;
    // A page keeps an older selection: only the one under the landing counts.
    if (
      from.x < rect.x - HELD_TEXT_ROOM_DIP ||
      from.x > rect.x + rect.width + HELD_TEXT_ROOM_DIP ||
      from.y < rect.y - HELD_TEXT_ROOM_DIP ||
      from.y > rect.y + rect.height + HELD_TEXT_ROOM_DIP
    )
      return null;
    const right = to.x - from.x;
    const down = to.y - from.y;
    if (Math.abs(down) > Math.abs(right)) return down > 0 ? "end" : "start";
    // Right-to-left text ends on its left. So can a word broken over two rows,
    // but only right-to-left text starts at its box's right edge.
    const { start, end } = selection;
    const isBroken = end.y >= start.y + start.height / 2;
    const endsRight =
      end.x >= start.x || (isBroken && start.x < rect.x + rect.width - 1);
    return right > 0 === endsRight ? "end" : "start";
  }

  private isDragging(drag: HeldTextDrag): boolean {
    return (
      this.heldTextDrag === drag &&
      this.handleDropGeneration === drag.dropGeneration &&
      this.handlesShown &&
      !this.disposed
    );
  }

  /** One step at a time, each to where the finger is by then. */
  private async sendHeldText(drag: HeldTextDrag): Promise<void> {
    while (this.isDragging(drag) && drag.owed !== null) {
      const to = drag.owed;
      drag.owed = null;
      await this.run(async () => {
        if (this.isDragging(drag))
          await this.evaluateMoveHandle(drag.which, "move", to.x, to.y);
      });
    }
    drag.isSending = false;
    if (!drag.lifted || this.heldTextDrag !== drag) return;
    const isWhole = this.isDragging(drag);
    this.heldTextDrag = null;
    if (!isWhole) return;
    await this.run(() =>
      this.evaluateMoveHandle(drag.which, "end", drag.last.x, drag.last.y),
    );
    // On a slow page another finger can be marking by now.
    if (this.menu !== null && this.heldTextDrag === null)
      this.emitGesture({ kind: "touchContextMenu", menu: this.menu.report });
  }

  /** A step of a finger the page has lost. */
  takenFingerMoved(input: DesktopTouchInput): void {
    const drag = this.heldTextDrag;
    if (drag === null || this.contactOf(input) !== drag.contact) return;
    const point = input.touchPoints[0];
    if (input.type === "touchMove" && point !== undefined) {
      drag.last = { x: point.x * this.heldScale, y: point.y * this.heldScale };
      drag.owed = drag.last;
    } else drag.lifted = true;
    if (drag.isSending) return;
    drag.isSending = true;
    void this.sendHeldText(drag);
  }

  /** A finger taken before a reset stays taken until another one lands. */
  private contactOf(input: DesktopTouchInput): TouchContact | null {
    return this.contacts.get(input) ?? this.contact ?? this.takenContact;
  }

  /**
   * A touch step failed, maybe the one that takes the finger from the page: the
   * finger's next step takes it again, which does nothing once it is gone.
   */
  touchFailed(input: DesktopTouchInput): void {
    if (!this.hasTakenFinger(input)) return;
    this.takenContact = null;
    this.longPressConsumedHold = true;
  }

  async beforeTouchDispatch(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    timestampSeconds: number | null,
  ): Promise<{
    readonly effectiveInput: DesktopTouchInput;
    readonly consumedByLongPress: boolean;
  }> {
    if (input.type === "touchStart") this.takenContact = null;
    if (!this.port.isTouchApplied()) {
      this.cancelLongPressHold();
      this.longPressConsumedHold = false;
      return { effectiveInput: input, consumedByLongPress: false };
    }
    if (input.type === "touchStart") {
      const { sessionId } = plan;
      if (sessionId === undefined) {
        await this.ensureInstalled();
        this.setGliding(false);
      }
      if (plan.previousContactCount === 0) {
        this.awaitingContact = true;
        // The page's own guard ends by itself at the next finger.
        if ((this.opening?.speaker ?? null) !== null) this.endOpening();
        const [at] = input.touchPoints;
        this.landing =
          at === undefined
            ? null
            : {
                plan,
                at,
                heard: Promise.withResolvers(),
                document: null,
                within: null,
              };
        this.dismissMenu();
        this.longPressConsumedHold = false;
      }
      if (plan.nextContactCount >= 2) {
        this.cancelLongPressHold();
        // It is a pinch now, which needs its last lift.
        this.longPressConsumedHold = false;
      }
      return { effectiveInput: input, consumedByLongPress: false };
    }
    const isLastLift = input.type === "touchEnd" && plan.nextContactCount === 0;
    // As on a phone, the page stands still under the menu of a link or picture.
    const contact = this.contactOf(input);
    const leavesMenu =
      input.type === "touchMove" &&
      contact !== null &&
      this.leavesMenu(input, contact, timestampSeconds);
    // Without a menu there is none that a finger in an embed could leave: it
    // scrolls on, and glides from its own lift.
    if (
      input.type === "touchMove" &&
      contact !== null &&
      contact.travel * this.heldScale > LONG_PRESS_SLOP_DIP &&
      this.menu === null &&
      !this.isOwnPage(this.landing?.document ?? null)
    )
      this.longPressConsumedHold = false;
    // A tap, though its lift came after the menu.
    if (
      this.longPressConsumedHold &&
      isLastLift &&
      contact !== null &&
      this.cameLate(contact, timestampSeconds)
    ) {
      this.dismissMenu();
      this.longPressConsumedHold = false;
    }
    if (this.longPressConsumedHold && (isLastLift || leavesMenu)) {
      this.cancelLongPressHold();
      this.longPressConsumedHold = false;
      this.takenContact = leavesMenu ? contact : null;
      if (isLastLift) this.takenFingerMoved(input);
      return {
        effectiveInput: { type: "touchCancel", touchPoints: [] },
        consumedByLongPress: true,
      };
    }
    return {
      effectiveInput: this.withoutLateTremble(input, contact, timestampSeconds),
      consumedByLongPress: false,
    };
  }

  /**
   * `issuedAt` is the input reset count `input` was issued under. A long
   * press keeps it for its context click, so a reset since the finger went
   * down, even one during that touch's own send, refuses the click.
   */
  afterTouchDispatched(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    issuedAt: number,
  ): void {
    if (!this.port.isTouchApplied() || plan.isPlain) {
      this.cancelLongPressHold();
      return;
    }
    const scale =
      plan.pageScale > 0 && Number.isFinite(plan.pageScale)
        ? plan.pageScale
        : 1;
    if (
      input.type === "touchStart" &&
      plan.previousContactCount === 0 &&
      plan.nextContactCount === 1 &&
      input.touchPoints.length === 1
    ) {
      const pt = input.touchPoints[0];
      if (pt !== undefined) {
        this.armLongPressHold(
          input,
          pt.x * scale,
          pt.y * scale,
          scale,
          issuedAt,
        );
      }
      return;
    }
    if (plan.nextContactCount !== 1) {
      this.cancelLongPressHold();
      return;
    }
    if (
      input.type === "touchMove" &&
      this.activeHold !== null &&
      input.touchPoints.length === 1
    ) {
      const pt = input.touchPoints[0];
      if (pt !== undefined) {
        const tx = pt.x * scale;
        const ty = pt.y * scale;
        this.activeHold.lastTileX = tx;
        this.activeHold.lastTileY = ty;
        const dist = Math.hypot(
          tx - this.activeHold.startTileX,
          ty - this.activeHold.startTileY,
        );
        if (dist > LONG_PRESS_SLOP_DIP) {
          this.cancelLongPressHold();
        }
      }
    }
  }

  moveHandle(
    which: "start" | "end",
    phase: DesktopTouchHandlePhase,
    x: number,
    y: number,
    scope: DesktopTouchHandleScope,
  ): Promise<void> {
    const generation = this.handleDropGeneration;
    return this.run(async () => {
      if (this.disposed || this.handleDropGeneration !== generation) return;
      if (phase === "start") {
        this.handleDrag = null;
        if (!this.handlesShown) return;
        this.handleDrag = {
          which,
          armEpoch: scope.armEpoch,
          viewportEpoch: scope.viewportEpoch,
        };
        await this.evaluateMoveHandle(which, phase, x, y);
        return;
      }
      const current = this.handleDrag;
      if (
        current === null ||
        current.which !== which ||
        current.armEpoch !== scope.armEpoch ||
        current.viewportEpoch !== scope.viewportEpoch
      ) {
        return;
      }
      if (phase === "end") this.handleDrag = null;
      if (!this.handlesShown) {
        this.handleDrag = null;
        return;
      }
      await this.evaluateMoveHandle(which, phase, x, y);
    });
  }

  dropHandleDrag(): void {
    const isDragging = this.handleDrag !== null || this.heldTextDrag !== null;
    this.handleDrag = null;
    this.handleDropGeneration += 1;
    // The page would scroll on for a finger that rested at its edge.
    if (isDragging && this.contextId !== null)
      void this.evaluateIn(
        this.speaker?.document ?? {
          sessionId: undefined,
          contextId: this.contextId,
        },
        "globalThis.traycerTouchGesture?.dropHandle()",
        false,
      ).catch(() => undefined);
  }

  refreshSelection(): Promise<void> {
    this.invalidatePendingSelection();
    const viewGeneration = this.viewGeneration;
    return this.run(async () => {
      if (!this.handlesShown || this.viewGeneration !== viewGeneration) return;
      const selection = await this.evaluateReadSelection();
      if (
        this.disposed ||
        !this.handlesShown ||
        this.viewGeneration !== viewGeneration
      ) {
        return;
      }
      this.selectionViewGeneration = viewGeneration;
      if (selection === null) this.hideHandles();
      else this.pushSelection(selection);
    });
  }

  menuAction(
    action: BrowserTouchMenuAction,
    text: string | null,
    canExecute: () => boolean,
  ): Promise<BrowserTouchMenuOutcome | null> {
    const documentGeneration = this.documentGeneration;
    const stillValid = (): boolean =>
      !this.disposed &&
      this.port.isTouchApplied() &&
      this.documentGeneration === documentGeneration &&
      canExecute();
    return this.run(() => this.act(action, text, stillValid));
  }

  private async act(
    action: BrowserTouchMenuAction,
    text: string | null,
    stillValid: () => boolean,
  ): Promise<BrowserTouchMenuOutcome | null> {
    if (!stillValid()) return null;
    if (action === "clearSelection") {
      await this.clearSelection();
      return null;
    }
    const menu = this.menu;
    if (menu === null && !this.handlesShown) return null;
    const href = safeGuestUrl(menu?.report.href ?? null);
    const linkText = menu?.report.linkText ?? null;
    const src = safeGuestUrl(menu?.report.src ?? null);
    switch (action) {
      case "copy":
      case "cut": {
        const copied = await this.evaluateEdit(action);
        if (!stillValid()) return null;
        return clipboardOutcome(copied);
      }
      case "paste": {
        if (
          text === null ||
          text.length === 0 ||
          text.length > BROWSER_CLIPBOARD_TEXT_MAX_LENGTH ||
          !this.pasteAllowed()
        ) {
          return null;
        }
        await this.evaluatePaste(text);
        return null;
      }
      case "selectAll": {
        const viewGeneration = this.viewGeneration;
        const selection = await this.evaluateSelectAll();
        if (!stillValid() || this.viewGeneration !== viewGeneration) {
          return null;
        }
        this.selectionViewGeneration = viewGeneration;
        if (selection === null) {
          this.setSelection(null);
          this.hideHandles();
          return null;
        }
        this.showHandles();
        this.setSelection(selection);
        return null;
      }
      case "openLink": {
        if (menu === null || href === null) return null;
        if (this.menu === menu) this.menu = null;
        this.opening = {
          menuId: menu.id,
          speaker: this.speaker,
          aims: OPEN_LINK_AIMS,
          stillValid,
        };
        await this.aimOpenLink(menu.id);
        return null;
      }
      case "openInNewTab":
        return href === null ? null : { kind: "openTab", url: href };
      case "copyLinkAddress":
        return clipboardOutcome(href);
      case "copyLinkText":
        return clipboardOutcome(linkText);
      case "openImageInNewTab":
        return src === null ? null : { kind: "openTab", url: src };
      case "copyImageAddress":
        return clipboardOutcome(src);
    }
  }

  private pasteAllowed(): boolean {
    return (
      this.menu?.report.target === "editable" ||
      (this.handlesShown && this.selection?.editable === true)
    );
  }

  private async aimOpenLink(menuId: number): Promise<void> {
    const opening = this.opening;
    if (opening === null || opening.menuId !== menuId || opening.aims === 0) {
      return;
    }
    if (!opening.stillValid()) {
      this.endOpening();
      return;
    }
    opening.aims -= 1;
    const { speaker } = opening;
    const tap =
      speaker === null
        ? await this.ownLinkTap(menuId)
        : await this.embeddedLinkTap(speaker, menuId);
    if (tap === null || this.opening !== opening || !opening.stillValid()) {
      if (this.opening === opening) this.opening = null;
      if (tap !== null) await this.dropOpenGuard(menuId, speaker);
      return;
    }
    const { touchPoints, sessionId } = tap;
    const ts = this.port.now() / 1_000;
    try {
      await this.port.sendCommand(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints,
          timestamp: ts,
        },
        sessionId,
      );
      await this.port.sendCommand(
        "Input.dispatchTouchEvent",
        {
          type: "touchEnd",
          touchPoints: [],
          timestamp: ts + 0.02,
        },
        sessionId,
      );
    } catch {
      if (this.opening === opening) this.opening = null;
      await this.dropOpenGuard(menuId, speaker).catch(() => undefined);
    }
  }

  private async ownLinkTap(menuId: number): Promise<LinkTap | null> {
    const point = await this.evaluateOpenLinkPoint(menuId);
    if (point === null) return null;
    const pageScale = await this.port.readPageScale();
    return this.tapOnPage(point, pageScale);
  }

  private tapOnPage(point: TilePoint, pageScale: number): LinkTap {
    return {
      touchPoints: mapTouchPointsForDispatch(
        [{ id: 0, x: point.x, y: point.y }],
        null,
        pageScale,
        this.port.readDensityScale(),
      ),
      sessionId: undefined,
    };
  }

  /**
   * Where a tap lands on that link in an embed now. Every document around it
   * has to show the embed there, which is asked last: a tap sent to another
   * process's page goes past what the page around it shows on top.
   */
  private async embeddedLinkTap(
    speaker: EmbedSpeaker,
    menuId: number,
  ): Promise<LinkTap | null> {
    const { landing } = this;
    const { document } = speaker;
    const pageScale = await this.port.readPageScale();
    for (let attempt = 0; attempt < EMBEDDED_LINK_TRIES; attempt += 1) {
      if (attempt > 1) await this.shownAsScrolled(speaker);
      const answer = embeddedPointResultSchema.safeParse(
        await this.evaluateIn(
          document,
          `globalThis.traycerTouchGesture?.embeddedLinkPoint(${menuId}, ${attempt === 1}) ?? null`,
          false,
        ),
      );
      if (!answer.success || attempt === 1) continue;
      await this.readViews(speaker);
      const { view: own, ...point } = answer.data.result.value;
      const views = speaker.within.map(({ view }) => view);
      const view = viewThrough([...views, own]);
      if (view === null) continue;
      const tile = outOfFrame(view, point);
      if (!(await this.facesEmbeds(speaker, tile, menuId))) continue;
      // A finger that landed meanwhile has its own click to keep.
      if (this.landing !== landing) break;
      if (document.sessionId === undefined)
        return this.tapOnPage(
          { x: tile.x / view.zoom, y: tile.y / view.zoom },
          pageScale,
        );
      // From here to the outermost page of its own process.
      const inProcess = viewThrough([
        ...views.filter(
          (_view, index) =>
            speaker.within[index]?.document.sessionId === document.sessionId,
        ),
        own,
      ]);
      if (inProcess === null) continue;
      const local = { id: 0, ...outOfFrame(inProcess, point) };
      return {
        touchPoints: mapTouchPointsForDispatch([local], [local], pageScale, 1),
        sessionId: document.sessionId,
      };
    }
    await this.dropOpenGuard(menuId, speaker);
    return null;
  }

  /** Whether a tap at `tile` goes through every embed down to `speaker`. */
  private async facesEmbeds(
    { within }: EmbedSpeaker,
    tile: TilePoint,
    menuId: number,
  ): Promise<boolean> {
    let at = tile;
    for (const { document, number, view } of within) {
      const faces = booleanResultSchema.safeParse(
        await this.evaluateIn(
          document,
          `globalThis.traycerTouchGesture?.facesEmbed(${number}, ${at.x}, ${at.y}, ${menuId}) ?? false`,
          false,
        ),
      );
      if (view === null || !faces.success || !faces.data.result.value)
        return false;
      at = intoFrame(view, at);
    }
    return true;
  }

  /**
   * Settles once `speaker` and the documents around it are drawn where they
   * have scrolled to, from the outside in.
   */
  private async shownAsScrolled(speaker: EmbedSpeaker): Promise<void> {
    for (const { contextId, sessionId } of documentsOf(speaker))
      await this.port
        .sendCommand(
          "Runtime.evaluate",
          {
            contextId,
            expression: `new Promise((done) => { setTimeout(done, ${SCROLLED_INTO_VIEW_MS}, 0); requestAnimationFrame(() => requestAnimationFrame(() => done(0))); })`,
            awaitPromise: true,
          },
          sessionId,
        )
        .catch(() => null);
  }

  /** No tap follows, and the page would take the next one for it. */
  private async dropOpenGuard(
    menuId: number,
    speaker: EmbedSpeaker | null,
  ): Promise<void> {
    const expression = `globalThis.traycerTouchGesture?.dropOpenGuard(${menuId})`;
    if (speaker === null) await this.evaluateInPage(expression, false);
    else
      await Promise.all(
        documentsOf(speaker).map((document) =>
          this.evaluateIn(document, expression, false),
        ),
      );
  }

  /**
   * No click of "Open" is awaited any more. The documents around an embed
   * would take a person's next one for it.
   */
  private endOpening(): void {
    const { opening } = this;
    this.opening = null;
    if (opening !== null && opening.speaker !== null)
      void this.dropOpenGuard(opening.menuId, opening.speaker).catch(
        () => undefined,
      );
  }

  private armLongPressHold(
    start: DesktopTouchInput,
    tileX: number,
    tileY: number,
    tileScale: number,
    issuedAt: number,
  ): void {
    this.cancelLongPressHold();
    if (this.sinks.size === 0) return;
    const { contact } = this;
    if (
      contact === null ||
      contact.start !== start ||
      contact.endMs !== null ||
      contact.travel * tileScale > LONG_PRESS_SLOP_DIP
    ) {
      return;
    }
    const token = (this.holdToken += 1);
    const hold: ActiveLongPressHold = {
      token,
      contact,
      issuedAt,
      tileScale,
      startTileX: tileX,
      startTileY: tileY,
      lastTileX: tileX,
      lastTileY: tileY,
      timer: null,
    };
    hold.timer = setTimeout(() => {
      hold.timer = null;
      void this.fireLongPressHold(hold);
    }, LONG_PRESS_DELAY_MS);
    this.activeHold = hold;
  }

  private cancelLongPressHold(): void {
    // A hold whose page is still being asked about the press is no longer
    // the active one; the token is what ends it.
    this.holdToken += 1;
    const hold = this.activeHold;
    this.activeHold = null;
    if (hold !== null && hold.timer !== null) {
      clearTimeout(hold.timer);
      hold.timer = null;
    }
  }

  private async fireLongPressHold(hold: ActiveLongPressHold): Promise<void> {
    if (
      this.disposed ||
      this.activeHold !== hold ||
      !this.port.isTouchApplied()
    ) {
      return;
    }
    this.activeHold = null;
    const { contact } = hold;
    await this.closedRootsOpen;
    const prepared = await this.prepareLongPress(hold);
    if (
      prepared === null ||
      !prepared.allowed ||
      endedEarly(contact) ||
      this.disposed ||
      this.holdToken !== hold.token ||
      !this.port.isTouchApplied()
    ) {
      return;
    }
    this.longPressConsumedHold = true;
    this.heldScale = hold.tileScale;
    this.heldFocusedField = prepared.hadFocus;
    // The click doesn't wait for it, only a menu that comes of it.
    const { landing } = this;
    if (landing !== null && !this.isOwnPage(landing.document))
      void this.embedsAround(landing);
    // The click can wait its turn among other input.
    const { resetGeneration, documentGeneration } = this;
    const refusal = (): string | null => {
      if (endedEarly(contact)) {
        // No menu opens, so the page gets this finger's own lift.
        if (this.contact === contact) this.longPressConsumedHold = false;
        return "The finger was not held long enough for a long press.";
      }
      return this.resetGeneration === resetGeneration &&
        this.documentGeneration === documentGeneration &&
        this.port.isTouchApplied()
        ? null
        : "The tab was handed back or left its page before the long press's click was sent.";
    };
    await this.port
      .triggerContextMenuClick(
        prepared.clientX,
        prepared.clientY,
        hold.issuedAt,
        refusal,
      )
      .catch(() => undefined);
  }

  private dismissMenu(): void {
    if (this.menu === null) return;
    this.menu = null;
    this.emitGesture({ kind: "touchContextMenu", menu: null });
  }

  private menuShown(menu: TouchMenuReport, id: number): void {
    if (this.disposed) return;
    const sanitized: TouchMenuReport = {
      ...menu,
      href: safeGuestUrl(menu.href),
      src: safeGuestUrl(menu.src),
    };
    this.menu = { report: sanitized, id };
    const { contact } = this;
    // A finger that already scrolls the page goes on doing so.
    if (
      this.longPressConsumedHold &&
      contact !== null &&
      contact.travel * this.heldScale <= LONG_PRESS_SLOP_DIP
    ) {
      if (menu.target === "link" || menu.target === "image")
        this.menuContact = contact;
      // In a field that has the focus, a phone moves the caret instead.
      // The viewer leaves one that went past its slop to the page.
      else if (
        contact.travel * this.heldScale <= HELD_TEXT_SLOP_DIP &&
        (menu.target === "text" || !this.heldFocusedField)
      )
        this.textContact = contact;
    }
    this.emitGesture({ kind: "touchContextMenu", menu: sanitized });
    if (sanitized.target !== "text" && sanitized.target !== "editable") return;
    this.showHandles();
    const current =
      this.selectionViewGeneration === this.viewGeneration
        ? this.selection
        : null;
    if (current !== null) this.pushSelection(current);
  }

  private async clearSelection(): Promise<void> {
    this.menu = null;
    this.setHandlesHidden();
    this.clearOwedSelection();
    try {
      await this.evaluateEdit("clearSelection");
    } finally {
      this.selection = null;
      this.sendSelection(null);
    }
  }

  private showHandles(): void {
    this.handlesShown = true;
    if (!this.watching) {
      this.watching = true;
      void this.sendWatch(true);
    }
  }

  private setHandlesHidden(): void {
    this.handlesShown = false;
    this.dropHandleDrag();
    if (this.watching) {
      this.watching = false;
      void this.sendWatch(false);
    }
  }

  private hideHandles(): void {
    if (!this.handlesShown) return;
    this.setHandlesHidden();
    this.clearOwedSelection();
    this.sendSelection(null);
  }

  private invalidatePendingSelection(): void {
    this.viewGeneration += 1;
    this.lastSelectionAt = null;
    this.clearOwedSelection();
  }

  private clearOwedSelection(): void {
    this.selectionGeneration += 1;
    this.owedTimerId += 1;
    if (this.owedTimer !== null) {
      clearTimeout(this.owedTimer);
      this.owedTimer = null;
    }
    this.owedSelection = null;
  }

  /**
   * The selection as the viewer is told it. As in Chrome Android, an end that
   * is scrolled out of its panel has no handle, and the bar stands at the
   * other end. A held handle stays: without it the viewer ends the drag.
   */
  private toldSelection(
    read: NonNullable<TouchSelectionRead>,
  ): NonNullable<TouchSelectionReport> {
    const { cut, frame, ...selection } = read;
    if (cut === undefined) return selection;
    const held = this.handleDrag?.which ?? null;
    const protectedEnd = (end: "start" | "end"): boolean =>
      held !== null && (held === end || cut.moving === end);
    const isHidden = (end: "start" | "end"): boolean =>
      cut[end] && !protectedEnd(end);
    const place = (which: "start" | "end"): typeof selection.start => {
      const box = selection[which];
      if (!protectedEnd(which) || !frame?.clip) return box;
      const { left, right, top, bottom } = frame.clip;
      return {
        ...box,
        x: Math.min(Math.max(box.x, left), right),
        y: Math.min(Math.max(box.y, top - box.height), bottom),
      };
    };
    const start = place("start");
    const end = place("end");
    const left = -BESIDE_PICTURE;
    const right = BESIDE_PICTURE;
    if (isHidden("start") && isHidden("end"))
      return {
        ...selection,
        start: { ...start, x: left },
        end: { ...end, x: right },
      };
    // The nearer side keeps the bar near the end that shows.
    const beside = (shown: typeof start): typeof start => ({
      ...shown,
      x: shown.x < this.port.pictureWidth() / 2 ? left : right,
    });
    if (isHidden("start")) return { ...selection, start: beside(end), end };
    if (isHidden("end")) return { ...selection, start, end: beside(start) };
    return { ...selection, start, end };
  }

  /** Sends now when a frame has passed since the last, else once it has. */
  private pushSelection(read: NonNullable<TouchSelectionRead>): void {
    const selection = this.toldSelection(read);
    const last = this.lastSelectionAt;
    const now = this.port.now();
    if (last === null || now - last >= TOUCH_SELECTION_FRAME_MS) {
      this.clearOwedSelection();
      this.sendSelection(selection);
      return;
    }
    this.selectionGeneration += 1;
    const generation = this.selectionGeneration;
    this.owedSelection = { selection, generation };
    if (this.owedTimer !== null) return;
    const timerId = (this.owedTimerId += 1);
    this.owedTimer = setTimeout(
      () => {
        if (this.owedTimerId !== timerId) return;
        this.owedTimer = null;
        const owed = this.owedSelection;
        this.owedSelection = null;
        if (
          owed !== null &&
          owed.generation === this.selectionGeneration &&
          this.handlesShown &&
          !this.disposed
        ) {
          this.sendSelection(owed.selection);
        }
      },
      Math.max(1, last + TOUCH_SELECTION_FRAME_MS - now),
    );
  }

  private sendSelection(selection: TouchSelectionReport): void {
    if (this.disposed) return;
    this.lastSelectionAt = this.port.now();
    this.emitGesture({ kind: "touchSelection", selection });
  }

  private setSelection(selection: TouchSelectionRead): void {
    if (selection === null && this.selection === null) return;
    this.selection = selection;
    if (!this.handlesShown) return;
    if (selection === null) {
      this.hideHandles();
      return;
    }
    this.pushSelection(selection);
  }

  setGliding(active: boolean): void {
    if (this.gliding === active) return;
    this.gliding = active;
    for (const sink of this.sinks) sink.touchGlide(active);
  }

  private emitGesture(report: NativeCaptureTouchGestureReport): void {
    for (const sink of this.sinks) sink.touchGesture(report);
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** The debugger went away, and with it the page's script and binding. */
  resetAttachment(): void {
    this.documentGeneration += 1;
    this.contextId = null;
    this.glideContextId = null;
    this.scriptId = null;
    this.embeds.clear();
    this.installing = null;
    this.cancelLongPressHold();
    this.contact = null;
    this.longPressConsumedHold = false;
    this.setGliding(false);
    this.dismissMenu();
    this.opening = null;
    this.dropHandleDrag();
    this.invalidatePendingSelection();
    this.hideHandles();
    this.leaveEmbed();
  }

  private async sendWatch(on: boolean): Promise<void> {
    await Promise.all([
      this.evaluate(`globalThis.traycerTouchGesture?.watch(${on})`, false),
      ...(this.speaker?.within ?? []).map(({ document, number }) =>
        this.evaluateIn(
          document,
          `globalThis.traycerTouchGesture?.watchEmbed(${on ? number : null})`,
          false,
        ),
      ),
    ]);
  }

  private async sendCommandTo(
    { sessionId }: Pick<TouchedDocument, "sessionId">,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    return await this.port
      .sendCommand(method, params, sessionId)
      .catch(() => null);
  }

  private embedsAround(
    landing: TouchLanding,
  ): Promise<readonly ShownEmbed[] | null> {
    return (landing.within ??= this.findEmbedsAround(landing));
  }

  /**
   * The embeds of another origin around the document under the finger, from the
   * inside out. Its script reaches the documents of its own origin by itself.
   */
  private async findEmbedsAround({
    document,
    plan,
  }: TouchLanding): Promise<readonly ShownEmbed[] | null> {
    const within: ShownEmbed[] = [];
    const outerFrames = [...plan.outerFrames];
    let { rootFrameId } = plan;
    let inner = document;
    while (inner !== null && within.length < MAX_EMBED_DEPTH) {
      const { sessionId } = inner;
      const outermost = await this.evaluateObject(
        inner,
        "globalThis.traycerTouchGesture?.outermostElement()",
      );
      if (nullResultSchema.safeParse(outermost).success) return within;
      const element = objectResultSchema.safeParse(outermost);
      if (!element.success) return null;
      const frameId = await this.frameOf(inner, element.data.result.objectId);
      if (frameId === null) return null;
      let shown: ShownEmbed | null = null;
      if (frameId === rootFrameId) {
        const outer = outerFrames.shift();
        if (outer === undefined) return null;
        ({ rootFrameId } = outer);
        shown = await this.embedIn(
          outer.sessionId,
          outer.ownerNodeId,
          outer.sessionId === undefined ? this.port.embedZoom() : 1,
        );
      } else {
        const owner = frameOwnerSchema.safeParse(
          await this.sendCommandTo(inner, "DOM.getFrameOwner", { frameId }),
        );
        if (owner.success)
          shown = await this.embedIn(sessionId, owner.data.backendNodeId, 1);
      }
      if (shown === null) return null;
      within.unshift(shown);
      inner = shown.document;
    }
    return null;
  }

  /** The embed of that element, as the document it stands in shows it. */
  private async embedIn(
    sessionId: string | undefined,
    backendNodeId: number,
    zoom: number,
  ): Promise<ShownEmbed | null> {
    const session = { sessionId };
    if (sessionId !== undefined) this.installInEmbed(sessionId);
    const element = resolvedNodeSchema.safeParse(
      await this.sendCommandTo(session, "DOM.resolveNode", { backendNodeId }),
    );
    if (!element.success) return null;
    const { objectId } = element.data.object;
    const root = objectResultSchema.safeParse(
      await this.sendCommandTo(session, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration:
          "function () { return this.ownerDocument.documentElement; }",
      }),
    );
    this.release(session, objectId);
    if (!root.success) return null;
    const frameId = await this.frameOf(session, root.data.result.objectId);
    if (frameId === null) return null;
    const world = worldSchema.safeParse(
      await this.sendCommandTo(session, "Page.createIsolatedWorld", {
        frameId,
        worldName: TOUCH_GESTURE_WORLD,
      }),
    );
    if (!world.success) return null;
    const document = { sessionId, contextId: world.data.executionContextId };
    const own = resolvedNodeSchema.safeParse(
      await this.sendCommandTo(session, "DOM.resolveNode", {
        backendNodeId,
        executionContextId: document.contextId,
      }),
    );
    if (!own.success) return null;
    const embed = embedResultSchema.safeParse(
      await this.sendCommandTo(session, "Runtime.callFunctionOn", {
        objectId: own.data.object.objectId,
        functionDeclaration:
          "function () { return globalThis.traycerTouchGesture?.embedOf(this); }",
        returnByValue: true,
      }),
    );
    this.release(session, own.data.object.objectId);
    if (!embed.success) return null;
    const { number, view } = embed.data.result.value;
    return { document, number, zoom, view: zoomedView(view, zoom) };
  }

  /** The frame of a document, by its root element, which is let go. */
  private async frameOf(
    session: Pick<TouchedDocument, "sessionId">,
    objectId: string,
  ): Promise<string | null> {
    const described = frameNodeSchema.safeParse(
      await this.sendCommandTo(session, "DOM.describeNode", { objectId }),
    );
    this.release(session, objectId);
    return described.success ? described.data.node.frameId : null;
  }

  private release(
    session: Pick<TouchedDocument, "sessionId">,
    objectId: string,
  ): void {
    void this.sendCommandTo(session, "Runtime.releaseObject", { objectId });
  }

  private evaluateObject(
    { contextId, sessionId }: TouchedDocument,
    expression: string,
  ): Promise<unknown> {
    return this.sendCommandTo({ sessionId }, "Runtime.evaluate", {
      contextId,
      expression,
    });
  }

  private embedTold(document: TouchedDocument, report: TouchReport): void {
    const { landing } = this;
    switch (report.type) {
      case "held":
        this.closedRootsOpen = this.openClosedRoots(document);
        return;
      case "menu": {
        if (landing === null || !isSameDocument(document, landing.document))
          return;
        const toldAt = this.port.now();
        // A lift ends nothing: the tab's own menu can come after it as well.
        // Another finger, another page and a hand-back put another landing here.
        void this.embedsAround(landing).then((within) => {
          if (
            within !== null &&
            !this.disposed &&
            this.landing === landing &&
            this.port.now() - toldAt <= EMBED_PLACE_MS
          )
            this.embedMenuShown(landing, document, within, report);
        });
        return;
      }
      case "selection": {
        const tell = (): void => {
          const { speaker } = this;
          if (speaker === null || !isSameDocument(document, speaker.document))
            return;
          this.selectionViewGeneration = this.viewGeneration;
          this.setSelection(this.selectionOf(speaker, report.selection));
        };
        // Not before the menu it came with.
        const within = landing?.within ?? null;
        if (within === null) tell();
        else void within.then(tell);
        return;
      }
      default:
        return;
    }
  }

  /** Shows an embed's menu where the page shows the embed, if that is known. */
  private embedMenuShown(
    { at: finger }: TouchLanding,
    document: TouchedDocument,
    within: readonly ShownEmbed[],
    {
      type: _type,
      id,
      view: own,
      at,
      ...menu
    }: Extract<TouchReport, { readonly type: "menu" }>,
  ): void {
    const view = viewThrough([
      ...within.map((embed) => embed.view),
      own ?? null,
    ]);
    if (view === null || at === undefined) return;
    const held = outOfFrame(view, at);
    const { contact } = this;
    if (
      Math.hypot(held.x - finger.x * view.zoom, held.y - finger.y * view.zoom) >
        HELD_PLACE_DIP ||
      // It scrolls the embed already.
      (contact !== null && contact.travel * view.zoom > LONG_PRESS_SLOP_DIP)
    )
      return;
    this.speakFrom({ document, within, told: null });
    this.menuShown({ ...menu, rect: boxOutOfFrame(view, menu.rect) }, id);
  }

  /** From here on `next` gets what the viewer sends; the last one's handles go. */
  private speakFrom(next: EmbedSpeaker | null): void {
    const { speaker } = this;
    if (
      speaker === null
        ? next === null
        : isSameDocument(speaker.document, next?.document ?? null)
    ) {
      if (speaker !== null && next !== null) speaker.within = next.within;
      return;
    }
    this.hideHandles();
    this.speaker = next;
    this.selection = null;
  }

  private documentsGone(
    sessionId: string | undefined,
    contextId: number | null,
  ): void {
    const isGone = (document: TouchedDocument | null): boolean =>
      document !== null &&
      document.sessionId === sessionId &&
      (contextId === null || document.contextId === contextId);
    if (isGone(this.landing?.document ?? null)) this.landing = null;
    const { speaker } = this;
    const opened = this.opening?.speaker ?? null;
    if (opened !== null && documentsOf(opened).some(isGone)) this.endOpening();
    if (speaker === null || !documentsOf(speaker).some(isGone)) return;
    this.dismissMenu();
    this.hideHandles();
    this.speaker = null;
    this.selection = null;
  }

  /**
   * The document with the selection lost the focus. A finger that landed in
   * another one took it, as a tap elsewhere ends a selection on a phone;
   * anything else that takes it, such as a player that starts, ends nothing.
   */
  private focusLeft(document: TouchedDocument): void {
    const { landing } = this;
    void landing?.heard.promise.then(() => {
      const { contact } = this;
      if (
        this.landing !== landing ||
        isSameDocument(document, landing.document) ||
        !this.handlesShown ||
        !(this.speaker === null
          ? this.isOwnPage(document)
          : isSameDocument(document, this.speaker.document)) ||
        (contact !== null && contact.travel > LONG_PRESS_SLOP_DIP)
      )
        return;
      void this.evaluateIn(
        document,
        'globalThis.traycerTouchGesture?.edit("clearSelection")',
        false,
      );
      this.setSelection(null);
      this.hideHandles();
    });
  }

  private embedMoved(
    document: TouchedDocument,
    number: number,
    view: FrameView | null,
  ): void {
    const { speaker } = this;
    const embed = speaker?.within.find(
      (shown) =>
        shown.number === number && isSameDocument(shown.document, document),
    );
    if (speaker === null || embed === undefined) return;
    embed.view = zoomedView(view, embed.zoom);
    this.setSelection(this.selectionOf(speaker, speaker.told));
  }

  private viewOf(
    { within }: EmbedSpeaker,
    told: ToldSelection,
  ): FrameView | null {
    return viewThrough([
      ...within.map((embed) => embed.view),
      told?.view ?? null,
    ]);
  }

  /** Notes what `speaker` told of its selection, and answers it in the tile's px. */
  private selectionOf(
    speaker: EmbedSpeaker | null,
    told: ToldSelection,
  ): TouchSelectionRead {
    if (speaker !== null) speaker.told = told;
    if (told === null) return null;
    const { view: _view, ...selection } = told;
    if (speaker === null) return selection;
    const view = this.viewOf(speaker, told);
    if (view === null) return null;
    const { editable, cut } = selection;
    const start = wholeBoxOutOfFrame(view, selection.start);
    const end = wholeBoxOutOfFrame(view, selection.end);
    const isStartCut = cut?.start === true || isCutByFrame(view, start);
    const isEndCut = cut?.end === true || isCutByFrame(view, end);
    // Even within the one-pixel tolerance, a drag needs the exact frame
    // edge. The viewer drops a handle as soon as it leaves the picture.
    return {
      start,
      end,
      editable,
      frame: view,
      cut: { start: isStartCut, end: isEndCut, moving: cut?.moving ?? null },
    };
  }

  /** Asks anew how the embeds around `speaker` are shown. */
  private async readViews(speaker: EmbedSpeaker | null): Promise<void> {
    await Promise.all(
      (speaker?.within ?? []).map(async (embed) => {
        const answer = viewResultSchema.safeParse(
          await this.evaluateIn(
            embed.document,
            `globalThis.traycerTouchGesture?.embedView(${embed.number}) ?? null`,
            false,
          ),
        );
        embed.view = answer.success
          ? zoomedView(answer.data.result.value, embed.zoom)
          : null;
      }),
    );
  }

  private isOwnPage(document: TouchedDocument | null): boolean {
    return (
      document !== null &&
      document.sessionId === undefined &&
      document.contextId === this.contextId
    );
  }

  /** Asks the document the finger landed in, once it has said so. */
  private async prepareLongPress(
    hold: ActiveLongPressHold,
  ): Promise<PreparedLongPress | null> {
    const { landing } = this;
    await landing?.heard.promise;
    for (;;) {
      const document = landing?.document ?? null;
      if (document === null || this.holdToken !== hold.token) return null;
      const prepared = await this.evaluatePrepareLongPress(document, hold);
      // Another one may have told of the finger since.
      if (prepared?.allowed === true || landing?.document === document)
        return prepared;
    }
  }

  private async evaluatePrepareLongPress(
    document: TouchedDocument,
    { lastTileX, lastTileY, tileScale }: ActiveLongPressHold,
  ): Promise<PreparedLongPress | null> {
    const raw = await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId: document.contextId,
          expression: `globalThis.traycerTouchGesture?.prepareLongPress(${lastTileX}, ${lastTileY}) ?? null`,
          returnByValue: true,
        },
        document.sessionId,
      )
      .catch(() => null);
    const parsed = prepareLongPressResultSchema.safeParse(raw);
    if (!parsed.success) return null;
    const { value } = parsed.data.result;
    return this.isOwnPage(document)
      ? value
      : {
          ...value,
          clientX: lastTileX / tileScale,
          clientY: lastTileY / tileScale,
        };
  }

  /** Opens the closed components under the finger to the page's script. */
  private async openClosedRoots({
    sessionId,
    contextId,
  }: TouchedDocument): Promise<void> {
    const send = (method: string, params: Record<string, unknown>) =>
      this.port.sendCommand(method, params, sessionId);
    const kept: string[] = [];
    try {
      for (;;) {
        const host = objectResultSchema.safeParse(
          await send("Runtime.evaluate", {
            contextId,
            expression: "globalThis.traycerTouchGesture?.closedHost() ?? null",
          }),
        );
        if (!host.success) return;
        const { objectId } = host.data.result;
        kept.push(objectId);
        const root = await resolveClosedRoot(send, objectId, contextId);
        if (root === null) continue;
        kept.push(root);
        await send("Runtime.callFunctionOn", {
          objectId: root,
          functionDeclaration:
            "function () { globalThis.traycerTouchGesture?.enterClosedRoot(this); }",
        });
      }
    } catch {
      // The page moved on: there is nothing left to open.
    } finally {
      for (const objectId of kept)
        void send("Runtime.releaseObject", { objectId }).catch(() => undefined);
    }
  }

  private async evaluateMoveHandle(
    which: "start" | "end",
    phase: DesktopTouchHandlePhase,
    x: number,
    y: number,
  ): Promise<boolean> {
    const { speaker } = this;
    // While it moves, the documents around an embed tell of each change.
    if (phase === "start") await this.readViews(speaker);
    const view = speaker && this.viewOf(speaker, speaker.told);
    if (speaker !== null && view === null) return false;
    const at = view === null ? { x, y } : intoFrame(view, { x, y });
    const raw = await this.evaluate(
      `globalThis.traycerTouchGesture?.moveHandle(${JSON.stringify(which)}, ${JSON.stringify(phase)}, ${at.x}, ${at.y}) ?? false`,
      false,
    );
    const parsed = booleanResultSchema.safeParse(raw);
    return parsed.success && parsed.data.result.value;
  }

  private async evaluateReadSelection(): Promise<TouchSelectionRead> {
    const { speaker } = this;
    const [raw] = await Promise.all([
      this.evaluate("globalThis.traycerTouchGesture?.read() ?? null", false),
      this.readViews(speaker),
    ]);
    if (this.speaker !== speaker) return this.selection;
    const parsed = selectionResultSchema.safeParse(raw);
    if (!parsed.success) return null;
    this.selection = this.selectionOf(speaker, parsed.data.result.value);
    return this.selection;
  }

  private async evaluateSelectAll(): Promise<TouchSelectionRead> {
    const { speaker } = this;
    const raw = await this.evaluate(
      "globalThis.traycerTouchGesture?.selectAll() ?? null",
      false,
    );
    const parsed = selectionResultSchema.safeParse(raw);
    return parsed.success
      ? this.selectionOf(speaker, parsed.data.result.value)
      : null;
  }

  private async evaluateOpenLinkPoint(
    menuId: number,
  ): Promise<{ readonly x: number; readonly y: number } | null> {
    const raw = await this.evaluateInPage(
      `globalThis.traycerTouchGesture?.openLinkPoint(${menuId}) ?? null`,
      false,
    );
    const parsed = pointResultSchema.safeParse(raw);
    return parsed.success ? parsed.data.result.value : null;
  }

  private async evaluateEdit(
    action: "copy" | "cut" | "clearSelection",
  ): Promise<string | null> {
    const raw = await this.evaluate(
      `globalThis.traycerTouchGesture?.edit(${JSON.stringify(action)}) ?? null`,
      action === "copy" || action === "cut",
    );
    const parsed = textResultSchema.safeParse(raw);
    return parsed.success ? parsed.data.result.value : null;
  }

  private async evaluatePaste(text: string): Promise<void> {
    await this.evaluate(
      `globalThis.traycerTouchGesture?.paste(${JSON.stringify(text)}) ?? "not-editable"`,
      true,
    );
  }

  /** Asks the document whose menu or selection the viewer has. */
  private evaluate(expression: string, userGesture: boolean): Promise<unknown> {
    const { speaker } = this;
    return speaker === null
      ? this.evaluateInPage(expression, userGesture)
      : this.evaluateIn(speaker.document, expression, userGesture);
  }

  private evaluateIn(
    document: TouchedDocument,
    expression: string,
    userGesture: boolean,
  ): Promise<unknown> {
    return this.sendCommandTo(document, "Runtime.evaluate", {
      contextId: document.contextId,
      expression,
      returnByValue: true,
      ...(userGesture ? { userGesture: true } : {}),
    });
  }

  private async evaluateInPage(
    expression: string,
    userGesture: boolean,
  ): Promise<unknown> {
    // An evaluation that waited for the install was asked for by a document
    // and a hold that may both be gone by the time the world is there.
    const documentGeneration = this.documentGeneration;
    const resetGeneration = this.resetGeneration;
    const contextId = await this.ensureInstalled();
    if (
      this.disposed ||
      contextId === null ||
      this.documentGeneration !== documentGeneration ||
      this.resetGeneration !== resetGeneration
    )
      return null;
    return await this.evaluateIn(
      { sessionId: undefined, contextId },
      expression,
      userGesture,
    );
  }

  private async installWorld(): Promise<void> {
    const documentGeneration = this.documentGeneration;
    if (this.disposed || !this.port.isReady()) return;
    await this.addBinding(undefined);
    if (this.scriptId === null) this.scriptId = await this.addScript(undefined);
    if (this.contextId !== null || this.disposed || !this.port.isReady())
      return;
    const tree = recordValue(
      await this.port
        .sendCommand("Page.getFrameTree", {}, undefined)
        .catch(() => null),
    );
    const frameId = recordValue(recordValue(tree?.["frameTree"])?.["frame"])?.[
      "id"
    ];
    if (typeof frameId !== "string") return;
    const world = recordValue(
      await this.port
        .sendCommand(
          "Page.createIsolatedWorld",
          {
            frameId,
            worldName: TOUCH_GESTURE_WORLD,
          },
          undefined,
        )
        .catch(() => null),
    );
    const executionContextId = world?.["executionContextId"];
    if (typeof executionContextId !== "number") return;
    await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId: executionContextId,
          expression: desktopTouchGestureSource(),
        },
        undefined,
      )
      .catch(() => undefined);
    // A navigation while this ran left the world it made behind; the new
    // document's own script reports its world.
    if (this.documentGeneration !== documentGeneration) return;
    this.adoptContext(executionContextId);
  }

  /**
   * Not waited for here: the finger is sent once the embed has answered what is
   * asked of it next, and it answers in order.
   */
  installInEmbed(sessionId: string): void {
    if (this.embeds.has(sessionId)) return;
    this.embeds.add(sessionId);
    void this.addBinding(sessionId);
    void this.addScript(sessionId).then((id) => {
      if (id === null) this.embeds.delete(sessionId);
    });
  }

  private async addBinding(sessionId: string | undefined): Promise<void> {
    await this.port
      .sendCommand(
        "Runtime.addBinding",
        {
          name: TOUCH_GESTURE_BINDING,
          executionContextName: TOUCH_GESTURE_WORLD,
        },
        sessionId,
      )
      .catch(() => undefined);
  }

  /** Adds the script to every frame of a process, and returns its name there. */
  private async addScript(
    sessionId: string | undefined,
  ): Promise<string | null> {
    const added = recordValue(
      await this.port
        .sendCommand(
          "Page.addScriptToEvaluateOnNewDocument",
          {
            source: desktopTouchGestureSource(),
            worldName: TOUCH_GESTURE_WORLD,
            runImmediately: true,
          },
          sessionId,
        )
        .catch(() => null),
    );
    const id = added?.["identifier"];
    return typeof id === "string" ? id : null;
  }

  private adoptContext(contextId: number): void {
    this.contextId = contextId;
    this.glideContextId = contextId;
    if (this.watching) void this.sendWatch(true);
  }

  private handleBindingCalled(
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): void {
    if (
      this.disposed ||
      params["name"] !== TOUCH_GESTURE_BINDING ||
      typeof params["executionContextId"] !== "number" ||
      typeof params["payload"] !== "string" ||
      params["payload"].length > 2 * MAX_URL_LENGTH + 8_192
    ) {
      return;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(params["payload"]);
    } catch {
      return;
    }
    const parsed = reportSchema.safeParse(decoded);
    if (!parsed.success) return;
    const executionContextId = params["executionContextId"];
    const document = { sessionId, contextId: executionContextId };
    const { landing, opening } = this;
    if (
      parsed.data.type === "contact" &&
      landing !== null &&
      landing.plan.sessionId === sessionId
    ) {
      if (!isSameDocument(landing.document, document)) landing.within = null;
      landing.document = document;
      landing.heard.resolve();
    }
    if (parsed.data.type === "frameMoved") {
      this.embedMoved(document, parsed.data.frame, parsed.data.view);
      return;
    }
    if (parsed.data.type === "unfocused") {
      this.focusLeft(document);
      return;
    }
    if (parsed.data.type === "openMissed") {
      const { id: missedId, around } = parsed.data;
      const speaker = opening?.speaker ?? null;
      if (
        speaker === null
          ? this.isOwnPage(document) && around !== true
          : around === true || isSameDocument(document, speaker.document)
      )
        void this.run(() => this.aimOpenLink(missedId));
      return;
    }
    if (sessionId !== undefined) {
      this.embedTold(document, parsed.data);
      return;
    }
    if (parsed.data.type === "ready") {
      this.adoptContext(executionContextId);
      return;
    }
    if (parsed.data.type === "glide") {
      if (executionContextId === this.glideContextId)
        this.setGliding(parsed.data.active);
      return;
    }
    if (executionContextId !== this.contextId) {
      this.embedTold(document, parsed.data);
      return;
    }
    if (parsed.data.type === "contact") {
      this.awaitingContact = false;
      this.dismissMenu();
      return;
    }
    if (parsed.data.type === "held") {
      this.closedRootsOpen = this.openClosedRoots(document);
      return;
    }
    if (parsed.data.type === "menu") {
      if (this.awaitingContact) return;
      const { type: _type, id, view: _view, at: _at, ...menu } = parsed.data;
      this.speakFrom(null);
      this.menuShown(menu, id);
      return;
    }
    if (this.speaker !== null) return;
    this.selectionViewGeneration = this.viewGeneration;
    this.setSelection(this.selectionOf(null, parsed.data.selection));
  }
}
