import { create } from "zustand";
import {
  EVERY_SEVERITY_COUNTED,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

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
  const pushUserId = usePushCountedSeveritiesStore((state) => state.userId);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  if (!hasPush) return notify;
  // Another account's set is not this account's answer, even in the commit
  // before the reader clears it.
  if (pushDelivers === null || pushUserId !== userId) {
    return EVERY_SEVERITY_COUNTED;
  }
  return pushDelivers;
}
