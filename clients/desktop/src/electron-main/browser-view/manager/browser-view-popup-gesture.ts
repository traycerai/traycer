/** GSI opens its popup after async work but still inside this window of a click. */
export const BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS = 1_000;

interface GesturePopupWebContents {
  readonly on: NodeJS.EventEmitter["on"];
  readonly off: NodeJS.EventEmitter["off"];
}

export interface BrowserViewPopupGesture {
  /** Single-use: one observed click cannot be replayed into a second popup. */
  consume(): boolean;
  /**
   * Non-consuming check for a recent gesture. Used by the external-scheme
   * hand-off, where a real click authorizes the safe fast-path launch but must
   * NOT steal the click a concurrent popup open still needs to consume.
   */
  peek(): boolean;
  dispose(): void;
}

// Out-of-process frames deliver no touch input-event to the guest. Only the
// desktop's own dispatch of a tap to that frame can fill in the missing event.
const frameTaps = new WeakMap<GesturePopupWebContents, () => () => void>();

export function recordFrameTap(
  opener: GesturePopupWebContents,
): (() => void) | undefined {
  return frameTaps.get(opener)?.();
}

export function trackBrowserViewPopupGesture(
  opener: GesturePopupWebContents,
  now: () => number,
): BrowserViewPopupGesture {
  let gesture: { at: number; canHandOff: boolean } | null = null;
  const clear = (): void => {
    gesture = null;
  };
  // Electron reports a press in an out-of-process iframe here too. A
  // buttonless press only moves focus. Release must not rearm a spent press.
  const onMouse = (
    event: { readonly defaultPrevented: boolean },
    mouse: { readonly type: string; readonly button: string },
  ): void => {
    if (event.defaultPrevented || mouse.type !== "mouseDown") return;
    if (
      mouse.button === "left" ||
      mouse.button === "middle" ||
      mouse.button === "right"
    )
      gesture = { at: now(), canHandOff: false };
  };
  const onInput = (
    _event: unknown,
    input: { readonly type: string; readonly button?: string },
  ): void => {
    if (input.type === "mouseDown" && input.button !== "none") {
      // Only a press also seen on the original input stream may skip the
      // external app confirmation. Never grant another popup here.
      if (gesture !== null) gesture.canHandOff = true;
    } else if (
      input.type === "keyDown" ||
      input.type === "rawKeyDown" ||
      input.type === "gestureTap"
    ) {
      gesture = { at: now(), canHandOff: true };
    }
  };
  const listeners = {
    "input-event": onInput,
    "before-mouse-event": onMouse,
    "did-navigate": clear,
  };
  let attached = false;
  const dispose = (): void => {
    attached = false;
    clear();
    frameTaps.delete(opener);
    for (const [event, listener] of Object.entries(listeners)) {
      try {
        opener.off(event, listener);
      } catch {
        // The opener may already be gone.
      }
    }
  };
  try {
    for (const [event, listener] of Object.entries(listeners))
      opener.on(event, listener);
    attached = true;
    frameTaps.set(opener, () => {
      const tap = { at: now(), canHandOff: false };
      gesture = tap;
      return () => {
        if (gesture === tap) clear();
      };
    });
  } catch {
    dispose();
  }
  const recent = (): boolean =>
    attached &&
    gesture !== null &&
    now() - gesture.at <= BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS;
  return {
    consume: () => {
      const allowed = recent();
      clear();
      return allowed;
    },
    peek: () => gesture?.canHandOff === true && recent(),
    dispose,
  };
}
