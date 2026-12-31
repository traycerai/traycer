import { isEditableEventTarget } from "@/lib/keybindings/editable-target";

/** How long a focused text box is left untouched before its caret stops blinking. */
export const CARET_REST_DELAY_MS = 5 * 60_000;

/** On the page's root while the caret stands still. `styles/caret-rest.css` reads it. */
export const CARET_RESTING_ATTRIBUTE = "data-caret-resting";

/**
 * What counts as touching the window. `input` and `selectionchange` cover text
 * that arrives without a key, such as a dictated word.
 */
const TOUCH_EVENTS = [
  "keydown",
  "pointerdown",
  "focusin",
  "input",
  "selectionchange",
] as const;

/**
 * Lets the caret of the focused text box stand still, drawn solid, once the
 * window has been left untouched for {@link CARET_REST_DELAY_MS}. The next
 * touch brings the blink back.
 *
 * Each blink makes the engine hand a new picture of the window to the screen,
 * which costs an app left open in front about one percent of a core. Terminals
 * draw their own cursor, and `patches/@xterm%2Faddon-canvas@*.patch` stops it
 * after the same time.
 *
 * One timer, and only while a text box has focus. A touch records its time and
 * the timer looks at it when it comes due, so a key press sets no timer.
 */
export function installCaretRest(): () => void {
  const root = document.documentElement;
  let touchedAt = 0;
  let timer: number | null = null;

  const comeDue = (): void => {
    timer = null;
    if (!isTextBoxFocused()) return;
    const remaining = touchedAt + CARET_REST_DELAY_MS - performance.now();
    if (remaining > 0) {
      timer = window.setTimeout(comeDue, remaining);
      return;
    }
    root.setAttribute(CARET_RESTING_ATTRIBUTE, "");
  };
  const touched = (): void => {
    touchedAt = performance.now();
    if (root.hasAttribute(CARET_RESTING_ATTRIBUTE)) {
      root.removeAttribute(CARET_RESTING_ATTRIBUTE);
    }
    if (timer === null && isTextBoxFocused()) {
      timer = window.setTimeout(comeDue, CARET_REST_DELAY_MS);
    }
  };

  // Captured at the window, so a handler that stops an event hides no touch.
  for (const type of TOUCH_EVENTS) window.addEventListener(type, touched, true);
  return () => {
    for (const type of TOUCH_EVENTS) {
      window.removeEventListener(type, touched, true);
    }
    if (timer !== null) window.clearTimeout(timer);
    root.removeAttribute(CARET_RESTING_ATTRIBUTE);
  };
}

function isTextBoxFocused(): boolean {
  return isEditableEventTarget(document.activeElement);
}
