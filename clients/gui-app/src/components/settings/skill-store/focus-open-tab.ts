/**
 * Puts the keyboard on the open tab of the page around `inside`: for a control
 * that goes with what its press did, which would drop the keyboard to the top
 * of the window.
 */
export function focusOpenTab(inside: Element | null): void {
  inside
    ?.closest("[data-slot=tabs]")
    ?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
    ?.focus();
}
