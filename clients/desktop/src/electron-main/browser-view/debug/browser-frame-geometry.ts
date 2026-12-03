import { GUEST_FRAME_WATCH_GLOBAL } from "../../../ipc-contracts/guest-frame-watch";
import type { BrowserViewCropRect } from "../browser-view-port";
import { FRAME_FENCE_SCRIPT } from "../frame-fence";
import {
  invalidCdpResponse,
  numberValue,
  requireRecord,
  requireString,
} from "../guards";
import type { ResolvedTargetRoute } from "./browser-frame-routes";

export interface CssRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A part of the tab's viewport, and how large the tab draws it. */
export interface ViewportRegion {
  /** In the tab viewport's device px, as Chromium draws it. */
  readonly rect: CssRect;
  readonly devicePixelsPerCssPixel: number;
}

/** Chromium's refusal of `DOM.getBoxModel` for a node with no box. */
const NO_BOX_MESSAGE = "Could not compute box model";

const INEXACT_FRAME_MESSAGE =
  "The frame cannot be measured exactly in the tab.";

/** The isolated world the laid-out reads run in, out of the page's reach. */
const WORLD_NAME = "traycer-frame-geometry";

/** Counts the object groups the reads hold nodes in, one per owner read. */
let objectGroups = 0;

/**
 * How far a drawn size may differ from its computed one and still be that
 * size untransformed: 1/64 of the owner's own CSS px. That covers computed
 * style's rounding of a size to six significant figures, under 0.005 px for a
 * box under 10,000 px. It is not Chromium's layout unit, which is 1/64 of a
 * device px.
 */
const COMPUTED_SIZE_ROUNDING = 1 / 64;

/**
 * An owner's CSS zoom, relative to its own frame's, the laid-out size in its
 * own CSS px of the box its computed `width` and `height` describe, before
 * zoom or transform, and whether that box is the border box.
 */
const READ_LAID_OUT_BOX = `function () {
  const style = getComputedStyle(this);
  return [
    this.currentCSSZoom,
    parseFloat(style.getPropertyValue("width")),
    parseFloat(style.getPropertyValue("height")),
    style.boxSizing === "border-box",
  ];
}`;

/** The reference boxes an `inset()` clip-path can name. */
const CLIP_BOXES = [
  "border-box",
  "padding-box",
  "content-box",
  "margin-box",
] as const;

/**
 * What can cut a frame owner's box short in its own document, read on the
 * owner in an isolated world. It answers `[descriptor, ...elements]`: the
 * descriptor is a {@link ClipDescriptor} as JSON, and each clip or slot it
 * names is the element at that index of the answer.
 *
 * It walks the owner's ancestors in the flat tree, as they are laid out: an
 * absolutely positioned or fixed box skips the ancestors that do not contain
 * it, whose overflow does not cut it, and a box in the top layer ends the
 * walk. A cut it cannot place exactly (a rounded or shaped one, a mask, a
 * reserved scrollbar gutter, a back face that may be hidden, or one past an
 * ancestor that may or may not contain the box) sets `inexact`. Overflow on
 * the root, and on a body Chromium hands it from, belongs to the viewport,
 * which {@link READ_SHOWN} cuts by. On the way it records each
 * {@link Step} that moves the owner, and each cut's depth among them.
 */
const READ_CLIPS = `function () {
  const XHTML = "http://www.w3.org/1999/xhtml";
  const BOX = "(${CLIP_BOXES.join("|")})";
  const elements = [];
  const out = { hidden: false, inexact: false, clips: [], slots: [], steps: [] };
  const answer = () => [JSON.stringify(out), ...elements];
  const fail = () => { out.inexact = true; return answer(); };
  const at = (element) => elements.push(element);
  const none = (value) => value === "none";
  const px = (value) => parseFloat(value);
  if (!this.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) {
    out.hidden = true;
    return answer();
  }
  const root = document.documentElement;
  const body = document.body;
  const rootStyle = getComputedStyle(root);
  const positioned = (s) => s.position === "absolute" || s.position === "fixed" ? s.position : null;
  const topLayer = (element) => element.matches(":modal, :popover-open, :fullscreen");
  const rounded = (s) => s.borderTopLeftRadius !== "0px" || s.borderTopRightRadius !== "0px" ||
    s.borderBottomRightRadius !== "0px" || s.borderBottomLeftRadius !== "0px";
  const paints = (s) => /\\b(paint|strict|content)\\b/.test(s.contain) || s.contentVisibility !== "visible";
  // Overflow and paint containment do not apply to an inline box that is not
  // atomic, nor to a table's rows, row groups and columns.
  const boxed = (s) => s.display !== "inline" &&
    !/^table-(row|row-group|header-group|footer-group|column|column-group)$/.test(s.display);
  const cuts = (s) => boxed(s) && (s.overflowX !== "visible" || s.overflowY !== "visible" || paints(s));
  const contained = (s) => !none(s.contain) || s.containerType !== "normal" || s.contentVisibility !== "visible";
  const masked = (s) => !none(s.maskImage) || !none(s.webkitMaskBoxImageSource) ||
    (positioned(s) !== null && s.clip !== "auto");
  const shapes = (s) => masked(s) || !none(s.clipPath);
  const containsFixed = (s, element) => !none(s.transform) || !none(s.translate) || !none(s.rotate) ||
    !none(s.scale) || !none(s.perspective) || !none(s.backdropFilter) || s.transformStyle === "preserve-3d" ||
    (!none(s.filter) && element !== root) || paints(s) || /\\blayout\\b/.test(s.contain) ||
    /\\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter)\\b/.test(s.willChange);
  const mayContain = (s) => s.containerType !== "normal" || !none(s.offsetPath) || s.willChange !== "auto";
  const sized = (s) => [s.boxSizing === "border-box", px(s.width), px(s.height)];
  // Element px to the document's client px.
  const zoomOf = (node) => (node.currentCSSZoom || 1) / (root.currentCSSZoom || 1);
  const words = (value) => value === "none" ? [] : value.split(" ");
  const pxOnly = (value) => /^-?[\\d.]+(e-?\\d+)?px$/.test(value) ? px(value) : NaN;
  // A box's transform as [a, b, c, d, e, f], as a 2D matrix() is written;
  // null for one that is not a 2D map.
  const affine = (s) => {
    let [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0];
    const written = /^matrix(3d)?\\((.*)\\)$/.exec(s.transform);
    if (s.transform !== "none") {
      if (written === null) return null;
      const v = written[2].split(",").map(Number);
      if (written[1] === undefined && v.length === 6) [a, b, c, d, e, f] = v;
      else if (v.length === 16 && [2, 3, 6, 7, 8, 9, 11, 14].every((i) => v[i] === 0) && v[10] === 1 && v[15] === 1) {
        [a, b, c, d, e, f] = [v[0], v[1], v[4], v[5], v[12], v[13]];
      } else return null;
    }
    const [sx = "1", sy = sx, sz = "1"] = words(s.scale);
    const [tx = "0px", ty = "0px", tz = "0px"] = words(s.translate);
    const turn = words(s.rotate);
    if (sz !== "1" || tz !== "0px" || turn.length > 1) return null;
    const degrees = turn.length === 0 ? 0 : /^-?[\\d.]+(e-?\\d+)?deg$/.test(turn[0]) ? px(turn[0]) : NaN;
    const quarter = ((degrees % 360) + 360) % 360;
    const [cos, sin] = quarter % 90 === 0 ? [[1, 0], [0, 1], [-1, 0], [0, -1]][quarter / 90]
      : [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const [x, y] = [px(sx), px(sy)];
    // rotate · scale · the transform list, and its translation after them.
    const map = [cos * x * a - sin * y * b, sin * x * a + cos * y * b, cos * x * c - sin * y * d, sin * x * c + cos * y * d,
      pxOnly(tx) + cos * x * e - sin * y * f, pxOnly(ty) + sin * x * e + cos * y * f];
    return map.every(Number.isFinite) ? map : null;
  };
  // What a box's own drawing does to the boxes it holds, recorded as a step:
  // a box Chromium draws from a whole device px of its own, or one moved
  // whole by a translation it does not round.
  const placeBox = (element, s, replaced) => {
    if (!replaced && s.display === "inline") return true;
    if (!none(s.offsetPath)) return false;
    const moved = !none(s.transform) || !none(s.translate) || !none(s.rotate) || !none(s.scale);
    const map = moved ? affine(s) : [1, 0, 0, 1, 0, 0];
    if (map === null) return false;
    const zoom = zoomOf(element);
    const [ox, oy, oz = "0px"] = moved ? s.transformOrigin.split(" ") : ["0px", "0px"];
    const origin = [pxOnly(ox) * zoom, pxOnly(oy) * zoom];
    if (!origin.every(Number.isFinite) || oz !== "0px") return false;
    const shift = [map[4] * zoom, map[5] * zoom];
    const linear = map[0] === 1 && map[1] === 0 && map[2] === 0 && map[3] === 1;
    if (!linear || (paints(s) && (replaced || boxed(s))) || /\\b(transform|translate|rotate|scale)\\b/.test(s.willChange)) {
      out.steps.push({ kind: "space", at: element === this ? null : at(element), linear: map.slice(0, 4), shift, origin });
    } else if (shift[0] !== 0 || shift[1] !== 0) {
      out.steps.push({ kind: "shift", x: shift[0], y: shift[1] });
    }
    return true;
  };
  // A scroll container moves what it holds by its scroll offset.
  const scrolls = (value) => value === "auto" || value === "scroll" || value === "hidden";
  const scrolled = (element) => {
    const zoom = zoomOf(element);
    out.steps.push({ kind: "scroll", x: element.scrollLeft * zoom, y: element.scrollTop * zoom });
  };
  const inset = (element, s) => {
    const shape = new RegExp("^(?:" + BOX + " )?inset\\\\(([^()]*)\\\\)(?: " + BOX + ")?$").exec(s.clipPath);
    if (s.display === "inline" || shape === null || shape[2].includes("round")) return false;
    const parts = shape[2].trim().split(/\\s+/);
    if (parts.length > 4 || !parts.every((part) => /^-?\\d+(\\.\\d+)?(px|%)$/.test(part))) return false;
    const [top, right = top, bottom = top, left = right] = parts;
    out.clips.push({ kind: "inset", at: at(element), depth: out.steps.length, box: shape[1] || shape[3] || "border-box",
      sized: sized(s), insets: [top, right, bottom, left].map((part) => [px(part), part.endsWith("%")]) });
    return true;
  };
  // Records an inset() clip-path as a cut; true for any shape no rectangle gives.
  const shaped = (element, s) => masked(s) || (!none(s.clipPath) && !inset(element, s));
  const parentOf = (node) => {
    if (node.assignedSlot !== null) return node.assignedSlot;
    const parent = node.parentNode;
    if (parent === null) return null;
    if (parent.nodeType === 11) return parent.host;
    if (parent.nodeType !== 1) return null;
    // A details element holds all but its summary in a slot of its own,
    // styled by ::details-content.
    if (parent.localName === "details" && node.localName !== "summary") {
      const slot = getComputedStyle(parent, "::details-content");
      if (cuts(slot) || shapes(slot) || rounded(slot)) out.inexact = true;
    }
    // A slot in a closed shadow tree is not visible here: the debugger is
    // asked whether one holds the node.
    if (parent.shadowRoot === null && (parent.localName.includes("-") ||
      /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(parent.localName))) {
      out.slots.push(at(node));
    }
    return parent;
  };
  const owner = getComputedStyle(this);
  if (rounded(owner) || shaped(this, owner) || owner.backfaceVisibility === "hidden") return fail();
  if (!placeBox(this, owner, true)) return fail();
  if (topLayer(this)) return answer();
  let escape = positioned(owner);
  let unsure = false;
  for (let node = parentOf(this); node !== null; node = parentOf(node)) {
    if (out.inexact || node.namespaceURI !== XHTML) return fail();
    const s = getComputedStyle(node);
    if (s.backfaceVisibility === "hidden") return fail();
    if (s.display === "contents") continue;
    const skipped = escape !== null && !containsFixed(s, node) && !(escape === "absolute" && s.position !== "static");
    // An ancestor that may contain the box makes every cut above it
    // unplaceable.
    if (skipped && mayContain(s)) unsure = true;
    if ((unsure && cuts(s)) || ((skipped || unsure) && shapes(s))) return fail();
    if (skipped) {
      // Nothing above a top-layer box lays it out.
      if (topLayer(node)) break;
      continue;
    }
    if (shaped(node, s)) return fail();
    const viewport = node === root || (node === body && node.parentNode === root &&
      !cuts(rootStyle) && !contained(rootStyle) && !contained(s));
    if (!viewport && boxed(s) && (scrolls(s.overflowX) || scrolls(s.overflowY))) scrolled(node);
    if (cuts(s)) {
      if (viewport ? paints(s) : rounded(s)) return fail();
      if (((s.overflowX === "clip" || s.overflowY === "clip" || paints(s)) && s.overflowClipMargin !== "0px") ||
        s.scrollbarGutter !== "auto") {
        return fail();
      }
      if (!viewport) {
        out.clips.push({ kind: "overflow", at: at(node), depth: out.steps.length, sized: sized(s),
          axes: [s.overflowX !== "visible" || paints(s), s.overflowY !== "visible" || paints(s)],
          padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(px) });
      }
    }
    if (!placeBox(node, s, false)) return fail();
    // The viewport scrolls everything its root does not hand to a fixed box.
    if (node === root) scrolled(document.scrollingElement || root);
    if (topLayer(node)) break;
    escape = positioned(s);
  }
  return answer();
}`;

/**
 * Where Chromium shows the owner within its own document, read on the owner
 * in an isolated world once the document next draws: an
 * `IntersectionObserver` with the document as its root. It answers
 * `[shown, intersectionRect, rootBounds, boundingClientRect]`, each rect as
 * `[x, y, width, height]` in the document's client px. Chromium cuts by every
 * clip there and by the document's scrollport, less its scrollbars, but takes
 * a rounded or shaped clip by its bounds.
 */
const READ_SHOWN = `function () {
  return new Promise((resolve) => {
    const observer = new IntersectionObserver((entries) => {
      observer.disconnect();
      const entry = entries[entries.length - 1];
      const rect = (r) => [r.x, r.y, r.width, r.height];
      resolve([entry.isIntersecting, rect(entry.intersectionRect), rect(entry.rootBounds),
        rect(entry.boundingClientRect)]);
    }, { root: document });
    observer.observe(this);
  });
}`;

/**
 * How long a watch may run before it can no longer vouch for its frame, in
 * ms: past every deadline of the reads it spans.
 */
export const WATCH_LIMIT_MS = 30_000;

/**
 * Watches what places a frame owner in its document, read on the owner in an
 * isolated world, from the call until `end()`. Each frame its document draws
 * is read once it is laid out, after every frame callback: the owner's client
 * rect, what {@link READ_CLIPS} reads and the client rect of each element it
 * names, the scroll offset of the owner and of each element it is in, and the
 * viewport. Where Chromium shows the owner in that frame, its box and the part
 * of it its document shows, is read as its `IntersectionObserver` computes it:
 * once the frame is painted, from where it is drawn, so after every script the
 * frame runs and with each box rounded as it is drawn. Any of them unlike its
 * first read, a scroll of the document or of an element the owner is in, an
 * animation that may move a box (anything but opacity and colours) running or
 * about to on any of those elements, or a view transition running on any of
 * them, the root included, is a move. `end()` answers whether none was seen.
 *
 * Scrolls are `scroll` and `scroll-end` events. Run `counted`, in the world
 * the guests' preloads run in, it reads the guest frame-watch preload's count,
 * whose listeners came before any page script's and so heard every one (a
 * document without it is a move). Otherwise it listens from the call on, after
 * the page's own listeners, which {@link refuseHiddenListeners} checks.
 */
const WATCH_OWNER = `function (counted) {
  const readClips = ${READ_CLIPS};
  const owner = this;
  const started = performance.now();
  const timing = new Set(["offset", "computedOffset", "easing", "composite"]);
  const paintOnly = (name) => timing.has(name) || name === "opacity" || /color$/i.test(name);
  const moves = (animation) => (animation.pending || animation.playState === "running") &&
    animation.effect !== null && animation.effect.getKeyframes().some((frame) => !Object.keys(frame).every(paintOnly));
  const parentOf = (node) => {
    if (node.assignedSlot) return node.assignedSlot;
    const parent = node.parentNode;
    if (parent === null) return null;
    return parent.nodeType === 11 ? parent.host : parent.nodeType === 1 ? parent : null;
  };
  const box = (r) => [r.x, r.y, r.width, r.height];
  const rect = (element) => box(element.getBoundingClientRect());
  const read = () => {
    const chain = [];
    for (let node = owner; node !== null; node = parentOf(node)) chain.push(node);
    // A view transition, of the document or scoped to an element, draws the
    // images of the elements in it where its own animations put them,
    // wherever layout has them.
    if (chain.some((node) => node.matches(":active-view-transition"))) return null;
    if (chain.some((node) => node.getAnimations().some(moves))) return null;
    const [clips, ...elements] = readClips.call(owner);
    const view = visualViewport;
    return JSON.stringify([clips, rect(owner), elements.map(rect), chain.map((node) => [node.scrollLeft, node.scrollTop]),
      [view.offsetLeft, view.offsetTop, view.scale, view.width, view.height, innerWidth, innerHeight, devicePixelRatio]]);
  };
  const first = read();
  let firstShown = null;
  const counts = counted ? (globalThis[${JSON.stringify(GUEST_FRAME_WATCH_GLOBAL)}] ?? null) : null;
  const since = counts === null ? 0 : counts.sequence();
  let moved = first === null || (counted && counts === null);
  let watching = true;
  // A scroll of the document or of an element the owner is in.
  const held = new Set([document]);
  for (let node = owner; node !== null; node = parentOf(node)) held.add(node);
  const listening = { capture: true, passive: true };
  const scrollTypes = counted ? [] : ["scroll", "scrollend"];
  const scrolled = (event) => {
    if (held.has(event.target)) moved = true;
    if (moved) stop();
  };
  for (const type of scrollTypes) addEventListener(type, scrolled, listening);
  const check = () => {
    if (!watching) return;
    if (performance.now() - started > ${String(WATCH_LIMIT_MS)}) moved = true;
    if (!moved && read() !== first) moved = true;
    if (moved) stop();
  };
  const compare = (entries) => {
    for (const entry of entries) {
      const seen = JSON.stringify([entry.isIntersecting, box(entry.boundingClientRect),
        box(entry.intersectionRect), box(entry.rootBounds)]);
      if (firstShown === null) firstShown = seen;
      else if (seen !== firstShown) moved = true;
    }
    if (moved) stop();
  };
  // A new observation reports in the next frame: once it is laid out, and
  // where it is drawn once it is painted.
  const laidOut = new ResizeObserver(check);
  const shown = new IntersectionObserver(compare, { root: document });
  const stop = () => {
    watching = false;
    for (const type of scrollTypes) removeEventListener(type, scrolled, listening);
    laidOut.disconnect();
    shown.disconnect();
  };
  const frame = () => {
    compare(shown.takeRecords());
    check();
    if (!watching) return;
    laidOut.unobserve(owner);
    laidOut.observe(owner);
    shown.unobserve(owner);
    shown.observe(owner);
    requestAnimationFrame(frame);
  };
  frame();
  return {
    end: () => {
      if (watching) compare(shown.takeRecords());
      check();
      if (counts !== null && !moved &&
        (!counts.alive() || [...held].some((target) => counts.scrolledSince(target, since)))) {
        moved = true;
      }
      stop();
      return !moved;
    },
  };
}`;

/**
 * How long Chromium may hold back a touch move it has queued for a document,
 * in ms (`kAsyncTouchMoveInterval`): each other event it queued is handed to
 * the document before the next frame's callbacks.
 */
const HELD_INPUT_MS = 200;

/**
 * Watches, passively, for input to a document that can scroll it or a
 * document holding it, from the call until `end(drawn)`, which answers
 * whether none came. A document that is `drawn` first waits for a frame past
 * {@link HELD_INPUT_MS}, so every input its renderer queued before the end
 * has reached the documents it is for. A watch that runs past
 * {@link WATCH_LIMIT_MS} answers that input may have come.
 *
 * Run `counted`, in the world the guests' preloads run in, it reads the guest
 * frame-watch preload's input count, whose listeners came before any page
 * script's and so heard every one (a document without it may have had input).
 * Otherwise it listens from the call on, after the page's own listeners,
 * which {@link refuseHiddenListeners} checks, and drops its listeners at the
 * end or the limit. `document.open()` drops every listener on the window, the
 * preload's too, so the end first sends one of them an event of a type no
 * page uses, and answers that input may have come unless it is heard.
 */
const WATCH_INPUT = `(counted) => {
  const counts = counted ? (globalThis[${JSON.stringify(GUEST_FRAME_WATCH_GLOBAL)}] ?? null) : null;
  const since = counts === null ? 0 : counts.inputs();
  const own = "traycer-input-watch-" + Math.random().toString(36).slice(2);
  const listening = { capture: true, passive: true };
  let touched = counted && counts === null;
  let heard = false;
  const touch = () => { touched = true; };
  const listeners = counted ? [] : [
    ...["wheel", "touchstart", "touchmove", "pointerdown", "keydown"].map((type) => [type, touch]),
    [own, () => { heard = true; }],
  ];
  const stop = () => {
    for (const [type, listener] of listeners) removeEventListener(type, listener, listening);
  };
  for (const [type, listener] of listeners) addEventListener(type, listener, listening);
  const expiry = setTimeout(() => { touched = true; stop(); }, ${String(WATCH_LIMIT_MS)});
  const finish = () => {
    clearTimeout(expiry);
    const still = counts === null
      ? (dispatchEvent(new Event(own)), heard)
      : counts.alive() && counts.inputs() === since;
    stop();
    return still && !touched;
  };
  return {
    end: (drawn) => {
      if (!drawn) return finish();
      const until = performance.now() + ${String(HELD_INPUT_MS)};
      return new Promise((resolve) => {
        const frame = (time) => (time >= until ? resolve(finish()) : requestAnimationFrame(frame));
        requestAnimationFrame(frame);
      });
    },
  };
}`;

const END_WATCH = `function (drawn) { return this.end(drawn); }`;

/**
 * Input the compositor scrolls on before the page has handled it. A key's
 * scroll waits for the page, so the watch's reads see it.
 */
const HIDDEN_INPUT_TYPES = new Set([
  "wheel",
  "touchstart",
  "touchmove",
  "pointerdown",
]);

/** A scroll, seen from a document that holds the frame. */
const HIDDEN_SCROLL_TYPES = new Set(["scroll", "scrollend"]);

const HIDDEN_SCROLL_MESSAGE =
  "The frame cannot be captured: a page holding it can keep its scrolls from the desktop.";

const HIDDEN_INPUT_MESSAGE =
  "The frame cannot be captured: a page in the cross-site frame that holds it can keep its input from the desktop.";

const UNWATCHED_FRAME_MESSAGE =
  "The frame cannot be captured: it is in a cross-site frame that holds another one.";

export interface FrameGeometryPort {
  /** The recorded parent, null for the tab's own frame; throws for a gone frame. */
  readonly parentOf: (frameId: string) => string | null;
  readonly resolve: (frameId: string) => Promise<ResolvedTargetRoute>;
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
  /** How many frames have been attached so far. */
  readonly framesAttached: () => number;
  /**
   * The parent of each frame attached since `framesAttached` answered
   * `count`, or null once too many have been for the routes to remember.
   */
  readonly parentsAttachedSince: (count: number) => readonly string[] | null;
  /** A document's main world in a session, null until one is reported. */
  readonly mainWorldOf: (
    frameId: string,
    sessionId: string | undefined,
  ) => number | null;
  /**
   * The world the guests' preloads ran in for a document, null for one they
   * are not known to have run in.
   */
  readonly preloadWorldOf: (
    frameId: string,
    sessionId: string | undefined,
  ) => number | null;
}

/**
 * Where a box Chromium reports in a frame's document shows in the tab
 * viewport's CSS px: at `(x + scale * x', y + scale * y')`.
 */
interface FrameUnits {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/**
 * Where Chromium draws a document's origin in the tab, in device px: `drawn`
 * where its layout puts it, `snapped` where Chromium draws it, and `linear`
 * how many device px it draws each of its own layout px at.
 */
interface DocumentSpace {
  readonly drawn: Point;
  readonly snapped: Point;
  readonly linear: Linear;
}

interface Placement {
  /**
   * Null when no exact map exists, as for a frame drawn transformed, and
   * unread for the frame measured and for one that does not show.
   */
  readonly units: FrameUnits | null;
  /** What of the frame shows, in the tab's device px; null for none. */
  readonly visible: CssRect | null;
  /** The frame's document. */
  readonly space: DocumentSpace;
  /** Layout px per client px of the frame's document. */
  readonly zoom: number;
}

/**
 * How far, in a document's reported px, Chromium's own placement of what
 * shows of an owner may be from the walk's and still be the same: a layout
 * unit, 1/64 px.
 */
const SHOWN_TOLERANCE = 1 / 64;

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface ClipDescriptor {
  /** The owner's document does not show it at all. */
  readonly hidden: boolean;
  /** Some cut cannot be placed exactly. */
  readonly inexact: boolean;
  readonly clips: readonly Clip[];
  /** Answer indices of nodes a closed shadow tree's slot may hold. */
  readonly slots: readonly number[];
  /** What moves the owner within its document, nearest first. */
  readonly steps: readonly Step[];
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** `[a, b, c, d]`: a point `(x, y)` goes to `(a x + c y, b x + d y)`. */
type Linear = readonly [number, number, number, number];

/**
 * One thing between a frame owner and its document's origin that moves it,
 * in the document's client px:
 * - `scroll`: a scroll container's offset, which Chromium draws rounded to a
 *   whole device px;
 * - `shift`: a translation, which it draws as it is;
 * - `space`: a box Chromium draws from the nearest whole device px to where
 *   it is laid out (a transform that is not a translation, paint
 *   containment, `will-change` of a transform), and everything in it from
 *   there. Its transform is `linear` about `origin`, then `shift`. `at` is
 *   its answer index, null for the owner.
 */
type Step =
  | {
      readonly kind: "scroll" | "shift";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly kind: "space";
      readonly at: number | null;
      readonly linear: Linear;
      readonly shift: Point;
      readonly origin: Point;
    };

/** `[border-box sizing, computed width, computed height]`, in its own px. */
type ComputedSize = readonly [boolean, number, number];

type Clip =
  | {
      readonly kind: "overflow";
      readonly at: number;
      /** The steps that move it are those from this index on. */
      readonly depth: number;
      readonly sized: ComputedSize;
      /** Whether it cuts across, and down. */
      readonly axes: readonly [boolean, boolean];
      /** Top, right, bottom, left, in its own px. */
      readonly padding: readonly [number, number, number, number];
    }
  | {
      readonly kind: "inset";
      readonly at: number;
      readonly depth: number;
      readonly sized: ComputedSize;
      readonly box: (typeof CLIP_BOXES)[number];
      /** Top, right, bottom, left: a length in its own px, or a percentage. */
      readonly insets: readonly (readonly [number, boolean])[];
    };

/** A frame owner as its parent frame's session reports it. */
interface OwnerBox {
  /** The owner's content box as drawn, in its frame's reported px. */
  readonly content: CssRect;
  /** Where the content box's own top-left is drawn. */
  readonly contentOrigin: Point;
  readonly border: UprightQuad;
  /** What its document cuts it with, and what moves it there. */
  readonly clips: readonly PlacedClip[];
  readonly steps: readonly DrawnStep[];
  readonly chromium: ChromiumShown;
  /** Null when not read: nothing is measured inside the frame. */
  readonly laidOut: {
    /** The owner's CSS zoom, which the frame it holds is drawn at too. */
    readonly zoom: number;
    /** Whether the drawn box is its laid-out box, zoomed and moved only. */
    readonly untransformed: boolean;
  } | null;
}

/**
 * Where a frame's content box shows in the tab: its owner element's box,
 * measured by the session that holds the parent frame, cut by what its own
 * document clips it with (see {@link READ_CLIPS}) and by that document's
 * scrollport, and clipped by the viewport and by every frame above it. At
 * each level, Chromium's own placement of what shows ({@link READ_SHOWN})
 * must agree with that cut. Chromium reports a box as drawn, with
 * every transform in its session applied, so it is exact while it is still an
 * upright rectangle. It reports the box in its own frame's px, which a CSS
 * zoom on that frame's owner scales; and in an out-of-process frame's session,
 * in that frame's own px, which are where it shows only while nothing but a
 * zoom or a move transforms that frame. The answer is where Chromium draws
 * that, in the tab's device px: each frame from a whole device px of its own
 * (see {@link snapContexts}). Null when none of the frame shows,
 * which includes an owner with no box at all (`display: none`) and one its
 * document does not show. Throws {@link INEXACT_FRAME_MESSAGE} when no exact
 * rectangle gives its place.
 */
export async function measureFrameInViewport(
  frameId: string,
  port: FrameGeometryPort,
): Promise<ViewportRegion | null> {
  const viewport = readViewport(port);
  const memo = <T>(
    read: (id: string) => Promise<T>,
  ): ((id: string) => Promise<T>) => {
    const reads = new Map<string, Promise<T>>();
    return (id) => {
      let value = reads.get(id);
      if (value === undefined) {
        value = read(id);
        reads.set(id, value);
      }
      return value;
    };
  };
  const resolve = memo(port.resolve);
  const place = memo(async (id: string): Promise<Placement> => {
    const parentFrameId = port.parentOf(id);
    if (parentFrameId === null) {
      const { rect, devicePixelsPerCssPixel } = await viewport;
      return {
        units: { x: 0, y: 0, scale: 1 },
        visible: scaleRect(rect, devicePixelsPerCssPixel),
        space: { drawn: ORIGIN, snapped: ORIGIN, linear: IDENTITY },
        zoom: devicePixelsPerCssPixel,
      };
    }
    const measured = id === frameId;
    // Every level of the walk is measured at once; each waits only for its
    // own reads.
    const [box, parent, route, { devicePixelsPerCssPixel }] = await Promise.all(
      [
        resolve(parentFrameId).then(({ sessionId }) =>
          measureOwnerBox(port, {
            frameId: id,
            parentFrameId,
            sessionId: sessionId ?? undefined,
            readLaidOut: !measured,
          }),
        ),
        place(parentFrameId),
        measured ? null : resolve(id),
        viewport,
      ],
    );
    const unshown = {
      units: null,
      visible: null,
      space: parent.space,
      zoom: 0,
    };
    if (box === null || parent.visible === null) return unshown;
    if (parent.units === null) throw new Error(INEXACT_FRAME_MESSAGE);
    const { x, y, scale } = parent.units;
    // From the session's reported px to the tab's device px.
    const device = (point: Point): Point => ({
      x: (x + scale * point.x) * devicePixelsPerCssPixel,
      y: (y + scale * point.y) * devicePixelsPerCssPixel,
    });
    const deviceEdges = (edges: Edges): Edges => {
      const corner = device({ x: edges.left, y: edges.top });
      const far = device({ x: edges.right, y: edges.bottom });
      return { left: corner.x, top: corner.y, right: far.x, bottom: far.y };
    };
    const shown = agreedShown(
      box.content,
      box.clips.map(({ edges }) => edges),
      box.border,
      box.chromium,
      isUpright(parent.space.linear),
    );
    if (shown === null) return unshown;
    const contexts = snapContexts(
      parent.space,
      box.steps.map((step) =>
        step.kind === "space" ? { ...step, drawn: device(step.drawn) } : step,
      ),
      parent.zoom,
    );
    const owner = contexts[0];
    if (owner === undefined) throw new Error(INEXACT_FRAME_MESSAGE);
    const frame = snappedFrame(
      owner,
      device(box.contentOrigin),
      scaleRect(box.content, scale * devicePixelsPerCssPixel),
    );
    const cuts = [
      ...box.clips,
      ...(shown.scrollport === null
        ? []
        : [{ edges: edgesOf(shown.scrollport), depth: box.steps.length }]),
    ].map(({ edges, depth }) => {
      const context = contexts[depth];
      if (context === undefined) throw invalidCdpResponse("depth");
      return snappedEdges(context, deviceEdges(edges));
    });
    const visible = cuts.reduce<CssRect | null>(
      (rect, edges) => (rect === null ? null : cutTo(rect, edges)),
      intersect(frame.rect, parent.visible),
    );
    const placed = {
      visible,
      space: frame.space,
      zoom: parent.zoom * (box.laidOut?.zoom ?? 1),
    };
    if (box.laidOut === null || route === null) {
      return { ...placed, units: null };
    }
    const { zoom, untransformed } = box.laidOut;
    if (route.childTargetId !== id) {
      return { ...placed, units: { x, y, scale: scale * zoom } };
    }
    // An out-of-process frame's session reports from its own origin, and its
    // own px are where it shows only while it is drawn upright.
    const origin = {
      x: x + scale * box.content.x,
      y: y + scale * box.content.y,
    };
    return {
      ...placed,
      units:
        untransformed && isUpright(owner.space.linear)
          ? { ...origin, scale: scale * zoom }
          : null,
    };
  });

  const [{ devicePixelsPerCssPixel }, { visible }] = await Promise.all([
    viewport,
    place(frameId),
  ]);
  return visible === null ? null : { rect: visible, devicePixelsPerCssPixel };
}

/**
 * The device-px rect of the copy a frame shows in, or null if it is off the
 * copy. Each edge is the nearest whole device px to where Chromium draws it.
 * An edge pixel is as the screen composites it, and can blend the frame with
 * what is beside it.
 */
export function frameRectInImage(
  frame: ViewportRegion,
  image: { readonly width: number; readonly height: number },
): BrowserViewCropRect | null {
  const left = Math.round(frame.rect.x);
  const top = Math.round(frame.rect.y);
  return intersect(
    {
      x: left,
      y: top,
      width: Math.round(frame.rect.x + frame.rect.width) - left,
      height: Math.round(frame.rect.y + frame.rect.height) - top,
    },
    { x: 0, y: 0, ...image },
  );
}

/**
 * Settles once every renderer a frame is drawn or measured in, its own, its
 * parent's and each one above, has drawn a frame that includes every change
 * made before the call, and every input it got before the call: each draws
 * on its own, so the tab's own fence does not wait for an out-of-process one.
 * Documents that share a session share a renderer, so the shallowest of each
 * is fenced.
 */
export async function settleFrameDocuments(
  frameId: string,
  port: FrameGeometryPort,
): Promise<void> {
  const documents: string[] = [];
  for (let id: string | null = frameId; id !== null; id = port.parentOf(id)) {
    documents.push(id);
  }
  const routes = await Promise.all(documents.map(port.resolve));
  // Deepest first, so each session keeps its shallowest document.
  const shallowest = new Map<string | undefined, string>(
    routes.map(({ sessionId }, index) => [
      sessionId ?? undefined,
      documents[index] ?? "",
    ]),
  );
  await Promise.all(
    [...shallowest].map(async ([sessionId, id]) => {
      const fenced = requireRecord(
        await port.send(
          "Runtime.evaluate",
          {
            expression: FRAME_FENCE_SCRIPT,
            contextId: await isolatedWorld(port, id, sessionId),
            awaitPromise: true,
            returnByValue: true,
          },
          sessionId,
        ),
        "Runtime.evaluate",
      );
      if (fenced.exceptionDetails !== undefined) {
        throw invalidCdpResponse("Runtime.evaluate.result");
      }
    }),
  );
}

/**
 * Whether a measure after the copy places the frame exactly where the one
 * before it did, at the same scale.
 */
export function sameRegion(
  before: ViewportRegion,
  after: ViewportRegion | null,
): boolean {
  return (
    after !== null &&
    before.devicePixelsPerCssPixel === after.devicePixelsPerCssPixel &&
    before.rect.x === after.rect.x &&
    before.rect.y === after.rect.y &&
    before.rect.width === after.rect.width &&
    before.rect.height === after.rect.height
  );
}

export interface FrameWatch {
  /** Stops the watch; answers whether nothing that places the frame changed. */
  readonly end: () => Promise<boolean>;
}

/**
 * Starts {@link WATCH_OWNER} on the frame's owner and on the owner of every
 * frame above it, each in the document that holds it, and
 * {@link WATCH_INPUT} in each document whose input the tab's own
 * `input-event` does not report (see {@link inputDocuments}).
 */
export async function watchFrameOwners(
  frameId: string,
  port: FrameGeometryPort,
): Promise<FrameWatch> {
  const owners: { frameId: string; parentFrameId: string }[] = [];
  let id = frameId;
  for (let parent = port.parentOf(id); parent !== null;) {
    owners.push({ frameId: id, parentFrameId: parent });
    id = parent;
    parent = port.parentOf(id);
  }
  const documents = owners.map(({ parentFrameId }) => parentFrameId);
  // The frame and the documents on its chain are drawn; any other one may
  // not be, and its renderer hands it input in the frames they draw.
  const drawn = new Set([frameId, ...documents]);
  // A frame attached to a listened document, even one gone by the end, may
  // have had input no listener heard; counted from before they are found.
  const attached = port.framesAttached();
  const listened = await inputDocuments(frameId, documents, port);
  const watches = await Promise.allSettled([
    ...owners.map((owner) => watchOwner(port, owner)),
    ...[...listened].map(([documentId, sessionId]) =>
      watchInput(port, documentId, sessionId, drawn.has(documentId)),
    ),
  ]);
  const started = watches.flatMap((watch) =>
    watch.status === "fulfilled" ? [watch.value] : [],
  );
  const failure = watches.find((watch) => watch.status === "rejected");
  if (failure !== undefined) {
    await Promise.all(started.map(({ end }) => end().catch(() => false)));
    throw failure.reason;
  }
  const endAll = (
    ends: readonly InPageEnd[],
  ): Promise<PromiseSettledResult<boolean>[]> =>
    Promise.allSettled(ends.map(({ end }) => end()));
  return {
    end: async () => {
      // A frame attached past the second fence had no input before it.
      const parents = port.parentsAttachedSince(attached);
      // Every watch ends, the drawn ones first: their last frame hands the
      // other documents in their renderer the input it queued for them.
      const ended = [
        ...(await endAll(started.filter((watch) => watch.drawn))),
        ...(await endAll(started.filter((watch) => !watch.drawn))),
      ];
      const failed = ended.find((watch) => watch.status === "rejected");
      if (failed !== undefined) throw failed.reason;
      if (
        parents === null ||
        parents.some((id) => listened.has(id)) ||
        !ended.every((watch) => watch.status === "fulfilled" && watch.value)
      ) {
        return false;
      }
      // A document that came in the meantime was not listened to.
      const now = await inputDocuments(frameId, documents, port).catch(
        () => null,
      );
      return now !== null && [...now.keys()].every((id) => listened.has(id));
    },
  };
}

/**
 * The documents whose input the desktop reads itself. Input the browser
 * routes to an out-of-process frame's widget raises no `input-event`, though
 * a scroll it bubbles into the tab's own widget does. So when a document on
 * the frame's chain is out of process, every document in its renderer, and in
 * the frame's own, is read: the input their widgets get reaches one of them.
 * A scroll bubbled between out-of-process widgets reaches no document as
 * input, so another out-of-process frame held by one of those documents
 * throws {@link UNWATCHED_FRAME_MESSAGE}. Chromium's frame tree leaves those
 * frames out, so they are found among the tab's frame targets by parent.
 * Each document comes with the session it is read in.
 */
async function inputDocuments(
  frameId: string,
  documents: readonly string[],
  port: FrameGeometryPort,
): Promise<Map<string, string>> {
  const ids = [frameId, ...documents];
  // Each out-of-process frame is the root of its own session's documents.
  const roots = new Map<string, string>();
  for (const id of ids) {
    const { childTargetId, sessionId } = await port.resolve(id);
    if (childTargetId === id && sessionId !== null) roots.set(sessionId, id);
  }
  const rooted = new Set(roots.values());
  if (!documents.some((id) => rooted.has(id))) return new Map();
  const targets = requireRecord(
    await port.send("Target.getTargets", {}, undefined),
    "Target.getTargets",
  ).targetInfos;
  if (!Array.isArray(targets)) throw invalidCdpResponse("targetInfos");
  const frames = targets.flatMap((target: unknown) => {
    const info = requireRecord(target, "targetInfos[]");
    return info.type === "iframe"
      ? [
          {
            id: requireString(info.targetId, "targetId"),
            parent: info.parentFrameId,
          },
        ]
      : [];
  });
  const remote = new Set(frames.map(({ id }) => id));
  // Each document in those renderers, with the session it is in.
  const local = new Map<string, string>();
  await Promise.all(
    [...roots].map(async ([sessionId, root]) => {
      const visit = (tree: unknown): void => {
        const node = requireRecord(tree, "frameTree");
        const id = requireString(
          requireRecord(node.frame, "frameTree.frame").id,
          "frameTree.frame.id",
        );
        if (id === root || !remote.has(id)) local.set(id, sessionId);
        const children = node.childFrames ?? [];
        if (!Array.isArray(children)) throw invalidCdpResponse("childFrames");
        children.forEach(visit);
      };
      visit(
        requireRecord(
          await port.send("Page.getFrameTree", {}, sessionId),
          "Page.getFrameTree",
        ).frameTree,
      );
    }),
  );
  const chain = new Set(ids);
  if (
    frames.some(
      ({ id, parent }) =>
        !chain.has(id) && typeof parent === "string" && local.has(parent),
    )
  ) {
    throw new Error(UNWATCHED_FRAME_MESSAGE);
  }
  return local;
}

/** A watch's end, and whether its document is drawn. */
interface InPageEnd {
  readonly end: () => Promise<boolean>;
  readonly drawn: boolean;
}

async function watchOwner(
  port: FrameGeometryPort,
  { frameId, parentFrameId }: { frameId: string; parentFrameId: string },
): Promise<InPageEnd> {
  const sessionId = (await port.resolve(parentFrameId)).sessionId ?? undefined;
  const [node, countedIn] = await Promise.all([
    port.send("DOM.getFrameOwner", { frameId }, sessionId),
    countingWorld(port, parentFrameId, sessionId),
  ]);
  const contextId =
    countedIn ?? (await isolatedWorld(port, parentFrameId, sessionId));
  const watch = new InPageWatch(port, sessionId);
  let started: InPageEnd;
  try {
    const ownerId = await resolveOwner(
      port,
      requireNumber(
        requireRecord(node, "DOM.getFrameOwner").backendNodeId,
        "backendNodeId",
      ),
      contextId,
      watch.objectGroup,
      sessionId,
    );
    started = watch.started(
      await watch.call("Runtime.callFunctionOn", {
        objectId: ownerId,
        functionDeclaration: WATCH_OWNER,
        arguments: [{ value: countedIn !== null }],
      }),
      true,
    );
  } catch (error) {
    watch.release();
    throw error;
  }
  if (countedIn !== null) return started;
  try {
    await refuseHiddenListeners(port, parentFrameId, sessionId, watch, {
      types: HIDDEN_SCROLL_TYPES,
      message: HIDDEN_SCROLL_MESSAGE,
    });
  } catch (error) {
    await started.end().catch(() => false);
    throw error;
  }
  return started;
}

async function watchInput(
  port: FrameGeometryPort,
  documentId: string,
  sessionId: string,
  drawn: boolean,
): Promise<InPageEnd> {
  const countedIn = await countingWorld(port, documentId, sessionId);
  const contextId =
    countedIn ?? (await isolatedWorld(port, documentId, sessionId));
  const watch = new InPageWatch(port, sessionId);
  let started: InPageEnd;
  try {
    started = watch.started(
      await watch.call("Runtime.evaluate", {
        expression: `(${WATCH_INPUT})(${String(countedIn !== null)})`,
        contextId,
        objectGroup: watch.objectGroup,
      }),
      drawn,
    );
  } catch (error) {
    watch.release();
    throw error;
  }
  if (countedIn !== null) return started;
  try {
    await refuseHiddenListeners(port, documentId, sessionId, watch, {
      types: HIDDEN_INPUT_TYPES,
      message: HIDDEN_INPUT_MESSAGE,
    });
  } catch (error) {
    await started.end().catch(() => false);
    throw error;
  }
  return started;
}

const COUNTING = `globalThis[${JSON.stringify(GUEST_FRAME_WATCH_GLOBAL)}]?.alive() === true`;

/**
 * The world in which the guest frame-watch preload counts a document's events
 * from its start, or null for a document it provably does not count: one with
 * no preloads' world reported, one where the preload did not run (Electron
 * runs none in a subframe's initial empty document, which a page may write
 * into), and one whose `document.open()` dropped its listeners.
 */
async function countingWorld(
  port: FrameGeometryPort,
  documentId: string,
  sessionId: string | undefined,
): Promise<number | null> {
  const world = port.preloadWorldOf(documentId, sessionId);
  if (world === null) return null;
  const { result } = requireRecord(
    await port.send(
      "Runtime.evaluate",
      { expression: COUNTING, contextId: world, returnByValue: true },
      sessionId,
    ),
    "Runtime.evaluate",
  );
  return requireRecord(result, "Runtime.evaluate.result").value === true
    ? world
    : null;
}

/**
 * Listeners on one target run in the order they were added, and one may stop
 * the rest. So a document whose page listens on its window, in the capture
 * phase, for one of `types`, with a listener added before the watch's, can
 * keep those events from it: that throws `message`. The page's listeners are
 * read on its main world's `window`, which a page cannot redefine; one it
 * adds later runs after the watch's.
 */
async function refuseHiddenListeners(
  port: FrameGeometryPort,
  documentId: string,
  sessionId: string | undefined,
  watch: InPageWatch,
  { types, message }: { types: ReadonlySet<string>; message: string },
): Promise<void> {
  const contextId = port.mainWorldOf(documentId, sessionId);
  if (contextId === null) throw new Error(message);
  const window = requireString(
    (
      await watch.call("Runtime.evaluate", {
        expression: "window",
        contextId,
        objectGroup: watch.objectGroup,
      })
    ).objectId,
    "result.objectId",
  );
  const { listeners } = requireRecord(
    await port.send(
      "DOMDebugger.getEventListeners",
      { objectId: window },
      sessionId,
    ),
    "DOMDebugger.getEventListeners",
  );
  if (!Array.isArray(listeners)) throw invalidCdpResponse("listeners");
  if (
    listeners.some((listener: unknown) => {
      const { type, useCapture } = requireRecord(listener, "listeners[]");
      return useCapture === true && typeof type === "string" && types.has(type);
    })
  ) {
    throw new Error(message);
  }
}

/** A watch held by reference in a session, in an object group of its own. */
class InPageWatch {
  readonly objectGroup = `${WORLD_NAME}:${String((objectGroups += 1))}`;

  constructor(
    private readonly port: FrameGeometryPort,
    private readonly sessionId: string | undefined,
  ) {}

  /** The call's result, or a throw for one the page threw in. */
  async call(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const called = requireRecord(
      await this.port.send(method, params, this.sessionId),
      method,
    );
    if (called.exceptionDetails !== undefined) {
      throw invalidCdpResponse(`${method}.result`);
    }
    return requireRecord(called.result, `${method}.result`);
  }

  /** Its end, from the result that answered the watch by reference. */
  started(result: Record<string, unknown>, drawn: boolean): InPageEnd {
    const objectId = requireString(result.objectId, "result.objectId");
    return {
      drawn,
      end: async () => {
        try {
          const { value } = await this.call("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: END_WATCH,
            arguments: [{ value: drawn }],
            awaitPromise: true,
            returnByValue: true,
          });
          if (typeof value !== "boolean") {
            throw invalidCdpResponse("Runtime.callFunctionOn.result.value");
          }
          return value;
        } finally {
          this.release();
        }
      },
    };
  }

  release(): void {
    void this.port
      .send(
        "Runtime.releaseObjectGroup",
        { objectGroup: this.objectGroup },
        this.sessionId,
      )
      .catch(() => undefined);
  }
}

/** The execution context of the desktop's isolated world in a frame. */
async function isolatedWorld(
  port: FrameGeometryPort,
  frameId: string,
  sessionId: string | undefined,
): Promise<number> {
  return requireNumber(
    requireRecord(
      await port.send(
        "Page.createIsolatedWorld",
        { frameId, worldName: WORLD_NAME },
        sessionId,
      ),
      "Page.createIsolatedWorld",
    ).executionContextId,
    "executionContextId",
  );
}

async function readViewport(port: FrameGeometryPort): Promise<ViewportRegion> {
  const metrics = requireRecord(
    await port.send("Page.getLayoutMetrics", {}, undefined),
    "Page.getLayoutMetrics",
  );
  const css = requireRecord(
    metrics.cssVisualViewport,
    "Page.getLayoutMetrics.cssVisualViewport",
  );
  // The deprecated viewport is in device px: the ratio is device scale and
  // zoom together.
  const device = requireRecord(
    metrics.visualViewport,
    "Page.getLayoutMetrics.visualViewport",
  );
  const width = requirePositive(css.clientWidth, "cssVisualViewport");
  return {
    rect: {
      x: 0,
      y: 0,
      width,
      height: requirePositive(css.clientHeight, "cssVisualViewport"),
    },
    devicePixelsPerCssPixel:
      requirePositive(device.clientWidth, "visualViewport") / width,
  };
}

/**
 * A frame owner's content box, in its frame's reported px, and what its own
 * document cuts away. Null when the owner has no box, or its document does
 * not show it.
 */
async function measureOwnerBox(
  port: FrameGeometryPort,
  owner: {
    readonly frameId: string;
    readonly parentFrameId: string;
    readonly sessionId: string | undefined;
    readonly readLaidOut: boolean;
  },
): Promise<OwnerBox | null> {
  const { frameId, parentFrameId, sessionId } = owner;
  const [node, contextId] = await Promise.all([
    port.send("DOM.getFrameOwner", { frameId }, sessionId),
    isolatedWorld(port, parentFrameId, sessionId),
  ]);
  const backendNodeId = requireNumber(
    requireRecord(node, "DOM.getFrameOwner").backendNodeId,
    "backendNodeId",
  );
  const objectGroup = `${WORLD_NAME}:${String((objectGroups += 1))}`;
  const objectId = resolveOwner(
    port,
    backendNodeId,
    contextId,
    objectGroup,
    sessionId,
  );
  const laidOut = owner.readLaidOut
    ? objectId.then((id) => readLaidOutBox(port, id, sessionId))
    : null;
  const cut = objectId.then((id) =>
    readClips(port, id, objectGroup, sessionId),
  );
  const chromiumShown = objectId.then((id) => readShown(port, id, sessionId));
  // An owner with no box has no laid-out size or cut to read either.
  void laidOut?.catch(() => undefined);
  void cut.catch(() => undefined);
  void chromiumShown.catch(() => undefined);
  try {
    const boxModel = await port
      .send("DOM.getBoxModel", { backendNodeId }, sessionId)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.includes(NO_BOX_MESSAGE)) {
          return null;
        }
        throw error;
      });
    if (boxModel === null) return null;
    const model = requireRecord(
      requireRecord(boxModel, "DOM.getBoxModel").model,
      "DOM.getBoxModel.model",
    );
    const content = uprightQuad(model.content, "DOM.getBoxModel.model.content");
    const border = uprightQuad(model.border, "DOM.getBoxModel.model.border");
    const { hidden, clips, steps } = await cut;
    if (hidden) return null;
    const borderOrigin = quadOrigin(
      model.border,
      "DOM.getBoxModel.model.border",
    );
    const placed = {
      content: content.rect,
      contentOrigin: quadOrigin(model.content, "DOM.getBoxModel.model.content"),
      border,
      clips,
      steps: steps.map((step): DrawnStep =>
        step.kind === "space"
          ? { ...step, drawn: step.drawn ?? borderOrigin }
          : step,
      ),
      chromium: await chromiumShown,
    };
    if (laidOut === null) return { ...placed, laidOut: null };
    const [zoom, width, height, borderBox] = await laidOut;
    // The box computed style sizes, compared whole: rebuilding the other from
    // computed padding and borders would drift from how they are laid out.
    const { across, down } = borderBox ? border : content;
    return {
      ...placed,
      laidOut: {
        zoom,
        untransformed:
          Math.abs(across / zoom - width) <= COMPUTED_SIZE_ROUNDING &&
          Math.abs(down / zoom - height) <= COMPUTED_SIZE_ROUNDING,
      },
    };
  } finally {
    void port
      .send("Runtime.releaseObjectGroup", { objectGroup }, sessionId)
      .catch(() => undefined);
  }
}

async function resolveOwner(
  port: FrameGeometryPort,
  backendNodeId: number,
  executionContextId: number,
  objectGroup: string,
  sessionId: string | undefined,
): Promise<string> {
  const node = requireRecord(
    await port.send(
      "DOM.resolveNode",
      { backendNodeId, objectGroup, executionContextId },
      sessionId,
    ),
    "DOM.resolveNode",
  );
  return requireString(
    requireRecord(node.object, "DOM.resolveNode.object").objectId,
    "DOM.resolveNode.object.objectId",
  );
}

/** {@link READ_SHOWN}'s answer, rects in the document's client px. */
interface ChromiumShown {
  readonly intersecting: boolean;
  readonly intersection: CssRect;
  readonly root: CssRect;
  readonly owner: CssRect;
}

async function readShown(
  port: FrameGeometryPort,
  objectId: string,
  sessionId: string | undefined,
): Promise<ChromiumShown> {
  const field = "Runtime.callFunctionOn.result.value";
  const value = requireRecord(
    requireRecord(
      await port.send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: READ_SHOWN,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
      ),
      "Runtime.callFunctionOn",
    ).result,
    field,
  ).value;
  if (!Array.isArray(value) || value.length !== 4) {
    throw invalidCdpResponse(field);
  }
  const [intersecting, intersection, root, owner] = value;
  const rect = (item: unknown): CssRect => {
    if (!Array.isArray(item) || item.length !== 4) {
      throw invalidCdpResponse(field);
    }
    const [x, y, width, height]: unknown[] = item;
    return {
      x: requireNumber(x, field),
      y: requireNumber(y, field),
      width: requireNumber(width, field),
      height: requireNumber(height, field),
    };
  };
  if (typeof intersecting !== "boolean") throw invalidCdpResponse(field);
  return {
    intersecting,
    intersection: rect(intersection),
    root: rect(root),
    owner: rect(owner),
  };
}

/**
 * Whether any of the owner's content box `content` shows in its document, cut
 * by the walk's `edges` and by the document's scrollport, as Chromium reports
 * it; null when none does, which includes an owner drawn with no area.
 * Chromium's own placement of what shows must agree with that, or it throws
 * {@link INEXACT_FRAME_MESSAGE}: Chromium clips in ways the walk does not
 * model. Its rects are in the document's client px; the owner's border box,
 * bounded, there and as reported, maps one to the other while the document is
 * drawn `upright` and unmirrored, whatever the owner's own transform.
 * Otherwise only an owner nothing cuts is placed. Answers the scrollport in
 * reported px, null where it does not cut.
 */
function agreedShown(
  content: CssRect,
  edges: readonly Edges[],
  border: UprightQuad,
  chromium: ChromiumShown,
  upright: boolean,
): { readonly scrollport: CssRect | null } | null {
  const { intersecting, intersection, root, owner } = chromium;
  if (!(border.rect.width > 0 && border.rect.height > 0)) return null;
  const walked = edges.reduce<CssRect | null>(
    (rect, edge) => (rect === null ? null : cutTo(rect, edge)),
    content,
  );
  if (!upright) {
    if (edges.length === 0 && intersecting && same(intersection, owner)) {
      return { scrollport: null };
    }
    throw new Error(INEXACT_FRAME_MESSAGE);
  }
  if (!(owner.width > 0 && owner.height > 0)) {
    throw new Error(INEXACT_FRAME_MESSAGE);
  }
  const across = border.rect.width / owner.width;
  const down = border.rect.height / owner.height;
  const reported = (client: CssRect): CssRect => ({
    x: border.rect.x + (client.x - owner.x) * across,
    y: border.rect.y + (client.y - owner.y) * down,
    width: client.width * across,
    height: client.height * down,
  });
  const scrollport = reported(root);
  const shown = drawable(
    walked === null ? null : intersect(walked, scrollport),
  );
  const placed = drawable(
    intersecting ? intersect(reported(intersection), content) : null,
  );
  const agree =
    shown === null || placed === null ? shown === placed : same(shown, placed);
  if (!agree) throw new Error(INEXACT_FRAME_MESSAGE);
  return shown === null ? null : { scrollport };
}

const ORIGIN: Point = { x: 0, y: 0 };
const IDENTITY: Linear = [1, 0, 0, 1];

/**
 * A {@link PlacedStep} with every space's drawn origin known: in the owner's
 * reported px as its box model gives it, and in the tab's device px for
 * {@link snapContexts}.
 */
type DrawnStep =
  | {
      readonly kind: "scroll" | "shift";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly kind: "space";
      readonly drawn: Point;
      readonly linear: Linear;
      readonly shift: Point;
      readonly origin: Point;
    };

/**
 * The space a box is drawn in, and the scroll offsets and translations
 * between its origin and the box, in that space's layout px.
 */
interface SnapContext {
  readonly space: DocumentSpace;
  readonly scrolls: readonly Point[];
  readonly shifts: readonly Point[];
}

/**
 * Where Chromium draws what is placed at each depth of a document's steps:
 * entry `d` is for a box the steps from index `d` on move, the last for the
 * document's own origin. Chromium lays a document out in device px. It draws
 * each space from the nearest whole device px to where it is laid out in the
 * space around it, less each scroll offset between, each rounded to a whole
 * device px, plus each translation between, as it is. `zoom` is the
 * document's layout px per client px.
 */
function snapContexts(
  root: DocumentSpace,
  steps: readonly DrawnStep[],
  zoom: number,
): SnapContext[] {
  const contexts: SnapContext[] = [{ space: root, scrolls: [], shifts: [] }];
  const laidOut = (point: Point): Point => scalePoint(point, zoom);
  for (const step of [...steps].reverse()) {
    const outer = contexts[0];
    if (outer === undefined) break;
    if (step.kind !== "space") {
      const moved = laidOut(step);
      contexts.unshift(
        step.kind === "scroll"
          ? { ...outer, scrolls: [...outer.scrolls, moved] }
          : { ...outer, shifts: [...outer.shifts, moved] },
      );
      continue;
    }
    // Where the space's own top-left is laid out, before its own transform:
    // its transform moves it by `lead`.
    const origin = laidOut(step.origin);
    const lead = add(
      laidOut(step.shift),
      sub(origin, apply(step.linear, origin)),
    );
    const laid = sub(
      solve(outer.space.linear, sub(step.drawn, outer.space.drawn)),
      lead,
    );
    contexts.unshift({
      space: {
        drawn: step.drawn,
        snapped: add(
          outer.space.snapped,
          apply(outer.space.linear, add(snapLocal(outer, laid), lead)),
        ),
        linear: compose(outer.space.linear, step.linear),
      },
      scrolls: [],
      shifts: [],
    });
  }
  return contexts;
}

/**
 * The frame an owner holds, as Chromium draws it: its content box from the
 * nearest whole device px to where it is laid out, at its laid-out size
 * rounded to a whole device px. `origin` is where the content box's own
 * top-left is drawn, `rect` the box drawn, both unsnapped in device px. Also
 * the frame's document, which is drawn from there.
 */
function snappedFrame(
  context: SnapContext,
  origin: Point,
  rect: CssRect,
): { readonly rect: CssRect; readonly space: DocumentSpace } {
  const { linear, drawn, snapped } = context.space;
  const local = snapLocal(context, solve(linear, sub(origin, drawn)));
  const extent = solve(linear, { x: rect.width, y: rect.height });
  const size = { x: snap(Math.abs(extent.x)), y: snap(Math.abs(extent.y)) };
  return {
    rect: spanned(
      add(snapped, apply(linear, local)),
      add(snapped, apply(linear, add(local, size))),
    ),
    space: {
      drawn: origin,
      snapped: add(snapped, apply(linear, local)),
      linear,
    },
  };
}

/** A cut, as Chromium draws it: each edge snapped as a box placed there. */
function snappedEdges(context: SnapContext, edges: Edges): Edges {
  const { linear, drawn, snapped } = context.space;
  const place = (corner: Point): Point =>
    add(
      snapped,
      apply(linear, snapLocal(context, solve(linear, sub(corner, drawn)))),
    );
  const near = place({ x: edges.left, y: edges.top });
  const far = place({ x: edges.right, y: edges.bottom });
  // Edges, not a size: an edge a cut leaves open is infinite.
  return {
    left: Math.min(near.x, far.x),
    top: Math.min(near.y, far.y),
    right: Math.max(near.x, far.x),
    bottom: Math.max(near.y, far.y),
  };
}

/**
 * A point laid out at `local` in a context's space, scrolled and translated,
 * moved to where Chromium draws it.
 */
function snapLocal(context: SnapContext, local: Point): Point {
  const total = (points: readonly Point[], each: (value: number) => number) =>
    points.reduce<Point>(
      (sum, point) => ({ x: sum.x + each(point.x), y: sum.y + each(point.y) }),
      ORIGIN,
    );
  const scrolled = total(context.scrolls, (value) => value);
  const drawnScroll = total(context.scrolls, snap);
  const shifted = total(context.shifts, (value) => value);
  const axis = (key: "x" | "y"): number =>
    snap(local[key] + scrolled[key] - shifted[key]) -
    drawnScroll[key] +
    shifted[key];
  return { x: axis("x"), y: axis("y") };
}

/**
 * The nearest whole device px, halves up, to a length Chromium lays out in
 * 1/64 device px.
 */
function snap(layout: number): number {
  return Math.floor(Math.round(layout * 64) / 64 + 0.5);
}

/** `linear` applied to `point`, exact for the infinite edges of a cut. */
function apply([a, b, c, d]: Linear, point: Point): Point {
  if (b === 0 && c === 0) return { x: a * point.x, y: d * point.y };
  if (a === 0 && d === 0) return { x: c * point.y, y: b * point.x };
  return { x: a * point.x + c * point.y, y: b * point.x + d * point.y };
}

/**
 * The point `linear` takes to `point`. Throws
 * {@link INEXACT_FRAME_MESSAGE} for a map that turns a box off upright.
 */
function solve([a, b, c, d]: Linear, point: Point): Point {
  if (b === 0 && c === 0) return { x: point.x / a, y: point.y / d };
  if (a === 0 && d === 0) return { x: point.y / b, y: point.x / c };
  throw new Error(INEXACT_FRAME_MESSAGE);
}

function compose([a, b, c, d]: Linear, [e, f, g, h]: Linear): Linear {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h];
}

function isUpright([a, b, c, d]: Linear): boolean {
  return b === 0 && c === 0 && a > 0 && d > 0;
}

function add(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

function sub(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function scalePoint(point: Point, factor: number): Point {
  return { x: point.x * factor, y: point.y * factor };
}

function scaleRect(rect: CssRect, factor: number): CssRect {
  return {
    x: rect.x * factor,
    y: rect.y * factor,
    width: rect.width * factor,
    height: rect.height * factor,
  };
}

/** The rectangle two points span. */
function spanned(one: Point, two: Point): CssRect {
  const x = Math.min(one.x, two.x);
  const y = Math.min(one.y, two.y);
  return {
    x,
    y,
    width: Math.max(one.x, two.x) - x,
    height: Math.max(one.y, two.y) - y,
  };
}

function edgesOf(rect: CssRect): Edges {
  return {
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
  };
}

/** `rect`, or null for one thinner than Chromium lays anything out. */
function drawable(rect: CssRect | null): CssRect | null {
  return rect === null ||
    rect.width <= SHOWN_TOLERANCE ||
    rect.height <= SHOWN_TOLERANCE
    ? null
    : rect;
}

function same(a: CssRect, b: CssRect): boolean {
  return (
    Math.abs(a.x - b.x) <= SHOWN_TOLERANCE &&
    Math.abs(a.y - b.y) <= SHOWN_TOLERANCE &&
    Math.abs(a.x + a.width - b.x - b.width) <= SHOWN_TOLERANCE &&
    Math.abs(a.y + a.height - b.y - b.height) <= SHOWN_TOLERANCE
  );
}

/**
 * {@link READ_LAID_OUT_BOX} on the owner, run in an isolated world in the
 * owner's frame, where the page cannot replace what it calls.
 */
async function readLaidOutBox(
  port: FrameGeometryPort,
  objectId: string,
  sessionId: string | undefined,
): Promise<readonly [number, number, number, boolean]> {
  const field = "Runtime.callFunctionOn.result.value";
  const value = requireRecord(
    requireRecord(
      await port.send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: READ_LAID_OUT_BOX,
          returnByValue: true,
        },
        sessionId,
      ),
      "Runtime.callFunctionOn",
    ).result,
    field,
  ).value;
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    typeof value[3] !== "boolean"
  ) {
    throw invalidCdpResponse(field);
  }
  return [
    requirePositive(value[0], field),
    requireNumber(value[1], field),
    requireNumber(value[2], field),
    value[3],
  ];
}

/** A cut, in the owner's reported px, and the steps that move it. */
interface PlacedClip {
  readonly edges: Edges;
  readonly depth: number;
}

/**
 * A {@link Step}, with a space's drawn origin in the owner's reported px:
 * where its own top-left corner is drawn, null for the owner's.
 */
type PlacedStep =
  | {
      readonly kind: "scroll" | "shift";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly kind: "space";
      readonly drawn: Point | null;
      readonly linear: Linear;
      readonly shift: Point;
      readonly origin: Point;
    };

/**
 * {@link READ_CLIPS} on the owner, with each cut it names, and each space,
 * placed in the owner's reported px. `hidden` when the owner's document does
 * not show it at all. Throws {@link INEXACT_FRAME_MESSAGE} for a cut no
 * rectangle gives, and for a node a closed shadow tree's slot holds, whose
 * ancestors there the read cannot walk.
 */
async function readClips(
  port: FrameGeometryPort,
  objectId: string,
  objectGroup: string,
  sessionId: string | undefined,
): Promise<{
  hidden: boolean;
  clips: readonly PlacedClip[];
  steps: readonly PlacedStep[];
}> {
  const answer = requireString(
    requireRecord(
      requireRecord(
        await port.send(
          "Runtime.callFunctionOn",
          { objectId, functionDeclaration: READ_CLIPS, objectGroup },
          sessionId,
        ),
        "Runtime.callFunctionOn",
      ).result,
      "Runtime.callFunctionOn.result",
    ).objectId,
    "Runtime.callFunctionOn.result.objectId",
  );
  const properties = new Map<string, Record<string, unknown>>();
  const listed = requireRecord(
    await port.send(
      "Runtime.getProperties",
      { objectId: answer, ownProperties: true },
      sessionId,
    ),
    "Runtime.getProperties",
  ).result;
  if (!Array.isArray(listed)) throw invalidCdpResponse("Runtime.getProperties");
  for (const property of listed) {
    const entry = requireRecord(property, "Runtime.getProperties.result");
    properties.set(
      requireString(entry.name, "Runtime.getProperties.result.name"),
      requireRecord(entry.value, "Runtime.getProperties.result.value"),
    );
  }
  const element = (index: number): string =>
    requireString(
      properties.get(String(index))?.objectId,
      "Runtime.getProperties.result.value.objectId",
    );
  const descriptor = parseClipDescriptor(
    requireString(properties.get("0")?.value, "Runtime.getProperties.result"),
  );
  if (descriptor.inexact) throw new Error(INEXACT_FRAME_MESSAGE);
  if (descriptor.hidden) return { hidden: true, clips: [], steps: [] };
  const boxModel = async (at: number): Promise<Record<string, unknown>> =>
    requireRecord(
      requireRecord(
        await port.send(
          "DOM.getBoxModel",
          { objectId: element(at) },
          sessionId,
        ),
        "DOM.getBoxModel",
      ).model,
      "DOM.getBoxModel.model",
    );
  const [slotted, clips, steps] = await Promise.all([
    Promise.all(
      descriptor.slots.map(async (index) => {
        const described = requireRecord(
          await port.send(
            "DOM.describeNode",
            { objectId: element(index) },
            sessionId,
          ),
          "DOM.describeNode",
        );
        return (
          requireRecord(described.node, "DOM.describeNode.node")
            .assignedSlot !== undefined
        );
      }),
    ),
    Promise.all(
      descriptor.clips.map(async (clip) => ({
        edges: clipEdges(await boxModel(clip.at), clip),
        depth: clip.depth,
      })),
    ),
    Promise.all(
      descriptor.steps.map(async (step): Promise<PlacedStep> => {
        if (step.kind !== "space") return step;
        const { at, ...space } = step;
        return {
          ...space,
          drawn:
            at === null
              ? null
              : quadOrigin(
                  (await boxModel(at)).border,
                  "DOM.getBoxModel.model.border",
                ),
        };
      }),
    ),
  ]);
  if (slotted.includes(true)) throw new Error(INEXACT_FRAME_MESSAGE);
  return { hidden: false, clips, steps };
}

/** Where a box model quad's first point, the box's own top-left, is drawn. */
function quadOrigin(value: unknown, field: string): Point {
  if (!Array.isArray(value) || value.length !== 8) {
    throw invalidCdpResponse(field);
  }
  const [x, y]: unknown[] = value;
  return { x: requireNumber(x, field), y: requireNumber(y, field) };
}

/** Where a cut runs, in the reported px its box model is in. */
function clipEdges(model: Record<string, unknown>, clip: Clip): Edges {
  const content = drawnBox(model.content, "DOM.getBoxModel.model.content");
  const [borderBox, width, height] = clip.sized;
  const sizing = borderBox
    ? drawnBox(model.border, "DOM.getBoxModel.model.border")
    : content;
  // Own px to reported px, along each axis; unknown for a box sized zero.
  const scaled = (length: number, drawn: number, own: number): number => {
    if (length === 0) return 0;
    if (!(own > 0)) throw new Error(INEXACT_FRAME_MESSAGE);
    return (length * drawn) / own;
  };
  const across = (length: number): number =>
    scaled(length, sizing.width, width);
  const down = (length: number): number =>
    scaled(length, sizing.height, height);
  if (clip.kind === "overflow") {
    // The scrollport: the padding box less any classic scrollbar, which the
    // content box already leaves out on whichever side it sits.
    const [top, right, bottom, left] = clip.padding;
    const [cutsAcross, cutsDown] = clip.axes;
    return {
      left: cutsAcross ? content.x - across(left) : -Infinity,
      right: cutsAcross ? content.x + content.width + across(right) : Infinity,
      top: cutsDown ? content.y - down(top) : -Infinity,
      bottom: cutsDown ? content.y + content.height + down(bottom) : Infinity,
    };
  }
  const box = drawnBox(
    model[clip.box.slice(0, -"-box".length)],
    `DOM.getBoxModel.model.${clip.box}`,
  );
  const [top, right, bottom, left] = clip.insets.map(
    ([length, percent], side) => {
      const vertical = side % 2 === 0;
      const reference = vertical ? box.height : box.width;
      if (percent) return (length / 100) * reference;
      return vertical ? down(length) : across(length);
    },
  );
  return {
    left: box.x + left,
    right: box.x + box.width - right,
    top: box.y + top,
    bottom: box.y + box.height - bottom,
  };
}

/** A box drawn upright and unmirrored, as the cuts' edges assume. */
function drawnBox(value: unknown, field: string): CssRect {
  const { rect, across, down } = uprightQuad(value, field);
  if (!(across > 0 && down > 0)) throw new Error(INEXACT_FRAME_MESSAGE);
  return rect;
}

/** `rect` within `edges`, which may be infinite; null when none of it is. */
function cutTo(rect: CssRect, edges: Edges): CssRect | null {
  const left = Math.max(rect.x, edges.left);
  const top = Math.max(rect.y, edges.top);
  const right = Math.min(rect.x + rect.width, edges.right);
  const bottom = Math.min(rect.y + rect.height, edges.bottom);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function parseClipDescriptor(json: string): ClipDescriptor {
  const field = "Runtime.callFunctionOn.result";
  const malformed = (): never => {
    throw invalidCdpResponse(field);
  };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    malformed();
  }
  const record = requireRecord(value, field);
  const list = (item: unknown, length: number | null): unknown[] =>
    Array.isArray(item) && (length === null || item.length === length)
      ? item
      : malformed();
  const number = (item: unknown): number => requireNumber(item, field);
  const flag = (item: unknown): boolean =>
    typeof item === "boolean" ? item : malformed();
  const sized = (item: unknown): ComputedSize => {
    const [borderBox, width, height] = list(item, 3);
    // A size computed style gives as no length reads NaN, sent as null.
    const length = (part: unknown): number => numberValue(part) ?? Number.NaN;
    return [flag(borderBox), length(width), length(height)];
  };
  const sides = (item: unknown): [number, number, number, number] => {
    const [top, right, bottom, left] = list(item, 4);
    return [number(top), number(right), number(bottom), number(left)];
  };
  const point = (item: unknown): Point => {
    const [x, y] = list(item, 2);
    return { x: number(x), y: number(y) };
  };
  const step = (item: unknown): Step => {
    const entry = requireRecord(item, field);
    if (entry.kind === "scroll" || entry.kind === "shift") {
      return { kind: entry.kind, x: number(entry.x), y: number(entry.y) };
    }
    if (entry.kind !== "space") return malformed();
    const [a, b, c, d] = list(entry.linear, 4);
    return {
      kind: "space",
      at: entry.at === null ? null : number(entry.at),
      linear: [number(a), number(b), number(c), number(d)],
      shift: point(entry.shift),
      origin: point(entry.origin),
    };
  };
  const clip = (item: unknown): Clip => {
    const entry = requireRecord(item, field);
    const at = number(entry.at);
    const depth = number(entry.depth);
    if (entry.kind === "overflow") {
      const [across, down] = list(entry.axes, 2);
      return {
        kind: "overflow",
        at,
        depth,
        sized: sized(entry.sized),
        axes: [flag(across), flag(down)],
        padding: sides(entry.padding),
      };
    }
    const box = CLIP_BOXES.find((name) => name === entry.box);
    if (entry.kind !== "inset" || box === undefined) return malformed();
    return {
      kind: "inset",
      at,
      depth,
      sized: sized(entry.sized),
      box,
      insets: list(entry.insets, 4).map((inset) => {
        const [length, percent] = list(inset, 2);
        return [number(length), flag(percent)] as const;
      }),
    };
  };
  return {
    hidden: flag(record.hidden),
    inexact: flag(record.inexact),
    clips: list(record.clips, null).map(clip),
    slots: list(record.slots, null).map(number),
    steps: list(record.steps, null).map(step),
  };
}

function intersect(a: CssRect, b: CssRect): CssRect | null {
  return cutTo(a, {
    left: b.x,
    top: b.y,
    right: b.x + b.width,
    bottom: b.y + b.height,
  });
}

/** A box drawn as an upright rectangle, and its two edges as drawn. */
interface UprightQuad {
  readonly rect: CssRect;
  readonly across: number;
  readonly down: number;
}

/**
 * A box model quad that is still an upright rectangle as drawn: its
 * points run from the box's own top-left, along its top edge, then down its
 * side. `across` and `down` are those two edges, negative where the box is
 * mirrored and zero where it is turned a quarter. Throws
 * {@link INEXACT_FRAME_MESSAGE} for a rotated or skewed quad.
 */
function uprightQuad(value: unknown, field: string): UprightQuad {
  if (!Array.isArray(value) || value.length !== 8) {
    throw invalidCdpResponse(field);
  }
  const [x1, y1, x2, y2, x3, y3, x4, y4] = value.map((point) =>
    requireNumber(point, field),
  );
  const level = y1 === y2 && x2 === x3 && y3 === y4 && x4 === x1;
  const turned = x1 === x2 && y2 === y3 && x3 === x4 && y4 === y1;
  if (!level && !turned) throw new Error(INEXACT_FRAME_MESSAGE);
  const x = Math.min(x1, x3);
  const y = Math.min(y1, y3);
  return {
    rect: { x, y, width: Math.max(x1, x3) - x, height: Math.max(y1, y3) - y },
    across: x2 - x1,
    down: y4 - y1,
  };
}

function requireNumber(value: unknown, field: string): number {
  const number = numberValue(value);
  if (number === null) throw invalidCdpResponse(field);
  return number;
}

function requirePositive(value: unknown, field: string): number {
  const number = requireNumber(value, field);
  if (number <= 0) throw invalidCdpResponse(field);
  return number;
}
