import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";

/** Per kind of notification: whether its unread rows count. */
export type CountedNotificationSeverities = Readonly<
  Record<HostNotificationSeverity, boolean>
>;

/** Every kind counts: what the list's own counts pass (the unread count,
 * the Mark-all gate, the summaries' bookkeeping), which do not follow the
 * Settings → Alerts switches. The marks pass the device's switches
 * (`useCountedNotificationSeverities`). */
export const EVERY_SEVERITY_COUNTED: CountedNotificationSeverities = {
  needs_action: true,
  failure: true,
  done: true,
  info: true,
};
