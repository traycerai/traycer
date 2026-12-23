import { isInputMethodKey } from "@/lib/keybindings/plain-enter";

/**
 * Whether a key pressed in a picker's search field leaves the page the picker
 * is on: Backspace or Left with nothing typed, so neither has a character to
 * act on. Not a held key, which is still clearing the field, and not one an
 * input method or a selection is using.
 */
export function isPickerBackKey(event: KeyboardEvent): boolean {
  if (event.key !== "Backspace" && event.key !== "ArrowLeft") return false;
  if (event.defaultPrevented || event.repeat) return false;
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  if (isInputMethodKey(event)) return false;
  const { target } = event;
  // The field itself, not the query read from it: a composition's text is in
  // the field before the query has it.
  if (target instanceof HTMLInputElement) return target.value === "";
  // A button beside the field keeps its own keys.
  if (target instanceof HTMLButtonElement) return false;
  return window.getSelection()?.isCollapsed !== false;
}
