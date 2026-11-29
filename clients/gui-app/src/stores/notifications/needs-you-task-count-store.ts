import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";

/**
 * How many tasks need the person, counted as the window's tab strip sections
 * them: a split pair once, a task with no tab once. The strip publishes it.
 * 0 while no strip is mounted.
 */
export const useNeedsYouTaskCountStore = create<{ readonly count: number }>(
  () => ({ count: 0 }),
);

/** The notification surfaces' "needs you" count: the tasks alone, and none
 * while Needs action is switched off on this device. */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  return counted ? count : 0;
}
