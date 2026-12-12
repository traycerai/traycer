import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import { useSkillReviewRequests } from "@/stores/notifications/skill-review-requests-store";

/**
 * How many tasks need the person, counted as the window's tab strip sections
 * them: a split pair once, a task with no tab once. The strip publishes it.
 * 0 while no strip is mounted.
 */
export const useNeedsYouTaskCountStore = create<{ readonly count: number }>(
  () => ({ count: 0 }),
);

/**
 * The notification surfaces' "needs you" count: the tasks, and each skill
 * change waiting for the person's decision, which no task holds. None while
 * Needs action is switched off on this device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  const skillRequests = useSkillReviewNeedsYouCount();
  return (counted ? count : 0) + skillRequests;
}

/**
 * The skill changes waiting for the person's decision alone, as the phone's
 * bell counts what needs them. The phone has never counted tasks there: its
 * app icon, which the server also sets while the app is closed, carries the
 * red count alone. None while Needs action is switched off on this device.
 */
export function useSkillReviewNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const requests = useSkillReviewRequests().length;
  return counted ? requests : 0;
}
