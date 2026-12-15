import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import { useUnrepresentedPendingSecretGrantRequests } from "@/stores/notifications/needs-you-items";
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
 * The notification surfaces' "needs you" count: the strip's Needs you
 * section, whose prompts include each team secret request no task holds, and
 * each skill change waiting for the person's decision, which no task holds.
 * None while Needs action is switched off on this device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  const skillRequests = useSkillReviewRequests().length;
  return counted ? count + skillRequests : 0;
}

/**
 * The skill changes and team secret requests waiting for the person's
 * decision that no notification row holds, as the phone's bell counts what
 * needs them; the phone counts no tasks there. None while Needs action is
 * switched off on this device.
 */
export function useSkillReviewNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const requests = useSkillReviewRequests().length;
  const secretRequests = useUnrepresentedPendingSecretGrantRequests().length;
  return counted ? requests + secretRequests : 0;
}
