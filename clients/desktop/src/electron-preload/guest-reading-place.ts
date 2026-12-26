import { GUEST_READING_PLACE_KEY } from "../ipc-contracts/guest-frames";

interface ReadingPlace {
  readonly resized: () => void;
  readonly restore: () => void;
}

type Snapshot = (
  boxes: Element[],
  valid: (box: Element) => boolean,
) => ReadingPlace | undefined;

function visible(box: Element): boolean {
  if (!box.isConnected) return false;
  if (box === document.scrollingElement) return true;
  const rect = box.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < innerHeight &&
    rect.left < innerWidth &&
    getComputedStyle(box).visibility === "visible"
  );
}

// A panel may already be scrolled when the tab opens. Sample the viewport
// as well as keeping the last few panels that actually moved.
function visibleBoxes(recent: WeakRef<Element>[]): Element[] {
  const boxes = new Set<Element>();
  const add = (box: Element | null | undefined): void => {
    if (
      box &&
      !boxes.has(box) &&
      box.scrollTop !== 0 &&
      boxes.size < 8 &&
      visible(box)
    )
      boxes.add(box);
  };
  add(document.scrollingElement);
  for (const panel of recent) add(panel.deref());
  for (const x of [0.25, 0.5, 0.75]) {
    for (const y of [0.25, 0.5, 0.75]) {
      let item = document.elementFromPoint(innerWidth * x, innerHeight * y);
      for (let depth = 0; item !== null && depth < 8; depth++) {
        add(item);
        item = item.parentElement;
      }
    }
  }
  return [...boxes];
}

/** In the preload world only. No scroll positions or page content leave the guest. */
export function watchReadingPlace(): void {
  let held: { id: string; place: ReadingPlace; timer: number } | null = null;
  const recent: WeakRef<Element>[] = [];
  const moving = new WeakSet<Element>();
  const fingers = new Set<number>();
  let touching = false;
  const cancel = (): void => {
    if (!held) return;
    clearTimeout(held.timer);
    held = null;
  };
  const scrollBox = (event: Event): Element | null =>
    event.target === document
      ? document.scrollingElement
      : event.target instanceof Element
        ? event.target
        : null;
  window.addEventListener(
    "scroll",
    (event) => {
      const box = scrollBox(event);
      if (!box) return;
      moving.add(box);
      if (box === document.scrollingElement) return;
      const index = recent.findIndex((item) => item.deref() === box);
      if (index >= 0) recent.splice(index, 1);
      recent.unshift(new WeakRef(box));
      if (recent.length > 7) recent.pop();
    },
    true,
  );
  window.addEventListener(
    "scrollend",
    (event) => {
      const box = scrollBox(event);
      if (box) moving.delete(box);
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isTrusted) return;
      fingers.add(event.pointerId);
      cancel();
    },
    true,
  );
  for (const kind of ["pointerup", "pointercancel"] as const) {
    window.addEventListener(
      kind,
      (event) => fingers.delete(event.pointerId),
      true,
    );
  }
  // A browser-owned pan cancels the pointer before the finger actually lifts.
  for (const kind of ["touchstart", "touchend", "touchcancel"] as const) {
    window.addEventListener(
      kind,
      (event) => {
        if (!event.isTrusted) return;
        touching = event.touches.length > 0;
        if (touching) cancel();
      },
      { capture: true, passive: true },
    );
  }
  for (const kind of [
    "wheel",
    "keydown",
    "focusin",
    "hashchange",
    "popstate",
    "pagehide",
  ]) {
    window.addEventListener(kind, cancel, { capture: true, passive: true });
  }
  window.addEventListener("resize", () => held?.place.resized(), true);
  Object.assign(globalThis, {
    [GUEST_READING_PLACE_KEY]: {
      begin(
        id: string,
        deadline: number,
        oldWidth: number,
        snapshot: Snapshot,
      ): void {
        cancel();
        if (
          touching ||
          fingers.size ||
          Date.now() >= deadline ||
          innerWidth !== oldWidth
        )
          return;
        const boxes = visibleBoxes(recent);
        if (!boxes.length || boxes.some((box) => moving.has(box))) return;
        // A background tab can change its active element without firing focusin.
        const focused = document.activeElement;
        const valid = (box: Element): boolean =>
          visible(box) &&
          document.activeElement === focused &&
          held?.id === id &&
          !touching &&
          !fingers.size &&
          Date.now() < deadline &&
          !boxes.some((box) => moving.has(box));
        const place = snapshot(boxes, valid);
        if (!place) return;
        held = {
          id,
          place,
          timer: window.setTimeout(cancel, deadline - Date.now()),
        };
      },
      finish(id: string, width: number): void {
        if (held?.id !== id) return;
        // Give the page its own resize listeners and frame callbacks first.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (held?.id !== id) return;
            try {
              if (innerWidth === width) held.place.restore();
            } finally {
              cancel();
            }
          }),
        );
      },
      cancel(id: string): void {
        if (held?.id === id) cancel();
      },
    },
  });
}
