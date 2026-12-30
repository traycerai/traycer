/**
 * The `localStorage` key of the alerts already shown to one person, shared by
 * every tab of the website.
 */
export function shownAlertsKey(userId: string): string {
  return `traycer.web.shown-alerts.${userId}`;
}
