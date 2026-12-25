/**
 * Takes the focus from a text field with nothing left marked in it.
 *
 * Android's Copy bar belongs to the marked text, and stays on screen for good
 * when its field goes away still marked, as a name being renamed does. Once the
 * field has blurred it is too late to clear the mark.
 */
export function blurUnmarked(field: HTMLElement): void {
  if (
    field instanceof HTMLInputElement &&
    field.selectionStart !== field.selectionEnd
  ) {
    field.setSelectionRange(field.value.length, field.value.length);
  }
  field.blur();
}
