/**
 * Drops the second press of a double press on a control that opens or closes
 * a question: it would land on the question or on the page behind it. How far
 * apart the two may be is the system's setting, so nothing here is timed: the
 * browser counts the second in `detail`, and the next separate press (1) or
 * keyboard press (0) goes through and ends the guard.
 */
export function dropSecondPress(): void {
  const onClick = (event: MouseEvent): void => {
    if (event.detail < 2) {
      window.removeEventListener("click", onClick, { capture: true });
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", onClick, { capture: true });
}
