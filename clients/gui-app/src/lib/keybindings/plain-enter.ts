import type { KeyboardEvent } from "react";

/**
 * A key an input method is using: Chromium marks it with `isComposing`, Safari
 * only with keyCode 229 after composition has already ended.
 */
export function isInputMethodKey(event: globalThis.KeyboardEvent): boolean {
  return (
    event.isComposing ||
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports the IME-confirming key with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
    event.keyCode === 229
  );
}

/**
 * An Enter the person pressed to act, not one that confirms an IME
 * composition.
 */
export function isPlainEnter(event: KeyboardEvent<HTMLElement>): boolean {
  return event.key === "Enter" && !isInputMethodKey(event.nativeEvent);
}
