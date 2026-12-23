/** How long the second press of a double press can still arrive. */
const SECOND_PRESS_MS = 500;

/**
 * Drops the second press of a double press on a question that closes with its
 * first: it would land on the page behind it. A separate press (`detail` 1)
 * and one from the keyboard (`detail` 0) go through.
 */
export function dropSecondPress(): void {
  const drop = (event: MouseEvent): void => {
    if (event.detail < 2) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", drop, { capture: true });
  window.setTimeout(
    () => window.removeEventListener("click", drop, { capture: true }),
    SECOND_PRESS_MS,
  );
}
