import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import { useSkillChangeLines } from "@/stores/notifications/skill-change-lines-store";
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
 * The notification surfaces' "needs you" count: the tasks, and the skills
 * part, which no task holds. None while Needs action is switched off on this
 * device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  const skills = useSkillsNeedsYouCount();
  return (counted ? count : 0) + skills;
}

/**
 * The skills part alone, as the phone's bell counts what needs the person:
 * each change waiting for their decision, and each changed-without-approval
 * line once, however many skills it sums up. The phone has never counted
 * tasks there: its app icon, which the server also sets while the app is
 * closed, carries the red count alone. None while Needs action is switched
 * off on this device.
 */
export function useSkillsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const requests = useSkillReviewRequests().length;
  const lines = useSkillChangeLines().length;
  return counted ? requests + lines : 0;
}

/**
 * The changed-without-approval lines among those counts, which the bell
 * counts but which need no decision from the person: its spoken label names
 * them apart from what needs them.
 */
export function useChangedWithoutApprovalCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const lines = useSkillChangeLines().length;
  return counted ? lines : 0;
}
