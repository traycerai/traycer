/**
 * An `onOpenAutoFocus` that focuses the dialog, not its first control: no
 * control shows a ring or its tooltip at rest, and Tab still reaches the first.
 */
export function focusDialogItself(event: Event): void {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}
