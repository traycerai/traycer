import { CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR } from "@/components/chat/chat-turn-minimap-logic";
import { scrollParent } from "@/components/courier/scroll-parent";
import { watchAfterLayout } from "@/lib/dom/after-layout";

type Edge = "top" | "bottom";

/** Both edges overlap the py-3 inset. Only the top uses the border pixel
 * too: an inline time can extend below its line box by that pixel. */
const CAPSULE_OVERLAP_REM = 0.75;
const TOP_BORDER_PX = 1;

/** How far in from the bubble's far side the capsule stands, clear of its rounded corner. */
const CAPSULE_CORNER_REM = 1.25;

/** The name over the run a row opens (`courier-row-author.tsx`). */
const AUTHOR_NAME = "[data-courier-author-name]";

/**
 * What a key must never stand over, so that a click meant for it lands on
 * it: anything a pointer acts on, an author's name, and a control the rail
 * already stops above ({@link CAPSULE_STOP}).
 */
const CONTROL = [
  "a[href]",
  "button",
  "summary",
  "input",
  "select",
  "textarea",
  '[role="button"]',
  '[role="link"]',
  AUTHOR_NAME,
  "[data-courier-capsule-stop]",
  "[data-courier-reaction-picture]",
].join(", ");

/**
 * Set on the capsule while the pointer shows it over another control: it is
 * not drawn and takes no pointer, so the click goes to the control beneath.
 */
const YIELD = "data-yield";

/**
 * Where the capsule stands, inside its bubble, when its place on the top
 * edge would stand over a control above the bubble: as it stands while held
 * at the top of a scrolled bubble, over the end of the first line.
 */
const CAPSULE_DROP_PX = 4;

/** A number is a position along the foot, from the column's left edge. */
type CapsulePlace = "edge" | "dropped" | "far-edge" | "below-quote" | number;

/** The quote strip a bubble leads with (`CourierQuoteStrip`). */
const QUOTE_STRIP = "[data-courier-quote-strip]";

/**
 * A control at the foot of a bubble the capsule must never stand over, such
 * as a clamped message's Show more: the capsule's rail ends above it.
 */
const CAPSULE_STOP = "[data-courier-capsule-stop]";

/** The room the rail leaves above a {@link CAPSULE_STOP}. */
const CAPSULE_STOP_GAP_PX = 4;

export function watchEdgeCapsule(input: {
  readonly edge: Edge;
  readonly lineIsClear: (line: HTMLElement, list: HTMLElement) => boolean;
  readonly rail: HTMLElement;
  readonly line: HTMLElement;
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly box: HTMLElement | null;
  readonly end: boolean;
  readonly setPointed: (pointed: boolean) => void;
  readonly isPointed: () => boolean;
}) {
  const {
    edge: preferred,
    lineIsClear,
    rail,
    line,
    bubble,
    column,
    box,
    end,
    setPointed,
    isPointed,
  } = input;
  const row = column.closest<HTMLElement>("[data-row-key]");
  const controls = row ?? column;
  // Before anything is measured, so that a capsule drawn anew under a
  // resting pointer is there at once instead of fading in.
  setPointed(isPointed());
  const below = preferred === "bottom";
  let edge = preferred;
  let scroller: HTMLElement | null = null;
  let place: CapsulePlace = "edge";
  // Its place depends on the bubble, its column and its own width alone, not
  // on the scroll: it moves only when one of them changes size, or when a
  // hover gives it another place.
  let placed = false;
  const placement = (): (() => void) | null => {
    // A bubble not laid out has no place to measure: its actions keep their
    // place until it is.
    if (bubble.getBoundingClientRect().width === 0) return null;
    const stand = capsulePlacement({
      rail,
      line,
      bubble,
      column,
      end,
      edge,
      place,
    });
    if (stand === null) return null;
    return () => {
      placed = true;
      stand();
    };
  };
  const move = (to: Edge, next: CapsulePlace): void => {
    if (placed && edge === to && place === next) return;
    edge = to;
    place = next;
    // The bottom inset belongs to React. Override it only while using
    // the top rail, so a moving composer never restores the wrong inset.
    if (below) rail.toggleAttribute("data-courier-top", edge === "top");
    placement()?.();
  };
  // Placed once the bubble is laid out, before it is painted, and again as a
  // size changes; a capsule the pointer shows is then checked again, as it
  // may now stand over a control or have left one. Every capsule in the list
  // is measured before any is moved.
  const afterLayout = watchAfterLayout([bubble, column, line], () => {
    const stand = placement();
    return () => {
      stand?.();
      recheck();
    };
  });
  const held = (): boolean => {
    const pill = line.getBoundingClientRect();
    const track = rail.getBoundingClientRect();
    return edge === "bottom"
      ? pill.bottom < track.bottom - 1
      : pill.top > track.top + 1;
  };
  // Held at either end of the list the capsule can cross prose, but a
  // link or another control beneath any part of a key must keep its click.
  const blockedAt = (): boolean => {
    const foot = edge === "bottom";
    const pinned = held();
    if (foot) {
      if (scroller !== null && !lineIsClear(line, scroller)) return true;
      if (coversStamp(bubble, line.getBoundingClientRect())) return true;
    } else if (place === "far-edge" && pinned) return true;
    const keys = keyRects(line);
    if ((pinned || !onEdge(place)) && (row !== null || foot))
      return controlUnder(line, controls, keys, null);
    if (overControl(line, keys, edge)) return true;
    return (
      (foot || (place === "far-edge" && row !== null)) &&
      controlUnder(line, controls, keys, bubble)
    );
  };
  const tryTop = (): boolean => {
    for (const next of ["dropped", "far-edge", "below-quote"] as const) {
      if (next === "below-quote" && bubble.querySelector(QUOTE_STRIP) === null)
        continue;
      move("top", next);
      if (!blockedAt()) return true;
    }
    move("top", "dropped");
    return false;
  };
  const tryFoot = (): boolean => {
    move("bottom", "edge");
    if (!blockedAt()) return true;
    const wanted = line.getBoundingClientRect().left;
    move("bottom", "far-edge");
    if (!blockedAt()) return true;
    // A short bubble can put both corners on the same thread chip. Slide
    // along the edge, staying out of the text and within the reading column.
    const pill = line.getBoundingClientRect();
    const bounds = column.getBoundingClientRect();
    const obstacles = footObstacles(
      line,
      controls,
      held() ? null : bubble,
      pill,
    );
    for (const left of clearFootPositions(
      bounds,
      pill.width,
      wanted,
      obstacles,
    )) {
      move("bottom", (left - bounds.left) / screenScale(column));
      if (!blockedAt()) return true;
    }
    move("top", "edge");
    return !blockedAt() || tryTop();
  };
  const settle = (fresh: boolean): void => {
    const byKey = shownByKey(box, line);
    if (below) {
      // Keep a clear corner while scrolling, but return from the top as
      // soon as the foot is available. Tab takes the same clear route.
      const clear =
        (!fresh && placed && edge === "bottom" && !blockedAt()) || tryFoot();
      line.toggleAttribute(YIELD, !clear && !byKey);
      return;
    }
    if (byKey) {
      line.removeAttribute(YIELD);
      return;
    }
    if (fresh || !placed) move("top", "edge");
    line.toggleAttribute(YIELD, blockedAt() && !(fresh && tryTop()));
  };
  let frame = 0;
  let sized: ResizeObserver | null = null;
  const onScroll = (): void => {
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (below || held() || line.hasAttribute(YIELD)) settle(false);
    });
  };
  // A link can appear without a resize. At the foot, so can a sibling
  // reaction, thread chip or next step. Ignore changes to the keys themselves.
  let changed = 0;
  const content = new MutationObserver((records) => {
    if (
      records.every(
        (record) =>
          record.type !== "attributes" && line.contains(record.target),
      )
    )
      return;
    if (changed !== 0) return;
    changed = requestAnimationFrame(() => {
      changed = 0;
      settle(below);
    });
  });
  const follow = (): void => {
    scroller ??= scrollParent(line);
    settle(true);
    if (below && scroller !== null && sized === null) {
      sized = new ResizeObserver(onScroll);
      sized.observe(scroller);
    }
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    // Growing the composer changes the sticky inset without resizing the
    // list. Only the active capsule needs to check its new neighbours.
    if (below) content.observe(line, { attributeFilter: ["style"] });
    content.observe(below ? column : bubble, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  };
  const unwatch = (): void => {
    scroller?.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(frame);
    frame = 0;
    sized?.disconnect();
    sized = null;
    content.disconnect();
    cancelAnimationFrame(changed);
    changed = 0;
  };
  const enter = (): void => {
    follow();
    setPointed(true);
  };
  const leave = (): void => {
    setPointed(false);
    if (!below || !shownByKey(box, line)) unwatch();
  };
  const focused = (): void => {
    if (below) follow();
    else settle(false);
  };
  // A key's focus or an open menu showed the capsule without the check;
  // once it lets go with the pointer still on the row, the pointer shows it,
  // so it is checked as a new hover is, after the focus has settled. So is
  // a capsule placed under a pointer already resting on its row, which no
  // pointer entered: it follows the scroll from then on as well.
  function recheck(): void {
    if (isPointed()) enter();
    else if (below && shownByKey(box, line)) follow();
    else if (below && sized !== null) unwatch();
  }
  let released = 0;
  const release = (): void => {
    cancelAnimationFrame(released);
    released = requestAnimationFrame(recheck);
  };
  line.addEventListener("focusin", focused);
  box?.addEventListener("focusin", focused);
  line.addEventListener("focusout", release);
  box?.addEventListener("focusout", release);
  const stop = (): void => {
    afterLayout.stop();
    line.removeAttribute(YIELD);
    rail.removeAttribute("data-courier-top");
    rail.style.removeProperty("left");
    rail.style.removeProperty("top");
    rail.style.removeProperty("height");
    line.removeEventListener("focusin", focused);
    line.removeEventListener("focusout", release);
    box?.removeEventListener("focusout", release);
    cancelAnimationFrame(released);
    box?.removeEventListener("focusin", focused);
    setPointed(false);
    unwatch();
  };
  return { enter, leave, release, stop };
}

/** Keep the whole shell clear of the time and Send now's extended target. */
function coversStamp(bubble: HTMLElement, pill: DOMRect): boolean {
  const stamp = bubble.querySelector("[data-courier-bubble-stamp] > span");
  if (stamp !== null) {
    const label = stamp.querySelector("time") ?? stamp;
    if (overlaps(pill, label.getBoundingClientRect())) return true;
  }
  const send = bubble.querySelector<HTMLElement>("[data-courier-waiting-send]");
  if (send !== null) {
    const hit = send.getBoundingClientRect();
    const rem = remPx() * screenScale(bubble);
    if (
      overlaps(
        pill,
        new DOMRect(
          hit.left - 0.375 * rem,
          hit.top,
          hit.width + 0.75 * rem,
          hit.height + 0.625 * rem,
        ),
      )
    )
      return true;
  }
  return false;
}

/** Only neighbouring controls at the pill's height can limit its travel.
 * Floating controls live outside the scroller. The actual browser hit test
 * still has the final say, including for another row's name. */
function footObstacles(
  line: HTMLElement,
  row: HTMLElement,
  skipped: HTMLElement | null,
  pill: DOMRect,
): DOMRect[] {
  const obstacles: DOMRect[] = [];
  const note = (rect: DOMRect): void => {
    if (rect.top < pill.bottom && pill.top < rect.bottom && rect.width > 0)
      obstacles.push(rect);
  };
  const pane = line.closest("[data-chat-transcript]");
  for (const control of pane?.querySelectorAll(
    `[data-chat-scroll-pill]:not([aria-hidden=true]), ${CHAT_TURN_MINIMAP_KEYBOARD_OWNER_SELECTOR}`,
  ) ?? [])
    note(control.getBoundingClientRect());
  for (const rect of occupiedRects(line, row, skipped)) note(rect);
  return obstacles;
}

/** A clear interval begins at a control's end or a column boundary.
 * Try the nearest such position first, with no pixel-by-pixel layout reads. */
export function clearFootPositions(
  column: DOMRect,
  width: number,
  wanted: number,
  obstacles: readonly DOMRect[],
): number[] {
  const positions = new Set([column.left, column.right - width]);
  for (const rect of obstacles) {
    positions.add(rect.left - width);
    positions.add(rect.right);
  }
  return [...positions]
    .filter(
      (x) =>
        x >= column.left &&
        x + width <= column.right &&
        obstacles.every((rect) => x + width <= rect.left || x >= rect.right),
    )
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted));
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * Whether a key's focus or a menu open from its keys shows the capsule: then
 * a key, not the pointer, is acting, and the capsule never yields.
 */
function shownByKey(box: HTMLElement | null, line: HTMLElement): boolean {
  return (
    box?.matches(":focus-visible") === true ||
    line.querySelector(":focus-visible, [data-state=open]") !== null
  );
}

/** Hit-test each key's centre and its two outer corners beyond the edge. */
function overControl(
  line: HTMLElement,
  keys: readonly DOMRect[],
  edge: Edge,
): boolean {
  for (const r of keys) {
    const midX = (r.left + r.right) / 2;
    const outer = edge === "top" ? r.top + 1 : r.bottom - 1;
    const points: ReadonlyArray<readonly [number, number]> = [
      [midX, (r.top + r.bottom) / 2],
      [r.left + 1, outer],
      [r.right - 1, outer],
    ];
    for (const [x, y] of points) {
      if (controlAt(line, x, y)) return true;
    }
  }
  return false;
}

/** The rects of the capsule's keys that are drawn. */
function keyRects(line: HTMLElement): readonly DOMRect[] {
  const keys: DOMRect[] = [];
  for (const key of line.querySelectorAll<HTMLElement>("button")) {
    const r = key.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) keys.push(r);
  }
  return keys;
}

/**
 * Whether a rect of any control in `row`, other than the capsule's and those
 * inside `skipped`, meets a key.
 */
function controlUnder(
  line: HTMLElement,
  row: HTMLElement,
  keys: readonly DOMRect[],
  skipped: HTMLElement | null,
): boolean {
  for (const rect of occupiedRects(line, row, skipped)) {
    if (keys.some((key) => overlaps(rect, key))) return true;
  }
  return false;
}

function* occupiedRects(
  line: HTMLElement,
  row: HTMLElement,
  skipped: HTMLElement | null,
): Generator<DOMRect> {
  for (const control of row.querySelectorAll<HTMLElement>(CONTROL)) {
    if (line.contains(control)) continue;
    if (skipped?.contains(control) === true) continue;
    // An engine without `checkVisibility` (older WebKit in the phone's web
    // view) counts each control as visible; one under `display: none` still
    // has no rects to meet a key.
    if (
      typeof control.checkVisibility === "function" &&
      !control.checkVisibility({ checkVisibilityCSS: true })
    ) {
      continue;
    }
    for (const rect of controlRects(control)) {
      if (rect.width === 0 || rect.height === 0) continue;
      yield rect;
    }
  }
}

/** A control's rects: per line for an inline one; a name's, its text's. */
function controlRects(control: HTMLElement): readonly DOMRect[] {
  if (!control.matches(AUTHOR_NAME))
    return Array.from(control.getClientRects());
  const range = document.createRange();
  range.selectNodeContents(control);
  return Array.from(range.getClientRects());
}

function controlAt(line: HTMLElement, x: number, y: number): boolean {
  const under = document
    .elementsFromPoint(x, y)
    .find((element) => !line.contains(element));
  const control = under?.closest<HTMLElement>(CONTROL) ?? null;
  if (control === null || line.contains(control)) return false;
  if (!control.matches(AUTHOR_NAME)) return true;
  const range = document.createRange();
  range.selectNodeContents(control);
  return Array.from(range.getClientRects()).some(
    (rect) =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
}

/** The app's rem, which the capsule's place is set in. */
function remPx(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/** How much a transform scales `element` on screen. */
function screenScale(element: HTMLElement): number {
  if (element.offsetWidth === 0) return 1;
  return element.getBoundingClientRect().width / element.offsetWidth;
}

/**
 * The capsule and what it is placed against: its bubble, the bubble's column
 * and whether the bubble stands at the column's end (the person's own).
 */
interface CapsuleParts {
  readonly rail: HTMLElement;
  readonly line: HTMLElement;
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly end: boolean;
  readonly edge: Edge;
  readonly place: CapsulePlace;
}

function onEdge(place: CapsulePlace): boolean {
  return place === "edge" || place === "far-edge" || typeof place === "number";
}

/**
 * The rail covers the bubble plus the overhang on the chosen edge. On a
 * narrow bubble the keys extend out from the corner, still inside the full
 * column. CSS holds the line at the visible end of its rail while scrolling.
 */
function capsulePlacement(parts: CapsuleParts): (() => void) | null {
  const { rail, line, bubble, column, end, edge, place } = parts;
  const holder = rail.offsetParent;
  if (!(holder instanceof HTMLElement)) return null;
  const scale = screenScale(holder);
  const rem = remPx() * scale;
  const width = line.offsetWidth * scale;
  const height = line.offsetHeight * scale;
  const b = bubble.getBoundingClientRect();
  const c = column.getBoundingClientRect();
  const h = holder.getBoundingClientRect();
  const corner = CAPSULE_CORNER_REM * rem;
  const fitsInside = b.width >= width + 2 * corner;
  const overhang = height - CAPSULE_OVERLAP_REM * rem;
  let top = b.top;
  let foot = b.bottom;
  if (edge === "top") {
    const quote =
      place === "below-quote" ? bubble.querySelector(QUOTE_STRIP) : null;
    top = onEdge(place)
      ? b.top - overhang + TOP_BORDER_PX * scale
      : (quote?.getBoundingClientRect().bottom ?? b.top) +
        CAPSULE_DROP_PX * scale;
    const stop = bubble.querySelector(CAPSULE_STOP);
    if (stop !== null)
      foot = stop.getBoundingClientRect().top - CAPSULE_STOP_GAP_PX * scale;
  } else {
    foot += overhang;
  }
  // The corner the capsule stands at is the bubble's left one.
  const atLeft = end !== (place === "far-edge");
  const cornerLeft = atLeft
    ? b.left + corner - (fitsInside ? 0 : width)
    : b.right - corner - (fitsInside ? width : 0);
  const wanted =
    typeof place === "number" ? c.left + place * scale : cornerLeft;
  const left = Math.max(c.left, Math.min(wanted, c.right - width));
  return () => {
    rail.style.left = `${(left - h.left) / scale}px`;
    rail.style.top = `${(top - h.top) / scale}px`;
    rail.style.height = `${(Math.max(foot, top + height) - top) / scale}px`;
  };
}
