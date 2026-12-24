import { useEffect, useEffectEvent, type RefObject } from "react";

/**
 * Escape in a search field with text empties the field, and does nothing else;
 * the next one is for the menu, dialog or page the field is in. `field` is the
 * input or what holds it.
 *
 * On the window's capture, because a dialog and a popover answer Escape on the
 * document's, before the field hears of it.
 */
export function useEscapeClearsSearch(input: {
  readonly field: RefObject<HTMLElement | null>;
  readonly filled: boolean;
  readonly onClear: () => void;
}): void {
  const { field, filled } = input;
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    const { target } = event;
    if (!(target instanceof HTMLInputElement)) return;
    if (field.current?.contains(target) !== true) return;
    event.preventDefault();
    event.stopPropagation();
    input.onClear();
  });
  useEffect(() => {
    if (!filled) return undefined;
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [filled]);
}
