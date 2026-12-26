import type { KeyboardEvent } from "react";

/**
 * For the trigger of a list that saves what is picked: closed, it picks by a
 * typed letter, which would save without the choices ever showing.
 */
export function ignoreTypedLetter(event: KeyboardEvent): void {
  if (
    event.key.length === 1 &&
    event.key !== " " &&
    !event.ctrlKey &&
    !event.metaKey
  )
    event.preventDefault();
}
