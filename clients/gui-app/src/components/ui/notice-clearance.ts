import type { ToasterAnchor } from "@/components/ui/toaster-anchor";

/**
 * What the app's notices stay above while it is on screen: the buttons at the
 * foot of a window or a list, which a notice in its corner would lie over and
 * take the next press from. With nothing here the notices stand where they
 * always do.
 */
const kept = new Set<HTMLElement>();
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
  if (element === null) return undefined;
  kept.add(element);
  const size = new ResizeObserver(changed);
  size.observe(element);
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

/** How far from the window's bottom the notices at `anchor` have to stand; null for where they stand anyway. */
export function noticeLift(anchor: ToasterAnchor): number | null {
  const [from, to] = noticeSpan(anchor);
  const lifts = [...kept].flatMap((element) => {
    const { top, right, bottom, left } = element.getBoundingClientRect();
    const beside = right <= from || left >= to;
    const clear = beside || bottom <= window.innerHeight - NOTICE_REACH;
    return clear || bottom <= top
      ? []
      : [Math.round(window.innerHeight - top + GAP)];
  });
  const lift = Math.max(0, ...lifts);
  return lift <= NOTICE_EDGE ? null : lift;
}
