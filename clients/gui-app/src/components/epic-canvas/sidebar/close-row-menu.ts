/**
 * Closes the "…" menu a finger's hold opened on the row holding `inRow`, for
 * the drag that hold also began: the menu is the hold's while the finger rests
 * and gives way once it moves. Nothing where no such menu is open.
 */
export function closeRowMenu(inRow: HTMLElement): void {
  const trigger = inRow
    .closest('[data-slot="context-menu-trigger"]')
    ?.querySelector<HTMLButtonElement>("[data-row-menu-trigger]");
  if (trigger?.getAttribute("aria-expanded") !== "true") return;
  // Radix toggles a dropdown on a primary pointerdown on its trigger.
  trigger.dispatchEvent(
    new window.MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
}
