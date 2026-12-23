/** Escape cancels the armed version before it closes its enclosing picker. */
export function cancelArmedVersionDelete(
  event: KeyboardEvent,
  content: HTMLElement | null,
): void {
  const cancel = content?.querySelector<HTMLButtonElement>(
    "[data-pack-version-delete-cancel]",
  );
  if (cancel === null || cancel === undefined) return;
  event.preventDefault();
  cancel.click();
}
