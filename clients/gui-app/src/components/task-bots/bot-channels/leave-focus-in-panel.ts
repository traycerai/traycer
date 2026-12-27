/**
 * For a menu whose choice opened a panel beside its row: the focus stays
 * there, where the closing menu would take it back to its own button.
 */
export function leaveFocusInPanel(event: Event): void {
  const panel = document.querySelector<HTMLElement>("[data-channel-submenu]");
  if (panel === null) return;
  event.preventDefault();
  if (!panel.contains(document.activeElement)) panel.focus();
}
