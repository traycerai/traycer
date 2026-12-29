/** Where the pointer is. */
export interface PointerAt {
  readonly x: number;
  readonly y: number;
}

/** What is told of a press that became a pull. */
export interface PullOfPress {
  readonly start: (at: PointerAt) => void;
  readonly move: (at: PointerAt) => void;
  /** The pointer was let go. */
  readonly drop: (at: PointerAt) => void;
  /** It is over, after a drop or without one. */
  readonly end: () => void;
}

/** A shorter way is a press. */
const PULL_AFTER_PX = 5;
const MAIN_BUTTON = 1;

/**
 * Follows the one pointer that pressed in `area`, from the press on, and returns
 * what ends that. Nothing of it is left after any end. `area` must outlive the
 * row, which can be drawn elsewhere meanwhile.
 */
export function followPress(
  press: PointerEvent,
  area: HTMLElement,
  pull: PullOfPress,
): () => void {
  const { pointerId } = press;
  const following = new AbortController();
  const { signal } = following;
  let isPull = false;

  const end = (): void => {
    if (signal.aborted) return;
    following.abort();
    if (area.hasPointerCapture(pointerId))
      area.releasePointerCapture(pointerId);
    if (isPull) pull.end();
  };
  const on = (
    name: "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
    act: (event: PointerEvent, at: PointerAt) => void,
  ): void => {
    window.addEventListener(
      name,
      (event) => {
        if (event.pointerId === pointerId)
          act(event, { x: event.clientX, y: event.clientY });
      },
      { capture: true, signal },
    );
  };

  on("pointermove", ({ buttons }, at) => {
    if ((buttons & MAIN_BUTTON) === 0) {
      // It was let go where the app does not hear it.
      end();
      return;
    }
    if (isPull) {
      pull.move(at);
      return;
    }
    const way = Math.hypot(at.x - press.clientX, at.y - press.clientY);
    if (way <= PULL_AFTER_PX) return;
    isPull = true;
    area.setPointerCapture(pointerId);
    pull.start(at);
  });
  on("pointerup", (_event, at) => {
    if (isPull) pull.drop(at);
    end();
  });
  on("pointercancel", end);
  on("lostpointercapture", ({ target }) => {
    // A row that a pen pressed can hold the pointer until `area` takes it.
    if (target === area) end();
  });
  // Without `capture`, which would also hear each field that loses the focus.
  window.addEventListener("blur", end, { signal });
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      // Only the pull ends, not the window around. A press leaves it to that.
      if (isPull) event.stopPropagation();
      end();
    },
    { capture: true, signal },
  );
  return end;
}
