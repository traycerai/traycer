import { create } from "zustand";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useSettingsStore } from "@/stores/settings/settings-store";

/** Per kind of notification: whether its unread rows light the bell. */
export type CountedNotificationSeverities = Readonly<
  Record<HostNotificationSeverity, boolean>
>;

/** Every kind counts: the unread count and the Mark-all gate, which follow
 * the list rather than the switches. */
export const EVERY_SEVERITY_COUNTED: CountedNotificationSeverities = {
  needs_action: true,
  failure: true,
  done: true,
  info: true,
};

/**
 * The phone's Push switches, as `usePushSeveritySwitches` draws them, for the
 * account `userId` they were read for. The push hooks reach the runner host,
 * so the phone's own reader publishes them here
 * (`NotificationEmissionController`). `null` until it has, and on every shell
 * without push.
 */
export const usePushCountedSeveritiesStore = create<{
  readonly delivers: CountedNotificationSeverities | null;
  readonly userId: string | null;
}>(() => ({ delivers: null, userId: null }));

/**
 * Which kinds of notification light a dot or a number on this device: the
 * switch column of Settings → Alerts. A computer reads its Notify switches; a
 * phone reads its Push switches, and counts every kind until they are known.
 * A kind that is off still lists its rows; only the marks leave them out.
 */
export function useCountedNotificationSeverities(): CountedNotificationSeverities {
  const hasPush = (useRunnerHostOrNull()?.pushPermission ?? null) !== null;
  const notify = useSettingsStore((state) => state.notificationNotify);
  const pushDelivers = usePushCountedSeveritiesStore((state) => state.delivers);
  if (!hasPush) return notify;
  return pushDelivers ?? EVERY_SEVERITY_COUNTED;
}
