import type { BrowserGuestPressReport } from "../ipc-contracts/browser-guest-press-types";

const BUTTONS = ["left", "middle", "right"] as const;

/** The bit of each button in `MouseEvent.buttons`, by `MouseEvent.button`. */
const BUTTON_BITS = [1, 4, 2] as const;

export type ClaimButton = BrowserGuestPressReport["button"];

/** The button of `event`, or undefined for back and forward. */
export function claimButtonOf(event: MouseEvent): ClaimButton | undefined {
  return BUTTONS[event.button];
}

/**
 * When `event` was made. The page's own clock can be off from main's by as long
 * as the computer slept, so only the event's age is taken from it.
 */
export function pressedAt(event: MouseEvent): number {
  return Date.now() - (performance.now() - event.timeStamp);
}

/**
 * Stops the presses of the mouse or pen that are not this page's before the page
 * acts on them, and what follows from such a press: its release, click and menu.
 * The release of any other press stays the page's, wherever it lands.
 */
export function claimPresses(claims: {
  /**
   * Asked once for each press; true for one that is not this page's.
   * `joinsClaimed` when one that is not is still down.
   */
  readonly isClaimed: (event: MouseEvent, joinsClaimed: boolean) => boolean;
  /** Its `mousedown`, which counts the clicks. */
  readonly onClaimed: (event: MouseEvent) => void;
}): void {
  const claimed = new Set<number>();
  /** The button its `pointerdown` decided on, until its `mousedown` is here. */
  let decided: number | null = null;
  let isTouch = false;

  const decide = (event: MouseEvent): void => {
    if (claimButtonOf(event) === undefined) return;
    const joinsClaimed = BUTTON_BITS.some(
      (bit, button) =>
        button !== event.button &&
        claimed.has(button) &&
        (event.buttons & bit) !== 0,
    );
    if (claims.isClaimed(event, joinsClaimed)) claimed.add(event.button);
    else claimed.delete(event.button);
  };

  listen("pointerdown", (event) => {
    isTouch = event.pointerType === "touch";
    decided = null;
    if (isTouch) {
      // Its button is the left one too, and main sees no press of a finger's.
      claimed.clear();
      return;
    }
    // The press that moves the keyboard focus for an agent has no button down.
    if (event.buttons === 0) return;
    decide(event);
    decided = event.button;
    // Its default stays: without it no `mousedown` would follow.
    if (claimed.has(event.button)) event.stopImmediatePropagation();
  });
  listen("mousedown", (event) => {
    if (isTouch || event.buttons === 0) return;
    // A button pressed while another is down has no `pointerdown`.
    if (decided !== event.button) decide(event);
    decided = null;
    if (!claimed.has(event.button)) return;
    event.stopImmediatePropagation();
    // The focus comes with the press main sends.
    event.preventDefault();
    claims.onClaimed(event);
  });
  for (const type of ["pointerup", "mouseup"] as const) {
    listen(type, (event) => {
      if (claimed.has(event.button)) event.stopImmediatePropagation();
    });
  }
  for (const type of ["click", "auxclick", "dblclick"] as const) {
    listen(type, (event) => {
      // One from the keyboard counts no presses.
      if (event.detail > 0 && claimed.has(event.button))
        event.stopImmediatePropagation();
    });
  }
  listen("contextmenu", (event) => {
    // The keyboard's menu key names the left button, with none down.
    if (!claimed.has(event.button)) return;
    if (event.button === 0 && event.buttons === 0) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  });
}

/**
 * Hears the person's events before the app does. The app's own copies pass: it
 * replays a focus into a tab as a press on its `<webview>`, to close its menus.
 */
function listen<K extends keyof WindowEventMap>(
  type: K,
  onEvent: (event: WindowEventMap[K]) => void,
): void {
  window.addEventListener(
    type,
    (event) => {
      if (event.isTrusted) onEvent(event);
    },
    true,
  );
}
