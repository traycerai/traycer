import { watchAfterLayout } from "@/lib/dom/after-layout";

/**
 * How far the capsule's lower edge reaches into its bubble: the bubble's 1px
 * border and its 0.75rem top inset (`COURIER_BOT_BUBBLE`, and the person's
 * bubble alike), which end above its first line, so the capsule covers no
 * text. The rest of the capsule stands over the gap above the bubble.
 */
const CAPSULE_OVERLAP_REM = 0.75;
const CAPSULE_OVERLAP_BORDER_PX = 1;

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

/**
 * Where a capsule the pointer shows stands. A hover tries them in this order
 * and takes the first that stands over no control: on the bubble's top edge
 * at the corner away from its sender; dropped just inside the bubble's top;
 * on the top edge at the sender's corner; inside the bubble under the quote
 * strip it leads with, which the dropped place always stands over.
 */
type CapsulePlace = "edge" | "dropped" | "far-edge" | "below-quote";

/** The places tried after the top edge, in order. */
const CAPSULE_FALLBACKS: ReadonlyArray<CapsulePlace> = [
  "dropped",
  "far-edge",
  "below-quote",
];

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
  readonly rail: HTMLElement;
  readonly line: HTMLElement;
  readonly bubble: HTMLElement;
  readonly column: HTMLElement;
  readonly box: HTMLElement | null;
  readonly end: boolean;
  readonly setPointed: (pointed: boolean) => void;
  readonly isPointed: () => boolean;
}) {
  const { rail, line, bubble, column, box, end, setPointed, isPointed } = input;
  const row = column.closest<HTMLElement>("[data-row-key]");
  // Before anything is measured, so that a capsule drawn anew under a
  // resting pointer is there at once instead of fading in.
  setPointed(isPointed());
  // Its place for the hover under way: off the top edge's first corner
  // while that would stand over a control.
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
      place,
    });
    if (stand === null) return null;
    return () => {
      placed = true;
      stand();
    };
  };
  const placeNow = (): void => {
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
  // Held at the top of the list while its bubble's top edge is above it.
  const held = (): boolean =>
    line.getBoundingClientRect().top > rail.getBoundingClientRect().top + 1;
  // Whether the capsule stands over a control where it is. Over the
  // bubble's text (held at the top of the list, or inside the bubble) the
  // check intersects rects, as a short link can lie under any part of a key.
  // At the sender's corner it stands only on the top edge itself, never held
  // over the text, and beside what its row draws there outside the bubble,
  // an author's name among them, which no part of a key may meet.
  const blockedAt = (): boolean => {
    if (place !== "far-edge") {
      return overControl(line, row, !onTopEdge(place) || held());
    }
    return (
      held() ||
      overControl(line, row, false) ||
      (row !== null && controlUnder(line, row, keyRects(line), bubble))
    );
  };
  // Shown by the pointer, the capsule never stands over another control.
  // As the hover begins, before any click, it takes the first of its places
  // that is clear (`CapsulePlace`), else it yields. While it shows, the
  // list's scroll moves a capsule held at the top, so each frame of scroll
  // checks again whether it yields; it moves nothing.
  const settle = (fresh: boolean): void => {
    if (shownByKey(box, line)) {
      line.removeAttribute(YIELD);
      return;
    }
    // A hover or a focus can come before the first placement, and nothing
    // may be checked where the capsule does not yet stand.
    if (fresh && place !== "edge") {
      place = "edge";
      placeNow();
    } else if (!placed) {
      placeNow();
    }
    let blocked = blockedAt();
    if (blocked && fresh) {
      const hasQuote = bubble.querySelector(QUOTE_STRIP) !== null;
      for (const next of CAPSULE_FALLBACKS) {
        if (next === "below-quote" && !hasQuote) continue;
        place = next;
        placeNow();
        blocked = blockedAt();
        if (!blocked) break;
      }
      // With no place clear it yields where it is checked again as the
      // bubble scrolls or changes: inside the bubble's top.
      if (blocked && place !== "dropped") {
        place = "dropped";
        placeNow();
      }
    }
    if (line.hasAttribute(YIELD) !== blocked) {
      line.toggleAttribute(YIELD, blocked);
    }
  };
  let scroller: HTMLElement | null = null;
  let frame = 0;
  // Moving with its bubble, a capsule keeps what lies under it; only one
  // held at the top of the list moves over the bubble's text, and one that
  // yielded there is checked again once it moves with its bubble.
  const onScroll = (): void => {
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (held() || line.hasAttribute(YIELD)) settle(false);
    });
  };
  // While the pointer is on the row, a change of the bubble's own content
  // (a streaming message rewritten in place, keeping its size) can bring a
  // link under a key where the capsule stands, so whether it yields there is
  // checked again, at most once a frame; it moves nothing. The capsule's own
  // keys changing is not such a change.
  let changed = 0;
  const content = new MutationObserver((records) => {
    if (records.every((record) => line.contains(record.target))) return;
    if (changed !== 0) return;
    changed = requestAnimationFrame(() => {
      changed = 0;
      settle(false);
    });
  });
  const enter = (): void => {
    settle(true);
    setPointed(true);
    scroller ??= line.closest<HTMLElement>(SCROLLER);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    content.observe(bubble, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  };
  const leave = (): void => {
    setPointed(false);
    scroller?.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(frame);
    frame = 0;
    content.disconnect();
    cancelAnimationFrame(changed);
    changed = 0;
  };
  const focused = (): void => {
    settle(false);
  };
  // A key's focus or an open menu showed the capsule without the check;
  // once it lets go with the pointer still on the row, the pointer shows it,
  // so it is checked as a new hover is, after the focus has settled. So is
  // a capsule placed under a pointer already resting on its row, which no
  // pointer entered: it follows the scroll from then on as well.
  function recheck(): void {
    if (isPointed()) enter();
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
    rail.style.removeProperty("left");
    rail.style.removeProperty("top");
    rail.style.removeProperty("height");
    line.removeEventListener("focusin", focused);
    line.removeEventListener("focusout", release);
    box?.removeEventListener("focusout", release);
    cancelAnimationFrame(released);
    box?.removeEventListener("focusin", focused);
    leave();
  };
  return { enter, leave, release, stop };
}

/** The list the capsule's bubble scrolls in. */
const SCROLLER = '[data-testid="chat-messages-scroll"]';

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

/**
 * Whether any key of the capsule stands over another control. On the top
 * edge, what lies under a key's lower half is the bubble's own border and
 * inset, and its upper half rises over the row above, outside the bubble: each
 * key is hit-tested beneath the capsule at its centre and top corners. Over
 * the bubble's text (`overText`: held at the top of the list or dropped into
 * the bubble) the capsule stands within its own row, so the rects of the row's
 * controls are intersected with the keys' rects instead: a link has a rect per
 * line it wraps over, and any overlap at all counts. An author's name counts
 * where its text is, not across its whole line.
 */
function overControl(
  line: HTMLElement,
  row: HTMLElement | null,
  overText: boolean,
): boolean {
  const keys = keyRects(line);
  if (overText && row !== null) return controlUnder(line, row, keys, null);
  for (const r of keys) {
    const midX = (r.left + r.right) / 2;
    const points: ReadonlyArray<readonly [number, number]> = [
      [midX, (r.top + r.bottom) / 2],
      [r.left + 1, r.top + 1],
      [r.right - 1, r.top + 1],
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
      for (const key of keys) {
        if (
          rect.left < key.right &&
          key.left < rect.right &&
          rect.top < key.bottom &&
          key.top < rect.bottom
        ) {
          return true;
        }
      }
    }
  }
  return false;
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
  readonly place: CapsulePlace;
}

function onTopEdge(place: CapsulePlace): boolean {
  return place === "edge" || place === "far-edge";
}

/**
 * Measures where the capsule stands at `place` and returns what puts it there: on the bubble's top edge, its lower edge
 * {@link CAPSULE_OVERLAP_REM} into the bubble, or inside the bubble,
 * {@link CAPSULE_DROP_PX} under its top or under the quote strip it leads
 * with; kept inside the column. On a bubble wide enough for it, it ends
 * {@link CAPSULE_CORNER_REM} in from the corner away from the sender, or for
 * `far-edge` from the sender's corner. On a narrower one it starts there and
 * reaches out past that corner. This places its rail;
 * the capsule follows the scroll inside it by CSS.
 */
function capsulePlacement(parts: CapsuleParts): (() => void) | null {
  const { rail, line, bubble, column, end, place } = parts;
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
  const quote =
    place === "below-quote" ? bubble.querySelector(QUOTE_STRIP) : null;
  const top = onTopEdge(place)
    ? b.top +
      CAPSULE_OVERLAP_REM * rem +
      CAPSULE_OVERLAP_BORDER_PX * scale -
      height
    : (quote?.getBoundingClientRect().bottom ?? b.top) +
      CAPSULE_DROP_PX * scale;
  // The corner the capsule stands at is the bubble's left one.
  const atLeft = end !== (place === "far-edge");
  const wanted = atLeft
    ? b.left + corner - (fitsInside ? 0 : width)
    : b.right - corner - (fitsInside ? width : 0);
  const left = Math.max(c.left, Math.min(wanted, c.right - width));
  const stop = bubble.querySelector<HTMLElement>(CAPSULE_STOP);
  const foot =
    stop === null
      ? b.bottom
      : stop.getBoundingClientRect().top - CAPSULE_STOP_GAP_PX * scale;
  return () => {
    rail.style.left = `${(left - h.left) / scale}px`;
    rail.style.top = `${(top - h.top) / scale}px`;
    rail.style.height = `${(Math.max(foot, top + height) - top) / scale}px`;
  };
}
