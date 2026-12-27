import {
  HOSTED_TILE_RECORD_SELECTOR,
  inHiddenChatRecord,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import type { ToasterAnchor } from "@/components/ui/toaster-anchor";

/**
 * What the app's notices stay above while it is on screen: the buttons at the
 * foot of a window or a list, which a notice in its corner would lie over and
 * take the next press from. With nothing here the notices stand where they
 * always do.
 */
const kept = new Map<HTMLElement, "above" | "below">();
const listeners = new Set<() => void>();

/** Sonner's own: how wide a notice is, how far it stands from the window's edges, and up to which width it fills the window. */
const NOTICE_WIDTH = 356;
const NOTICE_EDGE = 24;
const NOTICE_FILLS_UP_TO = 600;
/** How far up from the window's bottom a few notices on top of each other reach. */
const NOTICE_REACH = 160;
/** Between what is kept clear and the notice over it. */
const GAP = 8;

/** From where to where the notices at `anchor` stand across the window; nothing for those at its top. */
function noticeSpan(anchor: ToasterAnchor): readonly [number, number] {
  const { innerWidth } = window;
  if (anchor.startsWith("top")) return [0, 0];
  if (innerWidth <= NOTICE_FILLS_UP_TO) return [0, innerWidth];
  const room = innerWidth - NOTICE_WIDTH;
  if (anchor === "bottom-left")
    return [NOTICE_EDGE, NOTICE_EDGE + NOTICE_WIDTH];
  if (anchor === "bottom-center") return [room / 2, room / 2 + NOTICE_WIDTH];
  return [room - NOTICE_EDGE, innerWidth - NOTICE_EDGE];
}

/** A ref for what the notices stay above. */
export function keepNoticesAbove(
  element: HTMLElement | null,
): (() => void) | undefined {
  return register(element, "above");
}

/** A control below the header can need a little more room on a narrow screen. */
export function keepNoticesBelow(
  element: HTMLElement | null,
): (() => void) | undefined {
  return register(element, "below");
}

function register(element: HTMLElement | null, side: "above" | "below") {
  if (element === null) return undefined;
  kept.set(element, side);
  const size = new ResizeObserver(changed);
  size.observe(element);
  // Resting chat tabs keep their size when hidden. Only their host record
  // changes, so a resize alone won't tell us when to place notices again.
  const record = element.closest(HOSTED_TILE_RECORD_SELECTOR);
  const visibility = record ? new MutationObserver(changed) : null;
  if (record) visibility?.observe(record, { attributeFilter: ["aria-hidden"] });
  if (kept.size === 1) {
    window.addEventListener("resize", changed);
    // The bar over a list goes along with its end.
    window.addEventListener("scroll", changed, {
      capture: true,
      passive: true,
    });
  }
  changed();
  // A menu is put in its place after it is drawn, and grows into it.
  const placed = requestAnimationFrame(changed);
  element.addEventListener("animationend", changed);
  return () => {
    kept.delete(element);
    size.disconnect();
    visibility?.disconnect();
    cancelAnimationFrame(placed);
    element.removeEventListener("animationend", changed);
    if (kept.size === 0) {
      window.removeEventListener("resize", changed);
      window.removeEventListener("scroll", changed, { capture: true });
    }
    changed();
  };
}

function changed(): void {
  for (const listener of listeners) listener();
}

export function subscribeNoticeLift(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The tour entrance can spare its lower left corner below the words. On
 * later floors it has controls there, so those don't offer the corner. */
export function leftCornerFree(stackHeight: number): boolean {
  for (const foot of kept.keys()) {
    if (foot.hasAttribute("data-notices-below-left")) {
      const { bottom } = foot.getBoundingClientRect();
      return (
        bottom > 0 &&
        bottom + GAP + stackHeight + NOTICE_EDGE <= window.innerHeight
      );
    }
    // A sheet can have actions all the way down its list. Its width is
    // final even while it slides into place.
    if (foot.dataset.slot !== "sheet-footer") continue;
    const sheet = foot.closest(
      '[data-slot="sheet-content"][data-side="right"]',
    );
    if (
      sheet !== null &&
      sheet.clientWidth > 0 &&
      window.innerWidth - sheet.clientWidth >= NOTICE_WIDTH + NOTICE_EDGE + GAP
    )
      return true;
  }
  return false;
}

export function noticeTop(): number | null {
  let top = 0;
  for (const [element, side] of kept) {
    if (side === "below")
      top = Math.max(top, element.getBoundingClientRect().bottom);
  }
  // Leave room for the switch's extended hit area and the notice's close button.
  return top > 0 ? Math.ceil(top) + 2 * GAP : null;
}

/** How far from the window's bottom the notices at `anchor` have to stand; null for where they stand anyway. */
export function noticeLift(
  anchor: ToasterAnchor,
  stackHeight: number,
): number | null {
  if (anchor.startsWith("top")) return null;
  const [from, to] = noticeSpan(anchor);
  const obstacles = [...kept].flatMap(([element, side]) => {
    if (side !== "above" || inHiddenChatRecord(element)) return [];
    const rect = element.getBoundingClientRect();
    return rect.right <= from || rect.left >= to || rect.bottom <= rect.top
      ? []
      : [rect];
  });
  // Move past the lowest control first. A second one (the other phone on
  // the Calls floor, for example) can stand just above it.
  let lift = NOTICE_EDGE;
  const height = Math.max(NOTICE_REACH - NOTICE_EDGE, stackHeight);
  for (const rect of obstacles.sort((a, b) => b.bottom - a.bottom)) {
    if (rect.bottom <= window.innerHeight - lift - height) break;
    lift = Math.max(lift, Math.round(window.innerHeight - rect.top + GAP));
  }
  return lift <= NOTICE_EDGE ? null : lift;
}
