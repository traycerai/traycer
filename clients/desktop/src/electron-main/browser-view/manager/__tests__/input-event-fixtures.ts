import type { Input } from "electron";

/**
 * Chromium's `blink::WebInputEvent::kFromDebugger`, as Electron reports it in
 * `_modifiers`. Pinned here on its own, so a wrong production value fails.
 */
export const FROM_DEBUGGER = 8388608;

export function personKey(key: string, code: string): Input {
  return {
    type: "keyDown",
    key,
    code,
    isAutoRepeat: false,
    isComposing: false,
    shift: false,
    control: false,
    alt: false,
    meta: false,
    location: 0,
    modifiers: [],
  };
}

export function debuggerKey(key: string, code: string): Input {
  const input = personKey(key, code);
  Reflect.set(input, "_modifiers", FROM_DEBUGGER);
  return input;
}
