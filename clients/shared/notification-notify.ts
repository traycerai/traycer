import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { isFieldRecord } from "./preference-field-edits";

export type NotificationNotifyByEvent = Readonly<
  Record<HostNotificationSeverity, boolean>
>;

export const DEFAULT_NOTIFICATION_NOTIFY: NotificationNotifyByEvent = {
  needs_action: true,
  failure: true,
  done: true,
  info: false,
};

const ALERT_SEVERITIES: readonly HostNotificationSeverity[] = [
  "needs_action",
  "failure",
  "done",
  "info",
];

/** Records written before a switch existed use that switch's default. */
export function resolvePersistedNotificationNotify(
  value: unknown,
): NotificationNotifyByEvent {
  const persisted = isFieldRecord(value) ? value : {};
  const resolved = { ...DEFAULT_NOTIFICATION_NOTIFY };
  for (const severity of ALERT_SEVERITIES) {
    const stored = persisted[severity];
    if (typeof stored === "boolean") resolved[severity] = stored;
  }
  return resolved;
}

export function enabledNotificationSeverities(
  notify: NotificationNotifyByEvent,
): readonly HostNotificationSeverity[] {
  return ALERT_SEVERITIES.filter((severity) => notify[severity]);
}
