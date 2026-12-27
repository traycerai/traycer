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
  return () => {
    kept.delete(element);
    size.disconnect();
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

/** How far from the window's bottom the notices have to stand; null for where they stand anyway. */
export function noticeLift(): number | null {
  const left =
    window.innerWidth <= NOTICE_FILLS_UP_TO
      ? 0
      : window.innerWidth - NOTICE_EDGE - NOTICE_WIDTH;
  const lifts = [...kept].flatMap((element) => {
    const { top, right, bottom } = element.getBoundingClientRect();
    const clear = right <= left || bottom <= window.innerHeight - NOTICE_REACH;
    return clear || bottom <= top
      ? []
      : [Math.round(window.innerHeight - top + GAP)];
  });
  const lift = Math.max(0, ...lifts);
  return lift <= NOTICE_EDGE ? null : lift;
}
