import type { KeyboardEvent } from "react";

/**
 * An Enter the person pressed to act, not one that confirms an IME
 * composition: Chromium marks that with `isComposing`, Safari only with
 * keyCode 229 after composition has already ended.
 */
export function isPlainEnter(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Enter" &&
    !event.nativeEvent.isComposing &&
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports the IME-confirming Enter with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
    event.keyCode !== 229
  );
}
