import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";

/**
 * The four notification kinds shown in Settings → Alerts and the Bell filter
 * menu, in their canonical display order.
 */
export const NOTIFICATION_SEVERITIES: readonly HostNotificationSeverity[] = [
  "needs_action",
  "failure",
  "done",
  "info",
];

export const ALL_NOTIFICATION_SEVERITIES: ReadonlySet<HostNotificationSeverity> =
  new Set(NOTIFICATION_SEVERITIES);

// A `Record` gives every kind exactly one label, shared by Settings → Alerts
// and the Bell filter menu so their copy cannot drift apart.
export const NOTIFICATION_SEVERITY_LABELS: Readonly<
  Record<HostNotificationSeverity, string>
> = {
  needs_action: "Needs action",
  failure: "Failure",
  done: "Done",
  info: "Info",
};

const SEVERITY_NAMES: ReadonlySet<string> = ALL_NOTIFICATION_SEVERITIES;

export function isNotificationSeverity(
  value: unknown,
): value is HostNotificationSeverity {
  return typeof value === "string" && SEVERITY_NAMES.has(value);
}
