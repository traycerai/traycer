import type { Input } from "electron";
import { isActivationKey } from "./browser-view-chords";
import { originalMouseEvent } from "./browser-view-mouse-aim";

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
const frameTaps = new WeakMap<
  GesturePopupWebContents,
  (live: () => boolean) => () => void
>();

export function recordFrameTap(
  opener: GesturePopupWebContents,
  live: () => boolean,
): (() => void) | undefined {
  return frameTaps.get(opener)?.(live);
}

export function trackBrowserViewPopupGesture(
  opener: GesturePopupWebContents,
  now: () => number,
): BrowserViewPopupGesture {
  const counted = new WeakSet<object>();
  let gesture: {
    at: number;
    canHandOff: boolean;
    button?: string;
    keyboard?: Input;
    live?: () => boolean;
  } | null = null;
  let pendingKey: Input | undefined;
  let touching = false;
  let tapping = false;
  const clear = (): void => {
    pendingKey = undefined;
    touching = tapping = false;
    gesture = null;
  };
  // Electron reports presses in out-of-process frames here too. A held
  // event first counts on delivery. A correction keeps the original identity.
  const onMouse = (
    event: { readonly defaultPrevented: boolean },
    mouse: { readonly type: string; readonly button: string },
  ): void => {
    if (
      event.defaultPrevented ||
      (mouse.type !== "mouseDown" && mouse.type !== "mouseUp")
    )
      return;
    const { button } = mouse;
    if (button !== "left" && button !== "middle" && button !== "right") return;
    const original = originalMouseEvent(mouse);
    if (counted.has(original)) return;
    counted.add(original);
    if (mouse.type === "mouseDown") {
      gesture = { at: now(), button, canHandOff: false };
    } else if (gesture?.button === button) {
      // A long press can still click on release, unless it already opened.
      gesture = { at: now(), canHandOff: gesture.canHandOff };
    }
  };
  const onInput = (
    _event: unknown,
    input: {
      readonly type: string;
      readonly button?: string;
      readonly key?: string;
      readonly isAutoRepeat?: boolean;
    },
  ): void => {
    if (input.type === "mouseDown" && input.button !== "none") {
      // Only a press also seen on the original input stream may skip the
      // external app confirmation. Never grant another popup here.
      if (gesture !== null) gesture.canHandOff = true;
    } else if (input.type === "touchStart") {
      tapping = !touching;
      touching = true;
    } else if (
      input.type === "gestureScrollBegin" ||
      input.type === "gestureLongPress" ||
      input.type === "gesturePinchBegin"
    ) {
      tapping = false;
    } else if (input.type === "touchEnd" || input.type === "touchCancel") {
      // A page can open on pointerup or touchend, before gestureTap. The
      // later gestureTap and compatibility mouse input must not rearm it.
      if (tapping && input.type === "touchEnd")
        gesture = { at: now(), canHandOff: true };
      touching = tapping = false;
    } else if (input.type === "keyDown" || input.type === "rawKeyDown") {
      // CDP can send just this event. A paired page event must not rearm
      // a key that already opened a window on before-input-event.
      const { key } = input;
      if (pendingKey && key === pendingKey.key) {
        if (gesture?.keyboard === pendingKey) gesture.canHandOff = true;
      } else if (
        key &&
        !input.isAutoRepeat &&
        isActivationKey({ type: "keyDown", key })
      ) {
        gesture = { at: now(), canHandOff: true };
      }
      pendingKey = undefined;
    } else if (input.type === "keyUp") {
      pendingKey = undefined;
    }
  };
  const listeners = {
    // Runs after app shortcuts. A frame may never send the later input-event.
    "before-input-event": (
      event: { readonly defaultPrevented: boolean },
      input: Input,
    ) => {
      pendingKey = input.type === "keyDown" ? input : undefined;
      if (
        !event.defaultPrevented &&
        !input.isAutoRepeat &&
        isActivationKey(input)
      )
        gesture = { at: now(), keyboard: input, canHandOff: false };
    },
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
    frameTaps.set(opener, (live) => {
      const tap = { at: now(), canHandOff: false, live };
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
    now() - gesture.at <= BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS &&
    gesture.live?.() !== false;
  return {
    consume: () => {
      const allowed = recent();
      gesture = null;
      return allowed;
    },
    peek: () => gesture?.canHandOff === true && recent(),
    dispose,
  };
}
